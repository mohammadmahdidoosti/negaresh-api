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

export type ServiceKind = 'repair' | 'fabrication' | 'rental';

export interface ServiceFact {
  label: string;
  value: string;
}

export interface ServiceFormField {
  id: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'date' | 'file';
  options?: string[];
  required?: boolean;
}

export interface ServiceInput {
  /** Page type: repair (symptom-first, /repair/), fabrication (order a part, /services/) or rental (/rent/). */
  kind?: ServiceKind;
  /** Main keyword and H1 basis, e.g. «تعمیر لیفتراک». */
  service: string;
  /** The cluster's searches (from the keyword sheet), most searched first. */
  keywords: ServiceKeyword[];
  /** Store categories whose parts belong on the page (names or slugs). */
  partCategories?: string[];
  cities?: string[];
  onsite?: boolean;
  /** Error-code finder (section 13): device slug such as 'boiler', and the brand slug on a brand page. */
  errorDevice?: string;
  errorBrand?: string;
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
  /** Cut on-site, warranty and dealer sentences out of the draft instead of failing QA (owner, 30 Dec 2026: «فقط در محلشو بردار»). */
  stripPromises?: boolean;
  /** Save even when a structure check fails (no «علامت» sections, keyword not in H1 …); safety checks still block. */
  force?: boolean;
  /** Writing guidance for this page type (install, maintenance …); goes to the prompt, not to the owner's facts. */
  guide?: string;
  /** Topics that have their own page (pillar-cluster): the matching section stays a short summary with a link. */
  clusters?: Array<{ name: string; url: string; covers: string }>;
  /** For a cluster page: its pillar, linked with this exact anchor text near the top. */
  pillar?: { name: string; url: string };
  /** Fabrication: what partner workshops typically handle (materials, thickness, bed size, tolerance, lead time…). */
  capabilities?: ServiceFact[];
  /** Rental: machines and capacities partners typically rent out. */
  fleet?: Array<{ model: string; capacity?: string; note?: string }>;
  /** Rental (or fabrication): usual terms — operator, transport, deposit, minimum time … */
  terms?: string[];
  /** Extra request-form fields for this page; the template adds name, mobile, city and description itself. */
  formFields?: ServiceFormField[];
  /** City page: the city this page is about (must be one of the parent's cities). */
  city?: string;
}

export interface ServiceDraft {
  h1: string;
  seoTitle: string;
  metaDescription: string;
  excerpt: string;
  bodyMd: string;
  faq: Array<{ q: string; a: string }>;
  /** Problem sections («علامت»): button label, full H2 title, anchor id. */
  symptoms: Array<{ id: string; label: string; title: string }>;
}

