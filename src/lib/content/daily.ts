/**
 * Daily rule (2026-11): once a day, read every product category of the store, bring the taxonomy up to date (new
 * categories, product counts) and queue every category that has products but no current content — generated and
 * published by itself (text, short description, meta title and description, internal links), under a daily budget.
 * CONTENT_DAILY=off stops it; CONTENT_DAILY_MAX_USD sets the budget (default 1).
 */
import { createCampaign, listCampaigns, categoriesWithCurrentResult, plannedElsewhere, retryFailedPublishes, setCampaignStatus } from './campaigns';
import { RELINK_LAST, startRelink } from './relink';
import { GSC_SYNC_LAST, syncCategoryImpressions } from './gscSync';
import { applyApproved, REVIEW_LAST, startReview } from './review';
import { kv } from './store';
import { categoriesNeedingContent, storeApiConfigured, type NeedingItem } from './storeApi';
import { applyOverlay, categoryBySlug, categoryByPath, categoryByWpId, getCategory, searchCategories, writeOverlayFile, type TaxonomyOverlay } from './taxonomy';
import { wpGet } from './wp';

const OVERLAY_KEY = 'taxonomy:overlay';
const LAST_KEY = 'daily:last';
const REPORT_KEY = 'daily:report';
export const DAILY_LABEL = 'روزانه';

export interface WpTerm {
  id: number;
  name: string;
  slug: string;
  parent: number;
  count: number;
}

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&#8211;/g, '–').replace(/&#8220;|&#8221;/g, '"').replace(/&quot;/g, '"').replace(/&#039;|&#8217;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

export async function allTerms(): Promise<WpTerm[]> {
  const out: WpTerm[] = [];
  // the store has ~55k categories (2026-12); the old cap of 400 pages left the newest ~15k out of the taxonomy
  for (let page = 1; page <= 1500; page++) {
    const r = await wpGet<WpTerm[]>(`/wp-json/wp/v2/product_cat?per_page=100&page=${page}&orderby=id&_fields=id,name,slug,parent,count`);
    if (r.status === 400 && page > 1) break; // past the last page
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(`خواندن دسته‌های سایت ناموفق بود (صفحهٔ ${page}، ${r.status}): ${r.error ?? ''}`);
    out.push(...r.data);
    if (r.data.length < 100) break;
  }
  return out;
}

/** Store categories → overlay on the taxonomy (pure: testable without the network). */
export function buildOverlay(terms: WpTerm[], lookup: (slug: string) => { id: string; level: number } | undefined): TaxonomyOverlay {
  const byWp = new Map(terms.map(t => [t.id, t]));
  const resolved = new Map<number, { id: string; level: number }>();
  const counts: Record<string, number> = {};
  const wpIds: Record<string, number> = {};
  const added: TaxonomyOverlay['added'] = [];
  const resolve = (t: WpTerm, depth = 0): { id: string; level: number } | null => {
    if (resolved.has(t.id)) return resolved.get(t.id)!;
    if (depth > 12) return null;
    const known = lookup(decodeURIComponent(t.slug));
    if (known) {
      resolved.set(t.id, known);
      counts[known.id] = t.count;
      wpIds[known.id] = t.id;
      return known;
    }
    const parentTerm = t.parent ? byWp.get(t.parent) : undefined;
    const parent = parentTerm ? resolve(parentTerm, depth + 1) : null;
    if (t.parent && !parent) return null;
    const me = { id: `w${t.id}`, level: parent ? parent.level + 1 : 1 };
    resolved.set(t.id, me);
    added.push({ id: me.id, name: decode(t.name), level: me.level, parent: parent?.id ?? null, slug: decodeURIComponent(t.slug), products: t.count });
    return me;
  };
  for (const t of terms) resolve(t);
  return { at: new Date().toISOString(), counts, added, wpIds };
}

/** Load the last overlay at start, so new categories are known before the next sync. */
export async function loadOverlay(): Promise<void> {
  const client = await kv();
  const raw = client ? await client.get(OVERLAY_KEY).catch(() => null) : null;
  if (raw) {
    const o = JSON.parse(raw) as TaxonomyOverlay;
    writeOverlayFile(o);
    applyOverlay(o);
  }
}

