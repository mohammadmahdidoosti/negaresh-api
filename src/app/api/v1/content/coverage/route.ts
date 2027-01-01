/**
 * GET /api/v1/content/coverage[?sample=40] — how much of the store still has no text. Read-only on both sides.
 *   categories: the store's own list of categories with products and an empty description (exact), by size.
 *   products: an estimate — random products from `sample` random categories of the whole tree and from `sample`
 *   categories of the needing list, read with the product-content API; a product counts as written when its full
 *   description has 200+ characters of text.
 */
import { requireApiKey } from '@/lib/api/auth';
import { categoriesNeedingContent, categoryProducts, storeApiConfigured } from '@/lib/content/storeApi';
import { getProductBatched } from '@/lib/content/products';
import { searchCategories, wpTermIdOf } from '@/lib/content/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const textLen = (s: unknown) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;

function pick<T>(arr: T[], n: number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

async function sampleProducts(termIds: number[], perCat: number) {
  const ids = new Set<number>();
  await Promise.all(
    termIds.map(async t => {
      const list = await categoryProducts(t).catch(() => []);
      for (const p of pick(list.filter(x => x.id > 0), perCat)) ids.add(p.id);
    }),
  );
  let written = 0;
  let empty = 0;
  let shortOnly = 0;
  let missing = 0;
  const emptySample: Array<{ id: number; name: string }> = [];
  let shape: Record<string, unknown> | null = null;
  await Promise.all(
    [...ids].map(async id => {
      try {
        const p = await getProductBatched(id);
        if (!shape) shape = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 80) : Array.isArray(v) ? `[${v.length}] ${JSON.stringify(v[0] ?? null).slice(0, 120)}` : JSON.stringify(v)?.slice(0, 120)]));
        const d = textLen(p.description ?? p.content ?? (p as { full_description?: string }).full_description);
        const byHistory = Array.isArray(p.history) && p.history.some(h => Array.isArray((h as { fields?: unknown }).fields) && ((h as { fields: string[] }).fields).includes('description'));
        if (d >= 200 || byHistory) written++;
        else {
          empty++;
          if (textLen(p.short_description) >= 40) shortOnly++;
          if (emptySample.length < 15) emptySample.push({ id, name: String(p.name ?? '').slice(0, 70) });
        }
      } catch {
        missing++;
      }
    }),
  );
  const read = written + empty;
  return { categories: termIds.length, products: read, written, empty, shortOnly, unreadable: missing, emptyShare: read ? Math.round((empty / read) * 1000) / 10 : null, emptySample, shape };
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (!storeApiConfigured()) return Response.json({ ok: false, configured: false });
  const sample = Math.min(80, Math.max(5, Number(new URL(request.url).searchParams.get('sample')) || 40));
  const { total, items } = await categoriesNeedingContent();
  const buckets = { '1': 0, '2-5': 0, '6-20': 0, '21-100': 0, '100+': 0 };
  for (const i of items) {
    const c = i.count;
    if (c <= 1) buckets['1']++;
    else if (c <= 5) buckets['2-5']++;
    else if (c <= 20) buckets['6-20']++;
    else if (c <= 100) buckets['21-100']++;
    else buckets['100+']++;
  }
  const tops = new Map<string, number>();
  for (const i of items) {
    const top = i.path?.[0] ?? i.parent_name ?? '—';
    tops.set(top, (tops.get(top) ?? 0) + 1);
  }
  const categories = {
    needing: total,
    productsInThem: items.reduce((s, i) => s + (i.count || 0), 0),
    leaves: items.filter(i => i.is_leaf).length,
    bySize: buckets,
    byTop: [...tops].sort((a, b) => b[1] - a[1]).slice(0, 15),
    largest: items.slice(0, 10).map(i => ({ id: i.id, name: i.name, count: i.count, path: i.path })),
  };
  const all = searchCategories('', { hasProducts: true, limit: 100_000 })
    .map(c => wpTermIdOf(c.id))
    .filter((n): n is number => !!n);
  const [store, needingSet] = await Promise.all([
    sampleProducts(pick(all, sample), 3),
    sampleProducts(pick(items.map(i => i.id), sample), 3),
  ]);
  return Response.json({ ok: true, categories, products: { storeWide: store, inNeedingCategories: needingSet } }, { headers: { 'Cache-Control': 'no-store' } });
}
