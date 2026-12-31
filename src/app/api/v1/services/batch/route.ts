/**
 * Every khadamat page from the services sheet (see servicesBatch.ts).
 * GET: run status; GET ?pending=1: how many rows are left, already have a page, or are done.
 * POST { action: "start", limit?, rows?, publish?, concurrency?, maxUsd?, label? } | { action: "stop" } | { action: "retry", rows } | { action: "daily", n } (drafts published per day) | { action: "auto", on } (keep writing drafts until every row is done) | { action: "publish", n } (publish the next n drafts now).
 */
import { requireApiKey } from '@/lib/api/auth';
import { heldRows, publishSrvDrafts, trashSrvDrafts, retrySrv, setSrvAuto, setSrvDaily, srvPending, srvStatus, startSrv, stopSrv } from '@/lib/content/servicesBatch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  try {
    if (new URL(request.url).searchParams.get('pending')) {
      const p = await srvPending();
      return Response.json({ ok: true, pending: p.pending.length, exists: p.exists.length, done: p.done, pages: p.pages, next: p.pending.slice(0, 30).map(r => ({ row: r.row, area: r.area, title: r.title, type: r.type, n: r.n })), existsSample: p.exists.slice(0, 40).map(r => r.title) });
    }
    return Response.json({ ok: true, ...(await srvStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    if (b.action === 'stop') return Response.json({ ok: true, state: await stopSrv() });
    if (b.action === 'retry') return Response.json({ ok: true, retried: await retrySrv(Array.isArray(b.rows) ? b.rows.map(Number).filter(n => n > 0) : []) });
    if (b.action === 'publish') return Response.json({ ok: true, published: await publishSrvDrafts(Math.max(0, Math.min(400, Number(b.n) || 0))) });
    if (b.action === 'trash') return Response.json({ ok: true, results: await trashSrvDrafts(Array.isArray(b.ids) ? b.ids.map(Number).filter(n => n > 0).slice(0, 50) : []) });
    if (b.action === 'retryHeld') {
      const rows = await heldRows();
      await retrySrv(rows);
      return Response.json({ ok: true, ...(await startSrv({ rows, limit: rows.length || 1, publish: false, force: true, concurrency: 8, maxUsd: 1, label: 'صفحه‌های ردشده — دوباره، با حذف جمله‌های قول' })) });
    }
    if (b.action === 'auto') return Response.json({ ok: true, auto: await setSrvAuto(b.on !== false) });
    if (b.action === 'daily') return Response.json({ ok: true, daily: await setSrvDaily(Number(b.n) || 0) });
    if (b.action === 'start') {
      const rows = Array.isArray(b.rows) ? b.rows.map(Number).filter(n => n > 0) : undefined;
      return Response.json({ ok: true, ...(await startSrv({ rows, limit: Number(b.limit) || undefined, publish: b.publish !== false, force: b.force === true, concurrency: Number(b.concurrency) || undefined, maxUsd: Number(b.maxUsd) || undefined, label: typeof b.label === 'string' ? b.label : undefined })) });
    }
    return Response.json({ ok: false, error: 'action باید start، stop یا daily باشد.' }, { status: 400 });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
