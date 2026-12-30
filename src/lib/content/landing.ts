/**
 * Dealer and maker landing pages (2026-12): caravansanat.com/brand-dealers/{brand}/ and /manufacturers/{category}/.
 * The store lists the sellers; Negaresh writes the page text, FAQ, SEO title and description through
 * ks/v1/landing/{brand|maker}/{term_id}. People search «نمایندگی X» / «تولید کننده X»: the text answers where to find
 * them and how to choose, and never calls a seller a dealer or maker itself (the store's verified badges do that).
 * Searches per page: data/landing-searches.json (from the opportunity sheet, tabs 7 and 8).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { markdownToSafeHtml } from '@/lib/markdown-renderer';
import { createExecutionContext, generateText } from '@/lib/humanizer';
import { usageSummary } from '@/lib/usage-ledger';
import { DEFAULT_DRAFT_MODEL } from './pipeline';
import { splitArticle } from './mag';
import { wpGet, wpSend } from './wp';

export type LandingKind = 'brand' | 'maker';
const route = (kind: LandingKind, id: number) => `/wp-json/ks/v1/landing/${kind}/${id}`;

let searches: Record<string, string[]> | null = null;
export function landingSearches(name: string): string[] {
  searches ??= JSON.parse(readFileSync(path.join(process.cwd(), 'data', 'landing-searches.json'), 'utf8')) as Record<string, string[]>;
  return (searches[name] ?? []).map(s => s.replace(/\s+(photos|عکس‌?ها)$/i, '').trim()).filter((s, i, a) => s && a.indexOf(s) === i);
}

export async function readLanding(kind: LandingKind, id: number) {
  return wpGet<Record<string, unknown>>(route(kind, id));
}

const FORBID = /(?<![\u0600-\u06FF])(بهترین[‌\s](قیمت|فروشگاه)|اورجینال|تخفیف|گارانتی|ضمانت|تضمین|تضمینی|رسمی|اورجینال|تومان|ریال|ارسال[‌\s]فوری|همان روز)(?![\u0600-\u06FF])/;

const SYSTEM = `تو نویسندهٔ فنی «کاروان صنعت» هستی؛ بازارگاه تجهیزات صنعتی، تأسیسات و ابزار که فروشنده‌های زیادی در آن کالا عرضه می‌کنند. فارسی روان و دقیق با نیم‌فاصلهٔ درست.
این متن برای صفحه‌ای است که فهرست فروشنده‌های یک برند (یا تولیدکننده‌های یک کالا) را در کاروان صنعت نشان می‌دهد. کاربر با جست‌وجوهایی مثل «نمایندگی …» یا «تولید کننده …» می‌آید.
قواعد:
- کلمهٔ «رسمی» و «تضمین» را هرگز ننویس. خود کاروان صنعت یا هیچ فروشنده‌ای را «نماینده»، «نمایندگی»، «رسمی» یا «تولیدکننده» نخوان؛ بنویس که نشان «نماینده برند» یا «تولیدکننده» فقط برای حجره‌هایی است که مدرکشان تأیید شده و در فهرست دیده می‌شود.
- عبارت جست‌وجوی کاربر (مثلاً «نمایندگی رونیکس در مشهد») را بدون نام کاروان صنعت در همان جمله می‌توانی به‌عنوان تیتر سؤالی یا سؤال متداول بیاوری و جوابش را با راهنمایی بدهی: فیلتر شهر در همین صفحه، تماس و استعلام از چند فروشنده، و چه چیزهایی را از فروشنده بپرسد.
- ساختار: یک تیتر #؛ مقدمهٔ ۲ تا ۳ جمله‌ای؛ حداکثر ۵ تیتر ## طبیعی (دربارهٔ برند یا کالا و گروه‌های محصول، چطور فروشندهٔ مناسب را انتخاب کنیم، نکته‌های خرید عمده و استعلام، اصالت کالا و مدارک، پس از خرید)؛ در آخر «## سؤالات متداول» با ۴ تا ۶ سؤال («### …» و پاسخ ۲ تا ۳ جمله‌ای).
- ۶۰۰ تا ۹۰۰ کلمه. فقط دانش مطمئن؛ عدد، استاندارد یا ادعای ساختگی ننویس. قیمت، تخفیف، گارانتی، «بهترین قیمت» و «ارسال فوری» ممنوع.
- در خط آخر جدا: «عنوان سئو: …» (حداکثر ۶۰ نویسه، با «فروشندگان و نمایندگان …» یا «تولیدکنندگان …» شروع شود) و «توضیح متا: …» (۱۲۰ تا ۱۵۵ نویسه).`;

export async function writeLanding(kind: LandingKind, id: number, name: string, opts: { products?: string[]; dry?: boolean } = {}) {
  const q = landingSearches(name);
  const page = (await readLanding(kind, id)).data as { sellers?: number; products?: number; cities?: string[] } | undefined;
  const facts = page ? `حقایق این صفحه (فقط همین‌ها را دربارهٔ فروشنده‌ها بگو): ${page.sellers ?? 0} فروشنده، ${page.products ?? 0} کالا، شهر فروشنده‌ها: ${(page.cities ?? []).join('، ') || 'نامشخص'}. اگر کاربر شهر دیگری را جست‌وجو کرده، صادقانه بگو فروشنده‌های فعلی از کدام شهرها هستند و ارسال یا استعلام از راه دور را توضیح بده.` : '';
  const ctx = createExecutionContext();
  const ask = (extra: string) => generateText(
    [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `صفحه: ${kind === 'brand' ? `فروشندگان و نمایندگان برند «${name}»` : `تولیدکنندگان «${name}»`} در کاروان صنعت.
${q.length ? `جست‌وجوهای واقعی:\n${q.map(x => `- ${x}`).join('\n')}` : ''}
${opts.products?.length ? `نمونهٔ کالاهای این صفحه در سایت: ${opts.products.slice(0, 12).join('؛ ')}` : ''}
${facts}${extra}`,
      },
    ],
    { model: DEFAULT_DRAFT_MODEL(), maxTokens: 6000, temperature: 0.4, stage: 'content-draft', useFallback: false },
    ctx,
  );
  const check = (md: string) => {
    const p = splitArticle(md);
    const issues: string[] = [];
    const all = [p.title, p.body, p.faq.map(f => `${f.q} ${f.a}`).join(' '), p.seoTitle, p.seoDesc].join('\n');
    const bad = all.match(FORBID)?.[0];
    if (bad) issues.push(`کلمهٔ ممنوع: ${bad}`);
    if (/کاروان[^.\n]{0,30}(نمایندگی|نماینده رسمی)/.test(all)) issues.push('ادعای نمایندگی');
    if (p.body.split(/\s+/).length < 350) issues.push('متن کوتاه است');
    return { p, issues };
  };
  let { p, issues } = check(await ask(''));
  if (issues.length) ({ p, issues } = check(await ask(`\n\nنسخهٔ قبلی این ایرادها را داشت؛ دوباره و بدون آن‌ها بنویس: ${issues.join('، ')}`)));
  // the store's fields: title/description (SEO), h1, lead (the opening paragraph), intro (the rest, HTML), faq [{q, a}]
  const paras = p.body.split(/\n{2,}/);
  const leadAt = paras.findIndex(x => x.trim() && !x.trim().startsWith('#'));
  const lead = leadAt >= 0 ? paras[leadAt].replace(/\s+/g, ' ').trim() : '';
  const rest = paras.filter((_, i) => i !== leadAt).join('\n\n');
  const body = { title: p.seoTitle || p.title.slice(0, 60), description: p.seoDesc, h1: p.title, lead, intro: markdownToSafeHtml(rest), faq: p.faq };
  const usd = Number((usageSummary(ctx.runId) as { knownCostUsd?: number }).knownCostUsd ?? 0);
  if (issues.length || opts.dry) return { saved: false, issues, usd, preview: { ...body, intro: undefined, words: p.body.split(/\s+/).length } };
  const w = await wpSend<Record<string, unknown>>(route(kind, id), body);
  return { saved: w.status === 200 || w.status === 201, status: w.status, error: w.error, issues, usd, response: w.data };
}
