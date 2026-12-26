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
import { storeApiGet, storeApiPost } from './storeApi';
import { hideTwinIds, markMerged, restoreMerged } from './taxonomy';
export { restoreMerged };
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
  const n = markMerged(all) + hideTwinIds();
  resetLinkDictionary();
  return n;
}

/** Ids from the store's merge list answer ({ items: [{ id, target }] }), pure. */
export function mergedIdsFrom(answer: unknown): number[] {
  const items = (answer as { items?: unknown })?.items;
  return (Array.isArray(items) ? items : []).map(i => Number((i as { id?: unknown })?.id)).filter(n => Number.isInteger(n) && n > 0);
}

/**
 * The store's full list of merged categories (caravan/v1/merged-categories, all merges with their final target), in
 * pages of 5000. It replaces the remembered set, so a category the store brings back is linked again. Returns the
 * count, or null when the store can't be read (the remembered set stays as it was).
 */
export async function syncMergedFromStore(opts: { apply?: boolean } = {}): Promise<number | null> {
  const ids: number[] = [];
  try {
    for (let page = 1; page <= 20; page++) {
      const r = await storeApiGet<{ items?: unknown[]; pages?: number }>(`/merged-categories?page=${page}&per_page=5000`, { timeoutMs: 30_000 });
      ids.push(...mergedIdsFrom(r));
      if (!r?.items?.length || page >= Number(r.pages ?? 1)) break;
    }
  } catch {
    return null;
  }
  const client = await kv();
  if (client) {
    await client.del(KEY);
    if (ids.length) for (let i = 0; i < ids.length; i += 2000) await client.sAdd(KEY, ids.slice(i, i + 2000).map(String));
  }
  if (opts.apply !== false) await applyMerged(ids);
  return ids.length;
}

/**
 * The server-start code (instrumentation) has its own copy of the tree, so routes take the merge list themselves:
 * once per copy and again after 6 hours (the store's list, or the remembered set when the store can't be read).
 */
const copy = { at: 0, running: undefined as Promise<void> | undefined };
export async function ensureMerged(): Promise<void> {
  if (Date.now() - copy.at < 6 * 3600_000) return;
  copy.running ??= (async () => {
    try {
      if ((await syncMergedFromStore()) === null) await applyMerged();
      copy.at = Date.now();
    } finally {
      copy.running = undefined;
    }
  })();
  await copy.running;
}
