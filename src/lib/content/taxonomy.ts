/**
 * Read-only access to the category taxonomy and the content profiles (data/).
 * Category names are search keywords: they are never renamed here, only explained in content.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Category {
  id: string;
  name: string;
  level: number;
  parent: string | null;
  slug: string;
  products: number;
  synonyms: string;
  flags: string;
  oldNames: string;
}

export interface L1Profile {
  id: string;
  name: string;
  audience: string;
  audience_desc: string;
  tone: string;
  humanizer: { voice: string; contentType: string };
  core_lsi: string[];
  standards: string[];
  brands_in_store: string[];
  spec_attributes: string[];
  section_rules: { include: string[]; exclude: string[] };
  cautions: string[];
  faq_themes: string[];
  notes: string;
}

export interface L2Profile {
  id: string;
  name: string;
  parent: string;
  audience: string;
  content_tier: string;
  search_intent: string;
  lsi: string[];
  headings: Array<{ h2: string; covers: string }>;
  spec_table_columns: string[];
  faq: string[];
  child_links: string[];
  boundaries: string;
  cautions: string[];
}

export type Tier = 'hub' | 'standard' | 'small' | 'skip';

interface Store {
  byId: Map<string, Category>;
  bySlug: Map<string, Category>;
  byName: Map<string, Category[]>;
  children: Map<string, Category[]>;
  l1: Map<string, L1Profile>;
  l2: Map<string, L2Profile>;
}

const DATA_DIR = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
let store: Store | undefined;
/**
 * The live overlay is shared through a file: Next.js gives each route bundle its own copy of this module, so an
 * overlay applied in one (the daily sync) must reach the others (publish, panel) when they next look.
 */
const OVERLAY_FILE = process.env.CONTENT_OVERLAY_FILE || join(tmpdir(), 'negaresh-taxonomy-overlay.json');
let overlaySeen = 0;
let overlayCheckedAt = 0;

export function writeOverlayFile(o: TaxonomyOverlay): void {
  try {
    writeFileSync(OVERLAY_FILE, JSON.stringify(o));
  } catch (error) {
    console.error('[taxonomy] overlay file', error);
  }
}

function refreshOverlay(s: Store): void {
  const now = Date.now();
  if (now - overlayCheckedAt < 30_000) return;
  overlayCheckedAt = now;
  try {
    if (!existsSync(OVERLAY_FILE)) return;
    const m = statSync(OVERLAY_FILE).mtimeMs;
    if (m <= overlaySeen) return;
    overlaySeen = m;
    applyOverlayTo(s, JSON.parse(readFileSync(OVERLAY_FILE, 'utf8')) as TaxonomyOverlay);
  } catch (error) {
    console.error('[taxonomy] overlay read', error);
  }
}

/** Persian-aware normalization for matching names (not for display). */
export function norm(value: string): string {
  return value
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[‌‏‎]/g, ' ')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function load(): Store {
  if (store) {
    refreshOverlay(store);
    return store;
  }
  const raw = JSON.parse(readFileSync(join(DATA_DIR, 'taxonomy.json'), 'utf8')) as {
    columns: string[];
    rows: Array<Array<string | number | null>>;
  };
  const byId = new Map<string, Category>();
  const bySlug = new Map<string, Category>();
  const byName = new Map<string, Category[]>();
  const children = new Map<string, Category[]>();
  for (const row of raw.rows) {
    const [id, name, level, parent, slug, products, synonyms, flags, oldNames] = row;
    const cat: Category = {
      id: String(id),
      name: String(name),
      level: Number(level),
      parent: parent ? String(parent) : null,
      slug: String(slug),
      products: Number(products) || 0,
      synonyms: String(synonyms ?? ''),
      flags: String(flags ?? ''),
      oldNames: String(oldNames ?? ''),
    };
    byId.set(cat.id, cat);
    if (cat.slug) bySlug.set(norm(cat.slug), cat);
    const key = norm(cat.name);
    byName.set(key, [...(byName.get(key) ?? []), cat]);
  }
  for (const cat of byId.values()) {
    if (!cat.parent) continue;
    children.set(cat.parent, [...(children.get(cat.parent) ?? []), cat]);
  }
  const l1 = new Map<string, L1Profile>();
  const l2 = new Map<string, L2Profile>();
  const dir = join(DATA_DIR, 'profiles');
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const profile = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (file.startsWith('P1_')) l1.set(String(profile.id), profile as L1Profile);
    else if (file.startsWith('P2_')) l2.set(String(profile.id), profile as L2Profile);
  }
  store = { byId, bySlug, byName, children, l1, l2 };
  refreshOverlay(store);
  return store;
}

/** Accepts a taxonomy id, a slug, a category URL or an exact category name. */
export function findCategory(ref: string): Category | undefined {
  const s = load();
  const value = ref.trim();
  if (s.byId.has(value)) return s.byId.get(value);
  let slug = value;
  try {
    const decoded = decodeURIComponent(value);
    const m = decoded.match(/product-category\/(?:.*\/)?([^/]+)\/?$/);
    slug = m ? m[1] : decoded;
  } catch {
    /* keep raw value */
  }
  const bySlug = s.bySlug.get(norm(slug));
  if (bySlug) return bySlug;
  const byName = s.byName.get(norm(value));
  return byName?.sort((a, b) => b.products - a.products)[0];
}

