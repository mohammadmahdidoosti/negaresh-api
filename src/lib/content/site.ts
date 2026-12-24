/**
 * Live, read-only data from the WooCommerce site. Uses only public endpoints:
 *   - /wp-json/wp/v2/product_cat?slug=…   (category id, live product count, URL)
 *   - /wp-json/wc/store/v1/products?category=…   (product names and stock)
 * Nothing is ever written to the site from here.
 */
import { buildCatalog, decodeName, type Catalog, type CatalogProduct } from './catalog';
import { briefsOf, categoryProducts, storeApiConfigured, type BriefItem, type CategoryProduct } from './storeApi';
import { kv } from './store';
import { categoryBySlug, norm, wpTermIdOf } from './taxonomy';

/**
 * The WooCommerce store we read products from. Deliberately NOT `SITE_URL`: on the VPS that variable holds
 * Negaresh's own address (https://negaresh.caravansanat.com), and reading products from there finds nothing.
 */
export function storeBaseUrl(): string {
  return (process.env.STORE_URL?.trim() || 'https://caravansanat.com').replace(/\/$/, '');
}
const UA = 'Mozilla/5.0 (compatible; NegareshContent/1.0; +https://negaresh.caravansanat.com)';
const TTL_MS = 30 * 60_000;

export interface LiveCategory {
  wpId: number;
  name: string;
  count: number;
  link: string;
}

export interface ProductData {
  live: LiveCategory | null;
  total: number;
  names: string[]; // representative sample, de-duplicated by product family
  /** Every product name read (evidence for QA; not stored with results). */
  allNames?: string[];
  inStockRatio: number | null;
  brands: Array<{ brand: string; count: number }>;
  specs: Record<string, string[]>; // unit -> distinct observed values
  /** Counted fact sheet over (almost) every product of the category; see catalog.ts. */
  catalog?: Catalog;
  error?: string;
}

/** Pages of 100 products read per category (CONTENT_MAX_PRODUCT_PAGES, default 40 = 4,000 products). */
const maxPages = () => {
  const n = Number(process.env.CONTENT_MAX_PRODUCT_PAGES);
  return Number.isFinite(n) && n >= 2 && n <= 200 ? Math.round(n) : 40;
};
/** Parallel requests to the store while reading one category. */
const STORE_CONCURRENCY = 3;

/** Which pages to read: all of them, or an even spread over the whole category when there are more than `max`. */
export function pagesToRead(totalPages: number, max: number): number[] {
  if (totalPages <= max) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const out = new Set<number>([1]);
  for (let i = 1; i < max; i++) out.add(1 + Math.round((i * (totalPages - 1)) / (max - 1)));
  return [...out].sort((a, b) => a - b);
}

const cache = new Map<string, { at: number; value: ProductData }>();

/** The store can be slow under load: 60 s per request and one retry after a short pause. */
async function getJson<T>(path: string, signal?: AbortSignal): Promise<{ data: T; headers: Headers }> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(60_000);
    try {
      const res = await fetch(`${storeBaseUrl()}${path}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.ok) return { data: (await res.json()) as T, headers: res.headers };
      lastError = new Error(`HTTP ${res.status} for ${path.split('?')[0]}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
    if (attempt === 1) await new Promise(r => setTimeout(r, 3000));
  }
  throw lastError;
}

export async function fetchLiveCategory(slug: string, signal?: AbortSignal): Promise<LiveCategory | null> {
  const { data } = await getJson<Array<{ id: number; name: string; count: number; link: string }>>(
    `/wp-json/wp/v2/product_cat?slug=${encodeURIComponent(slug)}&_fields=id,name,count,link`,
    signal,
  );
  let hit = data[0];
  if (!hit) {
    // long Persian slugs are stored truncated: fall back to the term id the daily sync recorded
    const cat = categoryBySlug(slug);
    const wpId = cat ? wpTermIdOf(cat.id) : undefined;
    if (wpId) hit = (await getJson<{ id: number; name: string; count: number; link: string }>(`/wp-json/wp/v2/product_cat/${wpId}?_fields=id,name,count,link`, signal).catch(() => ({ data: null as never }))).data;
  }
  return hit ? { wpId: hit.id, name: hit.name, count: hit.count, link: safeDecode(hit.link) } : null;
}

