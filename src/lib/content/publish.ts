/**
 * Publishing one category's content to the store (theme carvansanat-theme, 2026-10):
 *   - «توضیح کوتاه» (term meta caravan_sanat_excerpt, plain text under the title)  ← the text above the product list
 *   - «توضیح» (term description, «درباره …» under the products)                   ← the guide, as HTML, with internal links
 *   - Rank Math title / description (rankmath/v1/updateMeta)                        ← SEO title and meta description
 * Every publish first stores what the category had (backup) so it can be put back with one call.
 * Nothing here runs by itself: only on the store owner's command, one category at a time.
 */
import { markdownToSafeHtml } from '@/lib/markdown-renderer';
import { applyLinks, planLinks, structuralLinks } from './links';
import { mergeProductLinks, productLinkCap, productLinksFor } from './productLinks';
import type { ContentResult } from './pipeline';
import { storeBaseUrl } from './site';
import { kv } from './store';
import { categoryBySlug, getCategory, wpTermIdOf } from './taxonomy';
import { wpGet, wpSend } from './wp';

export const EXCERPT_META = 'caravan_sanat_excerpt';
/** Category FAQ (store 0.69.23+): JSON [{q,a}], shown under the guide with FAQPage schema. */
export const FAQ_META = 'cs_cat_faq';

