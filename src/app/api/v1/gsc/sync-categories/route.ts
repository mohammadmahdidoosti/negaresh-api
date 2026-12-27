/**
 * POST /api/v1/gsc/sync-categories { force? } — send the store the category URLs with Google impressions (28 days).
 * Runs weekly by itself (Friday 03:00 Tehran) from the daily schedule; this route runs it now.
 */
import { requireApiKey } from '@/lib/api/auth';
import { syncCategoryImpressions } from '@/lib/content/gscSync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { force?: boolean };
  try {
    return Response.json({ ok: true, ...(await syncCategoryImpressions({ force: body.force === true })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