export const SERVICE_SYSTEM = `تو نویسندهٔ صفحه‌های خدمات «کاروان صنعت» هستی و فارسی روان و دقیق با نیم‌فاصلهٔ درست می‌نویسی.
کاروان صنعت فروشگاه تجهیزات صنعتی است و برای تعمیر، درخواست مشتری را می‌گیرد و آن را با تعمیرکاران همکار هماهنگ و پیگیری می‌کند. کاروان صنعت خودش کارگاه یا نمایندگی رسمی هیچ برندی نیست.
قواعد سخت:
- هرگز ننویس «کارگاه ما»، «تکنسین‌های ما»، «تعمیرگاه ما»، «نمایندگی رسمی» یا «نمایندگی مجاز». بنویس «تعمیرکاران همکار کاروان صنعت».
- هیچ عدد قیمت، دستمزد، تومان، درصد تخفیف یا مدت ضمانت ننویس. فقط عواملی را که روی هزینه اثر دارند توضیح بده.
- آدرس، شمارهٔ تلفن، ساعت کاری و ادعای «۲۴ ساعته» یا «فوری» ننویس مگر در «اطلاعات صاحب سایت» آمده باشد.
- «تعمیر در محل» یا «اعزام تعمیرکار» را فقط وقتی بنویس که در «اطلاعات صاحب سایت» آمده باشد؛ وگرنه نه قولش را بده و نه ردش کن.
- زمان یا سرعت را قول نده («سریع‌ترین زمان»، «همان روز»).
- از ضمانت یا گارانتی حرف نزن مگر در «اطلاعات صاحب سایت» آمده باشد. اگر کاربر دربارهٔ تعمیر در محل یا ضمانت می‌پرسد، فقط بگو تعمیرکار همکار پس از بررسی اعلام می‌کند.
- «بهترین»، «ارزان‌ترین»، «تضمینی» و ادعای مطلق ممنوع. نظر یا امتیاز مشتری نساز.
- فقط دانش فنی جاافتاده و مطمئن. هر جا مطمئن نیستی کلی بنویس. برند فقط از فهرست داده‌شده.
صفحه «عیب‌یابی‌محور» است: کاربر اول مشکلش را انتخاب می‌کند، تشخیص کوتاه و کاربردی می‌خواند و برای همان مشکل درخواست تعمیر ثبت می‌کند.
- در چک‌هایی که به کاربر می‌گویی فقط کارهای بی‌خطر بیاور (دیدن، بو کردن، شنیدن، سطح روغن و سوخت، باتری و کابل، کلید اضطراری). هر جا پای فشار هیدرولیک، برق اصلی، باز کردن قطعه یا بار معلق است، صریح بنویس که خودش دست نزند.
خروجی دقیقاً با این قالب (هر برچسب در خط خودش):
عنوان سئو: <حداکثر ۶۰ نویسه، به شکل «<کلمهٔ اصلی>: عیب‌یابی و هزینهٔ تقریبی» یا نزدیک به آن؛ کلمهٔ اصلی در ابتدا و واژهٔ «هزینه» حتماً در عنوان؛ عدد نه>
توضیح متا: <۹۰ تا ۱۲۰ نویسه (قالب صفحه حدود ۳۵ نویسهٔ «دستمزد از حدود …» به آخرش اضافه می‌کند)، با کلمهٔ اصلی، اشاره به عیب‌یابی و «هزینهٔ تقریبی هر کار» (بدون عدد؛ عدد را قالب صفحه اضافه می‌کند) و دعوت به ثبت درخواست>
معرفی: <۱ تا ۲ جمله خطاب به کاربر که با مشکل او شروع می‌شود، مثل «لیفتراک‌تان روشن نمی‌شود یا جکش بالا نمی‌رود؟ مشکل را انتخاب کنید، علت‌های رایج را ببینید و برای همان مشکل درخواست تعمیر ثبت کنید.» هرگز با «این صفحه» شروع نکن.>
# <H1 با کلمهٔ اصلی>
## علامت: <برچسب کوتاه ۲ تا ۵ کلمه برای دکمه، مثل «روشن نمی‌شود»> | <تیتر کامل بخش با نام دستگاه، مثل «لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل»>
<یک جملهٔ خلاصه: بیشتر وقت‌ها علت چیست>
<جدول Markdown با ستون‌های «علت احتمالی | نشانه | چه کسی» از رایج به نادر؛ ستون آخر فقط «خودتان چک کنید» یا «کار تعمیرکار»>
**چک‌های ساده و بی‌خطر:** <فهرست ۲ تا ۴ موردی>
**کی باید تعمیرکار بیاید:** <۱ تا ۲ جمله>
(۵ تا ۸ بخش «علامت»، پرجست‌وجوترین و رایج‌ترین اول؛ هر بخش ۱۲۰ تا ۲۰۰ کلمه. علامت‌ها را از جست‌وجوهای داده‌شده و خرابی‌های رایج همین دستگاه انتخاب کن.)
## <بخش‌های کلی بعد از علامت‌ها: انواع دستگاه و برندها و قطعه‌های پرمصرف (اگر جست‌وجو شده)، «عوامل مؤثر بر هزینهٔ تعمیر» (بدون عدد)، نکته‌های نگهداری>
## سؤالات متداول
### <سؤال>
<پاسخ ۲ تا ۳ جمله>
(۴ تا ۷ سؤال؛ بخش «نتیجه‌گیری» و «چطور درخواست ثبت کنم» ننویس، دکمه‌ها را قالب صفحه می‌گذارد.)`;

const COMMON_RULES = `- هرگز ننویس «کارگاه ما»، «تعمیرگاه ما»، «ناوگان ما»، «نمایندگی رسمی» یا «نمایندگی مجاز». بنویس «کارگاه‌های همکار کاروان صنعت» یا «همکاران کاروان صنعت».
- هیچ مبلغ، تومان، ریال، دستمزد، نرخ یا درصد تخفیف ننویس. فقط عواملی را که روی هزینه اثر دارند توضیح بده (عدد را قالب صفحه نشان می‌دهد).
- آدرس، شمارهٔ تلفن و ساعت کاری ننویس.
- «بهترین» (حتی «بهترین قیمت» یا «بهترین گزینه»)، «سریع‌ترین»، «شبانه‌روزی»، «۲۴ ساعته»، «فوری»، «اکسپرس»، «ارسال فوری» و «تحویل همان روز» ننویس مگر در «اطلاعات صاحب سایت» آمده باشد. زمان را فقط از «اطلاعات صاحب سایت» و با «معمولاً» بیاور.
- از ضمانت یا گارانتی حرف نزن مگر در «اطلاعات صاحب سایت» آمده باشد؛ اگر لازم شد بگو شرایط را همکار پیش از شروع کار اعلام می‌کند.
- «بهترین»، «ارزان‌ترین»، «تضمینی» و ادعای مطلق ممنوع. نظر یا امتیاز مشتری نساز.
- عددهای فنی (ضخامت، ابعاد، دقت، تناژ، کاوا) را فقط از «اطلاعات صاحب سایت» بیاور و با «معمولاً» یا «بسته به کارگاه» بنویس؛ عدد فنی از خودت نساز.
- فقط دانش فنی جاافتاده و مطمئن؛ هر جا مطمئن نیستی کلی بنویس.`;

