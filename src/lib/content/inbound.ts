/**
 * Links into each category from Negaresh's own category texts: in-text links (planLinks) and the «related categories»
 * block (parent, first children, nearest siblings), counted over the newest publishable result of every category.
 * The theme's menus, breadcrumbs and subcategory grids are not counted. Read-only; computed in the background and
 * kept in memory for an hour.
 */
import { planLinks, structuralLinks } from './links';
import { listResults } from './store';
import { getCategory, searchCategories } from './taxonomy';

export interface InboundReport {
  at: string;
  pages: number;
  categories: number;
  buckets: Record<string, number>;
  zero: Array<{ id: string; name: string; products: number; parent: string | null; hasText: boolean }>;
  low: Array<{ id: string; name: string; products: number; inbound: number }>;
}

const g = globalThis as { __negareshInbound?: { running: boolean; report?: InboundReport; error?: string } };
const state = (g.__negareshInbound ??= { running: false });

/** 0, 1, 2, 3–5, 6–10, 11+ (pure, for tests). */
export function bucketOf(n: number): string {
  return n === 0 ? '0' : n === 1 ? '1' : n === 2 ? '2' : n <= 5 ? '3-5' : n <= 10 ? '6-10' : '11+';
}

/** Inbound counts from every publishable text, and which categories have such a text (shared with foster planning). */
export async function inboundCounts(opts: { fresh?: boolean } = {}): Promise<{ inbound: Map<string, number>; withText: Set<string>; pages: number }> {
  await import('./merged').then(m => m.applyMerged()).catch(() => undefined);
  // fresh: count without any foster links (a new plan is about to be made)
  if (!opts.fresh) await import('./foster').then(m => m.loadFoster()).catch(() => undefined);
  const newest = new Map<string, Awaited<ReturnType<typeof listResults>>[number]>();
  for (const r of await listResults()) if (!newest.has(r.category.id)) newest.set(r.category.id, r);
  const inbound = new Map<string, number>();
  const withText = new Set<string>();
  const add = (id: string, from: string) => {
    if (id !== from) inbound.set(id, (inbound.get(id) ?? 0) + 1);
  };
  let pages = 0;
  let step = 0;
  for (const [id, r] of newest) {
    // give the server back every few pages: this loop must never hold up other requests
    if (++step % 50 === 0) await new Promise(resolve => setImmediate(resolve));
    if (r.qa?.level === 'fail' || !r.content?.below) continue;
    if (!((getCategory(id)?.products ?? 0) > 0)) continue;
    pages++;
    withText.add(id);
    const planned = planLinks(r.content.below, id, 5);
    const targets = new Set(planned.map(p => p.target.id));
    const s = structuralLinks(id, { children: 8, siblings: 4 });
    if (s.parent) targets.add(s.parent.id);
    for (const t of [...s.children, ...s.siblings]) targets.add(t.id);
    for (const t of targets) add(t, id);
  }
  return { inbound, withText, pages };
}

export async function computeInbound(): Promise<InboundReport> {
  const { inbound, withText, pages } = await inboundCounts();
  let step = 0;
  const cats = searchCategories('', { hasProducts: true, limit: 1_000_000 });
  const buckets: Record<string, number> = { '0': 0, '1': 0, '2': 0, '3-5': 0, '6-10': 0, '11+': 0 };
  const zero: InboundReport['zero'] = [];
  const low: InboundReport['low'] = [];
  for (const c of cats) {
    if (++step % 500 === 0) await new Promise(resolve => setImmediate(resolve));
    const n = inbound.get(c.id) ?? 0;
    buckets[bucketOf(n)]++;
    if (n === 0) zero.push({ id: c.id, name: c.name, products: c.products, parent: c.parent ? getCategory(c.parent)?.name ?? null : null, hasText: withText.has(c.id) });
    else if (n <= 2) low.push({ id: c.id, name: c.name, products: c.products, inbound: n });
  }
  return { at: new Date().toISOString(), pages, categories: cats.length, buckets, zero, low };
}

/** The cached report, starting a computation when there is none (or it is older than an hour). */
export function inboundStatus(): { running: boolean; report?: InboundReport; error?: string } {
  const stale = !state.report || Date.now() - Date.parse(state.report.at) > 3600_000;
  if (stale && !state.running) {
    state.running = true;
    state.error = undefined;
    void computeInbound()
      .then(r => (state.report = r))
      .catch(e => (state.error = e instanceof Error ? e.message : String(e)))
      .finally(() => (state.running = false));
  }
  return state;
}

/** Drop the cached report (after links changed). */
export function resetInbound(): void {
  state.report = undefined;
}
