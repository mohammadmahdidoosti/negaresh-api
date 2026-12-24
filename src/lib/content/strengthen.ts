/**
 * Strengthen mode: keep a category's current guide and add only what is missing.
 *
 * Almost every indexable category already has a guide (written Oct–Dec 2026 with an older model, before the strict
 * fact check and the keyword sheet). Rewriting all of them would churn pages that rank; instead the current text is
 * read from the store, the keyword sheet and the catalog say what it lacks (questions, expected sections, product
 * types and brands the category gained in the merges), one call writes only those additions, and the whole text then
 * is checked once against the catalog: the clearest findings are cut (capped, so a page is never hollowed out),
 * nothing is rewritten, and the SEO title and description are made new. Light on purpose: about a fifth of a full write.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { norm } from './taxonomy';
import type { SheetKeywords } from './sheetKeywords';
import { SHEET_LIMITS } from './sheetKeywords';

const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&zwnj;/g, '\u200c')
    .replace(/&#8204;/g, '\u200c')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#8217;|&#8216;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

/** Inline HTML → Markdown: bold/italic kept, links reduced to their text (publishing plans the links again). */
function inline(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t) => (t.trim() ? `**${t.trim()}**` : ''))
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t) => (t.trim() ? `*${t.trim()}*` : ''))
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The store's category description (HTML written by Negaresh or by hand) → the Markdown the pipeline works on.
 * Headings, paragraphs, lists and tables are kept; the blocks publishing adds by itself (searched products,
 * related categories) and HTML comments are dropped.
 */