export const FABRICATION_SYSTEM = `تو نویسندهٔ صفحه‌های «سفارش ساخت» کاروان صنعت هستی و فارسی روان و دقیق با نیم‌فاصلهٔ درست می‌نویسی.
کاروان صنعت فروشگاه تجهیزات صنعتی است؛ سفارش ساخت (برش، ماشین‌کاری، ریخته‌گری، تزریق، قالب‌سازی، سوله و…) را می‌گیرد و با کارگاه‌ها و پیمانکاران همکار هماهنگ و پیگیری می‌کند. کاروان صنعت خودش کارگاه نیست.
قواعد سخت:
${COMMON_RULES}
- «در محل» (کار در محل مشتری) را قول نده مگر در «اطلاعات صاحب سایت» آمده باشد.
مخاطب سفارش‌دهندهٔ صنعتی است: می‌خواهد بداند کار او شدنی است، چه چیزی باید بفرستد و قیمت به چه بستگی دارد. نکته‌های کاربردی بده، نه کلی‌گویی.
خروجی دقیقاً با این قالب (هر برچسب در خط خودش):
عنوان سئو: <حداکثر ۶۰ نویسه؛ کلمهٔ اصلی در ابتدا و «هزینه» یا «قیمت» در عنوان؛ مثل «<کلمهٔ اصلی>: سفارش آنلاین و هزینهٔ تقریبی»؛ عدد نه>
توضیح متا: <حداکثر ۱۲۰ نویسه (سخت؛ قالب صفحه عدد قیمت را به آخرش اضافه می‌کند) با کلمهٔ اصلی، «ارسال نقشه» و «هزینهٔ تقریبی»؛ بدون عدد و بدون فهرست شهرها>
معرفی: <۱ تا ۲ جمله خطاب به کاربر، مثل «نقشه یا نمونهٔ قطعه‌تان را بفرستید تا کارگاه‌های همکار کاروان صنعت قیمت و زمان ساخت را اعلام کنند.» هرگز با «این صفحه» شروع نکن.>
# <H1 با کلمهٔ اصلی>
## <کاربردها: چه قطعه‌ها و کارهایی با این روش ساخته می‌شود>
## <جنس‌ها، ابعاد و توانایی‌های رایج — از اطلاعات صاحب سایت، با «معمولاً»>
## <روش‌ها و انواع (اگر جست‌وجو شده)، و مقایسهٔ کوتاه با روش‌های جایگزین>
## <چه فایل یا اطلاعاتی بفرستید: قالب فایل، مقیاس، جنس، ضخامت، تعداد، تلورانس>
## <عوامل مؤثر بر هزینه (بدون عدد) و نکته‌های طراحی برای ارزان‌تر شدن>
## <مراحل سفارش و زمان آماده شدن، کلی و با «معمولاً»>
(بخش‌های ## را با جست‌وجوهای داده‌شده تطبیق بده؛ هر جست‌وجو یا یک بخش ## / ### است یا یک سؤال متداول. هر بخش ۱۰۰ تا ۲۵۰ کلمه.)
## سؤالات متداول
### <سؤال>
<پاسخ ۲ تا ۳ جمله>
(۴ تا ۷ سؤال؛ بخش «نتیجه‌گیری» و «چطور سفارش بدهم» ننویس، فرم را قالب صفحه می‌گذارد.)`;

export const RENTAL_SYSTEM = `تو نویسندهٔ صفحه‌های «اجاره» کاروان صنعت هستی و فارسی روان و دقیق با نیم‌فاصلهٔ درست می‌نویسی.
کاروان صنعت فروشگاه تجهیزات صنعتی است؛ درخواست اجارهٔ ماشین‌آلات و ابزار را می‌گیرد و با همکاران اجاره‌دهنده هماهنگ و پیگیری می‌کند. کاروان صنعت خودش ناوگان اجاره ندارد.
قواعد سخت:
${COMMON_RULES}
مخاطب پیمانکار، کارفرمای پروژه یا مدیر کارخانه است: می‌خواهد بداند چه دستگاه و ظرفیتی لازم دارد، شرایط اجاره معمولاً چیست و هزینه به چه بستگی دارد.
- نکته‌های ایمنی و آماده‌سازی محل کار را دقیق و کاربردی بنویس (زمین، فضای مانور، برق، مجوز).
خروجی دقیقاً با این قالب (هر برچسب در خط خودش):
عنوان سئو: <حداکثر ۶۰ نویسه؛ کلمهٔ اصلی در ابتدا و «هزینه» یا «قیمت» در عنوان؛ مثل «<کلمهٔ اصلی>: انواع، شرایط و هزینهٔ تقریبی»؛ عدد نه>
توضیح متا: <حداکثر ۱۲۰ نویسه (سخت؛ قالب صفحه عدد قیمت را به آخرش اضافه می‌کند) با کلمهٔ اصلی، «هزینهٔ تقریبی» و دعوت به ثبت درخواست اجاره؛ بدون عدد و بدون فهرست شهرها>
معرفی: <۱ تا ۲ جمله خطاب به کاربر که با نیاز او شروع می‌شود. هرگز با «این صفحه» شروع نکن.>
# <H1 با کلمهٔ اصلی>
## <انواع و ظرفیت‌ها — از اطلاعات صاحب سایت>
## <کدام دستگاه و ظرفیت برای کار شما مناسب است (راهنمای انتخاب)>
## <شرایط رایج اجاره: اپراتور، حمل، حداقل زمان، مدارک — از اطلاعات صاحب سایت، با «معمولاً»>
## <عوامل مؤثر بر هزینهٔ اجاره (بدون عدد)>
## <آماده‌سازی محل و نکته‌های ایمنی>
(بخش‌ها را با جست‌وجوهای داده‌شده تطبیق بده؛ هر جست‌وجو یا یک بخش ## / ### است یا یک سؤال متداول. هر بخش ۱۰۰ تا ۲۵۰ کلمه.)
## سؤالات متداول
### <سؤال>
<پاسخ ۲ تا ۳ جمله>
(۴ تا ۷ سؤال؛ بخش «نتیجه‌گیری» و «چطور درخواست بدهم» ننویس، فرم را قالب صفحه می‌گذارد.)`;

