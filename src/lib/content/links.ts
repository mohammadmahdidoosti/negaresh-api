/**
 * Internal links between category pages.
 *
 * - In-text links: the first mention of another category's name in a page's guide links to that category.
 *   Longest names first («زانو پلی اتیلن» before «زانو»), at most a few per page, never to the page itself,
 *   never inside headings, tables or existing links. When a name belongs to several categories (duplicates in the
 *   store), the one in the same main group with the most products wins.
 * - Structural links: parent, main subcategories and nearest siblings, for a «related categories» block.
 *
 * Links are added when a page is published, not stored in the text, so a later link pass can update old pages
 * as new categories are published.
 */
import { storeBaseUrl } from './site';
import { fosterFor } from './foster';
import { ancestors, childrenOf, getCategory, norm, searchCategories, type Category } from './taxonomy';

export interface LinkTarget {
  id: string;
  name: string;
  url: string;
  products: number;
  l1: string;
}

export interface PlannedLink {
  anchor: string;
  target: LinkTarget;
  line: number;
}

/** Category names too generic to link on their own (they appear in many unrelated sentences). */
const GENERIC = new Set(['لوازم', 'قطعات', 'اتصالات', 'متفرقه', 'سایر', 'لوازم جانبی', 'ابزار', 'تجهیزات', 'محصولات']);

export function categoryUrl(cat: Category): string {
  return `${storeBaseUrl()}/product-category/${encodeURI(cat.slug)}/`;
}

const flat = (s: string) => norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

let cache: { at: number; byName: Map<string, LinkTarget[]>; names: string[]; rank: Map<string, number>; maxWords: number } | undefined;

/** Forget the cached dictionary (after categories were taken out of the tree). */
export function resetLinkDictionary(): void {
  cache = undefined;
}

/** Name → candidate categories, for every category that has products. */
export function linkDictionary() {
  if (cache && Date.now() - cache.at < 3600_000) return cache;
  const byName = new Map<string, LinkTarget[]>();
  for (const c of searchCategories('', { hasProducts: true, limit: 100_000 })) {
    const key = flat(c.name);
    if (key.length < 4 || GENERIC.has(key)) continue;
    // a one-word name («کلید»، «پمپ») is an everyday word in this trade; link it only to a big category
    if (!key.includes(' ') && c.products < 100) continue;
    const l1 = ancestors(c)[0]?.id ?? c.id;
    byName.set(key, [...(byName.get(key) ?? []), { id: c.id, name: c.name, url: categoryUrl(c), products: c.products, l1 }]);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const rank = new Map(names.map((n, i) => [n, i]));
  const maxWords = names.reduce((m, n) => Math.max(m, n.split(' ').length), 1);
  cache = { at: Date.now(), byName, names, rank, maxWords };
  return cache;
}

/** Category names used by more than one category with products (they compete for the same search). */
export function duplicateNames(): Array<{ name: string; categories: Array<{ id: string; path: string; products: number }> }> {
  const out: Array<{ name: string; categories: Array<{ id: string; path: string; products: number }> }> = [];
  for (const [, list] of linkDictionary().byName) {
    if (list.length < 2) continue;
    out.push({
      name: list[0].name,
      categories: list
        .map(t => {
          const c = getCategory(t.id)!;
          return { id: t.id, path: [...ancestors(c), c].map(x => x.name).join(' > '), products: t.products };
        })
        .sort((a, b) => b.products - a.products),
    });
  }
  return out.sort((a, b) => b.categories.reduce((n, c) => n + c.products, 0) - a.categories.reduce((n, c) => n + c.products, 0));
}

function pick(cands: LinkTarget[], self: Category, selfL1: string): LinkTarget | undefined {
  const others = cands.filter(c => c.id !== self.id);
  if (!others.length) return undefined;
  // in-text links stay inside the page's main group: «استخر» in a fittings page is not a reason to link pool chemicals
  // (cross-group links come from a curated list of complementary categories, not from word matches)
  return others.filter(c => c.l1 === selfL1).sort((a, b) => b.products - a.products)[0];
}

/** Lines that must not get links: headings, table rows, lines that already carry a link. */
const skipLine = (l: string) => /^\s*#/.test(l) || /^\s*\|/.test(l) || /\]\(/.test(l);

/**
 * Plan in-text links for one page. `max` links in total; each target and each anchor at most once.
 * Matching ignores ZWNJ/spacing differences and needs word boundaries on both sides.
 */
export function planLinks(markdown: string, selfId: string, max = 5): PlannedLink[] {
  const self = getCategory(selfId);
  if (!self) return [];
  const selfL1 = ancestors(self)[0]?.id ?? self.id;
  const own = new Set([self, ...ancestors(self)].map(c => flat(c.name)));
  const { byName, rank, maxWords } = linkDictionary();
  const lines = markdown.split('\n');
  const flatLines = lines.map(l => (skipLine(l) ? '' : ` ${flat(l)} `));
  // only the names that occur in the text, in dictionary order (word runs looked up, not every name searched)
  const found = new Set<string>();
  for (const l of flatLines) {
    const words = l.trim().split(' ').filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      let run = '';
      for (let k = 0; k < maxWords && i + k < words.length; k++) {
        run = k ? `${run} ${words[i + k]}` : words[i];
        if (rank.has(run)) found.add(run);
      }
    }
  }
  const names = [...found].sort((a, b) => rank.get(a)! - rank.get(b)!);
  const used = new Set<string>();
  const taken: Array<{ line: number; from: number; to: number }> = [];
  const out: PlannedLink[] = [];
  for (const name of names) {
    if (out.length >= max) break;
    if (own.has(name)) continue; // the page's own name (and its parents' names) is the topic, not a link
    const target = pick(byName.get(name)!, self, selfL1);
    if (!target || used.has(target.id)) continue;
    for (let i = 0; i < flatLines.length; i++) {
      const at = flatLines[i].indexOf(` ${name} `);
      if (at < 0) continue;
      const span = { line: i, from: at, to: at + name.length + 2 };
      if (taken.some(t => t.line === i && t.from < span.to && span.from < t.to)) continue; // inside a longer anchor
      taken.push(span);
      used.add(target.id);
      out.push({ anchor: target.name, target, line: i });
      break;
    }
  }
  return out;
}