/** Exact category name only (no id or slug lookup). */
export function findCategoryByName(name: string): Category | undefined {
  return load().byName.get(norm(name.trim()))?.sort((a, b) => b.products - a.products)[0];
}

export function getCategory(id: string): Category | undefined {
  return load().byId.get(id);
}

export function ancestors(cat: Category): Category[] {
  const chain: Category[] = [];
  let current = cat.parent ? getCategory(cat.parent) : undefined;
  while (current) {
    chain.unshift(current);
    current = current.parent ? getCategory(current.parent) : undefined;
  }
  return chain;
}

export function childrenOf(cat: Category, withProductsOnly = true): Category[] {
  return (load().children.get(cat.id) ?? [])
    .filter(c => !withProductsOnly || c.products > 0)
    .sort((a, b) => b.products - a.products);
}

export function siblingsOf(cat: Category, withProductsOnly = true): Category[] {
  if (!cat.parent) return [];
  return childrenOf(getCategory(cat.parent)!, withProductsOnly).filter(c => c.id !== cat.id);
}

export function breadcrumb(cat: Category): string {
  return [...ancestors(cat), cat].map(c => c.name).join(' > ');
}

export function profilesFor(cat: Category): { l1: L1Profile | null; l2: L2Profile | null; l1Cat: Category; l2Cat: Category | null } {
  const chain = [...ancestors(cat), cat];
  const l1Cat = chain[0];
  const l2Cat = chain[1] ?? null;
  const s = load();
  return { l1: s.l1.get(l1Cat.id) ?? null, l2: l2Cat ? (s.l2.get(l2Cat.id) ?? null) : null, l1Cat, l2Cat };
}

/** Every brand any L1 profile knows about — used by QA to catch brands that do not belong on a page. */
export function allKnownBrands(): string[] {
  const set = new Set<string>();
  for (const p of load().l1.values()) for (const b of p.brands_in_store) set.add(b.replace(/\(.*?\)/g, '').trim());
  return [...set].filter(b => b.length >= 2);
}

/**
 * Content depth by importance. Broad pages (L1/L2) become hubs; deep pages scale with product count.
 * Kept here so the rule is easy to discuss and change in one place.
 */
export function tierFor(cat: Category, productCount: number): Tier {
  if (productCount <= 0) return 'skip';
  const hasChildren = childrenOf(cat).length > 0;
  if (cat.level <= 2) return productCount >= 20 ? 'hub' : productCount >= 5 ? 'standard' : 'small';
  if (productCount >= 100 && hasChildren) return 'hub';
  return productCount >= 5 ? 'standard' : 'small';
}

export const TIER_WORDS: Record<Tier, { min: number; max: number }> = {
  hub: { min: 900, max: 1300 },
  standard: { min: 500, max: 800 },
  small: { min: 250, max: 400 },
  skip: { min: 0, max: 0 },
};

/** Normalised names and slugs, made once per taxonomy load (searching normalised every name on every call took minutes for thousands of lookups). */
let searchIndex: { of: unknown; size: number; rows: Array<{ cat: Category; name: string; slug: string }> } | null = null;
function searchRows() {
  const s = load();
  if (!searchIndex || searchIndex.of !== s || searchIndex.size !== s.byId.size) searchIndex = { of: s, size: s.byId.size, rows: [...s.byId.values()].map(cat => ({ cat, name: norm(cat.name), slug: norm(cat.slug) })) };
  return searchIndex.rows;
}

export function searchCategories(q: string, opts: { hasProducts?: boolean; limit?: number } = {}): Category[] {
  const needle = norm(q);
  const out: Category[] = [];
  for (const { cat, name, slug } of searchRows()) {
    if (opts.hasProducts && cat.products <= 0) continue;
    if (needle && !name.includes(needle) && !slug.includes(needle)) continue;
    out.push(cat);
  }
  return out.sort((a, b) => b.products - a.products).slice(0, opts.limit ?? 30);
}

/**
 * Live changes from the store (daily sync): product counts of known categories and categories added on the site
 * since taxonomy.json was made. Applied on top of the file; added categories get ids «w<WordPress term id>».
 */
export interface TaxonomyOverlay {
  at: string;
  counts: Record<string, number>;
  added: Array<Pick<Category, 'id' | 'name' | 'level' | 'parent' | 'slug' | 'products'>>;
  /** taxonomy id → WordPress term id (a slug lookup fails for long or truncated Persian slugs) */
  wpIds?: Record<string, number>;
}

const wpIdMap = new Map<string, number>();

/** The store's term id for a category, when the daily sync has seen it. */
export function wpTermIdOf(id: string): number | undefined {
  load();
  return wpIdMap.get(id) ?? (/^w\d+$/.test(id) ? Number(id.slice(1)) : undefined);
}

