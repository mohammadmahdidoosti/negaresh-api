/**
 * POST /api/v1/serp/compare { pairs: [[a, b], ...] (≤60), gl?, hl? }
 *   → for each pair, how many of Google's top-10 URLs (and domains) the two queries share.
 * GET  /api/v1/serp/compare → { configured } (whether SERPER_API_KEY is set).
 */
import { requireApiKey } from '@/lib/api/auth';
import { overlap, serpConfigured, serpTop10 } from '@/lib/content/serp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, configured: serpConfigured() });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (!serpConfigured()) return Response.json({ ok: false, error: 'SERPER_API_KEY is not set' }, { status: 400 });
  const body = (await request.json().catch(() => ({}))) as { pairs?: unknown; gl?: string; hl?: string };
  const pairs = Array.isArray(body.pairs)
    ? body.pairs.filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && p.every((s) => typeof s === 'string' && s.trim().length > 0)).slice(0, 60)
    : [];
  if (!pairs.length) return Response.json({ ok: false, error: 'pairs required' }, { status: 400 });
  const gl = typeof body.gl === 'string' ? body.gl : 'ir';
  const hl = typeof body.hl === 'string' ? body.hl : 'fa';
  const results = [];
  for (const [a, b] of pairs) {
    try {
      const [ra, rb] = await Promise.all([serpTop10(a.trim(), gl, hl), serpTop10(b.trim(), gl, hl)]);
      results.push({ a, b, ...overlap(ra, rb), topA: ra, topB: rb });
    } catch (error) {
      results.push({ a, b, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return Response.json({ ok: true, results }, { headers: { 'Cache-Control': 'no-store' } });
}
