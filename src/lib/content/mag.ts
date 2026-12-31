/**
 * Blog subdomain (blog.caravansanat.com, 2026-12): new informational articles from the «سایت‌های اطلاعاتی» sheet
 * (data/mag-articles.json.gz: site, title, intent, store categories, real searches) are written by Negaresh and saved
 * in WordPress as the `cs_mag` post type (served on the subdomain; the 558 old posts stay on the main site).
 * - the store's categories are linked inline (absolute caravansanat.com addresses); the template draws the
 *   «خرید از کاروان صنعت» box from meta cs_mag_shop_cat, so the article carries no related box of its own;
 * - the FAQ goes to meta cs_mag_faq (the template renders it with FAQPage schema), not into the body;
 * - topics: one mag_topic per sheet «site» (created when missing).
 * A run is a background queue in Redis (one at a time); `status` draft for review, publish later.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { markdownToSafeHtml } from '@/lib/markdown-renderer';
import { createExecutionContext, generateText } from '@/lib/humanizer';
import { usageSummary } from '@/lib/usage-ledger';
import { linkPost } from './blog';
import { DEFAULT_DRAFT_MODEL } from './pipeline';
import { fetchProductData } from './site';
import { allKnownBrands, findCategory, findCategoryByName, norm, searchCategories, type Category } from './taxonomy';
import { kv } from './store';
import { wpGet, wpSend } from './wp';

export interface MagRow { row: number; site: string; area: string; title: string; intent: string; shop: string[]; q: string[] }
const K = { queue: 'mag:queue', state: 'mag:state', log: 'mag:log', lock: 'mag:lock', done: 'mag:done', drafts: 'mag:drafts', publishDaily: 'mag:publishDaily' };
const FORBID = /(?<![\u0600-\u06FF])(نمایندگی|نماینده رسمی|اورجینال|تخفیف|گارانتی|ضمانت|تضمین|تومان|ریال|همان روز|(?:نمایندگی|فروش(?:نده|گاه)?|عامل|ارسال|تحویل|پیک|خرید)[‌\s]+(?:مجاز|فوری))(?![\u0600-\u06FF])/;
/** «بهترین» as the store's own claim (people's «بهترین … کدام است؟» is allowed as a heading or FAQ). */
export const SELF_CLAIM = /(کاروان[^.\n]{0,40}بهترین|بهترین[‌\s](قیمت|فروشگاه|فروشنده|کیفیت[‌\s]بازار)|بهترین[‌\s]انتخاب[‌\s]برای[‌\s]شما)/;
/** Words the text must not repeat: replaced in place (no new draft). Pure. */
export function softenBanned(s: string): string {
  return s
    .replace(/(?<![\u0600-\u06FF])ارزان[‌\s]?ترین(?![\u0600-\u06FF])/g, 'مقرون‌به‌صرفه‌ترین')
    .replace(/(?<![\u0600-\u06FF])اورجینال(?![\u0600-\u06FF])/g, 'اصلی');
}

let rowsCache: MagRow[] | null = null;
export function magRows(): MagRow[] {
  rowsCache ??= JSON.parse(gunzipSync(readFileSync(path.join(process.cwd(), 'data', 'mag-articles.json.gz'))).toString('utf8')) as MagRow[];
  return rowsCache;
}

/** The phrase the page is about: the first search (the sheet lists them by demand) unless it is long, else the title. Pure. */
export function mainQuery(r: Pick<MagRow, 'q' | 'title'>): string {
  const q = usableSearches(r.q).find(x => x.split(/\s+/).length <= 6) ?? usableSearches(r.q)[0];
  return (q ?? r.title).trim();
}

/** Searches the page cannot or should not answer: other sites' names, videos, files, downloads. Pure. */
const NAV = /(نی[‌\s]?نی[‌\s]?سایت|دیجی[‌\s]?کالا|آپارات|ترب|باسلام|دیوار|ویکی[‌\s]?پدیا|دانلود|فایل[‌\s]?صوتی|فیلم|ویدیو|ویدئو|\bpdf\b|\bapk\b|canales)/i;
export function usableSearches(q: string[]): string[] {
  return q.filter(x => !NAV.test(x));
}

/** A short clean address from the main search: letters, digits and dashes, at most 6 words (WordPress cut long titles mid-word). Pure. */
export function magSlug(text: string): string {
  return text
    .replace(/[\u200c]/g, '-')
    .replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join('-')
    .replace(/-+/g, '-')
    .toLowerCase();
}

const SITE_TOPIC = (site: string) => site.replace(/^[\d۰-۹]+\.\s*سایت\s*/, '').replace(/\s*\(.*\)$/, '').trim() || 'عمومی';

