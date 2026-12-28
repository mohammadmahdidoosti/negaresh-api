/**
 * Blog subdomain articles (cs_mag). GET: run status. POST { pilot?: perSite, rows?: [sheet rows], status?: "draft"|"publish",
 * concurrency?, maxUsd?, label? } — writes the articles in the background (drafts unless status "publish").
 * POST { action: "trash", ids } — moves those cs_mag posts to WordPress's trash (restorable).
 */
import { requireApiKey } from '@/lib/api/auth';
import { magStatus, startMag, trashMag } from '@/lib/content/mag';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, ...(await magStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as { action?: string; ids?: unknown; pilot?: number; limit?: number; rows?: unknown; status?: string; concurrency?: number; maxUsd?: number; label?: string };
  try {
    if (b.action === 'trash') {
      const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 100) : [];
      return Response.json({ ok: true, results: await trashMag(ids) });
    }
    const rows = Array.isArray(b.rows) ? b.rows.map(Number).filter(n => Number.isInteger(n) && n > 1).slice(0, 500) : undefined;
    return Response.json({ ok: true, ...(await startMag({ rows, pilot: typeof b.pilot === 'number' ? b.pilot : undefined, limit: typeof b.limit === 'number' ? b.limit : undefined, status: b.status === 'publish' ? 'publish' : 'draft', concurrency: b.concurrency, maxUsd: b.maxUsd, label: typeof b.label === 'string' ? b.label : undefined })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
