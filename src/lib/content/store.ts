/**
 * Store of generated category content.
 * - Always keeps an in-memory cache (latest 3 results per category).
 * - When REDIS_URL / KV_URL is set (Redis 7 with persistence on the VPS), every result is also written there, so results
 *   survive restarts and sleep of the free web service.
 */
import { createClient } from 'redis';
import type { ContentResult } from './pipeline';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib';

/**
 * Results are stored brotli-compressed (owner, 1 Jan 2027): «b1:» + base64. The HTML-heavy JSON shrinks to about a
 * fifth, so Redis stays small enough not to be the process the kernel kills when the server runs out of memory.
 * Plain JSON (older values) is still read. Pure.
 */
export function packResult(result: unknown): string {
  return `b1:${brotliCompressSync(Buffer.from(JSON.stringify(result)), { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }).toString('base64')}`;
}
export function unpackResult<T = ContentResult>(raw: string): T {
  return JSON.parse(raw.startsWith('b1:') ? brotliDecompressSync(Buffer.from(raw.slice(3), 'base64')).toString('utf8') : raw) as T;
}

/** Rewrite plain-JSON results in compressed form, a batch at a time (keys, values and order unchanged). */
export async function compressStoredResults(opts: { limit?: number } = {}) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  let scanned = 0;
  let packed = 0;
  let before = 0;
  let after = 0;
  const limit = Math.max(1, opts.limit ?? 1_000_000);
  for await (const key of client.scanIterator({ MATCH: 'content:result:*', COUNT: 500 })) {
    const keys = Array.isArray(key) ? key : [key];
    const values = await client.mGet(keys);
    const m = client.multi();
    let n = 0;
    keys.forEach((k, i) => {
      const v = values[i];
      scanned += 1;
      if (!v || v.startsWith('b1:')) return;
      const z = packResult(JSON.parse(v));
      before += v.length;
      after += z.length;
      // only if nobody rewrote it meanwhile: SET … XX keeps the key's existence, the value check is the compare
      m.set(k, z, { XX: true });
      n += 1;
    });
    if (n) {
      await m.exec();
      packed += n;
    }
    if (packed >= limit) break;
    await new Promise(r => setImmediate(r));
  }
  return { scanned, packed, beforeMb: Math.round(before / 1e6), afterMb: Math.round(after / 1e6) };
}

// 10 until 28 Dec 2026: ~23k old versions (≈40 KB each) filled Redis; the published one is kept by pruneResults too
const KEEP_PER_CATEGORY = 3;
const catKey = (categoryId: string) => `content:cat:${categoryId}`;
type Client = ReturnType<typeof createClient>;

const g = globalThis as typeof globalThis & {
  __negareshContent?: Map<string, ContentResult[]>;
  __negareshKv?: Promise<Client | null>;
  __negareshKvLoaded?: boolean;
  __negareshKvLoading?: Promise<void>;
};
const results: Map<string, ContentResult[]> = (g.__negareshContent ??= new Map());

/** Shared Redis client (null when REDIS_URL / KV_URL is not set or unreachable). */
export function kv(): Promise<Client | null> {
  const url = process.env.REDIS_URL?.trim() || process.env.KV_URL?.trim();
  if (!url) return Promise.resolve(null);
  g.__negareshKv ??= (async () => {
    try {
      const client = createClient({ url, socket: { connectTimeout: 5000, reconnectStrategy: n => Math.min(n * 500, 5000) } });
      client.on('error', err => console.error('[content-store] kv error:', err.message));
      await client.connect();
      return client;
    } catch (error) {
      console.error('[content-store] kv unavailable:', error);
      g.__negareshKv = undefined;
      return null;
    }
  })();
  return g.__negareshKv;
}

function remember(result: ContentResult) {
  const list = (results.get(result.category.id) ?? []).filter(r => r.resultId !== result.resultId);
  list.unshift(result);
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  results.set(result.category.id, list.slice(0, KEEP_PER_CATEGORY));
}

/**
 * Load everything from KV into memory once per process, for the listings that need all results. One load is shared
 * by every caller (each campaign job used to start its own full load after a restart), and the per-category index is
 * backfilled one batch per round trip.
 */
async function ensureLoaded(): Promise<void> {
  if (g.__negareshKvLoaded) return;
  g.__negareshKvLoading ??= (async () => {
    const client = await kv();
    if (!client) return;
    try {
      const ids = await client.zRange('content:results', 0, -1);
      for (let i = 0; i < ids.length; i += 200) {
        const batch = ids.slice(i, i + 200).map(id => `content:result:${id}`);
        const values = batch.length ? await client.mGet(batch) : [];
        const index = client.multi();
        for (const v of values) {
          if (!v) continue;
          const r = unpackResult(v);
          remember(r);
          index.zAdd(catKey(r.category.id), { score: Date.parse(r.createdAt), value: r.resultId });
        }
        await index.exec();
      }
      g.__negareshKvLoaded = true;
    } catch (error) {
      console.error('[content-store] load failed:', error);
    } finally {
      g.__negareshKvLoading = undefined;
    }
  })();
  await g.__negareshKvLoading;
}