const safeDecode = (u: string) => {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
};

const toLatin = (s: string) => s.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

const UNIT_RE =
  /(\d+(?:[.,/]\d+)?(?:\s*(?:تا|-)\s*\d+(?:[.,/]\d+)?)?)\s*(کیلووار|کیلووات|کیلو وات|آمپر|ولت|وات|اسب(?:\s*بخار)?|اینچ|میلی\s?متر|میلیمتر|سانتی\s?متر|سانت|لیتری|لیتر|بار|psi|درجه|پل|فاز|کیلوگرم|کیلویی|گرم|متری|متر|دور|هرتز|kva|kw|hp|mm|v|a|w|bar)(?![\p{L}])/giu;
const SIZE_RE = /سایز\s+([0-9][0-9./\-×x*]*)/gu;
const BRAND_RE = /برند\s+([^\s(،,0-9|]+(?:\s+[^\s(،,0-9|]+){0,2})/gu;

/** Group product names by family (name without numbers/sizes) and take a spread across families. */
function representative(names: string[], limit: number): string[] {
  const families = new Map<string, string[]>();
  for (const n of names) {
    const key = norm(toLatin(n)).replace(/[0-9./×x*\-]+/g, ' ').replace(/\s+/g, ' ').trim();
    families.set(key, [...(families.get(key) ?? []), n]);
  }
  const groups = [...families.values()].sort((a, b) => b.length - a.length);
  const out: string[] = [];
  for (let round = 0; out.length < limit && round < 6; round++) {
    for (const g of groups) {
      if (g[round]) out.push(g[round]);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function extractFacts(names: string[], knownBrands: string[]) {
  const specs: Record<string, Set<string>> = {};
  const brandCounts = new Map<string, number>();
  const corpus = names.map(n => norm(n));
  for (const raw of names) {
    const name = toLatin(raw);
    for (const m of name.matchAll(UNIT_RE)) {
      const unit = m[2].replace(/\s+/g, ' ').toLowerCase();
      (specs[unit] ??= new Set()).add(m[1].replace(/\s+/g, ''));
    }
    for (const m of name.matchAll(SIZE_RE)) (specs['سایز'] ??= new Set()).add(m[1]);
    for (const m of raw.matchAll(BRAND_RE)) {
      const b = m[1].trim();
      brandCounts.set(b, (brandCounts.get(b) ?? 0) + 1);
    }
  }
  for (const b of knownBrands) {
    const nb = norm(b);
    if (!nb || [...brandCounts.keys()].some(k => norm(k).includes(nb) || nb.includes(norm(k)))) continue;
    brandCounts.set(b, 0);
  }
  // Count every candidate across all names (with or without the word «برند»).
  for (const b of [...brandCounts.keys()]) {
    const count = corpus.filter(n => n.includes(norm(b))).length;
    if (count > 0) brandCounts.set(b, count);
    else brandCounts.delete(b);
  }
  const numericSort = (a: string, b: string) => (parseFloat(a) || 0) - (parseFloat(b) || 0);
  return {
    brands: [...brandCounts.entries()].map(([brand, count]) => ({ brand, count })).sort((a, b) => b.count - a.count).slice(0, 15),
    specs: Object.fromEntries(
      Object.entries(specs)
        .filter(([, v]) => v.size > 0)
        .map(([k, v]) => [k, [...v].sort(numericSort).slice(0, 25)]),
    ),
  };
}

/**
 * The store's brand field holds many generic words the crawler took for brands («میکسر (Mixer)»، «کلاسیک»، «سرامیک»).
 * A brand that is one of these words is not a brand.
 */
const GENERIC_BRAND_WORDS = new Set(
  [
    'کلاسیک', 'مدرن', 'لاکچری', 'لوکس', 'صنعتی', 'ایندستریال', 'یونیورسال', 'میکسر', 'هوریزونتال', 'سرامیک', 'فابریک',
    'پلاستیک', 'هولدر', 'باکس', 'متال', 'فلاور', 'بلند', 'پارتی باکس', 'کریسمس', 'اورجینال', 'طرح', 'استاندارد', 'پرو',
    'پلاس', 'مینی', 'ماکسی', 'اسپرت', 'دیجیتال', 'هوشمند', 'اتوماتیک', 'فلزی', 'چوبی', 'استیل', 'گلد', 'سیلور', 'وینتیج',
    'رویال', 'پریمیوم', 'سوپر', 'اکسترا', 'نیو', 'جدید', 'ویژه', 'سفارشی', 'دستی', 'برقی', 'شارژی', 'کرافت', 'گل',
    'classic', 'modern', 'luxury', 'industrial', 'universal', 'mixer', 'horizontal', 'ceramic', 'fabric', 'plastic', 'holder',
    'box', 'metal', 'flower', 'blend', 'partybox', 'christmas', 'original', 'standard', 'pro', 'plus', 'mini', 'sport',
    'digital', 'smart', 'automatic', 'steel', 'gold', 'silver', 'vintage', 'royal', 'premium', 'super', 'extra', 'new',
  ].map(w => norm(w)),
);

export function isGenericBrand(brand: string, context: string[] = []): boolean {
  const fa = norm(brand.replace(/\(.*?\)/g, ''));
  const en = norm((brand.match(/\(([^)]+)\)/)?.[1] ?? '').trim());
  if (!fa && !en) return true;
  void context; // a category named after a brand («پمپ پنتاکس») must keep that brand: no rule on its own words
  return GENERIC_BRAND_WORDS.has(fa) || (!!en && GENERIC_BRAND_WORDS.has(en));
}

/** The store's brief of one category → the same shape the pipeline reads (no extra request per page). */
export function productDataFromBrief(b: BriefItem, link: string, knownBrands: string[]): ProductData {
  const products: CatalogProduct[] = b.products.map(p => ({ name: decodeName(p.name), inStock: !!p.in_stock, categories: [] }));
  const names = products.map(p => p.name);
  const facts = extractFacts(names, knownBrands);
  const brands = new Map<string, number>();
  const context = [b.name, ...(b.children ?? []).map(c => c.name)];
  for (const x of b.brands ?? []) {
    if (!x?.name || isGenericBrand(x.name, context)) continue;
    brands.set(x.name, Math.max(brands.get(x.name) ?? 0, Number(x.count) || 0));
  }
  for (const x of facts.brands) if (![...brands.keys()].some(k => norm(k) === norm(x.brand))) brands.set(x.brand, x.count);
  const specs: Record<string, string[]> = { ...facts.specs };
  for (const [attr, values] of Object.entries(b.attributes ?? {})) if (Array.isArray(values) && values.length) specs[attr] = values.slice(0, 10).map(String);
  const catalog = buildCatalog(products, { categoryName: b.name, total: b.count, maxFamilies: b.count > 600 ? 25 : 18 });
  catalog.subcategories = (b.children ?? []).map(c => ({ name: decodeName(c.name), count: c.count }));
  return {
    live: { wpId: b.id, name: decodeName(b.name), count: b.count, link: safeDecode(link) },
    total: b.count,
    names: representative(names, 80),
    allNames: names,
    inStockRatio: b.count ? Number(Math.min(1, b.in_stock / b.count).toFixed(2)) : null,
    brands: [...brands.entries()].map(([brand, count]) => ({ brand, count })).sort((x, y) => y.count - x.count).slice(0, 15),
    specs,
    catalog,
  };
}

async function linkOf(wpId: number, slug: string): Promise<string> {
  const client = await kv().catch(() => null);
  const saved = client ? await client.hGet('store:links', String(wpId)).catch(() => null) : null;
  return saved || `${storeBaseUrl()}/product-category/${slug}/`;
}

export async function fetchProductData(slug: string, knownBrands: string[], signal?: AbortSignal): Promise<ProductData> {
  const key = norm(slug);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: ProductData;
  // the store's content API: one light request per category instead of the category lookup and product pages
  const cat = categoryBySlug(slug);
  const wpId = cat ? wpTermIdOf(cat.id) : undefined;
  if (storeApiConfigured() && wpId) {
    try {
      const brief = (await briefsOf([wpId], signal)).get(wpId);
      if (brief) {
        // the brief carries a sample of the products; the full list comes from the light product endpoint
        if (brief.products.length < brief.count && process.env.STORE_CATEGORY_PRODUCTS !== 'off') {
          const all = await categoryProducts(wpId, signal).catch(error => {
            if (signal?.aborted) throw error;
            return [] as CategoryProduct[];
          });
          if (all.length > brief.products.length) brief.products = all.map(p => ({ id: p.id, name: p.name, in_stock: p.inStock && p.seller, price: null, link: '' }));
        }
        value = productDataFromBrief(brief, await linkOf(wpId, slug), knownBrands);
        cache.set(key, { at: Date.now(), value });
        return value;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      console.error('[site] category-brief', wpId, error instanceof Error ? error.message : error);
    }
  }
  try {
    const live = await fetchLiveCategory(slug, signal);
    if (!live) {
      value = { live: null, total: 0, names: [], inStockRatio: null, brands: [], specs: {}, error: 'دسته در سایت پیدا نشد' };
    } else {
      type Row = { name: string; is_in_stock: boolean; categories?: Array<{ name: string }> };
      const page = (n: number) =>
        getJson<Row[]>(`/wp-json/wc/store/v1/products?category=${live.wpId}&per_page=100&page=${n}&_fields=name,is_in_stock,categories`, signal);
      const first = await page(1);
      const total = Number(first.headers.get('x-wp-total')) || live.count;
      const totalPages = Number(first.headers.get('x-wp-totalpages')) || Math.ceil(total / 100) || 1;
      const rows: Row[] = [...first.data];
      const rest = pagesToRead(totalPages, maxPages()).filter(n => n !== 1);
      for (let i = 0; i < rest.length; i += STORE_CONCURRENCY) {
        const batch = await Promise.all(rest.slice(i, i + STORE_CONCURRENCY).map(page));
        for (const b of batch) rows.push(...b.data);
      }
      const products: CatalogProduct[] = rows.map(r => ({
        name: decodeName(r.name),
        inStock: !!r.is_in_stock,
        categories: (r.categories ?? []).map(c => decodeName(c.name)),
      }));
      const names = products.map(p => p.name);
      const inStock = products.filter(p => p.inStock).length;
      const facts = extractFacts(names, knownBrands);
      value = {
        live,
        total,
        names: representative(names, 80),
        allNames: names,
        inStockRatio: names.length ? Number((inStock / names.length).toFixed(2)) : null,
        ...facts,
        catalog: buildCatalog(products, { categoryName: live.name, total, maxFamilies: total > 600 ? 25 : 18 }),
      };
    }
  } catch (error) {
    value = {
      live: null,
      total: 0,
      names: [],
      inStockRatio: null,
      brands: [],
      specs: {},
      error: `دریافت داده از سایت ناموفق بود: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!value.error) cache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Twins of a category: categories the store lists with the same parent and product count (see twinGroups), confirmed
 * by the same product count and price range in the store's brief. Their names, so the text takes its own angle.
 */
export async function twinsOf(wpId: number | undefined, signal?: AbortSignal): Promise<Array<{ wpId: number; name: string }>> {
  if (!wpId || !storeApiConfigured()) return [];
  const client = await kv().catch(() => null);
  const raw = client ? await client.hGet('store:twins', String(wpId)).catch(() => null) : null;
  const others = raw ? (JSON.parse(raw) as number[]).slice(0, 4) : [];
  if (!others.length) return [];
  const briefs = await briefsOf([wpId, ...others], signal);
  const own = briefs.get(wpId);
  if (!own) return [];
  return others
    .map(id => briefs.get(id))
    .filter((b): b is BriefItem => !!b && b.count === own.count && b.price_min === own.price_min && b.price_max === own.price_max)
    .map(b => ({ wpId: b.id, name: decodeName(b.name) }));
}
