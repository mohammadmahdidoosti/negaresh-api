/**
 * Service pages («تعمیرات», 2026-12). One page per cluster of repair searches, e.g. «تعمیر لیفتراک».
 * Caravansanat takes the calls and refers a partner technician; it is NOT a workshop itself, so the copy must never
 * claim «کارگاه ما» / «تکنسین‌های ما», an official dealership, or an address in a city.
 *
 * Nothing here publishes: draft() saves a DRAFT of the store's repair post type (REST base `services`, public URL
 * /repair/{slug}/, meta `cs_srv_*`, see the developer brief of 1405-09-18); preview() returns the same payload
 * without writing; inspect() reads one page back (context=edit) to check how the store stored it.
 * Prices are never written by the model: a price table only comes from the owner (`prices`), the text may only
 * explain what affects the price.
 */
import { markdownToSafeHtml } from '@/lib/markdown-renderer';
import { createExecutionContext, generateText } from '@/lib/humanizer';
import { linkHtml, matchCategories } from './blog';
import { DEFAULT_DRAFT_MODEL } from './pipeline';
import { fetchProductData } from './site';
import { allKnownBrands, findCategory, wpTermIdOf } from './taxonomy';
import { wpGet, wpSend } from './wp';

export interface ServiceKeyword {
  q: string;
  volume?: number;
  intent?: string;
}

export interface ServicePrice {
  job: string;
  range: string;
  note?: string;
}

export interface ServiceInput {
  /** Main keyword and H1 basis, e.g. «تعمیر لیفتراک». */
  service: string;
  /** The cluster's searches (from the keyword sheet), most searched first. */
  keywords: ServiceKeyword[];
  /** Store categories whose parts belong on the page (names or slugs). */
  partCategories?: string[];
  cities?: string[];
  onsite?: boolean;
  reviewer?: string;
  /** Only from the owner; never generated. */
  prices?: ServicePrice[];
  /** Facts from the owner or a technician (common jobs, warranty terms, response time …). */
  notes?: string;
  slug?: string;
  parent?: number;
  /** Rewrite this existing DRAFT instead of creating a new one. */
  id?: number;
  words?: number;
}

export interface ServiceDraft {
  h1: string;
  seoTitle: string;
  metaDescription: string;
  excerpt: string;
  bodyMd: string;
  faq: Array<{ q: string; a: string }>;
}

export const SERVICE_SYSTEM = `تو نویسندهٔ صفحه‌های خدمات «کاروان صنعت» هستی و فارسی روان و دقیق با نیم‌فاصلهٔ درست می‌نویسی.
کاروان صنعت فروشگاه تجهیزات صنعتی است و برای تعمیر، درخواست مشتری را می‌گیرد و آن را با تعمیرکاران همکار هماهنگ و پیگیری می‌کند. کاروان صنعت خودش کارگاه یا نمایندگی رسمی هیچ برندی نیست.
قواعد سخت:
- هرگز ننویس «کارگاه ما»، «تکنسین‌های ما»، «تعمیرگاه ما»، «نمایندگی رسمی» یا «نمایندگی مجاز». بنویس «تعمیرکاران همکار کاروان صنعت».
- هیچ عدد قیمت، دستمزد، تومان، درصد تخفیف یا مدت ضمانت ننویس. فقط عواملی را که روی هزینه اثر دارند توضیح بده.
- آدرس، شمارهٔ تلفن، ساعت کاری و ادعای «۲۴ ساعته» یا «فوری» ننویس مگر در «اطلاعات صاحب سایت» آمده باشد.
- «تعمیر در محل» یا «اعزام تعمیرکار» را فقط وقتی بنویس که در «اطلاعات صاحب سایت» آمده باشد؛ وگرنه نه قولش را بده و نه ردش کن.
- زمان یا سرعت را قول نده («سریع‌ترین زمان»، «همان روز»).
- «بهترین»، «ارزان‌ترین»، «تضمینی» و ادعای مطلق ممنوع. نظر یا امتیاز مشتری نساز.
- فقط دانش فنی جاافتاده و مطمئن. هر جا مطمئن نیستی کلی بنویس. برند فقط از فهرست داده‌شده.
خروجی دقیقاً با این قالب (هر برچسب در خط خودش):
عنوان سئو: <حداکثر ۶۰ نویسه، با کلمهٔ اصلی در ابتدا>
توضیح متا: <۱۲۰ تا ۱۵۵ نویسه، با کلمهٔ اصلی و دعوت به ثبت درخواست>
معرفی: <۲ تا ۳ جمله که بلافاصله می‌گوید این صفحه چه خدمتی می‌دهد و چطور درخواست ثبت می‌شود>
# <H1 با کلمهٔ اصلی>
<بخش‌ها با ## و زیربخش‌ها با ###: خرابی‌های رایج و علامت‌هایشان، کارهایی که در تعمیر انجام می‌شود، انواع دستگاه یا مدل‌ها اگر جست‌وجو شده، «عوامل مؤثر بر هزینهٔ تعمیر» (بدون عدد)، نکته‌های نگهداری برای کم کردن خرابی، و «چطور درخواست تعمیر ثبت کنم». هر جا مقایسه هست جدول Markdown.>
## سؤالات متداول
### <سؤال>
<پاسخ ۲ تا ۳ جمله>
(۴ تا ۷ سؤال؛ بخش «نتیجه‌گیری» ننویس.)`;

