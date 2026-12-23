/**
 * POST /api/v1/content/store-categories — read every product category from the store now (WordPress, read only) and
 *   keep it as the snapshot; answers with the totals. { "source": "taxonomy" } keeps Negaresh's copy of the tree
 *   instead (when the store's term list fails). GET — the stored snapshot's totals.
 * The rows are served by /api/v1/content/store-categories/snapshot.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { storedSnapshot, takeStoreSnapshot } from '@/lib/content/storeSnapshot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 600;

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { source?: string };
  try {
    return Response.json({ ok: true, ...(await takeStoreSnapshot(body.source === 'taxonomy' ? 'taxonomy' : 'wordpress')) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return apiError(502, 'store_read_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const s = await storedSnapshot();
  if (!s) return apiError(404, 'no_snapshot', 'هنوز فهرستی گرفته نشده؛ اول POST بزنید.');
  return Response.json({ ok: true, at: s.at, total: s.total, withProducts: s.withProducts }, { headers: { 'Cache-Control': 'no-store' } });
}
