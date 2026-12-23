/**
 * POST /api/v1/serp/batch { set } — start (or resume) the Google overlap test of the pair list shipped with the app.
 * GET  /api/v1/serp/batch?set=…[&results=1] — progress, and with results=1 every pair's verdict
 *   ({ i, a, b, shared, price?, verdict }: category term ids and shared top-10 URLs). Public on purpose: it holds only
 *   overlap counts of public category names and never calls Serper; starting a run needs the API key.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { serpBatchStatus, startSerpBatch } from '@/lib/content/serpBatch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { set?: unknown; concurrency?: unknown };
  const set = typeof body.set === 'string' ? body.set : '';
  try {
    const conc = Math.min(8, Math.max(1, Number(body.concurrency) || 4));
    return Response.json({ ok: true, ...(await startSerpBatch(set, conc)) });
  } catch (error) {
    return apiError(400, 'batch_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const set = url.searchParams.get('set') ?? '';
  if (!/^[a-z0-9-]{1,20}$/.test(set)) return apiError(400, 'invalid_set', 'set لازم است.');
  const s = await serpBatchStatus(set, url.searchParams.get('results') === '1');
  if (!s) return apiError(503, 'no_store', 'Redis در دسترس نیست.');
  return Response.json({ ok: true, ...s }, { headers: { 'Cache-Control': 'no-store' } });
}