export function serviceMessages(input: ServiceInput, store = ''): Array<{ role: 'system' | 'user'; content: string }> {
  const kw = input.keywords
    .filter(k => k.q.trim())
    .slice(0, 40)
    .map(k => `- ${k.q}${k.volume ? ` (${k.volume} در ماه)` : ''}${k.intent ? ` — ${k.intent}` : ''}`)
    .join('\n');
  const target = Math.min(2200, Math.max(700, input.words ?? 1300));
  const owner = [
    input.cities?.length ? `شهرهای تحت پوشش: ${input.cities.join('، ')}` : '',
    input.onsite ? 'تعمیر در محل انجام می‌شود (برای دستگاه‌هایی که جابه‌جایی‌شان سخت است این را برجسته کن).' : '',
    input.notes?.trim() ? `نکته‌های صاحب سایت: ${input.notes.trim()}` : '',
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: SERVICE_SYSTEM },
    {
      role: 'user',
      content: `صفحهٔ خدمت «${input.service.trim()}» را بنویس، حدود ${target} کلمه. کلمهٔ اصلی: «${input.service.trim()}».
این جست‌وجوهای واقعی گوگل را پوشش بده؛ هرکدام یا یک بخش ## / ### است یا یک سؤال متداول. جست‌وجوهای خرید قطعه را در بخش قطعه‌ها پوشش بده و جست‌وجوهای آموزشی را کوتاه:
${kw}
${owner ? `\nاطلاعات صاحب سایت:\n${owner}\n` : ''}${store ? `\n${store}\n` : ''}`,
    },
  ];
}

const LABEL = (name: string) => new RegExp(`^\\s*${name}\\s*[:：]\\s*(.+)$`, 'm');

