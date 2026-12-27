/**
 * Product descriptions (store API caravan/v1/product-content, caravansanat-core 0.69.23+):
 *   read the product (name, attributes, brand, categories), write a short and a full description, SEO title and
 *   description and the main image alt, and send them to the store — as a preview (nothing saved) or saved.
 * Facts come only from the product's own data; the text never states a price, warranty, delivery or dealer claim.
 */
import { createExecutionContext, generateText } from '@/lib/humanizer';
import { zwnjHealthy } from './pipeline';
import { markdownToSafeHtml } from '@/lib/markdown-renderer';
import { DEFAULT_DRAFT_MODEL } from './pipeline';
import { storeApiGet, storeApiPost } from './storeApi';

export interface ProductData {
  id: number;
  name: string;
  url?: string;
  brand?: string | null;
  categories?: Array<{ id?: number; name: string; url?: string }>;
  attributes?: Record<string, string> | Array<{ label?: string; name?: string; value?: string; values?: string[] }>;
  short_description?: string;
  description?: string;
  [k: string]: unknown;
}

export interface ProductDraft {
  seoTitle: string;
  seoDescription: string;
  shortDescription: string;
  bodyMd: string;
  imageAlt: string;
}

export interface LinkTarget { name: string; url: string }

/** Whole words only: «ریال» inside «امپریال» (Imperial) or «تومان» inside another word is not a price. */
export const FORBIDDEN = /(?<![\u0600-\u06FF])(بهترین|نمایندگی|نماینده رسمی|اورجینال|ارزان[‌\s]?ترین|ارسال (فوری|رایگان)|گارانتی|ضمانت|تومان|ریال|تخفیف|موجودی محدود)(?![\u0600-\u06FF])/;

export function attributesText(p: ProductData): string {
  const a = p.attributes;
  if (!a) return '';
  if (Array.isArray(a)) {
    return a.map(x => `${x.label ?? x.name ?? ''}: ${x.value ?? (x.values ?? []).join('، ')}`).filter(l => l.length > 3).join('\n');
  }
  return Object.entries(a).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('، ') : v}`).join('\n');
}

export function productMessages(p: ProductData, links: LinkTarget[], keyword?: string, phrases: string[] = []): Array<{ role: 'system' | 'user'; content: string }> {
  const cats = (p.categories ?? []).map(c => c.name).join('، ');
  const system = `تو کارشناس محتوای فروشگاه تجهیزات صنعتی «کاروان صنعت» هستی و توضیح صفحهٔ کالا را به فارسی روان و دقیق می‌نویسی.
