/**
 * GET  /api/v1/content/daily — last daily run (sync numbers, missing categories, the campaign it queued).
 * POST /api/v1/content/daily { action: "sync" } — refresh the taxonomy from the store only (writes nothing to the store).
 * POST /api/v1/content/daily { action: "run", confirm: true, maxUsd? } — the daily rule now: sync, then queue missing
 *   categories with automatic publishing.
 */
import { requireApiKey } from '@/lib/api/auth';
import { dailyStatus, missingCategories, runDaily, syncFromStore, syncTaxonomy } from '@/lib/content/daily';
import { storeApiConfigured } from '@/lib/content/storeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 600;

const fail = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status });

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, ...(await dailyStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { action?: string; confirm?: boolean; maxUsd?: number; label?: string; limit?: number };
  try {
    if (body.action === 'sync') {
      // with the store's content API: only the categories that need content (light), no campaign is queued
      if (storeApiConfigured()) {
        const { ids, ...sync } = await syncFromStore();
        return Response.json({ ok: true, sync, needing: ids.length, sample: ids.slice(0, 20) });
      }
      const sync = await syncTaxonomy();
      return Response.json({ ok: true, sync, missing: (await missingCategories()).length });
    }
    if (body.action === 'run') {
      if (body.confirm !== true) return fail(400, 'confirm_required', 'برای صف کردن تولید و انتشار confirm: true لازم است.');
      return Response.json({ ok: true, ...(await runDaily({ maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : undefined, label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : undefined, limit: typeof body.limit === 'number' ? Math.floor(body.limit) : undefined })) });
    }
    return fail(400, 'unknown_action', 'action باید sync یا run باشد.');
  } catch (error) {
    return fail(502, 'daily_failed', error instanceof Error ? error.message : String(error));
  }
}