/** Categories the store has merged away: product count 0 (out of links, related blocks and refreshes). Returns how many changed. */
const mergedCounts = new Map<string, number>();
export function markMerged(wpIds: Set<number>): number {
  let n = 0;
  for (const cat of load().byId.values()) {
    const wp = wpTermIdOf(cat.id);
    if (wp !== undefined && wpIds.has(wp) && cat.products > 0) {
      mergedCounts.set(cat.id, cat.products);
      cat.products = 0;
      n++;
    }
  }
  return n;
}

/**
 * The same category entered twice (an old-style id next to its own «w<term>» entry, or two entries whose paths differ
 * only in «1/2» against «1 2»): one stays — the «w» one, else the one with more products — and the others go out.
 */
export function hideTwinIds(): number {
  const s = load();
  const key = (c: Category) => breadcrumb(c).replace(/[\/.\-–_]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const groups = new Map<string, Category[]>();
  for (const cat of s.byId.values()) {
    if (cat.products <= 0) continue;
    const k = key(cat);
    const g = groups.get(k);
    if (g) g.push(cat);
    else groups.set(k, [cat]);
  }
  let n = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => Number(b.id.startsWith('w')) - Number(a.id.startsWith('w')) || b.products - a.products);
    for (const cat of g.slice(1)) {
      mergedCounts.set(cat.id, cat.products);
      cat.products = 0;
      n++;
    }
  }
  return n;
}

/** Give marked categories their counts back (to see which pages still link to them before marking again). */
export function restoreMerged(): number {
  const s = load();
  for (const [id, n] of mergedCounts) {
    const cat = s.byId.get(id);
    if (cat && cat.products === 0) cat.products = n;
  }
  const n = mergedCounts.size;
  mergedCounts.clear();
  return n;
}

export function applyOverlay(o: TaxonomyOverlay): { counts: number; added: number; moved: number } {
  return applyOverlayTo(load(), o);
}

function applyOverlayTo(s: Store, o: TaxonomyOverlay): { counts: number; added: number; moved: number } {
  for (const [id, wp] of Object.entries(o.wpIds ?? {})) wpIdMap.set(id, wp);
  let counts = 0;
  let added = 0;
  let moved = 0;
  for (const [id, n] of Object.entries(o.counts)) {
    const c = s.byId.get(id);
    if (c && c.products !== n) {
      c.products = n;
      counts += 1;
    }
  }
  for (const a of o.added) {
    const known = s.byId.get(a.id);
    if (known) {
      // a category added by an earlier sync: keep its product count current (it is often created empty)
      if (known.products !== a.products) {
        known.products = a.products;
        counts += 1;
      }
      // a live category placed under a better parent by a later sync (its real ancestors were read)
      if (known.flags === 'LIVE_SYNC' && (known.parent !== a.parent || known.level !== a.level)) {
        if (known.parent) s.children.set(known.parent, (s.children.get(known.parent) ?? []).filter(c => c.id !== known.id));
        known.parent = a.parent;
        known.level = a.level;
        if (a.parent) s.children.set(a.parent, [...(s.children.get(a.parent) ?? []), known]);
        moved += 1;
      }
      continue;
    }
    if (s.bySlug.has(norm(a.slug))) continue;
    const cat: Category = { ...a, synonyms: '', flags: 'LIVE_SYNC', oldNames: '' };
    s.byId.set(cat.id, cat);
    s.bySlug.set(norm(cat.slug), cat);
    const key = norm(cat.name);
    s.byName.set(key, [...(s.byName.get(key) ?? []), cat]);
    if (cat.parent) s.children.set(cat.parent, [...(s.children.get(cat.parent) ?? []), cat]);
    added += 1;
  }
  return { counts, added, moved };
}

/** Category whose store term id is `wp` (recorded by a sync, or an added «w<id>» category). */
export function categoryByWpId(wp: number): Category | undefined {
  const s = load();
  const direct = s.byId.get(`w${wp}`);
  if (direct) return direct;
  if (reverseWp.size !== wpIdMap.size) {
    reverseWp.clear();
    for (const [id, n] of wpIdMap) reverseWp.set(n, id);
  }
  const id = reverseWp.get(wp);
  return id ? s.byId.get(id) : undefined;
}
const reverseWp = new Map<number, string>();

/** Walk the tree by names from the top (the store's «path» of ancestors); the deepest category found. */
export function categoryByPath(names: string[]): Category | undefined {
  const s = load();
  let level: Category[] = [...s.byId.values()].filter(c => !c.parent);
  let found: Category | undefined;
  for (const name of names) {
    const key = norm(name);
    const next = level.find(c => norm(c.name) === key);
    if (!next) break;
    found = next;
    level = s.children.get(next.id) ?? [];
  }
  return found;
}

/** Category by slug (as WordPress returns it, decoded). */
export function categoryBySlug(slug: string): Category | undefined {
  return load().bySlug.get(norm(slug));
}

export function taxonomyStats() {
  const s = load();
  let withProducts = 0;
  for (const c of s.byId.values()) if (c.products > 0) withProducts += 1;
  return { categories: s.byId.size, withProducts, l1Profiles: s.l1.size, l2Profiles: s.l2.size };
}