/** The model's labelled Markdown → draft parts. The FAQ leaves the body (the template renders it from meta). */
export function parseServiceDraft(raw: string): ServiceDraft {
  const text = raw.replace(/^```(?:markdown|md)?\s*|```\s*$/g, '').trim();
  const seoTitle = text.match(LABEL('عنوان سئو'))?.[1].trim() ?? '';
  const metaDescription = text.match(LABEL('توضیح متا'))?.[1].trim() ?? '';
  const excerpt = text.match(LABEL('معرفی'))?.[1].trim() ?? '';
  const h1Match = text.match(/^#\s+(.+)$/m);
  const h1 = (h1Match?.[1] ?? '').trim();
  let body = h1Match ? text.slice((h1Match.index ?? 0) + h1Match[0].length) : text;
  body = body.replace(LABEL('عنوان سئو'), '').replace(LABEL('توضیح متا'), '').replace(LABEL('معرفی'), '');
  const faq: Array<{ q: string; a: string }> = [];
  const faqHead = body.match(/^##\s+(سؤالات|سوالات|پرسش‌های|پرسش های)[^\n]*$/m);
  if (faqHead) {
    const faqText = body.slice((faqHead.index ?? 0) + faqHead[0].length);
    const rest = faqText.search(/^##\s+/m);
    const block = rest >= 0 ? faqText.slice(0, rest) : faqText;
    for (const part of block.split(/^###\s+/m).slice(1)) {
      const [q, ...a] = part.trim().split('\n');
      const answer = a.join(' ').replace(/\s+/g, ' ').trim();
      if (q.trim() && answer) faq.push({ q: q.trim(), a: answer });
    }
    body = body.slice(0, faqHead.index) + (rest >= 0 ? faqText.slice(rest) : '');
  }
  return { h1, seoTitle, metaDescription, excerpt, bodyMd: body.trim(), faq };
}

export interface ServiceCheck {
  level: 'pass' | 'warn' | 'fail';
  name: string;
  detail?: string;
}

const CLAIMS = /(کارگاه|تعمیرگاه|تکنسین(?:‌|\s)?های|تعمیرکاران)\s+ما|نمایندگی\s+(رسمی|مجاز)|بهترین|ارزان(?:‌|\s)?ترین|تضمینی|۲۴\s*ساعته|24\s*ساعته/u;
const MONEY = /(تومان|ریال|[0-9۰-۹][0-9۰-۹,٬.]*\s*(هزار|میلیون)|٪\s*تخفیف|درصد\s*تخفیف)/u;
const ONSITE = /(تعمیر|سرویس|عیب‌یابی|عیب یابی)\s+(در|به)\s+محل|اعزام|به\s+محل\s+(شما|کار|مشتری)|سریع(‌|\s)?ترین\s+زمان|همان\s+روز/u;
const ADDRESS = /(خیابان|کوچه|پلاک|بلوار)\s+[^\s]+|۰۲۱|021|09[0-9]{2}|۰۹[۰-۹]{2}/u;

/** Guard rails for a service draft; a `fail` blocks saving. */
export function checkServiceDraft(d: ServiceDraft, input: Pick<ServiceInput, 'service' | 'notes' | 'onsite'>): { level: ServiceCheck['level']; checks: ServiceCheck[]; words: number } {
  const all = [d.h1, d.seoTitle, d.metaDescription, d.excerpt, d.bodyMd, ...d.faq.flatMap(f => [f.q, f.a])].join('\n');
  const words = d.bodyMd.split(/\s+/).filter(Boolean).length;
  const key = input.service.trim().replace(/\s+/g, ' ');
  const flat = (s: string) => s.replace(/[\s‌]+/g, ' ');
  const checks: ServiceCheck[] = [];
  const claim = all.match(CLAIMS);
  checks.push(claim ? { level: 'fail', name: 'ادعای نادرست', detail: claim[0] } : { level: 'pass', name: 'ادعای نادرست' });
  const money = all.match(MONEY);
  checks.push(money ? { level: 'fail', name: 'عدد قیمت در متن', detail: money[0] } : { level: 'pass', name: 'عدد قیمت در متن' });
  const addr = input.notes ? null : all.match(ADDRESS);
  checks.push(addr ? { level: 'fail', name: 'آدرس یا تلفن', detail: addr[0] } : { level: 'pass', name: 'آدرس یا تلفن' });
  const onsite = input.onsite ? null : all.match(ONSITE);
  checks.push(onsite ? { level: 'fail', name: 'قول تعمیر در محل', detail: onsite[0] } : { level: 'pass', name: 'قول تعمیر در محل' });
  checks.push(d.h1 && flat(d.h1).includes(flat(key)) ? { level: 'pass', name: 'کلمهٔ اصلی در H1' } : { level: 'fail', name: 'کلمهٔ اصلی در H1', detail: d.h1 || 'H1 ندارد' });
  checks.push(d.seoTitle && d.seoTitle.length <= 65 && flat(d.seoTitle).includes(flat(key)) ? { level: 'pass', name: 'عنوان سئو' } : { level: 'warn', name: 'عنوان سئو', detail: d.seoTitle || 'ندارد' });
  checks.push(d.metaDescription.length >= 90 && d.metaDescription.length <= 170 ? { level: 'pass', name: 'توضیح متا' } : { level: 'warn', name: 'توضیح متا', detail: `${d.metaDescription.length} نویسه` });
  checks.push(d.faq.length >= 3 ? { level: 'pass', name: 'سؤالات متداول' } : { level: 'warn', name: 'سؤالات متداول', detail: `${d.faq.length} سؤال` });
  checks.push(words >= 500 ? { level: 'pass', name: 'طول متن' } : { level: 'warn', name: 'طول متن', detail: `${words} کلمه` });
  checks.push(/^##\s+/m.test(d.bodyMd) ? { level: 'pass', name: 'تیترهای H2' } : { level: 'fail', name: 'تیترهای H2' });
  const level = checks.some(c => c.level === 'fail') ? 'fail' : checks.some(c => c.level === 'warn') ? 'warn' : 'pass';
  return { level, checks, words };
}

const slugify = (s: string) =>
  s.trim().replace(/[‌\s]+/g, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '');

/** The REST body for `POST /wp-json/wp/v2/services` (always a draft). */
export function servicePayload(d: ServiceDraft, html: string, input: ServiceInput, partIds: number[], today = new Date().toISOString().slice(0, 10)) {
  const prices = (input.prices ?? []).filter(p => p.job?.trim() && p.range?.trim());
  return {
    title: d.h1,
    slug: input.slug?.trim() || slugify(input.service),
    status: 'draft' as const,
    content: `<!-- negaresh:service service=${slugify(input.service)} -->\n${html}`,
    excerpt: d.excerpt,
    ...(input.parent ? { parent: input.parent } : {}),
    meta: {
      cs_srv_faq: JSON.stringify(d.faq),
      cs_srv_prices: JSON.stringify(prices),
      cs_srv_prices_updated: prices.length ? today : '',
      cs_srv_part_cats: partIds.join(','),
      cs_srv_related: '',
      cs_srv_cities: (input.cities ?? []).join('، '),
      cs_srv_onsite: !!input.onsite,
      cs_srv_reviewer: input.reviewer?.trim() ?? '',
    },
  };
}

async function build(input: ServiceInput) {
  if (!input.service?.trim()) throw new Error('نام خدمت (service) لازم است.');
  if (!input.keywords?.length) throw new Error('فهرست جست‌وجوها (keywords) لازم است.');
  const parts = (input.partCategories ?? []).map(n => findCategory(n)).filter((c): c is NonNullable<typeof c> => !!c);
  const partIds = parts.map(c => wpTermIdOf(c.id)).filter((n): n is number => !!n);
  let store = '';
  for (const c of parts.slice(0, 3)) {
    const data = await fetchProductData(c.slug, allKnownBrands()).catch(() => null);
    if (!data || !data.total) continue;
    const brands = data.brands.slice(0, 8).map(b => b.brand).join('، ');
    store += `داده‌های فروشگاه (قطعه‌های دستهٔ «${c.name}»، ${data.total} کالا): ${data.names.slice(0, 10).join('؛ ')}${brands ? ` | برندها: ${brands}` : ''}\n`;
  }
  const raw = await generateText(
    serviceMessages(input, store.trim()),
    { model: DEFAULT_DRAFT_MODEL(), maxTokens: 12000, temperature: 0.4, stage: 'content-draft', useFallback: false },
    createExecutionContext(),
  );
  const draft = parseServiceDraft(raw);
  const qa = checkServiceDraft(draft, input);
  const targets = matchCategories(draft.bodyMd).filter(t => t.products > 0);
  const linked = linkHtml(markdownToSafeHtml(draft.bodyMd), targets, 5);
  const payload = servicePayload(draft, linked.html, input, partIds);
  return { draft, qa, payload, links: linked.linked.map(t => t.name), partCategories: parts.map(c => c.name) };
}

/** The page as it would be saved, without writing anything. */
export async function preview(input: ServiceInput) {
  return build(input);
}

/** Save a DRAFT `cs_service` page (and its Rank Math title/description). Refuses when QA fails. */
export async function draft(input: ServiceInput) {
  const b = await build(input);
  if (b.qa.level === 'fail') return { saved: false as const, ...b };
  const r = await wpSend<{ id: number; link: string }>(input.id ? `/wp-json/wp/v2/services/${input.id}` : '/wp-json/wp/v2/services', b.payload);
  if ((r.status !== 201 && r.status !== 200) || !r.data?.id) {
    const hint = r.status === 404 ? ' (نوع محتوای cs_service هنوز در فروشگاه ساخته نشده یا show_in_rest ندارد)' : '';
    throw new Error(`ذخیرهٔ پیش‌نویس خدمت ناموفق بود (${r.status})${hint}: ${r.error ?? ''}`);
  }
  const rm = await wpSend<unknown>('/wp-json/rankmath/v1/updateMeta', {
    objectType: 'post',
    objectID: r.data.id,
    meta: { rank_math_title: b.draft.seoTitle, rank_math_description: b.draft.metaDescription, rank_math_focus_keyword: input.service.trim() },
  });
  return { saved: true as const, draftId: r.data.id, previewUrl: previewUrl(r.data.id), rankMath: rm.status === 200, ...b };
}

/** Admin-only preview of a draft (the store's post type is `cs_repair`). */
export const previewUrl = (id: number) => `https://caravansanat.com/?post_type=cs_repair&p=${id}&preview=true`;

/** One service page as the store holds it (read-only): title, slug, status, link, excerpt and the cs_srv_* meta. */
export async function inspect(id: number) {
  const r = await wpGet<{ id: number; slug: string; status: string; link: string; parent?: number; title: { raw?: string }; excerpt: { raw?: string }; content: { raw?: string }; meta?: Record<string, unknown> }>(
    `/wp-json/wp/v2/services/${id}?context=edit&_fields=id,slug,status,link,parent,title,excerpt,content,meta`,
  );
  if (r.status !== 200 || !r.data) throw new Error(`خواندن صفحهٔ خدمت ${id} ناموفق بود (${r.status}): ${r.error ?? ''}`);
  const d = r.data;
  const meta = Object.fromEntries(Object.entries(d.meta ?? {}).filter(([k]) => k.startsWith('cs_srv_')));
  return { id: d.id, slug: decodeURIComponent(d.slug), status: d.status, link: decodeURI(d.link), parent: d.parent ?? 0, title: d.title.raw ?? '', excerpt: d.excerpt.raw ?? '', contentChars: (d.content.raw ?? '').length, meta, previewUrl: previewUrl(d.id) };
}
