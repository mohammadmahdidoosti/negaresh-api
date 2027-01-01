/**
 * GET /api/v1/content/coverage[?sample=40] — how much of the store still has no text. Read-only on both sides.
 *   categories: the store's own list of categories with products and an empty description (exact), by size.
 *   products: an estimate — random products from `sample` random categories of the whole tree and from `sample`
 *   categories of the needing list, read with the product-content API; a product counts as written when its full
 *   description has 80+ words (the API's `words.description`), thin below that, empty at 0.
 */
import { requireApiKey } from '@/lib/api/auth';
import { categoriesNeedingContent, categoryProducts, storeApiConfigured } from '@/lib/content/storeApi';
import { getProductBatched } from '@/lib/content/products';
import { searchCategories, wpTermIdOf } from '@/lib/content/taxonomy';
import { latestResultFor } from '@/lib/content/store';
import { publishHold } from '@/lib/content/campaigns';
import { publishCategory } from '@/lib/content/publish';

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
  let thin = 0;
  let empty = 0;
  let byNegaresh = 0;
  let missing = 0;
  const emptySample: Array<{ id: number; name: string; words: number }> = [];
  await Promise.all(
    [...ids].map(async id => {
      try {
        const p = await getProductBatched(id);
        const w = (p.words ?? {}) as { description?: number; short_description?: number };
        const f = (p.fields ?? {}) as { description?: string };
        const words = Number(w.description ?? (textLen(f.description ?? p.description) / 6)) || 0;
        if (Array.isArray(p.history) && p.history.length) byNegaresh++;
        if (words >= 80) written++;
        else {
          if (words > 0) thin++;
          else empty++;
          if (emptySample.length < 15) emptySample.push({ id, name: String(p.name ?? '').slice(0, 70), words: Math.round(words) });
        }
      } catch {
        missing++;
      }
    }),
  );
  const read = written + thin + empty;
  return { categories: termIds.length, products: read, written, thin, empty, byNegaresh, unreadable: missing, notWrittenShare: read ? Math.round(((thin + empty) / read) * 1000) / 10 : null, emptySample };
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (!storeApiConfigured()) return Response.json({ ok: false, configured: false });
  const sample = Math.min(80, Math.max(0, Number(new URL(request.url).searchParams.get('sample')) || 40));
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
    ...(items.length <= 500 ? { all: items.map(i => ({ id: i.id, name: i.name, count: i.count })) } : {}),
    largest: items.slice(0, 10).map(i => ({ id: i.id, name: i.name, count: i.count, path: i.path, link: i.link })),
    examples: Object.fromEntries(
      ([['1', 1, 1], ['2-5', 2, 5], ['6+', 6, 1e9]] as const).map(([k, lo, hi]) => [
        k,
        pick(items.filter(i => i.count >= lo && i.count <= hi), 8).map(i => ({ id: i.id, name: i.name, count: i.count, path: i.path, link: i.link })),
      ]),
    ),
  };
  // ?unpublished=1: needing categories (≤ 500) that already have a written result; &publish=1 sends the ones QA passed
  const url = new URL(request.url);
  if (url.searchParams.get('unpublished') && items.length <= 500) {
    const send = url.searchParams.get('publish') === '1';
    const rows = [];
    for (const i of items) {
      const r = await latestResultFor(`w${i.id}`).catch(() => undefined);
      if (!r) {
        rows.push({ id: i.id, name: i.name, result: null });
        continue;
      }
      const hold = publishHold(r);
      let published: boolean | string = false;
      if (send && !hold) {
        try {
          await publishCategory(r);
          published = true;
        } catch (error) {
          published = error instanceof Error ? error.message.slice(0, 160) : String(error);
        }
      }
      rows.push({ id: i.id, name: i.name, result: r.resultId, at: r.createdAt, label: r.label, qa: r.qa?.level, hold, published });
    }
    return Response.json({ ok: true, needing: items.length, rows }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (sample === 0 || new URL(request.url).searchParams.get('sample') === '0') return Response.json({ ok: true, categories }, { headers: { 'Cache-Control': 'no-store' } });
  const all = searchCategories('', { hasProducts: true, limit: 100_000 })
    .map(c => wpTermIdOf(c.id))
    .filter((n): n is number => !!n);
  const [store, needingSet] = await Promise.all([
    sampleProducts(pick(all, sample), 3),
    sampleProducts(pick(items.map(i => i.id), sample), 3),
  ]);
  return Response.json({ ok: true, categories, products: { storeWide: store, inNeedingCategories: needingSet } }, { headers: { 'Cache-Control': 'no-store' } });
}