const WRITE_SYSTEM = `تو نویسندهٔ فنی «مجلهٔ کاروان صنعت» هستی (تجهیزات تأسیسات، صنعتی، خودرو، خانه و کشاورزی) و فارسی روان و دقیق با نیم‌فاصلهٔ درست می‌نویسی.
هدف: این صفحه باید برای همهٔ جست‌وجوهای داده‌شده در گوگل جواب باشد.
قواعد ساختار (اجباری):
- تیتر # و «عنوان سئو» با «عبارت اصلی» شروع شوند (همان عبارت یا شکل طبیعی آن).
- مقدمهٔ ۲ تا ۳ جمله‌ای که در جملهٔ اول مستقیم جواب عبارت اصلی را می‌دهد.
- جست‌وجوها را اول گروه کن: عبارت‌هایی که فقط در جمع/مفرد، ترتیب کلمه، «ی/ها»، نوشتار (موی/موهای، درب بازکن/دربازکن) یا یک جزء کوچک (۱ یا ۲ طبقه، ۴ یا ۶ سیم، مدل خودرو) فرق دارند یک گروه‌اند.
- هر گروه یک تیتر ## طبیعی و خوانا دارد (یک جملهٔ فارسی، نه فهرست عبارت‌ها). گونه‌های گروه در متن همان بخش، یک جدول یا تیترهای ### می‌آیند. حداکثر ۱۰ تیتر ##.
- تیتر هرگز فهرست عبارت با «/» یا تکرار یک عبارت با «و» نیست (غلط: «فاکتور فروش خام اکسل و فاکتور فروش اکسل خام»؛ درست: «فاکتور فروش خام در اکسل»).
- جست‌وجوهای سؤالی (چرا، چطور، چگونه، کجا، کدام، چیست، چیکار، چقدر) تیتر سؤالی یا سؤال متداول می‌شوند.
- زیر هر تیتر، جملهٔ اول (حداکثر ۵۰ کلمه) مستقیم و کامل جواب همان تیتر است؛ توضیح بیشتر بعد از آن.
- هر جا مقایسه یا مشخصات هست جدول Markdown؛ برای «how-to» و «fix» مراحل شماره‌دار و نکته‌های ایمنی.
- در آخر «## سؤالات متداول» با ۴ تا ۸ سؤال: هر سؤال «### …» با عبارت جست‌وجو و پاسخ ۲ تا ۳ جمله‌ای زیرش.
- پاراگراف‌ها کوتاه. بخش «نتیجه‌گیری» ننویس.
قواعد محتوا:
- آموزشی و کاربردی، نه متن فروش. فقط دانش جاافتاده و مطمئن؛ هر جا مطمئن نیستی کلی بنویس و عدد، استاندارد یا مشخصهٔ دقیق نساز.
- برند و مشخصه فقط از «داده‌های فروشگاه» یا برندهایی که در عنوان و جست‌وجوها آمده؛ برند دیگری نام نبر.
- «بهترین» فقط به‌عنوان سؤال کاربر (مثلاً «## بهترین مارک … کدام است؟») مجاز است و جوابش با معیار انتخاب و معرفی بی‌طرفانهٔ گزینه‌ها برای کاربردهای مختلف است، نه یک برند به‌عنوان «بهترین». هیچ‌وقت کاروان صنعت یا کالایش را «بهترین» نخوان.
- ممنوع: قیمت، تخفیف، موجودی، «تضمین»، «گارانتی»، «نمایندگی»، «رسمی»، «اورجینال» و هر ادعای مطلق. «مجاز» و «فوری» فقط در معنی فنی (ولتاژ مجاز، فشار مجاز، اقدام فوری در خطر)؛ هرگز «فروشندهٔ مجاز»، «ارسال فوری» و مانند آن.
- در خط آخر، جدا از متن، این دو خط را بنویس:
عنوان سئو: (حداکثر ۶۰ نویسه، با عبارت اصلی شروع شود)
توضیح متا: (۱۲۰ تا ۱۵۵ نویسه)`;

const INTENT: Record<string, string> = {
  'how-to': 'راهنمای مرحله‌به‌مرحلهٔ انجام کار',
  fix: 'علت‌یابی و رفع مشکل',
  choose: 'راهنمای انتخاب و خرید آگاهانه (بدون قیمت)',
  compare: 'مقایسهٔ گزینه‌ها با جدول',
  explain: 'توضیح اینکه چیست و چطور کار می‌کند',
  health: 'نکته‌های سلامت و ایمنی، محتاط و بدون توصیهٔ درمانی قطعی',
  info: 'اطلاعات کاربردی',
  other: 'مقالهٔ کاربردی',
};

