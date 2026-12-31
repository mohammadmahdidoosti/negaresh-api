/** GET: the live cheapest provider route for the drafting model — our token mix, ranked endpoints, observed cost per call. */
import { requireApiKey } from '@/lib/api/auth';
import { refreshCheapest } from '@/lib/humanizer';
import { DEFAULT_DRAFT_MODEL } from '@/lib/content/pipeline';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  try {
    const model = DEFAULT_DRAFT_MODEL();
    const r = await refreshCheapest(model);
    return Response.json({ ok: true, model, order: r.order, ...(r.table as object) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