export async function syncTaxonomy() {
  const terms = await allTerms();
  const overlay = buildOverlay(terms, slug => {
    const c = categoryBySlug(slug);
    return c && !c.id.startsWith('w') ? { id: c.id, level: c.level } : undefined;
  });
  // a category of the file whose slug the store no longer has (renamed or removed) has no products to write about
  for (const c of searchCategories('', { hasProducts: true, limit: 100_000 })) {
    if (!c.id.startsWith('w') && !(c.id in overlay.counts)) overlay.counts[c.id] = 0;
  }
  writeOverlayFile(overlay);
  const client = await kv();
  if (client) await client.set(OVERLAY_KEY, JSON.stringify(overlay));
  const applied = applyOverlay(overlay);
  return {
    at: overlay.at,
    storeCategories: terms.length,
    storeWithProducts: terms.filter(t => t.count > 0).length,
    added: overlay.added.length,
    addedWithProducts: overlay.added.filter(a => a.products > 0).length,
    countsChanged: applied.counts,
  };
}

type Known = { id: string; level: number } | undefined;

/**
 * The store's list of categories without content → overlay additions (pure: testable without the network).
 * A known category (by term id, then slug) gets its count; an unknown one becomes «w<term id>» under its parent —
 * the parent by term id, or else the deepest ancestor found by the store's path of names.
 */
export interface StoreTerm {
  id: number;
  name: string;
  slug: string;
  parent: number;
  count: number;
  path?: string[];
}

export function buildStoreOverlay(
  items: NeedingItem[],
  lookup: { byWp: (wp: number) => Known; bySlug: (slug: string) => Known; byPath: (names: string[]) => Known },
  /** Ancestors of the listed categories that the taxonomy does not know yet (read from the store, light). */
  ancestors: StoreTerm[] = [],
): { overlay: TaxonomyOverlay; ids: string[] } {
  const counts: Record<string, number> = {};
  const wpIds: Record<string, number> = {};
  const added: TaxonomyOverlay['added'] = [];
  const ids: string[] = [];
  const terms = new Map<number, StoreTerm>([...ancestors, ...items].map(t => [t.id, t]));
  const listed = new Set(items.map(i => i.id));
  const resolved = new Map<number, { id: string; level: number } | null>();
  const resolve = (t: StoreTerm, depth = 0): { id: string; level: number } | null => {
    if (resolved.has(t.id)) return resolved.get(t.id)!;
    if (depth > 12) return null;
    const known = lookup.byWp(t.id) ?? lookup.bySlug(safeDecodeSlug(t.slug));
    // a category of the taxonomy file is final; one added by an earlier sync («w…») is placed again (better parent)
    if (known && !known.id.startsWith('w')) {
      if (listed.has(t.id)) counts[known.id] = t.count;
      wpIds[known.id] = t.id;
      resolved.set(t.id, known);
      return known;
    }
    const parentTerm = t.parent ? terms.get(t.parent) : undefined;
    const parent = t.parent
      ? ((parentTerm ? resolve(parentTerm, depth + 1) : null) ?? lookup.byWp(t.parent) ?? (t.path?.length ? lookup.byPath(t.path) : undefined) ?? null)
      : null;
    const me = { id: `w${t.id}`, level: parent ? parent.level + 1 : (t.path?.length ?? 0) + 1 };
    resolved.set(t.id, me);
    added.push({ id: me.id, name: decode(t.name), level: me.level, parent: parent?.id ?? null, slug: safeDecodeSlug(t.slug), products: t.count });
    wpIds[me.id] = t.id;
    return me;
  };
  for (const it of items) {
    const r = resolve(it);
    if (r) ids.push(r.id);
  }
  return { overlay: { at: new Date().toISOString(), counts, added, wpIds }, ids };
}

/**
 * Categories listed by the store whose content would otherwise come out alike: the same parent and the same number
 * of products (the crawler puts a product in every category its meaning fits, e.g. «قفل» and «قفل صنعتی»).
 * Store term id → the other term ids of its group. Pure, for tests.
 */
export function twinGroups(items: Array<Pick<NeedingItem, 'id' | 'parent' | 'count'>>, minCount = 5): Map<number, number[]> {
  const groups = new Map<string, number[]>();
  for (const it of items) {
    if (it.count < minCount) continue;
    const key = `${it.parent}|${it.count}`;
    groups.set(key, [...(groups.get(key) ?? []), it.id]);
  }
  const out = new Map<number, number[]>();
  for (const ids of groups.values()) {
    if (ids.length < 2 || ids.length > 6) continue;
    for (const id of ids) out.set(id, ids.filter(x => x !== id));
  }
  return out;
}

const safeDecodeSlug = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Merge a partial overlay into the stored one (the store API reports only categories without content). */
export function mergeOverlay(base: TaxonomyOverlay | null, add: TaxonomyOverlay): TaxonomyOverlay {
  const byId = new Map((base?.added ?? []).map(a => [a.id, a]));
  for (const a of add.added) byId.set(a.id, { ...byId.get(a.id), ...a });
  return {
    at: add.at,
    counts: { ...(base?.counts ?? {}), ...add.counts },
    added: [...byId.values()],
    wpIds: { ...(base?.wpIds ?? {}), ...(add.wpIds ?? {}) },
  };
}