const systemFor = (kind: ServiceKind = 'repair') => (kind === 'fabrication' ? FABRICATION_SYSTEM : kind === 'rental' ? RENTAL_SYSTEM : SERVICE_SYSTEM);

export function serviceMessages(input: ServiceInput, store = ''): Array<{ role: 'system' | 'user'; content: string }> {
  const kw = input.keywords
    .filter(k => k.q.trim())
    .slice(0, 40)
    .map(k => `- ${k.q}${k.volume ? ` (${k.volume} در ماه)` : ''}${k.intent ? ` — ${k.intent}` : ''}`)
    .join('\n');
  const target = Math.min(2200, Math.max(700, input.words ?? 1300));
  const kind = input.kind ?? 'repair';
  const owner = [
    input.city ? `این صفحهٔ شهری «${input.city}» است: «${input.city}» را در H1 و یک بار در معرفی بیاور و یک بخش کوتاه دربارهٔ پوشش در ${input.city} (بدون آدرس و نام محله) بنویس.` : '',
    input.capabilities?.length ? `توانایی‌های رایج کارگاه‌های همکار (عددها را فقط از اینجا و با «معمولاً» بیاور):\n${input.capabilities.map(c => `- ${c.label}: ${c.value}`).join('\n')}` : '',
    input.fleet?.length ? `دستگاه‌ها و ظرفیت‌های رایج همکاران:\n${input.fleet.map(f => `- ${f.model}${f.capacity ? ` (${f.capacity})` : ''}${f.note ? ` — ${f.note}` : ''}`).join('\n')}` : '',
    input.terms?.length ? `شرایط رایج (با «معمولاً» و «بسته به همکار»):\n${input.terms.map(t => `- ${t}`).join('\n')}` : '',
    input.cities?.length ? `شهرهای تحت پوشش: ${input.cities.join('، ')}` : '',
    input.onsite && kind === 'repair' ? 'تعمیر در محل انجام می‌شود (برای دستگاه‌هایی که جابه‌جایی‌شان سخت است این را برجسته کن).' : '',
    input.notes?.trim() ? `نکته‌های صاحب سایت: ${input.notes.trim()}` : '',
  ].filter(Boolean).join('\n');
  const cluster = [
    input.clusters?.length
      ? `این موضوع‌ها صفحهٔ جدا و کامل دارند. در بخش مربوط فقط ۲ تا ۳ جمله خلاصه بنویس (بخش علامت با جدول کوتاه ۲ ردیفی) و در آخر همان بخش یک خط «راهنمای کامل: [نام](آدرس)» بگذار؛ جزئیات را تکرار نکن:\n${input.clusters.map(c => `- [${c.name}](${c.url}) — ${c.covers}`).join('\n')}`
      : '',
    input.pillar
      ? `این صفحه زیرمجموعهٔ «${input.pillar.name}» است. در پاراگراف اول بخش اول، عبارت «${input.pillar.name}» را به شکل [${input.pillar.name}](${input.pillar.url}) لینک بده. فقط دربارهٔ موضوع همین صفحه عمیق بنویس و موضوع‌های کلی صفحهٔ اصلی (برندها، عوامل هزینه به‌طور کلی) را کوتاه کن.`
      : '',
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: systemFor(kind) },
    {
      role: 'user',
      content: `صفحهٔ ${kind === 'fabrication' ? 'سفارش ساخت' : kind === 'rental' ? 'اجاره' : 'خدمت'} «${input.service.trim()}» را بنویس، حدود ${target} کلمه. کلمهٔ اصلی: «${input.service.trim()}».
این جست‌وجوهای واقعی گوگل را پوشش بده؛ هرکدام یا یک بخش ## / ### است یا یک سؤال متداول. ${kind === 'repair' ? 'جست‌وجوهای خرید قطعه را در بخش قطعه‌ها پوشش بده و جست‌وجوهای آموزشی را کوتاه' : 'جست‌وجوهای قیمت را در بخش «عوامل مؤثر بر هزینه» (بدون عدد) و جست‌وجوهای آموزشی را کوتاه پوشش بده'}:
${kw}
${owner ? `\nاطلاعات صاحب سایت:\n${owner}\n` : ''}${cluster ? `\nساختار ستون و خوشه:\n${cluster}\n` : ''}${input.guide?.trim() ? `\nراهنمای نوع صفحه:\n${input.guide.trim()}\n` : ''}${store ? `\n${store}\n` : ''}`,
    },
  ];
}

const slugify = (s: string) =>
  s.trim().replace(/[‌\s]+/g, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '');

const LABEL = (name: string) => new RegExp(`^\\s*${name}\\s*[:：]\\s*(.+)$`, 'm');