/** Markdown → title, body (without FAQ and the trailing meta lines), FAQ pairs, SEO title and description. Pure. */
export function splitArticle(md: string) {
  const seoTitle = (md.match(/^\s*عنوان سئو\s*[:：]\s*(.+)$/m)?.[1] ?? '').trim();
  const seoDesc = (md.match(/^\s*توضیح متا\s*[:：]\s*(.+)$/m)?.[1] ?? '').trim();
  let text = md.replace(/^\s*(عنوان سئو|توضیح متا)\s*[:：].*$/gm, '').trim();
  const title = (text.match(/^#\s+(.+)$/m)?.[1] ?? '').trim();
  text = text.replace(/^#\s+.+$/m, '').trim();
  const faq: Array<{ q: string; a: string }> = [];
  const at = text.search(/^##\s+(سؤالات|سوالات|پرسش‌های)\s*متداول.*$/m);
  if (at >= 0) {
    const tail = text.slice(at).replace(/^##.*$/m, '');
    for (const part of tail.split(/^###\s+/m).slice(1)) {
      const [q, ...rest] = part.split('\n');
      const a = rest.join('\n').replace(/\n##[\s\S]*$/, '').trim();
      if (q.trim() && a) faq.push({ q: q.trim().replace(/[*_]/g, ''), a: a.replace(/\s+/g, ' ') });
    }
    text = text.slice(0, at).trim();
  }
  return { title, body: text, faq: faq.slice(0, 8), seoTitle: seoTitle.slice(0, 65), seoDesc: seoDesc.slice(0, 160) };
}

/** Remove the related-products box that linkPost adds (the template has its own). Pure. */
/**
 * Sentences with a banned word or a «بهترین» self-claim are cut (no second model call; owner, 30 Dec 2026): headings and
 * table rows keep their other words, list items and FAQ items with it go. Pure.
 */
export function stripBanned<T extends { title: string; body: string; faq: Array<{ q: string; a: string }>; seoTitle: string; seoDesc: string }>(p: T): T {
  const BAD = new RegExp(`${FORBID.source}|${SELF_CLAIM.source}`, 'u');
  const BAD_G = new RegExp(BAD.source, 'gu');
  if (!BAD.test([p.title, p.body, p.faq.map(f => `${f.q} ${f.a}`).join(' '), p.seoTitle, p.seoDesc].join('\n'))) return p;
  const cut = (t: string) => t.replace(BAD_G, '').replace(/\s{2,}/g, ' ').replace(/\s+([،.؟!])/g, '$1').trim();
  const prose = (t: string) => t.split(/(?<=[.!؟?])\s+/).filter(x => !BAD.test(x)).join(' ');
  const body = p.body
    .split('\n')
    .map(line => {
      if (!BAD.test(line)) return line;
      if (/^\s*(\||#)/.test(line)) return cut(line);
      if (/^\s*([-*]|\d+[.)])\s/.test(line)) return '';
      const x = prose(line);
      return BAD.test(x) ? cut(x) : x;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const short = (t: string) => (BAD.test(t) ? (prose(t) && !BAD.test(prose(t)) ? prose(t) : cut(t)) : t);
  return { ...p, title: cut(p.title), seoTitle: cut(p.seoTitle), seoDesc: short(p.seoDesc), body, faq: p.faq.filter(f => !BAD.test(`${f.q} ${f.a}`)) };
}

const dropBox = (html: string) => html.replace(/\n*<!-- negaresh:related -->[\s\S]*?<!-- \/negaresh:related -->/g, '');

let editorId: number | null | undefined;
/** WordPress user «negaresh» (تحریریه کاروان صنعت): articles are saved under it whatever account Negaresh signs in with. */
async function editor(): Promise<number | null> {
  if (editorId !== undefined) return editorId;
  const r = await wpGet<Array<{ id: number; slug: string }>>(`/wp-json/wp/v2/users?search=negaresh&context=edit&_fields=id,slug`);
  editorId = (r.data ?? []).find(u => u.slug === 'negaresh')?.id ?? null;
  return editorId;
}

const topicIds = new Map<string, number>();
async function topicId(name: string): Promise<number | undefined> {
  if (topicIds.has(name)) return topicIds.get(name);
  const found = await wpGet<Array<{ id: number; name: string }>>(`/wp-json/wp/v2/mag_topic?search=${encodeURIComponent(name)}&per_page=20&_fields=id,name`);
  let id = (found.data ?? []).find(t => norm(t.name.replace(/&amp;/g, '&')) === norm(name))?.id;
  if (!id) {
    const made = await wpSend<{ id: number }>('/wp-json/wp/v2/mag_topic', { name });
    id = made.data?.id;
  }
  if (id) topicIds.set(name, id);
  return id;
}

export async function writeMag(r: MagRow, opts: { status?: 'draft' | 'publish'; ctx?: ReturnType<typeof createExecutionContext> } = {}) {
  const cat = storeCategory(r);
  let store = '';
  if (cat?.slug) {
    const data = await fetchProductData(cat.slug, allKnownBrands()).catch(() => null);
    if (data && data.total > 0) {
      const brands = data.brands.slice(0, 8).map(b => b.brand).join('، ');
      store = `داده‌های فروشگاه (دستهٔ «${cat.name}»، ${data.total} محصول):\n- نمونهٔ نام محصولات: ${data.names.slice(0, 10).join('؛ ')}${brands ? `\n- برندها: ${brands}` : ''}`;
    }
  }
  const target = r.q.length >= 15 ? 1600 : r.q.length >= 6 ? 1200 : 900;
  const ctx = opts.ctx ?? createExecutionContext();
  const ask = async () =>
    generateText(
      [
        { role: 'system', content: WRITE_SYSTEM },
        {
          role: 'user',
          content: `موضوع: «${r.title}» — نوع مقاله: ${INTENT[r.intent] ?? INTENT.other}. حدود ${target} کلمه.
عبارت اصلی: «${mainQuery(r)}»
جست‌وجوهای واقعی گوگل (هرکدام تیتر خودش یا یک سؤال متداول با همان عبارت؛ هم‌معنی‌ها کنار هم):
${usableSearches(r.q).slice(0, 25).map(q => `- ${q}`).join('\n')}
${store ? `\n${store}\n` : ''}`,
        },
      ],
      { model: DEFAULT_DRAFT_MODEL(), maxTokens: 9000, temperature: 0.4, stage: 'content-draft', useFallback: false },
      ctx,
    );
  let parts = stripBanned(splitArticle(softenBanned(await ask())));
  if (!parts.title || parts.body.split(/\s+/).length < 300) parts = stripBanned(splitArticle(softenBanned(await ask())));
  const issues: string[] = [];
  if (!parts.title) issues.push('عنوان ندارد');
  if (parts.body.split(/\s+/).length < 300) issues.push('متن کوتاه است');
  const all = [parts.title, parts.body, parts.faq.map(f => `${f.q} ${f.a}`).join(' '), parts.seoTitle, parts.seoDesc].join('\n');
  const bad = all.match(FORBID)?.[0];
  if (bad) issues.push(`کلمهٔ ممنوع: ${bad}`);
  const claim = all.match(SELF_CLAIM)?.[0];
  if (claim) issues.push(`ادعای «بهترین»: ${claim}`);
  const linked = linkPost(markdownToSafeHtml(parts.body), parts.title);
  const html = `<!-- negaresh:mag row=${r.row} -->\n${dropBox(linked.html)}`;
  const topic = await topicId(SITE_TOPIC(r.site));
  const seoTitle = parts.seoTitle || parts.title.slice(0, 60);

  const status = issues.length ? 'draft' : opts.status ?? 'draft';
  const author = await editor();
  const body: Record<string, unknown> = {
    title: parts.title,
    slug: magSlug(mainQuery(r)),
    content: html,
    status,
    ...(topic ? { mag_topic: [topic] } : {}),
    ...(author ? { author } : {}),
    meta: {
      rank_math_title: seoTitle,
      rank_math_description: parts.seoDesc,
      rank_math_focus_keyword: mainQuery(r).slice(0, 80),
      cs_mag_faq: parts.faq, // the store registers it as an array of {q, a} objects
      ...(cat?.slug ? { cs_mag_shop_cat: cat.slug } : {}),
    },
  };
  const w = await wpSend<{ id: number; link: string }>('/wp-json/wp/v2/cs_mag', body);
  if ((w.status !== 201 && w.status !== 200) || !w.data?.id) throw new Error(`ذخیرهٔ مقاله ناموفق بود (${w.status}): ${w.error ?? ''}`);
  return { id: w.data.id, link: w.data.link, status, title: parts.title, words: parts.body.split(/\s+/).length, faq: parts.faq.length, links: linked.inline.map(t => t.name), shopCat: cat?.name ?? null, issues };
}

/** Titles of the main site's blog posts (the new articles must not repeat them). */
async function oldPostTitles(): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await wpGet<Array<{ title: { rendered: string } }>>(`/wp-json/wp/v2/posts?per_page=100&page=${page}&_fields=title`);
    if (r.status !== 200 || !Array.isArray(r.data)) break;
    out.push(...r.data.map(p => p.title.rendered));
    if (r.data.length < 100) break;
  }
  return out;
}

const tokens = (s: string) => new Set(norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w.length > 2));
/** Share of the smaller title's words found in the other (0..1). Pure. */
export function overlap(a: string, b: string): number {
  return share(tokens(a), tokens(b));
}
function share(x: Set<string>, y: Set<string>): number {
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

/** Pilot pick: per site the rows with the most searches and a store category, not repeating an old post. */
/** Topics kept out for now (owner, 28 Dec 2026): lifestyle site and health/beauty areas. */
export const OUT_OF_SCOPE = { sites: /خانه، خوراک و سبک زندگی/, areas: /پزشکی و سلامت|آرایشی و بهداشتی/ };
export function inScope(r: Pick<MagRow, 'site' | 'area'>): boolean {
  return !OUT_OF_SCOPE.sites.test(r.site) && !OUT_OF_SCOPE.areas.test(r.area);
}

export function pickPilot(rows: MagRow[], old: string[], perSite = 2, done: Set<number> = new Set(), limit = 20, keep?: Set<number>): MagRow[] {
  const oldT = old.map(tokens);
  const bySite = new Map<string, MagRow[]>();
  for (const r of rows) {
    if (done.has(r.row) || !r.shop.length || r.site.startsWith('تعیین') || NAV.test(r.title) || !inScope(r) || (keep && !keep.has(r.row))) continue;
    const rt = tokens(r.title);
    if (oldT.some(t => share(t, rt) >= 0.6)) continue;
    bySite.set(r.site, [...(bySite.get(r.site) ?? []), r]);
  }
  const chosen: MagRow[][] = [];
  const out: MagRow[] = [];
  for (const list of bySite.values()) {
    const mine: MagRow[] = [];
    const intents = new Set<string>();
    for (const r of [...list].sort((a, b) => b.q.length - a.q.length)) {
      if (mine.length >= perSite) break;
      if (intents.has(r.intent)) continue; // different kinds of article per site
      if ([...out, ...mine].some(x => overlap(x.title, r.title) >= 0.5)) continue; // two of ours on one search
      intents.add(r.intent);
      mine.push(r);
    }
    chosen.push(mine);
    out.push(...mine);
  }
  // round-robin over sites, so a limit keeps every site in
  const robin: MagRow[] = [];
  for (let i = 0; robin.length < out.length; i++) for (const mine of chosen) if (mine[i]) robin.push(mine[i]);
  return robin.slice(0, limit);
}

/**
 * Bulk pick (owner, 30 Dec 2026: every screened topic written as a draft): screened keep rows not written yet, in scope,
 * not repeating an old post or each other (same site, title overlap ≥ 0.5), most-searched first, sites in turn.
 */
export function pickBulk(rows: MagRow[], old: string[], done: Set<number>, keep: Set<number>, limit: number): MagRow[] {
  const oldT = old.map(tokens);
  // Rows already written hold their topic: a later pick must not repeat them either.
  const taken = new Map<string, Set<string>[]>();
  for (const r of rows) if (done.has(r.row)) taken.set(r.site, [...(taken.get(r.site) ?? []), tokens(r.title)]);
  const bySite = new Map<string, Array<{ r: MagRow; t: Set<string> }>>();
  for (const r of [...rows].sort((a, b) => b.q.length - a.q.length)) {
    if (done.has(r.row) || !keep.has(r.row) || r.site.startsWith('تعیین') || NAV.test(r.title) || !inScope(r)) continue;
    const t = tokens(r.title);
    if (oldT.some(o => share(o, t) >= 0.6)) continue;
    const list = bySite.get(r.site) ?? [];
    if (list.some(x => share(x.t, t) >= 0.5) || (taken.get(r.site) ?? []).some(x => share(x, t) >= 0.5)) continue;
    list.push({ r, t });
    bySite.set(r.site, list);
  }
  const lists = [...bySite.values()];
  const out: MagRow[] = [];
  for (let i = 0; out.length < limit && lists.some(l => l[i]); i++) for (const l of lists) if (l[i] && out.length < limit) out.push(l[i].r);
  return out;
}

const g = globalThis as { __negareshMag?: { running: boolean } };
const flag = (g.__negareshMag ??= { running: false });

export async function startMag(opts: { rows?: number[]; pilot?: number; limit?: number; bulk?: boolean; status?: 'draft' | 'publish'; concurrency?: number; maxUsd?: number; label?: string }) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const st = await client.get(K.state);
  if (st && ['running'].includes(JSON.parse(st).status)) throw new Error('یک اجرای مجله هنوز باز است.');
  const all = magRows();
  const done = new Set((await client.sMembers(K.done)).map(Number));
  let pick: MagRow[];
  if (opts.rows?.length) {
    const want = new Set(opts.rows);
    pick = all.filter(r => want.has(r.row));
  } else if (opts.bulk) {
    const screen = await client.hGetAll('mag:screen');
    const keep = new Set(Object.entries(screen).filter(([, v]) => v === 'keep').map(([k]) => Number(k)));
    pick = pickBulk(all, await oldPostTitles(), done, keep, Math.min(8000, opts.limit ?? 500));
  } else {
    const screen = await client.hGetAll('mag:screen');
    const keep = Object.keys(screen).length ? new Set(Object.entries(screen).filter(([, v]) => v === 'keep').map(([k]) => Number(k))) : undefined;
    pick = pickPilot(all, await oldPostTitles(), opts.pilot ?? 2, done, opts.limit ?? 20, keep);
  }
  await client.del([K.queue, K.log]);
  if (pick.length) await client.rPush(K.queue, pick.map(r => JSON.stringify(r)));
  const state = { id: new Date().toISOString(), label: opts.label ?? 'مجله', status: 'running', publish: opts.status === 'publish', concurrency: Math.max(1, Math.min(24, opts.concurrency ?? 4)), maxUsd: Math.max(0.05, Math.min(40, opts.maxUsd ?? 1)), total: pick.length, done: 0, saved: 0, held: 0, failed: 0, spentUsd: 0 };
  await client.set(K.state, JSON.stringify(state));
  void runMag();
  return { ...state, rows: pick.map(r => ({ row: r.row, site: r.site, title: r.title, intent: r.intent })) };
}

/** Stop the open run: workers finish the article in hand, the rest of the queue is dropped (rows stay unwritten). */
export async function stopMag() {
  const client = await kv();
  if (!client) return null;
  const st = await client.get(K.state);
  if (!st) return null;
  const s = JSON.parse(st);
  if (s.status === 'running') s.status = 'stopped';
  await client.set(K.state, JSON.stringify(s));
  await client.del(K.queue);
  return s;
}

export async function magStatus() {
  const client = await kv();
  if (!client) return null;
  const st = await client.get(K.state);
  if (st && JSON.parse(st).status === 'running' && !flag.running && !(await client.get(K.lock))) void runMag();
  return { running: flag.running, state: st ? JSON.parse(st) : null, drafts: await client.lLen(K.drafts), publishDaily: Number((await client.get(K.publishDaily)) ?? 0), queued: await client.lLen(K.queue), log: (await client.lRange(K.log, 0, 49)).map(l => JSON.parse(l)), done: await client.sCard(K.done) };
}

async function runMag() {
  if (flag.running) return;
  const client = await kv();
  if (!client) return;
  if (!(await client.set(K.lock, '1', { NX: true, EX: 120 }))) return;
  flag.running = true;
  const renew = setInterval(() => void client.expire(K.lock, 120).catch(() => undefined), 40_000);
  try {
    const read = async () => JSON.parse((await client.get(K.state)) ?? '{}');
    const worker = async () => {
      for (;;) {
        const s = await read();
        if (s.status !== 'running') return;
        if (s.spentUsd >= s.maxUsd) {
          s.status = 'paused';
          await client.set(K.state, JSON.stringify(s));
          return;
        }
        const raw = await client.lPop(K.queue);
        if (!raw) return;
        const r = JSON.parse(raw) as MagRow;
        const ctx = createExecutionContext();
        const entry: Record<string, unknown> = { at: new Date().toISOString(), row: r.row, title: r.title };
        let outcome = 'failed';
        try {
          const out = await writeMag(r, { status: s.publish ? 'publish' : 'draft', ctx });
          Object.assign(entry, out);
          outcome = out.issues.length ? 'held' : 'saved';
          await client.sAdd(K.done, String(r.row));
          if (outcome === 'saved' && out.status === 'draft') await client.rPush(K.drafts, String(out.id));
        } catch (error) {
          entry.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        }
        const usd = Number((usageSummary(ctx.runId) as { knownCostUsd?: number }).knownCostUsd ?? 0);
        entry.outcome = outcome;
        entry.usd = Number(usd.toFixed(5));
        const cur = await read();
        cur.done += 1;
        cur[outcome] = (cur[outcome] ?? 0) + 1;
        cur.spentUsd = Number((cur.spentUsd + usd).toFixed(5));
        await client.set(K.state, JSON.stringify(cur));
        await client.lPush(K.log, JSON.stringify(entry));
        await client.lTrim(K.log, 0, 499);
      }
    };
    const s = await read();
    await Promise.all(Array.from({ length: s.concurrency ?? 4 }, () => worker()));
    const end = await read();
    if (end.status === 'running' && (await client.lLen(K.queue)) === 0) {
      end.status = 'done';
      await client.set(K.state, JSON.stringify(end));
    }
  } finally {
    clearInterval(renew);
    flag.running = false;
    await client.del(K.lock).catch(() => undefined);
  }
}

/** Move cs_mag posts to WordPress's trash (not a permanent delete; restorable from the trash). */
export async function trashMag(ids: number[]) {
  const out: Array<{ id: number; ok: boolean; error?: string }> = [];
  const client = await kv();
  for (const id of ids) {
    // a trashed post must never be «published» back by the daily run
    if (client) await client.lRem(K.drafts, 0, String(id));
    // WordPress REST method override; without force=true a DELETE moves the post to the trash
    const r = await wpSend<unknown>(`/wp-json/wp/v2/cs_mag/${id}?_method=DELETE`, {});
    out.push({ id, ok: r.status === 200, ...(r.status === 200 ? {} : { error: `${r.status} ${r.error ?? ''}` }) });
  }
  return out;
}

/** Every cs_mag draft: id, title, slug, date (for finding duplicates). */
export async function magDraftList() {
  const out: Array<{ id: number; title: string; slug: string; date: string }> = [];
  for (let page = 1; page <= 60; page++) {
    const r = await wpGet<Array<{ id: number; slug: string; date: string; title: { raw?: string; rendered?: string } }>>(`/wp-json/wp/v2/cs_mag?status=draft&context=edit&per_page=100&page=${page}&_fields=id,slug,date,title`);
    if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) break;
    for (const d of r.data) out.push({ id: d.id, title: d.title.raw ?? d.title.rendered ?? '', slug: decodeURIComponent(d.slug), date: d.date });
    if (r.data.length < 100) break;
  }
  return out;
}

/** Publish (or unpublish) cs_mag posts by id. */
export async function setMagStatus(ids: number[], status: 'publish' | 'draft') {
  const out: Array<{ id: number; ok: boolean; link?: string; error?: string }> = [];
  for (const id of ids) {
    const r = await wpSend<{ id: number; link: string; status: string }>(`/wp-json/wp/v2/cs_mag/${id}`, { status });
    out.push({ id, ok: r.status === 200 && r.data?.status === status, ...(r.data?.link ? { link: r.data.link } : {}), ...(r.status === 200 ? {} : { error: `${r.status} ${r.error ?? ''}` }) });
  }
  return out;
}

/**
 * Screening before writing (owner, 28 Dec 2026): a topic is written only when it can bring a buyer to the store —
 * its store category (when it has one) has at least MIN_PRODUCTS (1) product and the model judges the searcher a likely buyer or user of
 * such goods (not homework, entertainment or a test). Verdicts in Redis hash mag:screen (row → keep|skip:reason).
 */
const MIN_PRODUCTS = 1; // 5 until 28 Dec 2026: the crawl is filling small categories
/**
 * The store category a sheet row points to. The sheet's «صفحهٔ فروشگاه» holds names («منبع اگزوز بلوچی»,
 * «برف پاک کن | کوییک | عقب»), never ids: numbers like «405» are car models, not taxonomy ids. Exact name first,
 * else the categories whose name contains the term (the biggest wins); the first term, then the first two together.
 */
export function storeCategory(r: Pick<MagRow, 'shop'>): Category | null {
  const terms = r.shop.map(x => x.trim()).filter(x => x.length >= 3 && !/^[\d۰-۹\s.\-]+$/.test(x));
  // the other terms only narrow the first («لنت ترمز | X50»); alone they are models or brands («اروند», «تیبا»)
  const tries = [terms.slice(0, 2).join(' '), terms[0]].filter((x, i, a) => x && a.indexOf(x) === i);
  for (const t of tries) {
    const exact = findCategoryByName(t);
    if (exact && exact.products > 0) return exact;
    const near = searchCategories(t, { hasProducts: true, limit: 5 })[0];
    if (near) return near;
  }
  return null;
}
export function storeLink(r: MagRow): { name: string; products: number } | null {
  const c = storeCategory(r);
  return c ? { name: c.name, products: c.products } : null;
}

export async function screenMag(opts: { limit?: number; redoRule?: boolean } = {}) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  if (opts.redoRule) {
    const prev = await client.hGetAll('mag:screen');
    const ruled = Object.entries(prev).filter(([, v]) => /^skip:(بدون دستهٔ فروشگاه|دسته کم‌کالا)/.test(v)).map(([k]) => k);
    for (let i = 0; i < ruled.length; i += 500) await client.hDel('mag:screen', ruled.slice(i, i + 500));
  }
  const seen = await client.hGetAll('mag:screen');
  const todo: MagRow[] = [];
  let skippedRule = 0;
  for (const r of magRows()) {
    if (seen[String(r.row)] || !inScope(r) || r.site.startsWith('تعیین')) continue;
    const link = storeLink(r);
    // no store category: the model still judges it (the shop box falls back to the topic's category)
    if ((link && link.products < MIN_PRODUCTS) || NAV.test(r.title)) {
      await client.hSet('mag:screen', String(r.row), `skip:${NAV.test(r.title) ? 'فایل/فیلم' : `دسته کم‌کالا (${link?.products ?? 0})`}`);
      skippedRule++;
      continue;
    }
    todo.push(r);
  }
  const batch = todo.slice(0, opts.limit ?? 4000);
  let kept = 0;
  let skipped = 0;
  const parts: MagRow[][] = [];
  for (let i = 0; i < batch.length; i += 60) parts.push(batch.slice(i, i + 60));
  const one = async (part: MagRow[]) => {
    const list = part.map((r, j) => `${j + 1}. ${r.title} — دستهٔ فروشگاه: ${storeLink(r)?.name ?? '-'}`).join('\n');
    const ans = await generateText(
      [
        { role: 'system', content: 'تو ویراستار مجلهٔ «کاروان صنعت» هستی؛ فروشگاهی برای تجهیزات تأسیسات، صنعتی، خودرو، برق، ابزار، لوازم خانگی، اداری و کشاورزی. برای هر موضوع بگو آیا کسی که آن را جست‌وجو می‌کند احتمالاً کالای همان دستهٔ فروشگاه را می‌خرد یا به کار می‌برد (keep)، یا جست‌وجوگر دنبال تکلیف درسی، سرگرمی، داستان، آزمون، دستورپخت، سلامت/زیبایی یا اطلاعات بی‌ربط به خرید است (skip). فقط خروجی بده، هر خط: «شماره: keep» یا «شماره: skip دلیل کوتاه».' },
        { role: 'user', content: list },
      ],
      { model: DEFAULT_DRAFT_MODEL(), maxTokens: 2500, temperature: 0, stage: 'content-draft', useFallback: false },
      createExecutionContext(),
    ).catch(() => '');
    const verdict = new Map<number, string>();
    for (const line of ans.split('\n')) {
      const m = /^\s*(\d+)\s*[:.\-]\s*(keep|skip)\s*(.*)$/i.exec(line.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))));
      if (m) verdict.set(Number(m[1]), m[2].toLowerCase() === 'keep' ? 'keep' : `skip:${m[3].trim().slice(0, 60) || 'بی‌ربط به خرید'}`);
    }
    for (let j = 0; j < part.length; j++) {
      const v = verdict.get(j + 1);
      if (!v) continue; // unanswered: screened again next time
      await client.hSet('mag:screen', String(part[j].row), v);
      if (v === 'keep') kept++;
      else skipped++;
    }
  };
  // six model calls at a time
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < parts.length) await one(parts[next++]);
  }));
  const all = await client.hGetAll('mag:screen');
  const keepTotal = Object.values(all).filter(v => v === 'keep').length;
  return { screened: batch.length, kept, skipped, skippedRule, remaining: Math.max(0, todo.length - batch.length), totalKeep: keepTotal, totalScreened: Object.keys(all).length };
}