export function storeGuideMarkdown(html: string): string {
  let h = (html ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '');
  h = h.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  // wrappers carry no structure (and nest, which a flat scan cannot match): unwrap them
  h = h.replace(/<\/?(div|section|article|span|figure)\b[^>]*>/gi, '\n');
  const out: string[] = [];
  const block = /<(h[1-6]|p|ul|ol|table|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  let last = 0;
  // text outside <p> (hand-edited descriptions): blank lines and double <br> separate its paragraphs
  const loose = (s: string) => {
    for (const part of s.split(/(?:<br\s*\/?>\s*){2,}|\n\s*\n/i)) {
      const t = inline(part);
      if (t) out.push(t);
    }
  };
  while ((m = block.exec(h))) {
    if (m.index > last) loose(h.slice(last, m.index));
    last = block.lastIndex;
    const tag = m[1].toLowerCase();
    const body = m[2];
    if (/^h[1-6]$/.test(tag)) {
      const level = Math.max(2, Number(tag[1]));
      const t = inline(body).replace(/\*\*/g, '');
      if (t) out.push(`${'#'.repeat(level)} ${t}`);
    } else if (tag === 'ul' || tag === 'ol') {
      const items = [...body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(x => inline(x[1])).filter(Boolean);
      if (items.length) out.push(items.map((t, i) => (tag === 'ol' ? `${i + 1}. ${t}` : `- ${t}`)).join('\n'));
    } else if (tag === 'table') {
      const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(r => [...r[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => inline(c[1]).replace(/\|/g, '/')));
      const good = rows.filter(r => r.length);
      if (good.length) {
        const width = Math.max(...good.map(r => r.length));
        const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
        out.push([`| ${pad(good[0]).join(' | ')} |`, `|${' --- |'.repeat(width)}`, ...good.slice(1).map(r => `| ${pad(r).join(' | ')} |`)].join('\n'));
      }
    } else {
      loose(body);
    }
  }
  if (last < h.length) loose(h.slice(last));
  return dropPublishedBlocks(out.join('\n\n')).trim();
}

/** Sections publishing writes on its own; reading them back would add them twice. */
export function dropPublishedBlocks(md: string): string {
  return md.replace(/^#{2,3}\s*(کالاهای پرجستجو در این دسته|دسته‌های مرتبط|دسته های مرتبط)\s*\n[\s\S]*?(?=^#{2,3}\s|(?![\s\S]))/gm, '').trim();
}

let merged: Record<string, number> | null = null;
/** Store term ids that were merged into another category (round 6, the clean-up and the reversed merges), → their survivor. */
export function mergedInto(): Record<string, number> {
  if (!merged) {
    try {
      merged = JSON.parse(gunzipSync(readFileSync(join(DATA, 'merged-into.json.gz'))).toString('utf8')) as Record<string, number>;
    } catch {
      merged = {};
    }
  }
  return merged;
}

/** Term ids whose categories now live inside this one. */
export function mergedSources(wpTermId: number | undefined): number[] {
  if (!wpTermId) return [];
  return Object.entries(mergedInto())
    .filter(([, to]) => to === wpTermId)
    .map(([from]) => Number(from));
}

/** The survivor's sheet plus the sheets of the categories merged into it (own items first, limits kept). */
export function unionSheets(own: SheetKeywords | null, others: Array<SheetKeywords | null>): SheetKeywords | null {
  const all = [own, ...others].filter((s): s is SheetKeywords => !!s);
  if (!all.length) return null;
  const uniq = (lists: string[][], max: number) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const x of lists.flat()) {
      const k = norm(x);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(x);
      }
    }
    return out.slice(0, max);
  };
  const products: SheetKeywords['products'] = [];
  for (const p of all.flatMap(s => s.products)) if (!products.some(q => q.url === p.url)) products.push(p);
  return {
    buy: uniq(all.map(s => s.buy), SHEET_LIMITS.buy),
    questions: uniq(all.map(s => s.questions), SHEET_LIMITS.questions + 4),
    sections: uniq(all.map(s => s.sections), SHEET_LIMITS.sections + 4),
    products: products.slice(0, SHEET_LIMITS.products),
    at: (own ?? all[0]).at,
    ...(own?.source ? { source: own.source } : {}),
  };
}

const STOP = new Set(['چیست', 'چیه', 'چه', 'کدام', 'چطور', 'چگونه', 'چرا', 'آیا', 'برای', 'است', 'های', 'هایی', 'با', 'از', 'در', 'به', 'که', 'را', 'و', 'یا', 'این', 'آن', 'می', 'شود', 'کنیم', 'بهتر', 'کرد', 'کند', 'دارد', 'قیمت', 'خرید']);
const words = (s: string) => norm(s).split(/[\s،,.؟?!:()«»"'/]+/).filter(w => w.length >= 2 && !STOP.has(w));

/** A sheet item counts as covered when nearly all its content words already occur in the text. */
export function covered(item: string, text: string): boolean {
  const ws = words(item);
  if (!ws.length) return true;
  const t = ` ${norm(text)} `;
  const hit = ws.filter(w => t.includes(w)).length;
  return hit / ws.length >= (ws.length <= 2 ? 1 : 0.8);
}

export interface StrengthenGaps {
  questions: string[];
  sections: string[];
  types: string[];
  brands: string[];
  needAbove: boolean;
}

/** What the current text lacks, by the sheet and the catalog (the model still skips anything it finds answered). */
export function findGaps(input: {
  above: string;
  below: string;
  sheet: SheetKeywords | null;
  types: Array<{ name: string; count: number }>;
  brands: Array<{ brand: string; count: number }>;
}): StrengthenGaps {
  const text = `${input.above}\n${input.below}`;
  const t = norm(text);
  const headings = [...input.below.matchAll(/^#{2,4}\s+(.+)$/gm)].map(m => m[1]).join('\n');
  return {
    questions: (input.sheet?.questions ?? []).filter(q => !covered(q, text)).slice(0, 6),
    // a topic is covered by a heading about it or the whole phrase in the text, not by its words scattered around
    sections: (input.sheet?.sections ?? []).filter(s => !t.includes(norm(s)) && !covered(s, headings)).slice(0, 4),
    types: input.types.filter(x => x.count >= 2 && norm(x.name).length >= 3 && !t.includes(norm(x.name))).slice(0, 6).map(x => `${x.name} (${x.count})`),
    // one entry per brand («ال‌اس» and «ال‌اس (LS)» are the same); a brand the text names in either form is covered
    brands: (() => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const b of input.brands) {
        const base = norm(b.brand.replace(/\(.*?\)/g, '')).trim();
        const latin = b.brand.match(/\(([^)]+)\)/)?.[1];
        if (b.count < 2 || base.length < 2 || seen.has(base)) continue;
        seen.add(base);
        if (t.includes(base) || (latin && t.includes(norm(latin)))) continue;
        out.push(b.brand);
      }
      return out.slice(0, 6);
    })(),
    needAbove: input.above.trim().split(/\s+/).length < 25,
  };
}

export const hasGaps = (g: StrengthenGaps) => g.needAbove || g.questions.length + g.sections.length + g.types.length + g.brands.length > 0;

export function strengthenMessages(input: {
  name: string;
  path: string;
  above: string;
  below: string;
  gaps: StrengthenGaps;
  catalog?: string;
  facts: string[];
  terms?: Array<{ term: string; definition: string }>;
}) {
  const g = input.gaps;
  const system = `تو ویراستار ارشد محتوای فروشگاه «کاروان صنعت» هستی. راهنمای فعلی صفحهٔ دستهٔ «${input.name}» خوب است و عوض نمی‌شود؛ فقط چیزهایی را که کم دارد، کوتاه و دقیق اضافه می‌کنی.
قواعد:
- متن فعلی را بازنویسی نکن و از آن چیزی برنگردان؛ فقط بخش‌های تازه بنویس.
- هر مورد فهرست را فقط اگر متن فعلی واقعاً جوابش را نداده بنویس؛ اگر داده، کنارش بگذار. چیزی را که در متن هست تکرار نکن و یک نکته را هم در بخش تازه و هم در سؤال تازه نیاور.
- موضوع یا سؤالی را که کاتالوگ و نام محصولات این دسته پشتوانه‌اش نیستند (مثلاً گریدی که در دسته محصولی ندارد) ننویس؛ یک بخش کلی و توخالی بدتر از نبودنش است.
- فهرست خشک زیردسته‌ها یا برندها ننویس. انواع تازه را با کاربرد و تفاوتشان توضیح بده؛ برندهای نام‌نبرده را در یک جمله در جای مناسب بیاور، نه در یک بخش جدا.
- هر سؤال تازه حتماً پاسخ کامل داشته باشد.
- هیچ عدد، سایز، مدل، برند، استاندارد، گواهی، قیمت، زمان ارسال یا گارانتی ننویس مگر در برگهٔ کاتالوگ، نام محصولات یا واقعیت‌های داده‌شده آمده باشد. اگر داده نیست، کلی و بدون عدد بنویس یا آن مورد را ننویس.
- کاروان صنعت فروشگاه است: «نمایندگی»، «مجاز»، «رسمی»، «بهترین»، «کارگاه ما»، «ناوگان ما»، «همان روز» و «فوری» ننویس. تجربهٔ شخصی نساز.
- نیم‌فاصلهٔ استاندارد و اعداد فارسی. نام دسته «${input.name}» دقیقاً به همین شکل.
خروجی دقیقاً با این نشانه‌ها، هر نشانه در یک خط جدا و بدون توضیح دیگر:
===ABOVE===
${g.needAbove ? `متن کوتاه بالای لیست محصولات (۶۰ تا ۱۱۰ کلمه، بدون تیتر): جملهٔ اول نام دقیق دسته را دارد و می‌گوید این محصول چیست و به چه کاری می‌آید، سپس مهم‌ترین نکتهٔ انتخاب و اشاره‌ای کوتاه که انواع موجود در لیست زیر آمده است.` : 'خالی بگذار.'}
===SECTIONS===
بخش‌های تازه به Markdown، هر کدام با یک H2 (## ) و ۱ تا ۳ پاراگراف کوتاه یا بولت. اگر چیزی لازم نیست، خالی بگذار.
===FAQ===
سؤال‌های تازه، هر سؤال یک H3 (### ) و پاسخ ۲ تا ۴ جمله. اگر چیزی لازم نیست، خالی بگذار.
===END===`;
  const user = {
    'نام دسته': input.name,
    'مسیر دسته': input.path,
    'متن فعلی بالای لیست': input.above || '—',
    'راهنمای فعلی': input.below,
    ...(g.types.length ? { 'انواعی از محصولات این دسته که متن فعلی نام نبرده (تعداد محصول) — اگر لازم است یک بخش «انواع …» یا چند بولت': g.types } : {}),
    ...(g.brands.length ? { 'برندهای این دسته که متن فعلی نام نبرده — در یک جمله یا بولت، بدون ادعای کیفیت': g.brands } : {}),
    ...(g.sections.length ? { 'موضوع‌هایی که جست‌وجوگران انتظار دارند (هر کدام اگر در متن نیست یک بخش کوتاه)': g.sections } : {}),
    ...(g.questions.length ? { 'سؤال‌هایی که جست‌وجو می‌شوند (هر کدام اگر متن جوابش را نداده یک سؤال متداول)': g.questions } : {}),
    'واقعیت‌های قابل استناد': input.facts,
    ...(input.catalog ? { 'برگهٔ کاتالوگ (شمارش از محصولات همین دسته؛ مرجع اصلی)': input.catalog } : {}),
    ...(input.terms?.length ? { 'اصطلاحات تأییدشده (تعریف دقیقاً همین)': input.terms } : {}),
  };
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: JSON.stringify(user, null, 1) },
  ];
}