/**
 * Remove old versions: per category keep the newest `keep` results and the one the latest publish used (its backup
 * names it); relink backups keep only the newest. dry: only count. Rewrites the AOF afterwards so the disk shrinks too.
 */
export async function pruneResults(opts: { keep?: number; dry?: boolean } = {}) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const keep = Math.max(2, Math.floor(opts.keep ?? 2));
  let categories = 0;
  let removed = 0;
  let keptPublished = 0;
  for await (const key of client.scanIterator({ MATCH: 'content:cat:*', COUNT: 1000 })) {
    for (const k of Array.isArray(key) ? key : [key]) {
      categories++;
      const ids = await client.zRange(k, 0, -1); // oldest first
      if (ids.length <= keep) continue;
      const catId = k.slice('content:cat:'.length);
      const last = await client.lIndex(`publish:backup:${catId}`, 0);
      const published = last ? (JSON.parse(last) as { resultId?: string }).resultId : undefined;
      const drop = ids.slice(0, ids.length - keep).filter(id => id !== published);
      if (published && ids.slice(0, ids.length - keep).includes(published)) keptPublished++;
      if (!drop.length) continue;
      removed += drop.length;
      if (opts.dry) continue;
      await client.multi().del(drop.map(id => `content:result:${id}`)).zRem('content:results', drop).zRem(k, drop).exec();
      const cached = results.get(catId);
      if (cached) results.set(catId, cached.filter(r => !drop.includes(r.resultId)));
    }
  }
  let relinkTrimmed = 0;
  for await (const key of client.scanIterator({ MATCH: 'relink:backup:*', COUNT: 1000 })) {
    for (const k of Array.isArray(key) ? key : [key]) {
      const n = await client.lLen(k);
      if (n <= 1) continue;
      relinkTrimmed += n - 1;
      if (!opts.dry) await client.lTrim(k, 0, 0);
    }
  }
  if (!opts.dry) await client.sendCommand(['BGREWRITEAOF']).catch(() => undefined);
  return { dry: !!opts.dry, keep, categories, removed, keptPublished, relinkTrimmed };
}

export async function saveResult(result: ContentResult): Promise<void> {
  // No full load here: trimming uses the per-category index in KV, which already holds the older results.
  // (Waiting for the full load made every job after a restart wait minutes before it could publish.)
  const client = await kv();
  // without KV the memory is the store; with KV it mirrors it once loaded
  if (!client || g.__negareshKvLoaded) remember(result);
  if (!client) return;
  try {
    const score = Date.parse(result.createdAt);
    await client
      .multi()
      .set(`content:result:${result.resultId}`, packResult(result))
      .zAdd('content:results', { score, value: result.resultId })
      .zAdd(catKey(result.category.id), { score, value: result.resultId })
      .exec();
    // keep the newest KEEP_PER_CATEGORY of this category (per-category index, no full scan)
    const drop = await client.zRange(catKey(result.category.id), 0, -(KEEP_PER_CATEGORY + 1));
    if (drop.length) {
      await client
        .multi()
        .del(drop.map(id => `content:result:${id}`))
        .zRem('content:results', drop)
        .zRem(catKey(result.category.id), drop)
        .exec();
    }
  } catch (error) {
    console.error('[content-store] save failed:', error);
  }
}

/** The newest stored result of one category (its own index: no full load). */
export async function latestResultFor(categoryId: string): Promise<ContentResult | undefined> {
  const client = await kv();
  if (!client) return (results.get(categoryId) ?? []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const ids = await client.zRange(catKey(categoryId), -1, -1).catch(() => [] as string[]);
  return ids[0] ? getResult(ids[0]) : undefined;
}

export async function listResults(): Promise<ContentResult[]> {
  await ensureLoaded();
  return [...results.values()].flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getResult(resultId: string): Promise<ContentResult | undefined> {
  // one key read; the in-memory copy is used when it is loaded (or when there is no KV at all)
  const client0 = await kv();
  for (const list of g.__negareshKvLoaded || !client0 ? results.values() : []) {
    const hit = list.find(r => r.resultId === resultId);
    if (hit) return hit;
  }
  const client = await kv();
  const raw = client ? await client.get(`content:result:${resultId}`).catch(() => null) : null;
  return raw ? unpackResult(raw) : undefined;
}

/** Re-import previously exported results (e.g. after a restart without KV). */
export async function importResults(items: ContentResult[]): Promise<number> {
  await ensureLoaded();
  let n = 0;
  for (const r of items) {
    if (!r?.resultId || !r.category?.id || (await getResult(r.resultId))) continue;
    await saveResult(r);
    n += 1;
  }
  return n;
}

export async function storeInfo() {
  const client = await kv();
  return { persistent: !!client };
}