export async function setMagSlug(id: number, slug: string) {
  const r = await wpSend<{ link: string }>(`/wp-json/wp/v2/cs_mag/${id}`, { slug: magSlug(slug) });
  return { id, ok: r.status === 200, link: r.data?.link, ...(r.status === 200 ? {} : { error: `${r.status} ${r.error ?? ''}` }) };
}

/** cs_mag posts without a store category for the shop box: the row is read from the article's marker comment. */
export async function fillShopCats() {
  const out: Array<{ id: number; row?: number; cat?: string; ok: boolean }> = [];
  const byRow = new Map(magRows().map(r => [r.row, r]));
  for (let page = 1; page <= 20; page++) {
    const r = await wpGet<Array<{ id: number; content: { raw?: string }; meta?: { cs_mag_shop_cat?: string } }>>(`/wp-json/wp/v2/cs_mag?status=publish,draft&per_page=100&page=${page}&context=edit&_fields=id,content,meta`);
    if (r.status !== 200 || !Array.isArray(r.data)) break;
    for (const p of r.data) {
      if (p.meta?.cs_mag_shop_cat) continue;
      const row = Number(/negaresh:mag row=(\d+)/.exec(p.content.raw ?? '')?.[1] ?? 0);
      const src = byRow.get(row);
      const cat = src ? storeCategory(src) : null;
      if (!cat?.slug) {
        out.push({ id: p.id, row, ok: false });
        continue;
      }
      const w = await wpSend(`/wp-json/wp/v2/cs_mag/${p.id}`, { meta: { cs_mag_shop_cat: cat.slug } });
      out.push({ id: p.id, row, cat: cat.name, ok: w.status === 200 });
    }
    if (r.data.length < 100) break;
  }
  return out;
}