export function parseAdditions(raw: string): { above: string; sections: string; faq: string } {
  const part = (name: string) => {
    const m = raw.match(new RegExp(`===${name}===\\s*([\\s\\S]*?)(?====[A-Z_]+===|$)`));
    const t = (m?.[1] ?? '').trim();
    return /^(خالی|—|-)?\.?$/.test(t) || /^خالی بگذار/.test(t) ? '' : t;
  };
  // «آنزل (Ansell))»: the model doubles the closing bracket after a Latin brand name
  const clean = (s: string) => s.replace(/^#\s+/gm, '## ').replace(/\)\)/g, ')').trim();
  return { above: part('ABOVE'), sections: clean(part('SECTIONS')), faq: clean(part('FAQ')) };
}

const FAQ_HEAD = /^##[^#\n].*(سوال|سؤال|پرسش)[^\n]*$/m;

/**
 * New sections go before the FAQ (or before the closing call-to-action section when there is no FAQ); new questions
 * join the existing FAQ, or open one at the end.
 */
export function mergeAdditions(below: string, add: { sections: string; faq: string }, name: string): string {
  let md = below.trim();
  const sections = add.sections.trim();
  const faq = add.faq
    .split(/^(?=###\s)/m)
    .map(x => x.trim())
    .filter(x => /^###\s/.test(x))
    .join('\n\n');
  const h2s = [...md.matchAll(/^##[^#\n].*$/gm)];
  if (sections) {
    const faqHead = md.match(FAQ_HEAD);
    const at = faqHead?.index ?? (h2s.length >= 3 ? h2s[h2s.length - 1].index! : md.length);
    md = `${md.slice(0, at).trimEnd()}\n\n${sections}\n\n${md.slice(at).trimStart()}`.trim();
  }
  if (faq) {
    const head = md.match(FAQ_HEAD);
    if (head && head.index !== undefined) {
      const start = head.index + head[0].length;
      const rest = md.slice(start);
      const next = rest.search(/^##[^#]/m);
      const end = next < 0 ? md.length : start + next;
      md = `${md.slice(0, end).trimEnd()}\n\n${faq}\n\n${md.slice(end).trimStart()}`.trim();
    } else {
      md = `${md}\n\n## سوالات متداول دربارهٔ ${name}\n\n${faq}`;
    }
  }
  return md;
}
