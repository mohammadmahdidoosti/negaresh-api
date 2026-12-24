/**
 * The store's own content API (caravansanat-core 0.68.10+), read-only:
 *   GET /wp-json/caravan/v1/categories-needing-content  — categories with products and an empty description
 *   GET /wp-json/caravan/v1/category-brief?ids=…        — product facts of up to 5 categories
 * Authenticated with the header X-Caravan-Key (STORE_CONTENT_API_KEY). The key is never logged or returned.
 * The store allows 60 requests a minute: this client keeps itself under 50.
 */
import { storeBaseUrl } from './site';

export interface NeedingItem {
  id: number;
  name: string;
  slug: string;
  parent: number;
  parent_name?: string | null;
  path?: string[];
  count: number;
  is_leaf?: boolean;
  link?: string;
}

export interface BriefItem {
  id: number;
  name: string;
  count: number;
  in_stock: number;
  price_min: number | null;
  price_max: number | null;
  brands: Array<{ name: string; source: 'tax' | 'name'; count: number }>;
  attributes: Record<string, string[]>;
  children: Array<{ id: number; name: string; count: number }>;
  products: Array<{ id: number; name: string; in_stock: boolean; price: number | null; link: string }>;
}

const UA = 'Mozilla/5.0 (compatible; NegareshContent/1.0; +https://negaresh.caravansanat.com)';
const PER_MINUTE = 50;
const BRIEF_BATCH = 5;

export const storeApiKey = () => process.env.STORE_CONTENT_API_KEY?.trim() || '';
export const storeApiConfigured = () => storeApiKey().length > 0;