/**
 * Daily publishing (owner, 28 Dec 2026): every day at 05:00 Tehran the next MAG_DAILY (default 30) screened topics
 * are written and published (articles with an issue stay drafts). Sites taken in turn, most-searched first.
 * MAG_DAILY=off (or 0) stops it.
 */
const DAILY_KEY = 'mag:daily:last';

export async function setMagPublishDaily(n: number) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const v = Math.max(0, Math.min(500, Math.round(n)));
  await client.set(K.publishDaily, String(v));
  return v;
}

/** Publish the next n bulk drafts (in writing order). */
export async function publishMagDrafts(n: number) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const out: Array<{ id: number; ok: boolean }> = [];
  for (let i = 0; i < n; i++) {
    const id = await client.lPop(K.drafts);
    if (!id) break;
    const r = await wpSend<unknown>(`/wp-json/wp/v2/cs_mag/${id}`, { status: 'publish' });
    const ok = r.status === 200;
    if (!ok && r.status !== 404 && r.status !== 410) await client.rPush(K.drafts, id);
    out.push({ id: Number(id), ok });
  }
  return out;
}
export function magDailyDue(now: number, last: string | null): boolean {
  const t = new Date(now + 3.5 * 3600_000);
  if (t.getUTCHours() !== 5) return false;
  return last !== t.toISOString().slice(0, 10);
}