قواعد:
- جدول مشخصات ننویس؛ قالب سایت جدول ویژگی‌ها را خودش نشان می‌دهد. مشخصه‌های مهم را در متن معرفی و کاربردها بیاور.
- همهٔ اطلاعات فنی فقط از «نام کالا» و «ویژگی‌ها» بیاید. عدد، استاندارد، کشور سازنده یا قابلیتی که در داده نیست ننویس. اگر داده کم است، متن کوتاه‌تر بنویس.
- قیمت، تخفیف، موجودی، ارسال، گارانتی و ضمانت ننویس. کلمه‌های «بهترین»، «نمایندگی»، «اورجینال» و «ارزان‌ترین» را به کار نبر.
- لحن: کاربردی، بدون اغراق، برای خریدار فنی (تعمیرکار، پیمانکار، صاحب کارگاه).
- لینک فقط به نشانی‌هایی که در «لینک‌های مجاز» آمده، با Markdown و متن لینک طبیعی؛ هر لینک حداکثر یک بار.
خروجی را دقیقاً با این برچسب‌ها بنویس:
عنوان سئو: (حداکثر ۶۰ نویسه، با نام اصلی کالا شروع شود)
توضیح متا: (۱۲۰ تا ۱۵۵ نویسه، کاربرد و مشخصهٔ اصلی)
توضیح کوتاه: (۴۰ تا ۶۰ کلمه: کالا چیست، مهم‌ترین مشخصه، کاربرد اصلی)
متن تصویر: (alt تصویر، حداکثر ۱۰ کلمه)
متن کامل:
(Markdown، ۳۰۰ تا ۵۰۰ کلمه، با این بخش‌ها و تیتر ##:
## معرفی …  (یک یا دو پاراگراف)
## کاربردها  (بولت)
## نکته‌های انتخاب و نصب  (بولت، عمومی و درست، بدون عدد ساختگی)
## کالاها و دسته‌های مرتبط  (۲ تا ۴ لینک از لینک‌های مجاز با یک جمله توضیح)
## پرسش‌های رایج  (۲ یا ۳ سؤال با تیتر ### و جواب کوتاه، فقط اگر جوابش در داده هست))`;
  const user = `نام کالا: ${p.name}
برند: ${p.brand || 'نامشخص'}
دسته‌ها: ${cats || '—'}
ویژگی‌ها:
${attributesText(p) || '(ویژگی ثبت نشده است)'}
لینک‌های مجاز:
${links.map(l => `- ${l.name}: ${l.url}`).join('\n') || '(هیچ)'}${keyword ? `\nعبارتی که مردم برای این کالا جستجو می‌کنند: «${keyword}». عنوان سئو با همین عبارت یا شکل طبیعی آن شروع شود و عبارت در جملهٔ اول متن و در تیتر «معرفی» هم بیاید؛ اگر با داده‌های کالا نمی‌خواند، فقط یک بار در متن بیاور.` : ''}${phrases.length ? `\nجستجوهای دیگر مردم برای همین کالا: ${phrases.map(v => `«${v}»`).join('، ')}. هر کدام که با داده‌های کالا می‌خواند و طبیعی می‌نشیند، یک بار در متن بیاور (نه در عنوان)؛ بقیه را کنار بگذار و هیچ عبارتی را تکرار نکن.` : ''}`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

export function headerMessages(p: ProductData, body: string): Array<{ role: 'system' | 'user'; content: string }> {
  const system = `برای صفحهٔ کالای فروشگاه «کاروان صنعت»، از روی متن داده‌شده فقط این چهار خط را بنویس، دقیقاً با همین برچسب‌ها و بدون هیچ متن دیگری:
عنوان سئو: (حداکثر ۶۰ نویسه، با نام اصلی کالا شروع شود)
توضیح متا: (۱۲۰ تا ۱۵۵ نویسه، کاربرد و مشخصهٔ اصلی)
توضیح کوتاه: (۴۰ تا ۶۰ کلمه در یک خط: کالا چیست، مهم‌ترین مشخصه، کاربرد اصلی)
متن تصویر: (حداکثر ۱۰ کلمه)
فقط از اطلاعات متن استفاده کن. قیمت، ارسال، گارانتی، «بهترین»، «نمایندگی»، «اورجینال» و «ارزان‌ترین» ننویس.`;
  return [{ role: 'system', content: system }, { role: 'user', content: `نام کالا: ${p.name}\n\n${body.slice(0, 6000)}` }];
}

export function parseProductDraft(input: string): ProductDraft {
  // the model sometimes bolds the labels («**عنوان سئو:**») or puts them under a heading
  const raw = input.replace(/^\s*#{1,4}\s*/gm, '').replace(/\*\*([^*\n]+?)\*\*/g, '$1');
  const line = (label: string) => (raw.match(new RegExp(`^\\s*${label}\\s*[:：]\\s*(.+)$`, 'm'))?.[1] ?? '').trim();
  const parts = input.split(/^\s*(?:#{1,4}\s*)?(?:\*\*)?متن کامل(?:\*\*)?\s*[:：]?\s*(?:\*\*)?\s*$/m);
  const body = parts[1] ?? '';
  return {
    seoTitle: line('عنوان سئو'),
    seoDescription: line('توضیح متا'),
    shortDescription: line('توضیح کوتاه'),
    imageAlt: line('متن تصویر'),
    bodyMd: body.trim(),
  };
}

export function checkProductDraft(d: ProductDraft, links: LinkTarget[]): string[] {
  const issues: string[] = [];
  const all = [d.seoTitle, d.seoDescription, d.shortDescription, d.bodyMd].join('\n');
  const bad = all.match(FORBIDDEN);
  if (bad) issues.push(`کلمهٔ ممنوع: ${bad[0]}`);
  if (!d.seoTitle || d.seoTitle.length > 65) issues.push('عنوان سئو خالی یا بلند است');
  if (!d.seoDescription || d.seoDescription.length > 170) issues.push('توضیح متا خالی یا بلند است');
  if (d.shortDescription.split(/\s+/).length < 20) issues.push('توضیح کوتاه خیلی کوتاه است');
  const words = d.bodyMd.split(/\s+/).filter(Boolean).length;
  if (words < 120) issues.push(`متن کامل کوتاه است (${words} کلمه)`);
  const canon = (u: string) => { try { return decodeURI(u).replace(/\/?$/, '/'); } catch { return u; } };
  const allowed = new Set(links.map(l => canon(l.url)));
  for (const m of d.bodyMd.matchAll(/\]\((https?:[^)\s]+)\)/g)) if (!allowed.has(canon(m[1]))) issues.push(`لینک ناشناخته: ${m[1]}`);
  return issues;
}

/** Items of a batch read answer ({ items: [product | { id, error }] }) by id; refused ids map to null. Pure. */
export function productsFrom(answer: unknown): Map<number, ProductData | null> {
  const out = new Map<number, ProductData | null>();
  for (const it of ((answer as { items?: unknown[] })?.items ?? []) as Array<Record<string, unknown>>) {
    const id = Number(it?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    out.set(id, it.error ? null : ({ ...(it as object), id } as ProductData));
  }
  return out;
}

/**
 * Reads are gathered: up to 20 ids per request (product-content?ids=, one unit of the store's 60-a-minute limit
 * however many ids it carries), sent 300 ms after the first waiting id or as soon as 20 are waiting.
 */
type Waiting = { id: number; resolve: (p: ProductData) => void; reject: (e: unknown) => void };
const reads = (globalThis as { __productReads?: { queue: Waiting[]; timer?: ReturnType<typeof setTimeout> } }).__productReads ??= { queue: [] };

function flushReads(): void {
  if (reads.timer) clearTimeout(reads.timer);
  reads.timer = undefined;
  while (reads.queue.length) {
    const take = reads.queue.splice(0, 20);
    const ids = [...new Set(take.map(t => t.id))];
    storeApiGet<unknown>(`/product-content?ids=${ids.join(',')}`, { timeoutMs: 30_000 })
      .then(answer => {
        const got = productsFrom(answer);
        for (const t of take) {
          const p = got.get(t.id);
          if (p) t.resolve(p);
          else t.reject(new Error(`کالای ${t.id} در فروشگاه پیدا نشد.`));
        }
      })
      .catch(error => {
        for (const t of take) t.reject(error);
      });
  }
}

/** One product, read together with others that are asked for at about the same time. */
export function getProductBatched(id: number): Promise<ProductData> {
  return new Promise((resolve, reject) => {
    reads.queue.push({ id, resolve, reject });
    if (reads.queue.length >= 20) flushReads();
    else if (!reads.timer) reads.timer = setTimeout(flushReads, 300);
  });
}

export async function getProduct(id: number): Promise<ProductData> {
  const r = await storeApiGet<ProductData | { item?: ProductData; product?: ProductData }>(`/product-content?id=${id}`);
  const p = (r as { item?: ProductData }).item ?? (r as { product?: ProductData }).product ?? (r as ProductData);
  return { ...p, id };
}

export async function draftProduct(p: ProductData, links: LinkTarget[], opts: { keyword?: string; phrases?: string[]; ctx?: ReturnType<typeof createExecutionContext> } = {}): Promise<{ draft: ProductDraft; issues: string[] }> {
  const ctx = () => opts.ctx ?? createExecutionContext();
  const gen = async () => parseProductDraft(await generateText(productMessages(p, links, opts.keyword, opts.phrases), { model: DEFAULT_DRAFT_MODEL(), maxTokens: 4000, temperature: 0.3, stage: 'content-draft', useFallback: false }, ctx()));
  // some responses drop every ZWNJ («قطعهای»): regenerate once rather than guess the joins
  let draft = await gen();
  if (!zwnjHealthy(draft.bodyMd) || !zwnjHealthy(draft.shortDescription, 25)) draft = await gen();
  // the model sometimes writes only the body; ask once more for the four short fields, from the body it wrote
  if (draft.bodyMd && (!draft.seoTitle || !draft.seoDescription || !draft.shortDescription)) {
    const head = await generateText(headerMessages(p, draft.bodyMd), { model: DEFAULT_DRAFT_MODEL(), maxTokens: 800, temperature: 0.2, stage: 'content-draft', useFallback: false }, ctx());
    let h = parseProductDraft(`${head}\nمتن کامل:\n`);
    if (!zwnjHealthy(h.shortDescription, 25)) {
      const again = await generateText(headerMessages(p, draft.bodyMd), { model: DEFAULT_DRAFT_MODEL(), maxTokens: 800, temperature: 0.2, stage: 'content-draft', useFallback: false }, ctx());
      h = parseProductDraft(`${again}\nمتن کامل:\n`);
    }
    draft.seoTitle ||= h.seoTitle;
    draft.seoDescription ||= h.seoDescription;
    draft.shortDescription ||= h.shortDescription;
    draft.imageAlt ||= h.imageAlt;
  }
  draft.seoTitle = draft.seoTitle.slice(0, 65);
  const issues = checkProductDraft(draft, links);
  if (!zwnjHealthy(draft.bodyMd) || !zwnjHealthy(draft.shortDescription, 25)) issues.push('نیم‌فاصله‌های متن افتاده است');
  return { draft, issues };
}

export function productItem(id: number, d: ProductDraft) {
  return {
    id,
    short_description: markdownToSafeHtml(d.shortDescription).trim(),
    description: markdownToSafeHtml(d.bodyMd).trim(),
    seo_title: d.seoTitle,
    seo_description: d.seoDescription,
    image_alt: d.imageAlt,
  };
}

/** Draft each product; drafts with issues are reported and not sent. preview=true saves nothing in the store. */
export async function describeProducts(ids: number[], links: LinkTarget[], opts: { save: boolean; signal?: AbortSignal; onStep?: (s: { stage: string; detail?: string }) => void }) {
  const results: Array<{ id: number; name?: string; ok: boolean; issues: string[]; draft?: ProductDraft; store?: unknown; error?: string }> = [];
  const ready: Array<ReturnType<typeof productItem>> = [];
  for (const id of ids) {
    opts.signal?.throwIfAborted();
    try {
      const p = await getProduct(id);
      const { draft, issues } = await draftProduct(p, links);
      results.push({ id, name: p.name, ok: issues.length === 0, issues, draft });
      if (!issues.length) ready.push(productItem(id, draft));
      opts.onStep?.({ stage: 'product', detail: `${id}: ${issues.length ? issues.join('؛ ') : 'ok'}` });
    } catch (error) {
      results.push({ id, ok: false, issues: [], error: error instanceof Error ? error.message : String(error) });
    }
  }
  let store: unknown = null;
  for (let i = 0; i < ready.length; i += 20) {
    const batch = ready.slice(i, i + 20);
    store = await storeApiPost('/product-content', { preview: !opts.save, items: batch });
  }
  return { saved: opts.save, sent: ready.length, results, store };
}