export class StoreApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const buckets = new Map<string, number[]>();
/** Keep under the limit in any 60 s window (one process): 50 for most routes (the store enforces 60), more for the product list. */
async function slot(bucket = 'default', limit = PER_MINUTE): Promise<void> {
  let sent = buckets.get(bucket);
  if (!sent) buckets.set(bucket, (sent = []));
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > 60_000) sent.shift();
    if (sent.length < limit) {
      sent.push(now);
      return;
    }
    await new Promise(r => setTimeout(r, 60_000 - (now - sent[0]) + 50));
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** One GET with the key; 429 waits for Retry-After (max 60 s), a 5xx or network error is retried once. */
export async function storeApiGet<T>(path: string, opts: { timeoutMs?: number; signal?: AbortSignal; bucket?: string; perMinute?: number } = {}): Promise<T> {
  const key = storeApiKey();
  if (!key) throw new StoreApiError('STORE_CONTENT_API_KEY تنظیم نشده است.', 0);
  let last: StoreApiError | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    opts.signal?.throwIfAborted();
    await slot(opts.bucket, opts.perMinute);
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
    let res: Response;
    try {
      res = await fetch(`${storeBaseUrl()}/wp-json/caravan/v1${path}`, {
        headers: { 'X-Caravan-Key': key, 'User-Agent': UA, Accept: 'application/json' },
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
    } catch (error) {
      if (opts.signal?.aborted) throw error;
      last = new StoreApiError(`اتصال به API فروشگاه ناموفق بود: ${error instanceof Error ? error.message : String(error)}`, 0);
      await sleep(3000);
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    const status = res.status;
    await res.body?.cancel().catch(() => undefined);
    if (status === 401 || status === 403) throw new StoreApiError('کلید API فروشگاه پذیرفته نشد (401/403).', status);
    if (status === 429) {
      const wait = Math.min(60, Math.max(1, Number(res.headers.get('retry-after')) || 30));
      last = new StoreApiError('محدودیت درخواست API فروشگاه (429).', status);
      await sleep(wait * 1000);
      continue;
    }
    last = new StoreApiError(`API فروشگاه پاسخ ${status} داد (${path.split('?')[0]}).`, status);
    if (status < 500) break;
    await sleep(3000);
  }
  throw last ?? new StoreApiError('API فروشگاه پاسخ نداد.', 0);
}

/** One POST with the key (no automatic retry: writes are not repeated blindly). */
export async function storeApiPost<T>(path: string, body: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const key = storeApiKey();
  if (!key) throw new StoreApiError('STORE_CONTENT_API_KEY تنظیم نشده است.', 0);
  await slot();
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
  const res = await fetch(`${storeBaseUrl()}/wp-json/caravan/v1${path}`, {
    method: 'POST',
    headers: { 'X-Caravan-Key': key, 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
  });
  const text = await res.text();
  if (!res.ok) throw new StoreApiError(`API فروشگاه پاسخ ${res.status} داد (${path.split('?')[0]}): ${text.slice(0, 200)}`, res.status);
  return JSON.parse(text) as T;
}

/** Every category that has products and no description (pages of 500). */
export async function categoriesNeedingContent(opts: { minCount?: number; order?: 'count_desc' | 'id_desc'; maxPages?: number } = {}) {
  const items: NeedingItem[] = [];
  let total = 0;
  for (let page = 1; page <= (opts.maxPages ?? 60); page++) {
    const q = new URLSearchParams({ limit: '500', page: String(page), min_count: String(opts.minCount ?? 1), order: opts.order ?? 'count_desc' });
    const r = await storeApiGet<{ total: number; items: NeedingItem[] }>(`/categories-needing-content?${q}`);
    total = r.total ?? total;
    items.push(...(r.items ?? []));
    if (!r.items?.length || items.length >= total) break;
  }
  return { total, items };
}

/** Product facts for categories, BRIEF_BATCH ids per request. */
export async function categoryBriefs(ids: number[], signal?: AbortSignal): Promise<Map<number, BriefItem>> {
  const out = new Map<number, BriefItem>();
  const unique = [...new Set(ids.filter(n => Number.isInteger(n) && n > 0))];
  for (let i = 0; i < unique.length; i += BRIEF_BATCH) {
    const chunk = unique.slice(i, i + BRIEF_BATCH);
    const r = await storeApiGet<{ items: BriefItem[] }>(`/category-brief?ids=${chunk.join(',')}`, { signal });
    for (const item of r.items ?? []) out.set(Number(item.id), item);
  }
  return out;
}

/* ---------- briefs shared across jobs: a short cache plus hints of the categories coming next ----------
 * One brief request takes up to BRIEF_BATCH ids. A campaign hints the ids it will take next, so each request also
 * carries upcoming categories and most categories need no request of their own (the store allows 60 a minute). */
const BRIEF_TTL_MS = 15 * 60_000;
const briefCache = new Map<number, { at: number; value: BriefItem | null }>();
const briefInflight = new Map<number, Promise<BriefItem | null>>();
const hinted: number[] = [];

/** Ids a campaign will need soon (newest hints first); used to fill each brief request up to BRIEF_BATCH ids. */
export function hintBriefs(ids: number[]): void {
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0 || hinted.includes(id)) continue;
    hinted.unshift(id);
  }
  hinted.length = Math.min(hinted.length, 50);
}

const fresh = (id: number) => {
  const hit = briefCache.get(id);
  return hit && Date.now() - hit.at < BRIEF_TTL_MS ? hit : undefined;
};

/** Briefs of these ids: from the cache, from a request already on its way, or in one request with hinted ids. */
export async function briefsOf(ids: number[], signal?: AbortSignal): Promise<Map<number, BriefItem>> {
  const want = [...new Set(ids.filter(n => Number.isInteger(n) && n > 0))];
  const missing = want.filter(id => !fresh(id) && !briefInflight.has(id));
  for (let i = 0; i < missing.length; i += BRIEF_BATCH) {
    const chunk = missing.slice(i, i + BRIEF_BATCH);
    // fill the request with categories a campaign will take next
    for (let k = 0; k < hinted.length && chunk.length < BRIEF_BATCH; k++) {
      const id = hinted[k];
      if (!chunk.includes(id) && !fresh(id) && !briefInflight.has(id)) chunk.push(id);
    }
    for (const id of chunk) {
      const at = hinted.indexOf(id);
      if (at >= 0) hinted.splice(at, 1);
    }
    const request = categoryBriefs(chunk, signal);
    for (const id of chunk) {
      const one = request.then(m => m.get(id) ?? null);
      one.catch(() => undefined);
      briefInflight.set(id, one);
    }
    void request
      .then(m => {
        for (const id of chunk) briefCache.set(id, { at: Date.now(), value: m.get(id) ?? null });
      })
      .catch(() => undefined)
      .finally(() => {
        for (const id of chunk) briefInflight.delete(id);
      });
  }
  const out = new Map<number, BriefItem>();
  for (const id of want) {
    const value = fresh(id)?.value ?? (await (briefInflight.get(id) ?? Promise.resolve(null)));
    if (value) out.set(id, value);
  }
  if (briefCache.size > 2000) {
    for (const [id, v] of briefCache) if (Date.now() - v.at > BRIEF_TTL_MS) briefCache.delete(id);
  }
  return out;
}

/**
 * Every product of a category in one request (caravansanat-core, 2026-12-24): id, name, stock status, whether it has
 * an active seller. Subcategories included; the store caches the answer for 6 hours and allows 600 requests a minute.
 */
export interface CategoryProduct { id: number; name: string; inStock: boolean; seller: boolean }
export async function categoryProducts(id: number, signal?: AbortSignal): Promise<CategoryProduct[]> {
  const r = await storeApiGet<unknown>(`/category-products?id=${id}`, { signal, bucket: 'products', perMinute: 500, timeoutMs: 30_000 });
  return parseCategoryProducts(r);
}

/** The answer's list, whatever it is wrapped in; stock as boolean, 'instock'/'outofstock' or 1/0. Pure. */
export function parseCategoryProducts(r: unknown): CategoryProduct[] {
  const o = r as Record<string, unknown> | unknown[];
  const list = Array.isArray(o) ? o : ((o?.products ?? o?.items ?? o?.data ?? []) as unknown[]);
  if (!Array.isArray(list)) return [];
  const yes = (v: unknown) => v === true || v === 1 || v === '1' || (typeof v === 'string' && /^(instock|in_stock|onbackorder|yes|true)$/i.test(v));
  return list
    .map(x => x as Record<string, unknown>)
    .filter(x => x && typeof x.name === 'string' && x.name.trim())
    .map(x => ({ id: Number(x.id) || 0, name: String(x.name), inStock: yes(x.instock ?? x.in_stock), seller: x.seller === undefined ? true : yes(x.seller) }));
}

/** For tests. */
export function resetBriefCacheForTests(): void {
  briefCache.clear();
  briefInflight.clear();
  hinted.length = 0;
}
