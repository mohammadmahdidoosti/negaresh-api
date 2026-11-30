/**
 * GET /api/v1/content/store-check[?ids=1,2] — is the store's content API reachable with our key, and what does it
 * return (a small sample). Read-only on both sides; the key itself is never returned.
 */
import { requireApiKey } from '@/lib/api/auth';
import { categoryBriefs, storeApiConfigured, storeApiGet, type NeedingItem } from '@/lib/content/storeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (!storeApiConfigured()) return Response.json({ ok: false, configured: false }, { headers: { 'Cache-Control': 'no-store' } });
  const out: Record<string, unknown> = { configured: true };
  let sampleIds: number[] = [];
  try {
    const t0 = Date.now();
    const a = await storeApiGet<{ total: number; generated_at?: string; items: NeedingItem[] }>('/categories-needing-content?limit=5');
    out.needing = { ms: Date.now() - t0, total: a.total, generated_at: a.generated_at, sample: a.items };
    sampleIds = a.items.slice(0, 2).map(i => i.id);
  } catch (error) {
    out.needing = { error: error instanceof Error ? error.message : String(error) };
  }
  const asked = (new URL(request.url).searchParams.get('ids') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 5);
  const ids = asked.length ? asked : sampleIds;
  if (ids.length) {
    try {
      const t0 = Date.now();
      const b = await categoryBriefs(ids);
      out.brief = {
        ms: Date.now() - t0,
        items: [...b.values()].map(x => ({ ...x, products: x.products.slice(0, 5), productsTotal: x.products.length })),
      };
    } catch (error) {
      out.brief = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return Response.json({ ok: true, ...out }, { headers: { 'Cache-Control': 'no-store' } });
}