export function startMagSchedule(): void {
  const g2 = globalThis as { __negareshMagTimer?: unknown };
  const n = process.env.MAG_DAILY === 'off' ? 0 : Number(process.env.MAG_DAILY ?? 30) || 0;
  if (g2.__negareshMagTimer || n <= 0) return;
  const tick = async () => {
    try {
      const client = await kv();
      if (!client) return;
      if (!magDailyDue(Date.now(), await client.get(DAILY_KEY))) return;
      if (!(await client.set('mag:daily:lock', '1', { NX: true, EX: 3 * 3600 }))) return;
      await client.set(DAILY_KEY, new Date(Date.now() + 3.5 * 3600_000).toISOString().slice(0, 10));
      // Drafts written in bulk go live first (owner, 30 Dec 2026); writing new ones each day only when none are waiting.
      const pub = Number((await client.get(K.publishDaily)) ?? 0);
      if (pub > 0 && (await client.lLen(K.drafts)) > 0) {
        const r = await publishMagDrafts(pub);
        console.log('[mag-daily] published drafts', r.filter(x => x.ok).length);
        return;
      }
      const r = await startMag({ pilot: Math.ceil(n / 6), limit: n, status: 'publish', concurrency: 4, maxUsd: Math.max(0.2, n * 0.004), label: `انتشار روزانهٔ مجله ${new Date(Date.now() + 3.5 * 3600_000).toISOString().slice(0, 10)}` });
      console.log('[mag-daily]', r.total);
    } catch (error) {
      console.error('[mag-daily]', error);
    }
  };
  g2.__negareshMagTimer = setInterval(tick, 10 * 60_000);
}
