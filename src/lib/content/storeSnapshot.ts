/**
 * A snapshot of every product category of the store (term id, name, slug, parent, product count), for the category
 * audit. Read from WordPress with Negaresh's credentials on an authenticated request and kept in Redis; the public
 * snapshot route serves only this stored copy (the same facts every category page shows), never reaches the store.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { allTerms, type WpTerm } from './daily';
import { kv } from './store';
import { searchCategories, wpTermIdOf } from './taxonomy';
import { storeBaseUrl } from './site';

const KEY = 'store:categories:snapshot';

export interface StoreSnapshot {
  at: string;
  /** 'wordpress' = read from the store now; 'taxonomy' = Negaresh's copy of the store's tree (its last sync). */
  source?: 'wordpress' | 'taxonomy';
  total: number;
  withProducts: number;
  /** [id, name, slug, parent, count] — with the sitemap read, a 6th value: 1 = in the category sitemap (indexable). */
  rows: Array<[number, string, string, number, number] | [number, string, string, number, number, 0 | 1]>;
  /** Category URLs in the store's sitemap (indexable), and how many of them no row matched. */
  sitemap?: { urls: number; unmatched: number; sample: string[] };
}

/** Slugs of the store's category sitemaps (cs-sm-product-cat-<n>.xml, read until one is missing). */
export async function sitemapCategorySlugs(base = storeBaseUrl()): Promise<Set<string>> {
  const out = new Set<string>();
  for (let n = 1; n <= 200; n++) {
    const res = await fetch(`${base}/cs-sm-product-cat-${n}.xml`, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'negaresh-audit' } });
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`sitemap ${n}: ${res.status}`);
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    if (!locs.length) break;
    for (const loc of locs) out.add(slugOfUrl(loc));
  }
  return out;
}

export function slugOfUrl(url: string): string {
  let path = url;
  try { path = new URL(url).pathname; } catch { /* already a path */ }
  const parts = decodeURIComponent(path).split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function markIndexable(snap: StoreSnapshot, slugs: Set<string>): StoreSnapshot {
  const seen = new Set<string>();
  const rows = snap.rows.map(r => {
    const inMap = slugs.has(r[2]) ? 1 : 0;
    if (inMap) seen.add(r[2]);
    return [r[0], r[1], r[2], r[3], r[4], inMap] as [number, string, string, number, number, 0 | 1];
  });
  const unmatched = [...slugs].filter(s => !seen.has(s));
  return { ...snap, rows, sitemap: { urls: slugs.size, unmatched: unmatched.length, sample: unmatched.slice(0, 30) } };
}

export function snapshotOf(terms: WpTerm[], at = new Date().toISOString()): StoreSnapshot {
  const rows = terms.map(t => [t.id, t.name, decodeURIComponent(t.slug), t.parent, t.count] as [number, string, string, number, number]);
  return { at, total: rows.length, withProducts: rows.filter(r => r[4] > 0).length, rows };
}

/** Negaresh's own copy of the tree, by store term id (rows without a term id keep Negaresh's id, negative). */
export function snapshotFromTaxonomy(at = new Date().toISOString()): StoreSnapshot {
  const all = searchCategories('', { limit: 1_000_000 });
  const wpOf = new Map(all.map(c => [c.id, wpTermIdOf(c.id) ?? -Number(String(c.id).replace(/\D/g, '') || 0)]));
  const rows = all.map(c => [wpOf.get(c.id)!, c.name, c.slug, c.parent ? (wpOf.get(c.parent) ?? 0) : 0, c.products] as [number, string, string, number, number]);
  return { at, source: 'taxonomy', total: rows.length, withProducts: rows.filter(r => r[4] > 0).length, rows };
}

export async function takeStoreSnapshot(source: 'wordpress' | 'taxonomy' = 'wordpress'): Promise<Omit<StoreSnapshot, 'rows'>> {
  let snap: StoreSnapshot = source === 'taxonomy' ? snapshotFromTaxonomy() : { ...snapshotOf(await allTerms()), source: 'wordpress' as const };
  snap = markIndexable(snap, await sitemapCategorySlugs());
  const c = await kv();
  if (!c) throw new Error('Redis در دسترس نیست.');
  await c.set(KEY, gzipSync(JSON.stringify(snap)).toString('base64'));
  return { at: snap.at, source: snap.source, total: snap.total, withProducts: snap.withProducts, ...(snap.sitemap ? { sitemap: snap.sitemap } : {}) };
}

export async function storedSnapshot(): Promise<StoreSnapshot | null> {
  const c = await kv();
  if (!c) return null;
  const raw = await c.get(KEY);
  if (!raw) return null;
  return JSON.parse(gunzipSync(Buffer.from(raw, 'base64')).toString('utf8')) as StoreSnapshot;
}
