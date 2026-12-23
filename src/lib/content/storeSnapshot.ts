/**
 * A snapshot of every product category of the store (term id, name, slug, parent, product count), for the category
 * audit. Read from WordPress with Negaresh's credentials on an authenticated request and kept in Redis; the public
 * snapshot route serves only this stored copy (the same facts every category page shows), never reaches the store.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { allTerms, type WpTerm } from './daily';
import { kv } from './store';
import { searchCategories, wpTermIdOf } from './taxonomy';

const KEY = 'store:categories:snapshot';

export interface StoreSnapshot {
  at: string;
  /** 'wordpress' = read from the store now; 'taxonomy' = Negaresh's copy of the store's tree (its last sync). */
  source?: 'wordpress' | 'taxonomy';
  total: number;
  withProducts: number;
  /** [id, name, slug, parent, count] */
  rows: Array<[number, string, string, number, number]>;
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
  const snap = source === 'taxonomy' ? snapshotFromTaxonomy() : { ...snapshotOf(await allTerms()), source: 'wordpress' as const };
  const c = await kv();
  if (!c) throw new Error('Redis در دسترس نیست.');
  await c.set(KEY, gzipSync(JSON.stringify(snap)).toString('base64'));
  return { at: snap.at, source: snap.source, total: snap.total, withProducts: snap.withProducts };
}

export async function storedSnapshot(): Promise<StoreSnapshot | null> {
  const c = await kv();
  if (!c) return null;
  const raw = await c.get(KEY);
  if (!raw) return null;
  return JSON.parse(gunzipSync(Buffer.from(raw, 'base64')).toString('utf8')) as StoreSnapshot;
}