/** The «سؤالات متداول» section of the guide → {q,a} pairs, and the guide without it. */
export function splitFaq(md: string): { md: string; faq: Array<{ q: string; a: string }> } {
  const head = md.match(/^##[^#\n].*(سوال|سؤال|پرسش)[^\n]*$/m);
  if (!head || head.index === undefined) return { md, faq: [] };
  const start = head.index;
  const rest = md.slice(start + head[0].length);
  const next = rest.search(/^##[^#]/m);
  const section = next < 0 ? rest : rest.slice(0, next);
  const faq: Array<{ q: string; a: string }> = [];
  for (const part of section.split(/^###\s+/m).slice(1)) {
    const [qLine, ...ans] = part.split('\n');
    const q = qLine.replace(/\*\*/g, '').trim();
    const a = excerptText(ans.join('\n')).replace(/\n\n/g, ' ').trim();
    if (q && a) faq.push({ q, a });
  }
  if (!faq.length) return { md, faq: [] };
  const after = next < 0 ? '' : rest.slice(next);
  return { md: (md.slice(0, start).trimEnd() + (after ? `\n\n${after.trimStart()}` : '')).trim(), faq };
}

/** Markdown of the text above the list → plain text paragraphs (the field is plain text; the theme adds <p>). */
export function excerptText(md: string): string {
  return md
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .split(/\n\s*\n/)
    .map(p => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

/** The guide as store HTML: in-text links to other categories, plus a related-categories list at the end. */
export function descriptionHtml(result: ContentResult, opts: { links?: boolean; related?: boolean; splitFaq?: boolean } = {}): { html: string; links: Array<{ anchor: string; url: string }>; faq: Array<{ q: string; a: string }> } {
  const split = opts.splitFaq ? splitFaq(result.content.below) : { md: result.content.below, faq: [] };
  const planned = opts.links === false ? [] : planLinks(split.md, result.category.id, 5);
  let md = applyLinks(split.md, planned);
  // keyword sheet: products people search for by name (anchor = the search), before the related categories
  // (the research sheet's full list first, then what the result's own keyword sheet had)
  const products = mergeProductLinks([productLinksFor(result.category.id), result.sheet?.products ?? []], productLinkCap()).filter(p => !md.includes(p.url));
  if (opts.links !== false && products.length) {
    md += `\n\n### کالاهای پرجستجو در این دسته\n\n${products.map(p => `- [${p.anchor}](${p.url})`).join('\n')}`;
  }
  if (opts.related !== false) {
    const s = structuralLinks(result.category.id, { children: 8, siblings: 4 });
    const items = [...s.children, ...s.siblings].filter(t => !planned.some(p => p.target.id === t.id));
    if (s.parent || items.length) {
      md += `\n\n### دسته‌های مرتبط\n\n${[...(s.parent ? [s.parent] : []), ...items].map(t => `- [${t.name}](${t.url})`).join('\n')}`;
    }
  }
  return { html: markdownToSafeHtml(md).trim(), links: planned.map(l => ({ anchor: l.anchor, url: l.target.url })), faq: split.faq };
}

export interface PublishPayload {
  termId: number;
  termName: string;
  excerpt: string;
  description: string;
  rankMath: { rank_math_title: string; rank_math_description: string };
  links: Array<{ anchor: string; url: string }>;
  /** The guide without its FAQ section, and the FAQ itself (written to FAQ_META when the store has it). */
  descriptionWithoutFaq: string;
  faq: Array<{ q: string; a: string }>;
}

async function findTermId(slug: string): Promise<{ id: number; name: string } | null> {
  // the term id is already known (store API / daily sync): no lookup request
  const cat = categoryBySlug(slug);
  const wpId = cat ? wpTermIdOf(cat.id) : undefined;
  if (wpId && cat) return { id: wpId, name: cat.name };
  const r = await wpGet<Array<{ id: number; name: string }>>(`/wp-json/wp/v2/product_cat?slug=${encodeURIComponent(slug)}&_fields=id,name`);
  return r.data?.[0] ?? null;
}

export async function buildPayload(result: ContentResult): Promise<PublishPayload> {
  // merged categories out of the tree in this copy of it, before any link is planned
  await import('./merged').then(m => m.ensureMerged()).catch(() => undefined);
  const cat = getCategory(result.category.id);
  if (!cat) throw new Error('دسته در تاکسونومی نیست.');
  const term = await findTermId(cat.slug);
  if (!term) throw new Error('دسته در وردپرس پیدا نشد.');
  const desc = descriptionHtml(result);
  const split = descriptionHtml(result, { splitFaq: true });
  return {
    termId: term.id,
    termName: term.name,
    excerpt: excerptText(result.content.above),
    description: desc.html,
    rankMath: { rank_math_title: result.content.metaTitle, rank_math_description: result.content.metaDescription },
    links: desc.links,
    descriptionWithoutFaq: split.html,
    faq: split.faq,
  };
}

export interface CurrentState {
  description: string;
  excerpt: string | null; // null: the field is not readable through REST yet (theme change pending)
  pageTitle: string | null;
  pageDescription: string | null;
  excerptWritable: boolean;
  /** Rank Math title/description are writable through the term itself. */
  rankMathWritable?: boolean;
  /** The category FAQ meta exists on the store (null: not registered). */
  faq?: string | null;
}

/** What the category has now: term fields (edit context) and the live page's title/description. */
export async function currentState(termId: number, pageUrl?: string): Promise<CurrentState> {
  const t = await wpGet<{ description?: string; meta?: Record<string, unknown> }>(`/wp-json/wp/v2/product_cat/${termId}?context=edit`);
  if (t.status !== 200) throw new Error(`خواندن دسته از وردپرس ناموفق بود: ${t.error ?? t.status}`);
  const meta = t.data?.meta && !Array.isArray(t.data.meta) ? t.data.meta : {};
  const excerptWritable = EXCERPT_META in meta;
  const rankMathWritable = 'rank_math_title' in meta && 'rank_math_description' in meta;
  // the SEO title/description live in the term's Rank Math meta: no need to render the (heavy) category page
  const rmTitle = typeof meta.rank_math_title === 'string' && meta.rank_math_title.trim() ? meta.rank_math_title : null;
  const rmDesc = typeof meta.rank_math_description === 'string' && meta.rank_math_description.trim() ? meta.rank_math_description : null;
  let pageTitle: string | null = rmTitle;
  let pageDescription: string | null = rmDesc;
  // the live page is only read to back up an existing SEO title; a category without a description has none
  if (pageUrl && !rmTitle && (t.data?.description ?? '').trim()) {
    try {
      const html = await fetch(pageUrl, { headers: { 'User-Agent': 'NegareshContent/1.0' }, signal: AbortSignal.timeout(30_000) }).then(r => r.text());
      pageTitle = html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? null;
      pageDescription = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)?.[1] ?? null;
    } catch {
      /* the live page is only informative */
    }
  }
  return {
    description: t.data?.description ?? '',
    excerpt: excerptWritable ? String(meta[EXCERPT_META] ?? '') : null,
    pageTitle,
    pageDescription,
    excerptWritable,
    rankMathWritable,
    faq: FAQ_META in meta ? String(meta[FAQ_META] ?? '') : null,
  };
}

interface Backup {
  at: string;
  termId: number;
  categoryId: string;
  resultId: string;
  before: CurrentState;
}

const backupKey = (categoryId: string) => `publish:backup:${categoryId}`;

export async function publishCategory(result: ContentResult, opts: { allowWithoutExcerpt?: boolean } = {}) {
  const client = await kv();
  if (!client) throw new Error('بدون Redis پشتیبان ذخیره نمی‌شود؛ انتشار انجام نشد.');
  const payload = await buildPayload(result);
  // one read of the term (its Rank Math meta carries the SEO title for the backup); the category page is not rendered
  const before = await currentState(payload.termId);
  if (!before.excerptWritable && !opts.allowWithoutExcerpt) {
    throw new Error('فیلد «توضیح کوتاه» هنوز از طریق اتصال قابل نوشتن نیست (تغییر register_term_meta در قالب). انتشار انجام نشد.');
  }
  // 1. backup first: nothing is written without it
  const backup: Backup = { at: new Date().toISOString(), termId: payload.termId, categoryId: result.category.id, resultId: result.resultId, before };
  await client.lPush(backupKey(result.category.id), JSON.stringify(backup));
  await client.lTrim(backupKey(result.category.id), 0, 9);
  // 2. term fields
  const faqWritable = before.faq !== null && before.faq !== undefined && payload.faq.length > 0;
  const body: Record<string, unknown> = { description: faqWritable ? payload.descriptionWithoutFaq : payload.description };
  const meta: Record<string, string> = {};
  if (before.excerptWritable) meta[EXCERPT_META] = payload.excerpt;
  if (faqWritable) meta[FAQ_META] = JSON.stringify(payload.faq);
  // the store registers the Rank Math fields on product_cat (caravansanat-core 0.68.10): one write for everything
  if (before.rankMathWritable) Object.assign(meta, payload.rankMath);
  if (Object.keys(meta).length) body.meta = meta;
  const t = await wpSend<{ description?: string; meta?: Record<string, unknown> }>(`/wp-json/wp/v2/product_cat/${payload.termId}`, body);
  if (t.status !== 200) throw new Error(`نوشتن دسته ناموفق بود: ${t.error ?? t.status}`);
  // 3. Rank Math (separately only when the term does not take it)
  const rmInTerm = before.rankMathWritable && String(t.data?.meta?.rank_math_title ?? '') === payload.rankMath.rank_math_title;
  const rm = rmInTerm ? { status: 200, error: undefined } : await wpSend<unknown>('/wp-json/rankmath/v1/updateMeta', { objectType: 'term', objectID: payload.termId, meta: payload.rankMath });
  // 4. verify from the write's own answer (the REST update returns the saved term), without another read
  const savedMeta = t.data?.meta && !Array.isArray(t.data.meta) ? t.data.meta : {};
  const after = { description: String(t.data?.description ?? ''), excerpt: EXCERPT_META in savedMeta ? String(savedMeta[EXCERPT_META] ?? '') : null };
  const entry = {
    at: new Date().toISOString(),
    categoryId: result.category.id,
    name: result.category.name,
    termId: payload.termId,
    resultId: result.resultId,
    descriptionWritten: after.description.length > 0,
    excerptWritten: before.excerptWritable ? after.excerpt === payload.excerpt : false,
    rankMath: rm.status === 200 ? 'ok' : `HTTP ${rm.status}: ${rm.error ?? ''}`,
    faq: faqWritable ? payload.faq.length : 0,
  };
  await client.lPush('publish:log', JSON.stringify(entry));
  await client.lTrim('publish:log', 0, 999);
  return { ...entry, links: payload.links };
}

/** Put back what the category had before the last publish (newest backup). */
export async function rollbackCategory(categoryId: string) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const raw = await client.lIndex(backupKey(categoryId), 0);
  if (!raw) throw new Error('پشتیبانی برای این دسته نیست.');
  const b = JSON.parse(raw) as Backup;
  const body: Record<string, unknown> = { description: b.before.description };
  const meta: Record<string, string> = {};
  if (b.before.excerptWritable && b.before.excerpt !== null) meta[EXCERPT_META] = b.before.excerpt;
  if (b.before.faq !== null && b.before.faq !== undefined) meta[FAQ_META] = b.before.faq;
  if (Object.keys(meta).length) body.meta = meta;
  const t = await wpSend<unknown>(`/wp-json/wp/v2/product_cat/${b.termId}`, body);
  if (t.status !== 200) throw new Error(`برگرداندن دسته ناموفق بود: ${t.error ?? t.status}`);
  // Rank Math: the category used the theme template before (no custom title) → empty values bring the template back
  const wasTemplate = !b.before.pageTitle || /^بایگانی/.test(b.before.pageTitle);
  const rm = await wpSend<unknown>('/wp-json/rankmath/v1/updateMeta', {
    objectType: 'term',
    objectID: b.termId,
    meta: wasTemplate ? { rank_math_title: '', rank_math_description: '' } : { rank_math_title: b.before.pageTitle ?? '', rank_math_description: b.before.pageDescription ?? '' },
  });
  await client.lPop(backupKey(categoryId));
  const entry = { at: new Date().toISOString(), categoryId, termId: b.termId, rollback: true, rankMath: rm.status === 200 ? 'ok' : `HTTP ${rm.status}` };
  await client.lPush('publish:log', JSON.stringify(entry));
  return entry;
}

export async function publishLog(limit = 50) {
  const client = await kv();
  if (!client) return [];
  return (await client.lRange('publish:log', 0, limit - 1)).map(x => JSON.parse(x));
}

export const storeUrl = storeBaseUrl;

/**
 * Internal links refresh (weekly, and after big additions): rebuild only the description of a published category —
 * in-text links and the related-categories list now see categories added since it was published. Categories whose
 * description is empty (never published, or held) are left alone; an unchanged description is not written.
 */
/**
 * What the links refresh would write for one category: the new description (and the store term id), or why nothing
 * is to be written. Reads the current page (a read clears no cache); the write goes in a batch (see relink.ts).
 */
export async function relinkPlan(result: ContentResult): Promise<{ kind: 'write'; termId: number; html: string } | { kind: 'same' | 'unpublished' | 'missing' }> {
  await import('./merged').then(m => m.ensureMerged()).catch(() => undefined);
  const cat = getCategory(result.category.id);
  if (!cat) return { kind: 'missing' };
  const term = await findTermId(cat.slug);
  if (!term) return { kind: 'missing' };
  const t = await wpGet<{ description?: string; meta?: Record<string, unknown> }>(`/wp-json/wp/v2/product_cat/${term.id}?context=edit&_fields=description,meta`);
  if (t.status !== 200) throw new Error(`خواندن دسته ناموفق بود: ${t.error ?? t.status}`);
  const current = (t.data?.description ?? '').trim();
  if (current.length < 200) return { kind: 'unpublished' };
  // where the store keeps the FAQ in its own field, publishing wrote the guide without it: the refresh does the same
  const meta = t.data?.meta && !Array.isArray(t.data.meta) ? t.data.meta : {};
  const split = descriptionHtml(result, { splitFaq: true });
  const html = FAQ_META in meta && split.faq.length ? split.html : descriptionHtml(result).html;
  if (html === current) return { kind: 'same' };
  const client = await kv();
  if (client) {
    await client.lPush(`relink:backup:${result.category.id}`, JSON.stringify({ at: new Date().toISOString(), termId: term.id, description: current }));
    await client.lTrim(`relink:backup:${result.category.id}`, 0, 0); // newest only (28 Dec 2026)
  }
  return { kind: 'write', termId: term.id, html };
}

export async function relinkCategory(result: ContentResult): Promise<'updated' | 'same' | 'unpublished' | 'missing'> {
  const plan = await relinkPlan(result);
  if (plan.kind !== 'write') return plan.kind;
  const w = await wpSend(`/wp-json/wp/v2/product_cat/${plan.termId}`, { description: plan.html });
  if (w.status !== 200) throw new Error(`نوشتن دسته ناموفق بود: ${w.error ?? w.status}`);
  return 'updated';
}