export const STORE_LINKS = 'store:links';

/** Read the store's list of categories that need content and bring the taxonomy up to date with it. */
export const STORE_TWINS = 'store:twins';

/** Ancestors the taxonomy does not know, read in batches of 100 from the store (a few light requests). */
async function unknownAncestors(items: NeedingItem[]): Promise<StoreTerm[]> {
  const have = new Set(items.map(i => i.id));
  const out: StoreTerm[] = [];
  let want = [...new Set(items.map(i => i.parent).filter(p => p && !have.has(p) && !categoryByWpId(p)))];
  for (let level = 0; level < 8 && want.length; level++) {
    const next: number[] = [];
    for (let i = 0; i < want.length; i += 100) {
      const chunk = want.slice(i, i + 100);
      const r = await wpGet<StoreTerm[]>(`/wp-json/wp/v2/product_cat?include=${chunk.join(',')}&per_page=100&_fields=id,name,slug,parent,count`);
      if (r.status !== 200 || !Array.isArray(r.data)) continue;
      for (const t of r.data) {
        have.add(t.id);
        out.push(t);
        if (t.parent && !have.has(t.parent) && !categoryByWpId(t.parent)) next.push(t.parent);
      }
    }
    want = [...new Set(next)];
  }
  return out;
}

/** Read the store's list of categories that need content and bring the taxonomy up to date with it. */
export async function syncFromStore() {
  const { total, items } = await categoriesNeedingContent();
  const known = (c: { id: string; level: number } | undefined) => (c ? { id: c.id, level: c.level } : undefined);
  const ancestors = await unknownAncestors(items).catch(error => {
    console.error('[daily] ancestors', error instanceof Error ? error.message : error);
    return [] as StoreTerm[];
  });
  const { overlay, ids } = buildStoreOverlay(
    items,
    { byWp: wp => known(categoryByWpId(wp)), bySlug: slug => known(categoryBySlug(slug)), byPath: names => known(categoryByPath(names)) },
    ancestors,
  );
  const client = await kv();
  const raw = client ? await client.get(OVERLAY_KEY).catch(() => null) : null;
  const merged = mergeOverlay(raw ? (JSON.parse(raw) as TaxonomyOverlay) : null, overlay);
  writeOverlayFile(merged);
  const twins = twinGroups(items);
  if (client) {
    await client.set(OVERLAY_KEY, JSON.stringify(merged));
    const links = Object.fromEntries(items.filter(i => i.link).map(i => [String(i.id), i.link!]));
    if (Object.keys(links).length) await client.hSet(STORE_LINKS, links);
    await client.del(STORE_TWINS);
    if (twins.size) await client.hSet(STORE_TWINS, Object.fromEntries([...twins].map(([k, v]) => [String(k), JSON.stringify(v)])));
  }
  const applied = applyOverlay(merged);
  return {
    at: overlay.at,
    source: 'store-api',
    needing: total,
    read: items.length,
    added: overlay.added.length,
    ancestorsRead: ancestors.length,
    withoutParent: overlay.added.filter(a => !a.parent).length,
    twins: twins.size,
    countsChanged: applied.counts,
    moved: applied.moved,
    ids,
  };
}

/** Categories with products and no current content, not already waiting in another campaign; most products first. */
export async function missingCategories(): Promise<string[]> {
  const done = await categoriesWithCurrentResult();
  const elsewhere = await plannedElsewhere(DAILY_LABEL);
  return searchCategories('', { hasProducts: true, limit: 100_000 })
    .filter(c => !done.has(c.id) && !elsewhere.has(c.id) && getCategory(c.id))
    .map(c => c.id);
}

/** The store's list, minus categories with a current result (their publish is retried) or planned elsewhere. */
async function notDoneYet(ids: string[]): Promise<string[]> {
  const done = await categoriesWithCurrentResult();
  const elsewhere = await plannedElsewhere(DAILY_LABEL);
  return [...new Set(ids)].filter(id => !done.has(id) && !elsewhere.has(id) && getCategory(id));
}

