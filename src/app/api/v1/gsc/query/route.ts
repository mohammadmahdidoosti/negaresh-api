/**
 * POST /api/v1/gsc/query — a read-only Search Console searchAnalytics query (for SEO audits):
 *   { startDate?, endDate?, dimensions?: ['query'|'page'|'date'|'device'|'country'], filters?: [{dimension, operator, expression}], rowLimit?, startRow? }
 * GET  /api/v1/gsc/query?sitemaps=1 — the sitemaps Search Console knows.
 */
import { requireApiKey } from '@/lib/api/auth';
import { searchAnalytics, sitemaps } from '@/lib/content/gsc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const fail = (error: unknown) => Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as Parameters<typeof searchAnalytics>[0];
  try {
    return Response.json({ ok: true, ...(await searchAnalytics(body ?? {})) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return fail(error);
  }
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  try {
    return Response.json({ ok: true, ...(await sitemaps()) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return fail(error);
  }
}
