/**
 * Category → product links from the keyword research sheet «جامع ۵ شاخه — لینک به کالا» (products people search for
 * by name, with the search as the anchor). Shipped as data/product-links.json.gz: store term id → [{ anchor, url }],
 * merged categories already moved to the category they live in. Added at publishing and by the links refresh.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { wpTermIdOf } from './taxonomy';

const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
export interface ProductLink { anchor: string; url: string }
let table: Record<string, ProductLink[]> | null = null;

function load(): Record<string, ProductLink[]> {
  if (!table) {
    try {
      table = JSON.parse(gunzipSync(readFileSync(join(DATA, 'product-links.json.gz'))).toString('utf8')) as Record<string, ProductLink[]>;
    } catch {
      table = {};
    }
  }
  return table;
}

/** How many product links one category page carries (env CONTENT_PRODUCT_LINKS, default 12). */
export function productLinkCap(): number {
  const n = Number(process.env.CONTENT_PRODUCT_LINKS);
  return Number.isFinite(n) && n > 0 ? Math.min(30, Math.floor(n)) : 12;
}

export function productLinksFor(catId: string): ProductLink[] {
  const wp = wpTermIdOf(catId);
  return wp ? load()[String(wp)] ?? [] : [];
}

/** Lists joined in order, each product and each anchor once, only store product addresses. Pure. */
export function mergeProductLinks(lists: ProductLink[][], cap: number): ProductLink[] {
  const urls = new Set<string>();
  const anchors = new Set<string>();
  const out: ProductLink[] = [];
  for (const list of lists) {
    for (const p of list) {
      const anchor = (p.anchor ?? '').replace(/[[\]]/g, '').trim();
      if (!anchor || !/^https:\/\//.test(p.url) || urls.has(p.url) || anchors.has(anchor)) continue;
      urls.add(p.url);
      anchors.add(anchor);
      out.push({ anchor, url: p.url });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
