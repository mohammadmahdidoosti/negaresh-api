/**
 * GET  /api/v1/content/relink — progress of the internal links refresh.
 * PATCH /api/v1/content/relink { concurrency: 1–16 } — change the workers of the running refresh, without a restart.
 * POST /api/v1/content/relink { confirm: true, concurrency?: 1–16, linkingToSince?: store term id, mergedFix?: true, foster?: true } — start it
 *   (foster: categories with 3+ products that fewer than 3 texts link to get links from nearby pages with text)
 *   (mergedFix: ask the store which categories are merged, take them out, refresh only the pages that linked to them)
 *   (linkingToSince: only the pages that now link to categories with that term id or newer, e.g. a batch just built) (rebuilds descriptions of published categories in the background).
 */
import { requireApiKey } from '@/lib/api/auth';
import { relinkStatus, setRelinkWorkers, startRelink } from '@/lib/content/relink';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, ...(await relinkStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { confirm?: boolean; concurrency?: number; linkingToSince?: number; mergedFix?: boolean; foster?: boolean };
  if (body.confirm !== true) return Response.json({ ok: false, error: { code: 'confirm_required', message: 'confirm: true لازم است.' } }, { status: 400 });
  const started = await startRelink(typeof body.concurrency === 'number' ? body.concurrency : undefined, { linkingToSince: typeof body.linkingToSince === 'number' && body.linkingToSince > 0 ? Math.floor(body.linkingToSince) : undefined, mergedFix: body.mergedFix === true, foster: body.foster === true });
  return Response.json({ ok: true, started, ...(await relinkStatus()) });
}

export async function PATCH(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { concurrency?: number };
  if (typeof body.concurrency !== 'number') return Response.json({ ok: false, error: { code: 'invalid_body', message: 'concurrency (۱ تا ۱۶) لازم است.' } }, { status: 400 });
  const workers = await setRelinkWorkers(body.concurrency);
  return Response.json({ ok: true, workers, ...(await relinkStatus()) });
}