/** The model's labelled Markdown → draft parts. The FAQ leaves the body (the template renders it from meta). */
export function parseServiceDraft(raw: string): ServiceDraft {
  const text = raw.replace(/^```(?:markdown|md)?\s*|```\s*$/g, '').trim();
  // Rank Math adds the site name itself.
  const seoTitle = (text.match(LABEL('عنوان سئو'))?.[1].trim() ?? '').replace(/\s*[|｜\-–]\s*کاروان\s*صنعت\s*$/u, '');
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
  const symptoms: ServiceDraft['symptoms'] = [];
  body = body.replace(/^##\s+علامت\s*[:：]\s*(.+?)\s*[|｜]\s*(.+)$/gm, (_m, label: string, title: string) => {
    const base = slugify(label) || `mored-${symptoms.length + 1}`;
    let id = base;
    for (let n = 2; symptoms.some(x => x.id === id); n++) id = `${base}-${n}`;
    symptoms.push({ id, label: label.trim(), title: title.trim() });
    return `## ${title.trim()}`;
  });
  return { h1, seoTitle, metaDescription, excerpt, bodyMd: body.trim(), faq, symptoms };
}

/** Order/rental drafts: the model keeps writing «بهترین گزینه» or «سریع‌ترین زمان» despite the rules; soften those
 * few stock phrases instead of throwing the whole draft away. Anything else still goes through QA. */
export function softenDraft(d: ServiceDraft): ServiceDraft {
  const fix = (t: string) =>
    t
      .replace(/بهترین(?=\s+(گزینه|روش|انتخاب|راه|حالت|کیفیت|نتیجه))/g, 'مناسب‌ترین')
      .replace(/(در\s+)?سریع(?:‌|\s)?ترین\s+زمان(\s+ممکن)?/g, 'در زمان مناسب')
      .replace(/بهترین\s+قیمت/g, 'قیمت مناسب');
  return { ...d, h1: fix(d.h1), seoTitle: fix(d.seoTitle), metaDescription: fix(d.metaDescription), excerpt: fix(d.excerpt), bodyMd: fix(d.bodyMd), faq: d.faq.map(f => ({ q: fix(f.q), a: fix(f.a) })) };
}

export interface ServiceCheck {
  level: 'pass' | 'warn' | 'fail';
  name: string;
  detail?: string;
}

const CLAIMS = /(کارگاه|تعمیرگاه|تکنسین(?:‌|\s)?های|تعمیرکاران)\s+ما(?![\u200c\p{L}])|نمایندگی\s+(رسمی|مجاز)|بهترین|ارزان(?:‌|\s)?ترین|تضمینی|۲۴\s*ساعته|24\s*ساعته/u;
const MONEY = /((?<![\p{L}\u200c])(?:تومان|ریال)(?![\p{L}])|[0-9۰-۹][0-9۰-۹,٬.]*\s*(هزار|میلیون)|٪\s*تخفیف|درصد\s*تخفیف)/u;
const ONSITE = /(تعمیر|سرویس|عیب‌یابی|عیب یابی)\s+(در|به)\s+محل|در\s+محل(?![\u200c\p{L}])(?!\s+امن)|اعزام|به\s+محل\s+(شما|کار|مشتری)|سریع(‌|\s)?ترین\s+زمان|همان\s+روز/u;
const ADDRESS = /(خیابان|کوچه|بلوار)\s+[^\s]+|پلاک\s*[0-9۰-۹]|۰۲۱|021|09[0-9]{2}|۰۹[۰-۹]{2}/u;
/** Fabrication/rental text may say «۵ هزار قطعه»; only currency words and «… میلیون/میلیارد» amounts count as a price. */
const MONEY_ORDER = /((?<![\p{L}\u200c])(?:تومان|ریال)(?![\p{L}])|[0-9۰-۹][0-9۰-۹,٬.]*\s*(میلیون|میلیارد)(?!\s*(قطعه|عدد|بار|نفر))|٪\s*تخفیف|درصد\s*تخفیف)/u;
/** Speed/availability promises the partners may not keep. */
const FAST = /شبانه(?:‌|\s)?روزی|۲۴\s*ساعته|24\s*ساعته|(?<![\p{L}\u200c])فوری(?![\p{L}])|اکسپرس|همان\s+روز|سریع(?:‌|\s)?ترین\s+زمان/u;
const OWN_FLEET = /(ناوگان|دستگاه(?:‌|\s)?های|کارگاه(?:‌|\s)?های|پیمانکاران)\s+ما(?![\p{L}])/u;

