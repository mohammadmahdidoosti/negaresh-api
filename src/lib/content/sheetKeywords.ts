/**
 * Keyword-sheet data per category (Phase 1 «تقویت دستهٔ موجود», 2026-12).
 *
 * The SEO keyword sheet gives each existing category:
 *   - buy:       purchase searches (for the title, headings and text, used verbatim where the product data supports them)
 *   - questions: real questions for the FAQ
 *   - sections:  sub-types people search for that live as a section of this page (no page of their own yet)
 *   - products:  internal links to products for those searches (anchor = the search, url = the product page)
 * Stored in Redis as `kw:sheet:<categoryId>`; read by the pipeline when the category is (re)generated, and the
 * products are kept on the result so publishing can link them. Nothing here writes to the store.
 */
import { categoryByWpId, getCategory } from './taxonomy';
import { storeBaseUrl } from './site';
import { kv } from './store';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

export interface SheetKeywords {
  buy: string[];
  questions: string[];
  sections: string[];
  products: Array<{ anchor: string; url: string }>;
  at: string;
  source?: string;
}

export const SHEET_LIMITS = { buy: 15, questions: 8, sections: 8, products: 6 } as const;
const KEY = (catId: string) => `kw:sheet:${catId}`;
const INDEX = 'kw:sheet:index';

const clean = (list: unknown, max: number, maxLen = 80): string[] =>
  Array.isArray(list)
    ? [...new Set(list.map(x => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(x => x && x.length <= maxLen))].slice(0, max)
    : [];

/** Only product pages of our own store, each anchor once. */
export function cleanProducts(list: unknown, max: number = SHEET_LIMITS.products): Array<{ anchor: string; url: string }> {
  if (!Array.isArray(list)) return [];
  let host = 'caravansanat.com';
  try {
    host = new URL(storeBaseUrl()).host.replace(/^www\./, '');
  } catch {
    /* default host */
  }
  const out: Array<{ anchor: string; url: string }> = [];
  const seen = new Set<string>();
  for (const p of list as Array<{ anchor?: unknown; url?: unknown }>) {
    const anchor = String(p?.anchor ?? '').replace(/\s+/g, ' ').trim();
    const url = String(p?.url ?? '').trim();
    if (!anchor || anchor.length > 80 || seen.has(anchor)) continue;
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || u.host.replace(/^www\./, '') !== host || !decodeURI(u.pathname).startsWith('/product/')) continue;
    seen.add(anchor);
    out.push({ anchor, url: u.toString() });
    if (out.length >= max) break;
  }
  return out;
}

export function normalizeSheetItem(raw: { buy?: unknown; questions?: unknown; sections?: unknown; products?: unknown; source?: unknown }): Omit<SheetKeywords, 'at'> {
  return {
    buy: clean(raw.buy, SHEET_LIMITS.buy),
    questions: clean(raw.questions, SHEET_LIMITS.questions, 140),
    sections: clean(raw.sections, SHEET_LIMITS.sections),
    products: cleanProducts(raw.products),
    ...(raw.source ? { source: String(raw.source).slice(0, 60) } : {}),
  };
}

/** The category an item points to: Negaresh id, or the store's term id (the sheet uses term ids). */
export function resolveSheetCategory(item: { catId?: unknown; wpTermId?: unknown }): string | undefined {
  if (item.catId != null && getCategory(String(item.catId))) return String(item.catId);
  const wp = Number(item.wpTermId);
  if (Number.isInteger(wp) && wp > 0) return categoryByWpId(wp)?.id;
  return undefined;
}

export async function getSheetKeywords(catId: string): Promise<SheetKeywords | null> {
  const c = await kv();
  if (!c) return null;
  const raw = await c.get(KEY(catId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SheetKeywords;
  } catch {
    return null;
  }
}

export async function importSheetKeywords(items: Array<Record<string, unknown>>): Promise<{ saved: number; empty: number; unknown: Array<string | number>; categories: string[] }> {
  const c = await kv();
  if (!c) throw new Error('Redis در دسترس نیست.');
  const at = new Date().toISOString();
  const unknown: Array<string | number> = [];
  const categories: string[] = [];
  let empty = 0;
  const tx = c.multi();
  for (const item of items) {
    const catId = resolveSheetCategory(item);
    if (!catId) {
      unknown.push((item.wpTermId ?? item.catId ?? '?') as string | number);
      continue;
    }
    const data = normalizeSheetItem(item);
    if (!data.buy.length && !data.questions.length && !data.sections.length && !data.products.length) {
      empty += 1;
      continue;
    }
    tx.set(KEY(catId), JSON.stringify({ ...data, at } satisfies SheetKeywords));
    tx.sAdd(INDEX, catId);
    categories.push(catId);
  }
  if (categories.length) await tx.exec();
  return { saved: categories.length, empty, unknown: unknown.slice(0, 200), categories };
}

export async function sheetKeywordCategories(): Promise<string[]> {
  const c = await kv();
  if (!c) return [];
  return c.sMembers(INDEX);
}

/** Sheet data shipped with the app (data/sheet-keywords-<set>.json.gz), in order of priority. */
const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
const bundles = new Map<string, Array<Record<string, unknown>>>();
export function sheetBundle(set: string): Array<Record<string, unknown>> {
  if (!/^[a-z0-9-]{1,20}$/.test(set)) throw new Error('نام مجموعه نامعتبر است.');
  let b = bundles.get(set);
  if (!b) {
    b = JSON.parse(gunzipSync(readFileSync(join(DATA, `sheet-keywords-${set}.json.gz`))).toString('utf8')) as Array<Record<string, unknown>>;
    bundles.set(set, b);
  }
  return b;
}