export async function runDaily(opts: { maxUsd?: number; label?: string; limit?: number } = {}) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  // with the store's content API: one light list instead of reading every category of the store
  const fromStore = storeApiConfigured() ? await syncFromStore() : null;
  const sync = fromStore ? { ...fromStore, ids: undefined } : await syncTaxonomy();
  // ready texts whose publishing failed earlier (store unreachable) go out first
  const republished = await retryFailedPublishes().catch(error => {
    console.error('[daily] publish retry', error);
    return null;
  });
  // yesterday's daily campaign hands over what it did not finish
  for (const c of opts.label ? [] : await listCampaigns()) {
    if (c.label.startsWith(DAILY_LABEL) && (c.status === 'running' || c.status === 'paused')) await setCampaignStatus(c.id, 'cancel');
  }
  let ids = fromStore ? await notDoneYet(fromStore.ids) : await missingCategories();
  if (opts.limit && opts.limit > 0) ids = ids.slice(0, opts.limit);
  const maxUsd = opts.maxUsd ?? Number(process.env.CONTENT_DAILY_MAX_USD ?? 1); // 0 = no budget (stops when credit runs out)
  let campaign: { id: string; total: number } | null = null;
  if (ids.length) {
    const c = await createCampaign({
      // a catch-up run gets its own label, so the next daily run does not cancel it (and skips what it holds)
      label: opts.label ?? `${DAILY_LABEL} ${new Date().toISOString().slice(0, 10)}`,
      categories: ids,
      onlyMissing: true,
      ...(maxUsd > 0 ? { maxUsd } : {}),
      options: { autoPublish: true },
    });
    campaign = { id: c.id, total: c.total };
  }
  const report = { ...sync, missing: ids.length, campaign, maxUsd, republished };
  await client.set(LAST_KEY, new Date().toISOString());
  await client.set(REPORT_KEY, JSON.stringify(report));
  return report;
}

export async function dailyStatus() {
  const client = await kv();
  if (!client) return null;
  const [last, report] = await Promise.all([client.get(LAST_KEY), client.get(REPORT_KEY)]);
  return { last, report: report ? JSON.parse(report) : null, enabled: process.env.CONTENT_DAILY !== 'off' };
}

export function startDailySchedule(): void {
  const g = globalThis as { __negareshDailyTimer?: unknown; __negareshGscTimer?: unknown };
  if (g.__negareshDailyTimer) return;
  void loadOverlay().catch(error => console.error('[daily] overlay', error));
  // monthly category-impressions sync to the store runs on its own timer, even when the daily content job is off
  if (process.env.CONTENT_GSC_SYNC !== 'off' && !g.__negareshGscTimer) {
    const gscTick = async () => {
      try {
        const client = await kv();
        if (!client) return;
        const gscLast = await client.get(GSC_SYNC_LAST);
        if (gscLast && Date.now() - Date.parse(gscLast) < 30 * 24 * 3600_000) return;
        if (!(await client.set('gsc-sync:lock', '1', { NX: true, EX: 6 * 3600 }))) return;
        const r = await syncCategoryImpressions();
        console.log('[gsc-sync]', r.rows, r.parts);
      } catch (error) {
        console.error('[gsc-sync]', error);
      }
    };
    g.__negareshGscTimer = setInterval(gscTick, 6 * 3600_000);
    setTimeout(gscTick, 20 * 60_000);
  }
  if (process.env.CONTENT_DAILY === 'off') return;
  const tick = async () => {
    try {
      const client = await kv();
      if (!client) return;
      const last = await client.get(LAST_KEY);
      if (last && Date.now() - Date.parse(last) < 23 * 3600_000) return;
      // one instance per day
      if (!(await client.set('daily:lock', '1', { NX: true, EX: 3600 }))) return;
      // the very first run catches up with everything missing, without a budget (it pauses when credit runs out);
      // later runs use the daily budget and leave the catch-up queue alone
      // weekly: refresh internal links of published categories (new categories since they were published)
      const relinkLast = await client.get(RELINK_LAST);
      if (last && (!relinkLast || Date.now() - Date.parse(relinkLast) > 7 * 24 * 3600_000)) void startRelink();
      // monthly: apply the phrases the owner approved last month, then research the next categories
      const reviewLast = await client.get(REVIEW_LAST);
      if (last && (!reviewLast || Date.now() - Date.parse(reviewLast) > 30 * 24 * 3600_000)) {
        await applyApproved().catch(error => console.error('[daily] keyword apply', error));
        void startReview(Number(process.env.CONTENT_REVIEW_PER_MONTH ?? 400));
      }
      const r = last ? await runDaily() : await runDaily({ label: 'جبران عقب‌ماندگی', maxUsd: Number(process.env.CONTENT_CATCHUP_MAX_USD ?? 0) });
      console.log('[daily]', JSON.stringify(r));
    } catch (error) {
      console.error('[daily]', error);
    }
  };
  g.__negareshDailyTimer = setInterval(tick, 3600_000);
  setTimeout(tick, 15 * 60_000);
}
