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

const sent: number[] = [];
/** Keep under PER_MINUTE requests in any 60 s window (one process; the store enforces 60). */
async function slot(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > 60_000) sent.shift();
    if (sent.length < PER_MINUTE) {
      sent.push(now);
      return;
    }
    await new Promise(r => setTimeout(r, 60_000 - (now - sent[0]) + 50));
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** One GET with the key; 429 waits for Retry-After (max 60 s), a 5xx or network error is retried once. */
export async function storeApiGet<T>(path: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const key = storeApiKey();
  if (!key) throw new StoreApiError('STORE_CONTENT_API_KEY تنظیم نشده است.', 0);
  let last: StoreApiError | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    opts.signal?.throwIfAborted();
    await slot();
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
