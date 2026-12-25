/**
 * Categories the store has merged into another (they redirect with 301 and keep no products of their own).
 * Negaresh's copy of the tree can still count products for them, so they would get links and refreshes. The store's
 * batch endpoint says which ids are merged («merged_category»): a probe with no fields writes nothing and answers
 * that. Known ids are kept in Redis («store:merged») and, with the shipped merge map, taken out of the tree
 * (product count 0), so no link, related block or refresh reaches them again.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kv } from './store';
import { storeApiPost } from './storeApi';
import { markMerged } from './taxonomy';
import { resetLinkDictionary } from './links';

const KEY = 'store:merged';
const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');

function shipped(): number[] {
  try {
    return Object.keys(JSON.parse(gunzipSync(readFileSync(join(DATA, 'merged-into.json.gz'))).toString('utf8')) as Record<string, number>).map(Number).filter(n => n > 0);
  } catch {
    return [];
  }
}

export async function knownMerged(): Promise<Set<number>> {
  const client = await kv();
  const ids = client ? (await client.sMembers(KEY)).map(Number) : [];
  return new Set([...shipped(), ...ids].filter(n => Number.isInteger(n) && n > 0));
}

export async function rememberMerged(ids: number[]): Promise<void> {
  const client = await kv();
  if (client && ids.length) await client.sAdd(KEY, ids.map(String));
}

/** The ids of a batch-endpoint answer that were refused as merged categories (pure). */
export function mergedFromErrors(errors: unknown): number[] {
  return (Array.isArray(errors) ? errors : [])
    .filter((e): e is { id: number; error: string } => !!e && (e as { error?: string }).error === 'merged_category')
    .map(e => Number(e.id))
    .filter(n => Number.isInteger(n) && n > 0);
}

/** Ask the store, 50 ids per request and one request at a time, which of these term ids are merged. Writes nothing. */
export async function probeMerged(ids: number[]): Promise<number[]> {
  const found: number[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const items = ids.slice(i, i + 50).map(id => ({ id }));
    try {
      const r = await storeApiPost<{ errors?: unknown[] }>('/category-content', { items });
      found.push(...mergedFromErrors(r?.errors));
    } catch {
      // a failed probe only means these stay as they are
    }
  }
  await rememberMerged(found);
  return found;
}

/** Take every known merged category out of the tree (product count 0) and drop the cached link dictionary. */
export async function applyMerged(extra: Iterable<number> = []): Promise<number> {
  const all = await knownMerged();
  for (const id of extra) all.add(id);
  const n = markMerged(all);
  resetLinkDictionary();
  return n;
}