/**
 * Put planned links into the markdown: the first occurrence of the anchor on its line (ZWNJ/space tolerant),
 * keeping the page's own spelling as the link text.
 */
export function applyLinks(markdown: string, links: PlannedLink[]): string {
  const lines = markdown.split('\n');
  for (const l of links) {
    const words = flat(l.anchor).split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${words.join('[\\s\\u200c]+')})(?![\\p{L}\\p{N}])`, 'u');
    const line = lines[l.line];
    const m = line.match(re);
    if (!m || m.index === undefined) continue;
    lines[l.line] = `${line.slice(0, m.index)}[${m[1]}](${l.target.url})${line.slice(m.index + m[1].length)}`;
  }
  return lines.join('\n');
}

/** Related categories for a page: parent, main subcategories, the siblings next to it. */
export function structuralLinks(selfId: string, opts: { children?: number; siblings?: number } = {}): { parent?: LinkTarget; children: LinkTarget[]; siblings: LinkTarget[] } {
  const self = getCategory(selfId);
  if (!self) return { children: [], siblings: [] };
  const toTarget = (c: Category): LinkTarget => ({ id: c.id, name: c.name, url: categoryUrl(c), products: c.products, l1: ancestors(c)[0]?.id ?? c.id });
  const parent = self.parent ? getCategory(self.parent) : undefined;
  return {
    ...(parent ? { parent: toTarget(parent) } : {}),
    children: childrenOf(self).slice(0, opts.children ?? 8).map(toTarget),
    siblings: withFoster(neighbours(self.parent ? childrenOf(getCategory(self.parent)!) : [], self.id, opts.siblings ?? 4), self, parent).map(toTarget),
  };
}

/** The neighbours plus the categories this page fosters (see foster.ts), without repeats, children or the parent. */
function withFoster(list: Category[], self: Category, parent?: Category): Category[] {
  const extra = fosterFor(self.id);
  if (!extra.length) return list;
  const seen = new Set([self.id, ...(parent ? [parent.id] : []), ...list.map(c => c.id), ...childrenOf(self).slice(0, 8).map(c => c.id)]);
  const out = [...list];
  for (const id of extra) {
    const c = getCategory(id);
    if (c && c.products > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(c);
    }
  }
  return out;
}

/**
 * The siblings next to a category in its parent's list (by products), half before and half after, wrapping round.
 * Every child then links to its neighbours and is linked from them, so no sibling is left without a link (the old
 * «first four» sent every sibling link to the same big categories). Pure.
 */
export function neighbours<T extends { id: string }>(list: T[], selfId: string, n: number): T[] {
  const i = list.findIndex(c => c.id === selfId);
  const others = list.length - (i < 0 ? 0 : 1);
  if (i < 0 || n <= 0 || others <= 0) return i < 0 ? list.slice(0, n) : [];
  const out: T[] = [];
  for (let k = 1; out.length < Math.min(n, others); k++) {
    const after = list[(i + k) % list.length];
    if (after.id !== selfId && !out.includes(after)) out.push(after);
    if (out.length >= Math.min(n, others)) break;
    const before = list[(i - k + list.length * k) % list.length];
    if (before.id !== selfId && !out.includes(before)) out.push(before);
  }
  return out;
}
