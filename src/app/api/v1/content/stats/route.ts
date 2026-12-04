/**
 * GET /api/v1/content/stats — the category tree in numbers (read-only): how many categories by product count,
 * by level, and per top-level group; the smallest/largest groups; categories sharing a name.
 * GET /api/v1/content/stats?list=1 — every category as rows [id, wpTermId, name, slug, products, parent, level]
 * (for building noindex / merge lists for the store's bulk tool).
 */
import { requireApiKey } from '@/lib/api/auth';
import { ancestors, norm, searchCategories, wpTermIdOf } from '@/lib/content/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const all = searchCategories('', { limit: 1_000_000 });
  if (new URL(request.url).searchParams.get('list') === '1') {
    return Response.json(
      {
        ok: true,
        columns: ['id', 'wpTermId', 'name', 'slug', 'products', 'parent', 'level'],
        rows: all.map(c => [c.id, wpTermIdOf(c.id) ?? null, c.name, c.slug, c.products, c.parent, c.level]),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const buckets = [0, 1, 2, 5, 10, 20, 50, 100, 500, Infinity];
  const byCount = buckets.slice(0, -1).map((lo, i) => ({ from: lo, to: buckets[i + 1] === Infinity ? null : buckets[i + 1] - 1, n: 0 }));
  const byLevel: Record<string, number> = {};
  const groups = new Map<string, { name: string; categories: number; tiny: number; products: number }>();
  const names = new Map<string, number>();
  for (const c of all) {
    const b = byCount.findIndex((x, i) => c.products >= x.from && c.products < buckets[i + 1]);
    if (b >= 0) byCount[b].n++;
    byLevel[c.level] = (byLevel[c.level] ?? 0) + 1;
    const l1 = ancestors(c)[0] ?? c;
    const g = groups.get(l1.id) ?? { name: l1.name, categories: 0, tiny: 0, products: 0 };
    g.categories++;
    if (c.products > 0 && c.products < 5) g.tiny++;
    if (c.level === l1.level) g.products = c.products;
    groups.set(l1.id, g);
    if (c.products > 0) names.set(norm(c.name), (names.get(norm(c.name)) ?? 0) + 1);
  }
  const sameName = [...names.values()].filter(n => n > 1);
  return Response.json(
    {
      ok: true,
      categories: all.length,
      withProducts: all.filter(c => c.products > 0).length,
      byProducts: byCount,
      byLevel,
      groups: [...groups.values()].sort((a, b) => b.categories - a.categories),
      sharedNames: { names: sameName.length, categories: sameName.reduce((s, n) => s + n, 0) },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