/** Guard rails for a service draft; a `fail` blocks saving. */
export function checkServiceDraft(d: ServiceDraft, input: Pick<ServiceInput, 'service' | 'notes' | 'onsite'> & Partial<Pick<ServiceInput, 'kind' | 'city'>>): { level: ServiceCheck['level']; checks: ServiceCheck[]; words: number } {
  const kind = input.kind ?? 'repair';
  const all = [d.h1, d.seoTitle, d.metaDescription, d.excerpt, d.bodyMd, ...d.faq.flatMap(f => [f.q, f.a])].join('\n');
  const words = d.bodyMd.split(/\s+/).filter(Boolean).length;
  const key = input.service.trim().replace(/\s+/g, ' ');
  const flat = (s: string) => s.replace(/[\s‌]+/g, ' ');
  const checks: ServiceCheck[] = [];
  const claim = all.match(CLAIMS) ?? (kind === 'repair' ? null : all.match(OWN_FLEET));
  checks.push(claim ? { level: 'fail', name: 'ادعای نادرست', detail: claim[0] } : { level: 'pass', name: 'ادعای نادرست' });
  const money = all.match(kind === 'repair' ? MONEY : MONEY_ORDER);
  checks.push(money ? { level: 'fail', name: 'عدد قیمت در متن', detail: money[0] } : { level: 'pass', name: 'عدد قیمت در متن' });
  const addr = input.notes ? null : all.match(ADDRESS);
  checks.push(addr ? { level: 'fail', name: 'آدرس یا تلفن', detail: addr[0] } : { level: 'pass', name: 'آدرس یا تلفن' });
  // A shed, a steel frame or site welding is built at the customer's project by nature: «در محل پروژه/نصب/کارگاه» is a fact, not a visit promise.
  const onsiteText = kind === 'fabrication' ? all.replace(/در[\s\u200c]+محل[\s\u200c]+(?:پروژه|نصب|اجرا|کارگاه|کارخانه|ساخت)/gu, '') : all;
  const onsite = input.onsite || kind === 'rental' ? null : onsiteText.match(ONSITE);
  // In a rental a «ضمانت‌نامه» or «چک ضمانت» is the customer's security deposit, not a warranty promise.
  const warrantyRe = kind === 'rental' ? /(?<!چک\s)ضمانت(?![‌\s]?نامه)|گارانتی/u : /ضمانت|گارانتی/u;
  const warranty = /ضمانت|گارانتی/.test(input.notes ?? '') ? null : all.match(warrantyRe);
  checks.push(warranty ? { level: 'fail', name: 'قول ضمانت', detail: warranty[0] } : { level: 'pass', name: 'قول ضمانت' });
  checks.push(onsite ? { level: 'fail', name: 'قول تعمیر در محل', detail: onsite[0] } : { level: 'pass', name: 'قول تعمیر در محل' });
  if (kind !== 'repair') {
    const notes = input.notes ?? '';
    const fast = all.match(FAST);
    const allowed = fast && notes.replace(/[\s‌]+/g, ' ').includes(fast[0].replace(/[\s‌]+/g, ' '));
    checks.push(fast && !allowed ? { level: 'fail', name: 'قول سرعت یا شبانه‌روزی', detail: fast[0] } : { level: 'pass', name: 'قول سرعت یا شبانه‌روزی' });
    if (input.city) checks.push(flat(d.h1).includes(flat(input.city)) ? { level: 'pass', name: 'شهر در H1' } : { level: 'fail', name: 'شهر در H1', detail: d.h1 });
  }
  checks.push(d.h1 && flat(d.h1).includes(flat(key)) ? { level: 'pass', name: 'کلمهٔ اصلی در H1' } : { level: 'fail', name: 'کلمهٔ اصلی در H1', detail: d.h1 || 'H1 ندارد' });
  checks.push(/^\s*این\s+صفحه/.test(d.excerpt) ? { level: 'warn', name: 'شروع معرفی', detail: d.excerpt.slice(0, 30) } : { level: 'pass', name: 'شروع معرفی' });
  checks.push(d.seoTitle && d.seoTitle.length <= 65 && flat(d.seoTitle).includes(flat(key)) ? { level: 'pass', name: 'عنوان سئو' } : { level: 'warn', name: 'عنوان سئو', detail: d.seoTitle || 'ندارد' });
  checks.push((kind === 'repair' ? /هزینه/ : /هزینه|قیمت/).test(d.seoTitle) ? { level: 'pass', name: 'هزینه در عنوان' } : { level: 'warn', name: 'هزینه در عنوان', detail: d.seoTitle || 'ندارد' });
  checks.push(d.metaDescription.length >= 80 && d.metaDescription.length <= 125 ? { level: 'pass', name: 'توضیح متا' } : { level: 'warn', name: 'توضیح متا', detail: `${d.metaDescription.length} نویسه` });
  checks.push(d.faq.length >= 3 ? { level: 'pass', name: 'سؤالات متداول' } : { level: 'warn', name: 'سؤالات متداول', detail: `${d.faq.length} سؤال` });
  checks.push(words >= 500 ? { level: 'pass', name: 'طول متن' } : { level: 'warn', name: 'طول متن', detail: `${words} کلمه` });
  if (kind === 'repair') checks.push(d.symptoms.length >= 4 ? { level: 'pass', name: 'بخش‌های علامت' } : { level: d.symptoms.length ? 'warn' : 'fail', name: 'بخش‌های علامت', detail: `${d.symptoms.length} بخش` });
  checks.push(/^##\s+/m.test(d.bodyMd) ? { level: 'pass', name: 'تیترهای H2' } : { level: 'fail', name: 'تیترهای H2' });
  const level = checks.some(c => c.level === 'fail') ? 'fail' : checks.some(c => c.level === 'warn') ? 'warn' : 'pass';
  return { level, checks, words };
}


const PROMISE_PARTS = (onsite: boolean) =>
  [onsite ? '' : ONSITE.source, 'ضمانت|گارانتی', 'نمایندگی\\s+(رسمی|مجاز)', CLAIMS.source, MONEY.source, ADDRESS.source, FAST.source, OWN_FLEET.source].filter(Boolean).join('|');

/**
 * Remove promise-shaped text without a new model call: prose sentences that mention it go, a table cell or heading
 * keeps its other words, list items and FAQ items about it go. `keepOnsite` for install pages (on site by nature). Pure.
 */
export function stripPromises(d: ServiceDraft, keepOnsite = false): ServiceDraft {
  const PROMISE = new RegExp(PROMISE_PARTS(keepOnsite), 'u');
  const PROMISE_G = new RegExp(PROMISE.source, 'gu');
  const cut = (t: string) => t.replace(PROMISE_G, '').replace(/\s{2,}/g, ' ').replace(/\s+([،.؟!])/g, '$1').trim();
  const prose = (t: string) =>
    t
      .split(/(?<=[.!؟?])\s+/)
      .filter(x => !PROMISE.test(x))
      .join(' ');
  const body = d.bodyMd
    .split('\n')
    .map(line => {
      if (!PROMISE.test(line)) return line;
      if (/^\s*(\||#)/.test(line)) return cut(line);
      if (/^\s*([-*]|\d+[.)])\s/.test(line)) return '';
      const p = prose(line);
      return PROMISE.test(p) ? cut(p) : p;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const short = (t: string) => {
    if (!PROMISE.test(t)) return t;
    const p = prose(t);
    return p && !PROMISE.test(p) ? p : cut(t);
  };
  return {
    ...d,
    h1: cut(d.h1),
    seoTitle: cut(d.seoTitle),
    metaDescription: short(d.metaDescription),
    excerpt: short(d.excerpt),
    bodyMd: body,
    faq: d.faq.filter(f => !PROMISE.test(`${f.q} ${f.a}`)),
    symptoms: d.symptoms.map(x => ({ ...x, label: cut(x.label), title: cut(x.title) })),
  };
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textOf = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Give each problem section's <h2> its anchor id and close the section with the store's request-button placeholder. */
export function addSymptomAnchors(html: string, symptoms: ServiceDraft['symptoms']): string {
  if (!symptoms.length) return html;
  const parts = html.split(/(?=<h2[\s>])/);
  let open: ServiceDraft['symptoms'][number] | null = null;
  const out: string[] = [];
  for (const part of parts) {
    const m = part.match(/^<h2([^>]*)>([\s\S]*?)<\/h2>/);
    if (!m) { out.push(part); continue; }
    if (open) out[out.length - 1] = `${out[out.length - 1].trimEnd()}\n<div class="cs-srv-cta" data-issue="${esc(open.label)}"></div>\n`;
    const hit = symptoms.find(x => x.title.replace(/\s+/g, ' ') === textOf(m[2]));
    open = hit ?? null;
    out.push(hit ? part.replace(/^<h2([^>]*)>/, `<h2${m[1].replace(/\s*id="[^"]*"/, '')} id="${esc(hit.id)}">`) : part);
  }
  if (open) out[out.length - 1] = `${out[out.length - 1].trimEnd()}\n<div class="cs-srv-cta" data-issue="${esc(open.label)}"></div>\n`;
  return out.join('');
}

/** A pillar lists every cluster page in a fixed «راهنماهای تخصصی» block at the end, whatever the text linked. */
export function addClusterGuides(html: string, service: string, clusters: Array<{ name: string; url: string; covers: string }>): string {
  if (!clusters.length) return html;
  const items = clusters.map(c => `<li><a href="${esc(c.url)}">${esc(c.name)}</a>${c.covers ? `: ${esc(c.covers)}` : ''}</li>`).join('');
  return `${html.trimEnd()}\n<h2 id="rahnama">راهنماهای تخصصی ${esc(service.trim())}</h2>\n<ul class="cs-srv-guides">${items}</ul>\n`;
}

/** A cluster page links back to its pillar; when the model did not, add one sentence after the first paragraph. */
export function ensurePillarLink(html: string, pillar: { name: string; url: string }): string {
  const href = (u: string) => u.replace(/\/$/, '');
  const has = [...html.matchAll(/href="([^"]+)"/g)].some(m => { try { return href(decodeURI(m[1])) === href(decodeURI(pillar.url)); } catch { return href(m[1]) === href(pillar.url); } });
  if (has) return html;
  const line = `<p>این راهنما بخشی از <a href="${esc(pillar.url)}">${esc(pillar.name)}</a> در کاروان صنعت است.</p>`;
  const i = html.indexOf('</p>');
  return i >= 0 ? `${html.slice(0, i + 4)}\n${line}${html.slice(i + 4)}` : `${line}\n${html}`;
}

/** Request-form fields the template shows when a page sends none (name, mobile, city and description are always there). */
export const DEFAULT_FORM: Record<'fabrication' | 'rental', ServiceFormField[]> = {
  fabrication: [
    { id: 'file', label: 'فایل نقشه یا عکس نمونه', type: 'file' },
    { id: 'material', label: 'جنس', type: 'text' },
    { id: 'qty', label: 'تعداد', type: 'number', required: true },
    { id: 'deadline', label: 'موعد تحویل', type: 'date' },
  ],
  rental: [
    { id: 'model', label: 'دستگاه و ظرفیت', type: 'text', required: true },
    { id: 'start', label: 'تاریخ شروع', type: 'date', required: true },
    { id: 'duration', label: 'مدت اجاره', type: 'text' },
    { id: 'operator', label: 'با اپراتور؟', type: 'select', options: ['بله', 'نه', 'فرقی ندارد'] },
  ],
};

/** The REST body for `POST /wp-json/wp/v2/services` (always a draft). */
export function servicePayload(d: ServiceDraft, html: string, input: ServiceInput, partIds: number[], today = new Date().toISOString().slice(0, 10)) {
  const prices = (input.prices ?? []).filter(p => p.job?.trim() && p.range?.trim());
  return {
    title: d.h1,
    slug: input.slug?.trim() || slugify(input.service),
    status: 'draft' as const,
    content: `<!-- negaresh:service kind=${input.kind ?? 'repair'} service=${slugify(input.service)} -->\n${html}`,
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
      cs_srv_symptoms: JSON.stringify(d.symptoms.map(x => ({ id: x.id, label: x.label }))),
      cs_srv_kind: input.kind ?? 'repair',
      ...(input.errorDevice ? { cs_srv_error_device: input.errorDevice } : {}),
      ...(input.errorBrand ? { cs_srv_error_brand: input.errorBrand } : {}),
      ...(input.kind && input.kind !== 'repair'
        ? {
            cs_srv_capabilities: JSON.stringify((input.capabilities ?? []).filter(c => c.label?.trim() && c.value?.trim())),
            cs_srv_fleet: JSON.stringify((input.fleet ?? []).filter(f => f.model?.trim())),
            cs_srv_terms: JSON.stringify((input.terms ?? []).filter(t => t?.trim())),
            cs_srv_form: JSON.stringify(input.formFields?.length ? input.formFields : DEFAULT_FORM[input.kind]),
            cs_srv_city: input.city?.trim() ?? '',
          }
        : {}),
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
  const parsed = (input.kind ?? 'repair') === 'repair' ? parseServiceDraft(raw) : softenDraft(parseServiceDraft(raw));
  const draft = input.stripPromises ? stripPromises(parsed, !!input.onsite) : parsed;
  const qa = checkServiceDraft(draft, input);
  // Repair pages link any matched store category; order/rental pages only categories that share a word with the
  // service or its part categories (otherwise «نمای ساختمان» or «موتور دیزل» get linked from a crane page).
  const topic = new Set(`${input.service} ${(input.partCategories ?? []).join(' ')}`.split(/[\s‌،,]+/).filter(w => w.length >= 3 && !/^(اجاره|کرایه|خدمات|سفارش|دستگاه|تجهیزات|قیمت)$/.test(w)));
  const targets = matchCategories(draft.bodyMd)
    .filter(t => t.products > 0)
    .filter(t => (input.kind ?? 'repair') === 'repair' || t.name.split(/[\s‌،,]+/).some(w => topic.has(w)));
  const linked = linkHtml(markdownToSafeHtml(draft.bodyMd), targets, 5);
  let html = addSymptomAnchors(linked.html, draft.symptoms);
  if (input.pillar) html = ensurePillarLink(html, input.pillar);
  if (input.clusters?.length) html = addClusterGuides(html, input.service, input.clusters);
  const payload = servicePayload(draft, html, input, partIds);
  return { draft, qa, payload, links: linked.linked.map(t => t.name), partCategories: parts.map(c => c.name) };
}

/** The page as it would be saved, without writing anything. */
export async function preview(input: ServiceInput) {
  return build(input);
}

/** Save a DRAFT `cs_service` page (and its Rank Math title/description). Refuses when QA fails. */
export async function draft(input: ServiceInput) {
  const b = await build(input);
  const SAFETY = /ادعای نادرست|عدد قیمت|آدرس یا تلفن|قول ضمانت|قول تعمیر در محل|قول سرعت/;
  const blocking = b.qa.checks.filter(c => c.level === 'fail' && (!input.force || SAFETY.test(c.name)));
  if (blocking.length) return { saved: false as const, ...b };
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

/** Every service page in the store (read-only): id, kind, slug, status, title, text length, FAQ count, link. */
export async function listServices() {
  type P = { id: number; slug: string; status: string; link: string; parent?: number; title: { raw?: string }; content: { raw?: string }; meta?: Record<string, unknown> };
  const out: Array<{ id: number; kind: string; slug: string; status: string; parent: number; title: string; chars: number; faq: number; negaresh: boolean; link: string }> = [];
  for (let page = 1; page <= 20; page++) {
    const r = await wpGet<P[]>(`/wp-json/wp/v2/services?status=any&context=edit&per_page=100&page=${page}&_fields=id,slug,status,link,parent,title,content,meta`);
    if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) break;
    for (const d of r.data) {
      const raw = d.content.raw ?? '';
      let faq = 0;
      try {
        const f = d.meta?.cs_srv_faq;
        faq = (Array.isArray(f) ? f : JSON.parse(String(f || '[]'))).length;
      } catch {
        /* not JSON */
      }
      out.push({ id: d.id, kind: String(d.meta?.cs_srv_kind ?? ''), slug: decodeURIComponent(d.slug), status: d.status, parent: d.parent ?? 0, title: d.title.raw ?? '', chars: raw.replace(/<[^>]+>/g, '').length, faq, negaresh: raw.includes('negaresh:service'), link: decodeURI(d.link) });
    }
    if (r.data.length < 100) break;
  }
  return out;
}
