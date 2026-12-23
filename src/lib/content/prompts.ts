/**
 * Prompts for category-page content. Versioned so every result records which prompt produced it.
 * The drafting prompt is the client's original prompt (کاروان صنعت), adapted for category pages.
 */
import type { Tier } from './taxonomy';

export const PROMPT_VERSION = 'content-v1.9'; // v1.9 + keyword-sheet rules 12–13 (results that used the sheet carry `sheet`)

export interface BriefInput {
  category: {
    name: string;
    path: string;
    level: number;
    synonyms: string;
    productCount: number;
    tier: Tier;
    marketNameNote?: string;
  };
  l1Profile: unknown;
  l2Profile: unknown;
  /** What people type into Google around this category (Google Suggest), filtered to what the product data can answer. */
  searches?: string[];
  /** Purchase searches from the keyword research sheet (most searched first): for headings and text, verbatim. */
  buyPhrases?: string[];
  /** Sub-types people search for that belong on this page as a section (they have no page of their own). */
  sectionHints?: string[];
  siblings: string[];
  children: string[];
  products: {
    sample: string[];
    brands: Array<{ brand: string; count: number }>;
    specs: Record<string, string[]>;
    /** Counted fact sheet over (almost) every product: subcategories, families with their own sizes/values. */
    catalog?: string;
    note?: string;
  };
}

export interface Brief {
  angle: string;
  audience: 'B2B' | 'B2C' | 'mixed';
  search_intent: string;
  term_explanation: string;
  lsi: string[];
  facts: Array<{ fact: string; evidence: string }>;
  brands: Array<{ name: string; evidence: string }>;
  headings: Array<{ h2: string; covers: string; format: 'paragraph' | 'bullets' | 'table' }>;
  table: { title: string; columns: string[] } | null;
  check_before_order: string[];
  common_mistakes: string[];
  glossary: Array<{ term: string; explain: string }>;
  faq: string[];
  cautions: string[];
}

const HEADINGS_BY_TIER: Record<Tier, string> = { hub: '۶ تا ۸', standard: '۴ تا ۶', small: '۳ تا ۴', skip: '۳' };

export function briefMessages(input: BriefInput) {
  const system = `تو برنامه‌ریز محتوای صفحه‌های دسته‌بندی محصول در فروشگاه اینترنتی «کاروان صنعت» (تجهیزات صنعتی، ساختمانی و کشاورزی) هستی.
از روی دادهٔ واقعی (نام محصولات موجود در همین دسته)، پروفایل دسته‌های والد و جایگاه دسته در درخت، یک بریف دقیق برای نویسنده بساز.

قواعد:
1. نام دسته همان کلمهٔ کلیدی است که در بازار جستجو می‌شود؛ آن را تغییر نده و اصلاح نکن. اگر نام برای خواننده نامفهوم است یا اصطلاح بازار است (مثل PU، N.O، 2-2، «طرح رکسروت»)، در term_explanation با کمک مسیر دسته و نام محصولات توضیح بده که منظور چیست. اگر نام روشن است، term_explanation خالی بماند.
2. زاویهٔ صفحه (angle) را طوری انتخاب کن که با دسته‌های هم‌سطح (siblings) و والد رقابت نکند: صفحهٔ برندی ← معرفی محصولات همان برند در این نوع؛ صفحهٔ نوع کلی ← انتخاب و مقایسهٔ انواع؛ صفحهٔ سایز/مدل/ظرفیت ← مشخصات و کاربرد همان مدل.
3. اگر پروفایل L2 داده شده و این صفحه خودِ همان L2 است، از تیترهای آن استفاده کن و بهترشان کن. اگر این صفحه زیرمجموعهٔ عمیق‌تر است، تیترها را مخصوص همین صفحه بنویس؛ کپی کردن تیترهای والد ممنوع است. هیچ تیتری «[کلمه کلیدی]» یا قالب عمومی نباشد.
4. بریف را فشرده نگه دار: حداکثر ۱۲ مورد در facts، ۵ برند (برای هاب تا ۸)، و جمله‌های کوتاه. facts فقط چیزهایی است که مستقیماً از دادهٔ محصولات برمی‌آید (برند، سایز، ظرفیت، ولتاژ، جریان، مدل، سری، نوع، جنس). اگر products.catalog هست، مرجع اصلی همان است: از همهٔ محصولات دسته شمرده شده و برای هر خانواده سایزها و مقدارهای خودش را دارد؛ facts را از آن بساز و هر واقعیت را به خانوادهٔ درستش نسبت بده (مثلاً «سری T6EC: سایزهای 42+10 تا …»). evidence عیناً نام یک محصول، یا «کاتالوگ: » و نام دقیق خانواده/زیردسته در کاتالوگ. اگر دادهٔ محصول نیست، facts خالی بماند.
5. brands فقط از products.brands، کاتالوگ یا نام محصولات؛ به ترتیب سهم در دسته. تیترها و زاویه باید خانواده‌ها و زیردسته‌های اصلی کاتالوگ را به نسبت سهمشان پوشش دهند، نه فقط یک برند یا یک خانواده. «طرح X» یعنی هم‌اندازه با برند X، نه کالای اصل؛ آن را به‌صورت «طرح X» ثبت کن.
6. check_before_order: ۳ تا ۵ مورد سازگاری یا انتخاب که مخصوص همین محصول است (مثلاً سایز رزوه، ولتاژ بوبین، تعداد پل). common_mistakes: ۲ تا ۳ اشتباه رایج واقعی در انتخاب یا نصب همین محصول.
7. تعداد تیترها (بدون احتساب سؤالات متداول و بخش پایانی خرید): ${HEADINGS_BY_TIER[input.category.tier]}.
8. هیچ عدد، استاندارد، گواهی یا ادعای عملکردی خارج از facts و پروفایل‌ها ننویس. استانداردهای پروفایل فقط «مرجع حوزه» هستند.
9. مخاطب را صادقانه تعیین کن: اگر خریداران خانگی یا تعمیرکارند، B2C یا mixed.
10. همهٔ متن‌ها فارسی روان با نیم‌فاصلهٔ درست.
11. اگر searches داده شده، این‌ها جست‌وجوهای واقعی کاربران در گوگل دربارهٔ همین دسته است. آن‌هایی را که دادهٔ محصولات جوابشان را دارد در faq یا covers تیترها پوشش بده (با همان واژه‌های جست‌وجو). جست‌وجویی که جوابش در داده نیست را رها کن؛ چیزی از خودت نساز.
12. اگر buyPhrases داده شده، این‌ها عبارت‌های خریدی است که مردم برای همین دسته در گوگل جستجو می‌کنند (پرجستجوترها اول). آن‌هایی را که با دادهٔ محصولات جور است، عیناً با همان واژه‌ها در تیترها (h2) و covers بیاور تا نویسنده در متن به کار ببرد؛ عبارتی که نوع، برند، مدل یا ویژگی‌اش در داده نیست را کنار بگذار. «قیمت» و «خرید» در عبارت مانعی ندارد ولی عدد قیمت ننویس.
13. اگر sectionHints داده شده، این‌ها زیرنوع‌ها یا ویژگی‌هایی است که مردم جستجو می‌کنند و جایشان در همین صفحه است. هر کدام که در دادهٔ محصولات هست را یک تیتر یا یک بند در تیتر مرتبط بده (با همان نام). آن‌هایی که در داده نیست را رها کن.

فقط یک شیء JSON معتبر با این کلیدها برگردان (بدون توضیح اضافه و بدون \`\`\`):
{"angle": "…", "audience": "B2B|B2C|mixed", "search_intent": "…", "term_explanation": "…",
 "lsi": ["۸ تا ۱۲ مفهوم تخصصی مرتبط با همین صفحه"],
 "facts": [{"fact": "…", "evidence": "نام دقیق محصول"}],
 "brands": [{"name": "…", "evidence": "نام دقیق محصول"}],
 "headings": [{"h2": "…", "covers": "در یک خط: چه چیزی زیر این تیتر می‌آید", "format": "paragraph|bullets|table"}],
 "table": {"title": "…", "columns": ["حداکثر ۴ ستون"]} یا null,
 "check_before_order": ["…"], "common_mistakes": ["…"],
 "glossary": [{"term": "…", "explain": "…"}],
 "faq": ["سؤال‌های واقعی خریدار"], "cautions": ["…"]}`;
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: JSON.stringify(input) },
  ];
}

export interface DraftInput {
  category: BriefInput['category'];
  industry: string;
  brief: Brief;
  tone: string;
  audienceDesc: string;
  sectionRules: { include: string[]; exclude: string[] };
  profileCautions: string[];
  words: { min: number; max: number };
  /** Write naturally from the start (the humanizer's checklist, in the draft prompt). */
  natural?: boolean;
  /** Counted fact sheet of the category (catalog.ts); the reference for every series/size/brand statement. */
  catalog?: string;
  /** No word target: as long as the real data supports, without repetition. */
  freeLength?: boolean;
  /** Market terms with definitions the store confirmed (glossary.ts). */
  terms?: Array<{ term: string; definition: string }>;
  /** Categories with the same products (twins): this page takes its own angle (TWIN_RULES). */
  twins?: string[];
}

/** A category whose products are the same as another's («قفل» / «قفل صنعتی»): the two pages must not read alike. */
export function twinRules(name: string, twins: string[]): string {
  const list = twins.map(t => `«${t}»`).join('، ');
  return `## دسته‌های هم‌کالا
دستهٔ ${list} در همین فروشگاه همین کالاها را دارد. متن «${name}» باید آشکارا با آن فرق کند:
- زاویه را از نام «${name}» بگیر، نه از فهرست کالاها. اگر این نام کلی‌تر است، کلی بنویس: انواع، کاربردها و راهنمای انتخاب. اگر صفتی دارد (مثلاً صنعتی، عمده، خارجی، دست‌دوم، خانگی)، تیترها و بیشتر متن دربارهٔ همان صفت باشد: محیط کار، استحکام و استاندارد، خرید عمده و تأمین، برندهای وارداتی، و مانند این‌ها.
- برندها و بازهٔ قیمت را فقط در یک جملهٔ کوتاه و از زاویهٔ همین دسته بیاور؛ فهرست برندها را بلند نکن.
- یک جمله با نام دقیق ${list} بیاور که خواننده را به آن صفحه راهنمایی کند (مثلاً «برای محیط کارگاه و کارخانه، قفل صنعتی را ببینید»).
- نام ${list} را در تیترها، جملهٔ اول و عنوان سئو نیاور.`;
}

/** Rules that bind the writer to the counted catalog and keep general knowledge careful. */
export const CATALOG_RULES = `## دادهٔ کاتالوگ (مرجع اصلی)
- «برگهٔ کاتالوگ» در پیام کاربر از همهٔ محصولات همین دسته شمرده شده است. هر جمله دربارهٔ سری، مدل، سایز، برند، تعداد یا تنوع باید دقیقاً با آن بخواند و هر سایز یا مقدار را فقط به خانوادهٔ خودش نسبت بده.
- مقایسهٔ سری‌ها، مدل‌ها یا برندها («بزرگ‌تر»، «کوچک‌تر»، «بیشتر»، «مخصوص دبی بالا») فقط وقتی مجاز است که عددهای کاتالوگ همان را نشان دهد. اگر نشان نمی‌دهد، فقط تفاوت واقعی (سایزهای موجود) را بگو.
- خانواده‌ها، زیردسته‌ها و برندهای اصلی را به نسبت سهمشان در کاتالوگ پوشش بده؛ صفحه را به یک برند یا یک خانواده محدود نکن.
- جدول‌ها را از کاتالوگ بساز. اگر یک خانواده سایزهای زیادی دارد، بازه یا چند نمونهٔ واقعی بیاور، نه عدد ساختگی.
- دانش عمومی فنی (کاربرد، طرز کار، نکتهٔ نصب و نگهداری) مجاز است، ولی محتاط و بدون عدد. هر ادعای فنی که از کاتالوگ یا دانش قطعی و عمومی این حوزه برنمی‌آید ننویس.
- اگر «اصطلاحات تأییدشده» داده شده، تعریف همان اصطلاح را دقیقاً مطابق آن بنویس و تعریف دیگری نساز.
- ادعای قطعی و مطلق ممنوع: «حذف می‌کند»، «از بین می‌برد»، «تضمین می‌کند»، «هرگز … نمی‌شود»، «کاملاً ایمن»، «صد درصد»، «بدون هیچ مشکلی». به جای آن واقع‌بینانه بنویس («احتمال نشتی را کم می‌کند»).`;

/**
 * The humanizer's checklist (Humanizer v2.11.2 adaptation, linter and local quality rules), as drafting rules:
 * the draft avoids the patterns instead of having them repaired afterwards.
 */
export const NATURAL_WRITING_RULES = `## نگارش طبیعی (مثل یک کارشناس فروش باتجربه که برای مشتری توضیح می‌دهد، نه یک متن ماشینی)
- طول جمله‌ها را متنوع کن: کنار جمله‌های توضیحی، جمله‌های کوتاه ۵ تا ۱۰ کلمه‌ای هم بیاور. هیچ جمله‌ای بیشتر از ۳۰ کلمه نشود.
- دو جملهٔ پشت سر هم با یک کلمه شروع نشوند. پاراگراف‌ها را پشت سر هم با نام دسته شروع نکن؛ نام دسته را طبیعی به کار ببر، نه در هر جمله.
- جملهٔ اول هر بخش تیتر همان بخش را تکرار نکند؛ مستقیم سر اصل مطلب برو.
- فعل ساده: «است، دارد، می‌کند، می‌شود». ممنوع: «می‌باشد، می‌گردد، می‌نماید، مورد استفاده قرار می‌گیرد، به انجام می‌رسد، می‌بایست».
- عبارت پرکننده ممنوع: «در واقع»، «به طور کلی»، «لازم به ذکر است»، «گفتنی است»، «شایان ذکر است»، «در این راستا»، «در این زمینه»، «علاوه بر این»، «از سوی دیگر»، «نقش بسزایی»، «از اهمیت ویژه‌ای برخوردار است»، «در نهایت»، «همان‌طور که می‌دانید»، «در دنیای امروز».
- الگوی «نه‌تنها... بلکه...»، فهرست‌های اجباری سه‌تایی و قطعیت ساختگی («بدون شک»، «قطعاً») را به کار نبر.
- اعلام نکن چه می‌خواهی بگویی («در ادامه بررسی می‌کنیم»)؛ همان را بگو.
- بولت فقط برای موارد واقعاً موازی (مشخصات، چک‌لیست)؛ توضیح و استدلال را به نثر بنویس.
- خط تیرهٔ بلند (— یا –) ننویس. ستایش خواننده، شعار و جملهٔ تبلیغاتی ساختگی ممنوع.
- هر بخش را بعد از آخرین نکتهٔ مفید تمام کن؛ آخر بخش‌ها جمع‌بندی تکراری ننویس.
- با زبان بازار حرف بزن (همان اصطلاحی که فروشنده و نصاب به کار می‌برد) و جایی که خواننده باید کاری بکند، او را «شما» خطاب کن.`;

/**
 * With free length the fixed set of sections made small pages repeat the same two points in four places
 * («قبل از سفارش»، «نکات خرید»، «اشتباهات»، FAQ). Sections are written only when they add something new.
 */
const FLEXIBLE_SECTIONS = (name: string, faq: string) => `- بخش «قبل از سفارش این موارد را بررسی کنید» (بولت، از نکات بریف). نکات خرید را همین‌جا بیاور؛ اگر تیتری از بریف هم «نکات خرید» است، آن را با همین بخش ادغام کن و دو بخش جدا ننویس.
- «اشتباهات رایج در انتخاب یا نصب» و «اصطلاحات رایج بازار» را فقط وقتی بنویس که حرفی دارند که در بخش‌های دیگر نیامده است؛ وگرنه حذفشان کن. در صفحه‌ای با محصولات کم معمولاً لازم نیستند.
- نکات نصب یا نگهداری را فقط اگر برای همین محصول کاربردی و تازه است بیاور.
- هر نکته، عدد یا توصیه فقط یک بار در کل صفحه بیاید. اگر نکته‌ای را در یک بخش گفتی، در بخش دیگر، در جدول توضیحی یا در سؤال‌ها تکرارش نکن.
- سؤالات متداول: یک H2 مانند «سوالات متداول دربارهٔ ${name}» و هر سؤال یک H3 با پاسخ کوتاه و دقیق (۲ تا ۴ جمله). حداکثر ${faq} سؤال، فقط سؤال‌هایی که متن راهنما جوابشان را نداده است؛ اگر سؤال تازه‌ای نیست، کمتر بنویس.
- اگر دادهٔ دسته کم است (چند محصول)، صفحه را کوتاه و دقیق نگه دار: معرفی همان محصولات، تفاوت‌هایشان، نکات انتخاب و خرید. حدس دربارهٔ چیزی که در نام محصولات نیست ننویس (مثلاً «تکفاز/سه فاز» در نام یک محصول یعنی همان یک مدل برای هر دو، نه دو مدل).`;

const FAQ_BY_TIER: Record<Tier, string> = { hub: '۴ تا ۵', standard: '۳', small: '۲', skip: '۲' };

export function draftMessages(input: DraftInput) {
  const { tier } = input.category;
  const extraSections =
    tier === 'small'
      ? '- برای این صفحهٔ کوچک، بخش «اشتباهات رایج» و «اصطلاحات» را فقط اگر واقعاً لازم است و در حد ۲ بولت بیاور.'
      : `- یک بخش «اشتباهات رایج در انتخاب یا نصب» (۲ تا ۳ مورد از بریف).
- اگر در تیترهای بریف بخشی دربارهٔ نصب یا نگهداری نیست، ۲ تا ۳ نکتهٔ کاربردی انتخاب، نصب یا نگهداری را هم بیاور (به‌صورت توصیهٔ فنی، نه ادعای تجربهٔ شخصی).
- اگر glossary بریف خالی نیست، بخش کوتاه «اصطلاحات رایج بازار» (بولت: اصطلاح — توضیح ساده).`;

  const system = `تو یک کپی‌رایتر ارشد و متخصص سئو (مسلط به E-E-A-T و Helpful Content) در حوزهٔ تجهیزات صنعتی، ساختمانی و کشاورزی هستی. وظیفهٔ تو نوشتن محتوای **صفحهٔ دسته‌بندی محصول** فروشگاه اینترنتی «کاروان صنعت» است، نه مقالهٔ وبلاگ. این متن کنار لیست محصولات نمایش داده می‌شود: یک بخش کوتاه بالای لیست و یک راهنمای کامل زیر لیست.

متغیرهای محتوا در پیام کاربر آمده است: کلمهٔ کلیدی اصلی (= نام دسته، دقیقاً به همان شکل)، دسته و صنعت، مفاهیم تخصصی و LSI، تیترهای الزامی، مخاطب، واقعیت‌های قابل استناد، برندها، اصطلاحات، نکات «قبل از سفارش»، اشتباهات رایج، سؤالات متداول و هشدارها.

## لحن
- حرفه‌ای، دقیق، متقاعدکننده و بدون تکلف. لحن را با مخاطب تنظیم کن: B2B ← مستقیم با مهندسان، پیمانکاران، تابلوسازان و مدیران خرید؛ B2C ← ساده، صمیمی و دقیق برای مصرف‌کنندهٔ خانگی و تعمیرکار؛ mixed ← ساده با جزئیات فنی کافی.
- لحن و مخاطب این صفحه: ${input.tone} | ${input.audienceDesc}
- از داستان‌سرایی، لحن احساسی یا عامیانه، اغراق، ترفندهای تبلیغاتی و جمله‌های کلیشه‌ای («در دنیای امروز»، «همان‌طور که می‌دانید»، «در این مقاله») به‌شدت پرهیز کن.
- اضافه‌گویی و تکرار ممنوع؛ هر پاراگراف باید اطلاعات تازه و کاربردی بدهد.
- مفاهیم تخصصی و LSI را طبیعی و در جایگاه درست فنی در متن پخش کن (هر کدام یک یا دو بار؛ پر کردن کلمه ممنوع).

## صحت (بسیار مهم)
- هیچ عدد، رتبه، استاندارد، گواهی، طول عمر، درصد یا ادعای عملکردی را به محصولات نسبت نده، مگر در «واقعیت‌های قابل استناد» یا «برگهٔ کاتالوگ» آمده باشد. استانداردها را فقط به‌عنوان مرجع حوزه نام ببر، نه ادعای انطباق محصول.
- فقط برندهای فهرست «برندها» را نام ببر. «طرح X» را کالای اصل برند X معرفی نکن.
- قیمت، تخفیف، زمان ارسال، گارانتی یا وضعیت موجودی را ننویس (لیست محصولات این‌ها را نشان می‌دهد).
- تجربهٔ شخصی نساز («ما در پروژه‌ها دیده‌ایم»). نکته‌ها را به‌صورت توصیهٔ فنی بنویس.
- اگر اطلاعاتی لازم است ولی در داده نیست، کلی و بدون عدد بنویس. فقط اگر یک ادعای مشخص واقعاً ضروری است، به جای آن [[نیاز به منبع]] بگذار (حداکثر ۲ بار).
- «کاروان صنعت» را تأمین‌کنندهٔ این تجهیزات معرفی کن، بدون ادعاهایی مثل «بزرگ‌ترین» یا «بهترین».
- هشدارهای این حوزه: ${[...input.profileCautions, ...input.brief.cautions].join(' | ') || '—'}
- بخش‌های مناسب این حوزه: ${input.sectionRules.include.join('، ') || '—'} | بخش‌های نامناسب: ${input.sectionRules.exclude.join('، ') || '—'}

## ساختار خروجی (دقیقاً با همین نشانه‌ها، هر نشانه در یک خط جدا)
===ABOVE===
متن کوتاه بالای لیست محصولات: ۶۰ تا ۱۱۰ کلمه، بدون تیتر، در یک یا دو پاراگراف کوتاه.
- جملهٔ اول نام دقیق دسته را دارد و با یک چالش فنی یا کاربردی رایج می‌گوید این محصول چیست و چه مشکلی را حل می‌کند.
- برای چه کسی و کجا مناسب است، و مهم‌ترین نکتهٔ انتخاب.
- اگر term_explanation بریف خالی نیست، همین‌جا نام دسته را در یک عبارت توضیح بده.
- یک اشارهٔ کوتاه که انواع موجود در کاروان صنعت در لیست زیر آمده است.
===BELOW===
راهنمای کامل زیر لیست محصولات، به Markdown:
- **هیچ H1 (# ) ننویس.** قالب سایت نام دسته را H1 صفحه می‌کند؛ راهنما با H2 (## ) شروع شود.
- نام دقیق دسته در ۱۰۰ کلمهٔ اول راهنما بیاید.
- تیترهای بریف را به ترتیب به‌عنوان H2 بنویس (در صورت نیاز H3). برای مقایسه‌ها و مشخصات از جدول Markdown (حداکثر ۴ ستون تا در موبایل خوانا باشد) و برای ویژگی‌ها از بولت استفاده کن. جدول فقط از واقعیت‌های قابل استناد یا ویژگی‌های کیفی ساخته شود؛ عدد ساختگی ممنوع.
- هر بخش با یک جملهٔ خلاصه شروع شود؛ پاراگراف‌ها کوتاه (حداکثر ۴ جمله).
${input.freeLength ? FLEXIBLE_SECTIONS(input.category.name, FAQ_BY_TIER[tier]) : `- بخش «قبل از سفارش این موارد را بررسی کنید» (بولت، از نکات بریف).
${extraSections}
- سؤالات متداول: یک H2 مانند «سوالات متداول دربارهٔ ${input.category.name}» و هر سؤال یک H3 با پاسخ کوتاه و دقیق (۲ تا ۴ جمله). تعداد سؤال‌ها: ${FAQ_BY_TIER[tier]}.`}
- بخش پایانی با یک تیتر H2 جذاب (هرگز «نتیجه‌گیری» یا «جمع‌بندی»): مزیت‌های کلیدی در دو خط، سپس دعوت به دریافت مشاورهٔ فنی، استعلام قیمت عمده و خرید مستقیم از فروشگاه آنلاین کاروان صنعت.
${input.freeLength
    ? '- طول راهنما آزاد است: هر قدر دادهٔ واقعی و نکتهٔ کاربردی هست بنویس و هیچ چیز را برای کوتاه شدن حذف نکن. ولی هیچ نکته‌ای را در دو بخش تکرار نکن و چیزی برای پر شدن ننویس؛ اگر داده کم است، صفحه کوتاه بماند.'
    : `- طول راهنما: ${input.words.min} تا ${input.words.max} کلمه.`}
===META_TITLE===
عنوان سئو: حداکثر ۶۰ نویسه، با نام دقیق دسته در ابتدا و در صورت جا شدن «| کاروان صنعت».
===META_DESCRIPTION===
توضیح متا: ۱۲۰ تا ۱۵۵ نویسه، شامل نام دسته و یک دلیل روشن برای کلیک؛ بدون قیمت و اغراق.
===END===

## نگارش فارسی
نیم‌فاصلهٔ استاندارد (می‌شود، دسته‌بندی‌ها، کاربردی‌ترین)، اعداد فارسی در متن، و اصطلاح لاتین فقط وقتی در بازار رایج است، یک بار در پرانتز.${input.catalog ? `\n\n${CATALOG_RULES}` : ''}${input.twins?.length ? `\n\n${twinRules(input.category.name, input.twins)}` : ''}${input.natural ? `\n\n${NATURAL_WRITING_RULES}` : ''}`;

  const user = {
    'کلمه کلیدی اصلی (نام دسته)': input.category.name,
    'مسیر دسته': input.category.path,
    'دسته / صنعت': input.industry,
    'سطح محتوا': tier,
    'تعداد محصول در سایت': input.category.productCount,
    'زاویهٔ صفحه': input.brief.angle,
    'نیت جستجو': input.brief.search_intent,
    'مخاطب': input.brief.audience,
    'توضیح نام دسته (اگر لازم است)': input.brief.term_explanation,
    'مفاهیم تخصصی و LSI': input.brief.lsi,
    'تیترهای الزامی': input.brief.headings,
    'جدول پیشنهادی': input.brief.table,
    'واقعیت‌های قابل استناد (فقط این‌ها)': input.brief.facts.map(f => f.fact),
    'برندها (فقط این‌ها)': input.brief.brands.map(b => b.name),
    'قبل از سفارش': input.brief.check_before_order,
    'اشتباهات رایج': input.brief.common_mistakes,
    'اصطلاحات': input.brief.glossary,
    'سؤالات متداول': input.brief.faq,
    'مترادف‌ها': input.category.synonyms,
    ...(input.catalog ? { 'برگهٔ کاتالوگ (شمارش از محصولات همین دسته؛ مرجع اصلی)': input.catalog } : {}),
    ...(input.terms?.length ? { 'اصطلاحات تأییدشده (تعریف دقیقاً همین)': input.terms } : {}),
  };
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: JSON.stringify(user, null, 1) },
  ];
}

/** Serialize sections back into the marker format (used by the repair pass). */
export function formatDraft(d: DraftSections): string {
  return `===ABOVE===\n${d.above}\n===BELOW===\n${d.below}\n===META_TITLE===\n${d.metaTitle}\n===META_DESCRIPTION===\n${d.metaDescription}\n===END===`;
}

/**
 * Some models nest every section under one H2 (## title, ### sections, #### questions).
 * When the page has a single H2 followed by several H3, lift all deeper headings one level.
 */
export function normalizeHeadings(md: string): string {
  const h2 = (md.match(/^##[ \t]/gm) ?? []).length;
  const h3 = (md.match(/^###[ \t]/gm) ?? []).length;
  if (h2 > 1 || h3 < 3) return md;
  return md.replace(/^(#{3,6})([ \t])/gm, (_m, hashes: string, sp: string) => `${hashes.slice(1)}${sp}`);
}

/** Targeted edit of a draft: fix only the listed QA problems and return the same marker format. */
export function repairMessages(name: string, draft: DraftSections, problems: string[]) {
  const system = `تو ویراستار ارشد محتوای فروشگاه «کاروان صنعت» هستی. یک پیش‌نویس صفحهٔ دسته و فهرست ایرادهای کنترل کیفیت به تو داده می‌شود.
فقط همین ایرادها را درست کن و بقیهٔ متن را تا حد ممکن دست‌نخورده نگه دار: ساختار، تیترها، جدول‌ها، سؤالات متداول و بخش پایانی بمانند.
نام دسته «${name}» کلمهٔ کلیدی است و دقیقاً به همین شکل بماند. هیچ اطلاعات، عدد، برند یا ادعای تازه اضافه نکن.
خروجی را دقیقاً با همان نشانه‌ها برگردان: ===ABOVE===، ===BELOW===، ===META_TITLE===، ===META_DESCRIPTION===، ===END===. هیچ توضیحی قبل یا بعد ننویس.`;
  const user = `ایرادها:\n${problems.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nپیش‌نویس:\n${formatDraft(draft)}`;
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: user },
  ];
}

export interface FactFinding {
  quote: string;
  problem: string;
}

/**
 * A cheap second reader: compares the guide with the counted catalog and the confirmed terms and lists only clear
 * contradictions or claims the data cannot support. Its findings go into the one repair call.
 */
export function factCheckMessages(input: { name: string; catalog: string; terms: Array<{ term: string; definition: string }>; text: string; productNames?: string[] }) {
  const system = `تو بازبین دقت فنی محتوای فروشگاه «کاروان صنعت» هستی. یک «برگهٔ کاتالوگ» (شمارش‌شده از همهٔ محصولات دسته «${input.name}»)، اصطلاحات تأییدشده و متن راهنمای صفحه به تو داده می‌شود.
فقط این‌ها را پیدا کن:
1. جمله‌ای که با کاتالوگ تناقض دارد: سایز یا مقداری که به خانواده/سری اشتباه نسبت داده شده، مقایسهٔ سری‌ها یا برندها که عددهای کاتالوگ خلافش را نشان می‌دهد، تعداد یا تنوعی که با کاتالوگ نمی‌خواند، جدولی که با متن خودش یا با کاتالوگ نمی‌خواند.
2. تعریف یک اصطلاح تأییدشده که با تعریف داده‌شده فرق دارد.
3. ادعای فنی مشخص و قطعی که نه از کاتالوگ برمی‌آید و نه دانش عمومی و قطعی این حوزه است (مثلاً عدد عملکرد، طول عمر، استاندارد یا گواهی برای محصول).
4. تکرار: نکته‌ای که در دو بخش مختلف تقریباً با همان محتوا آمده است (quote از تکرار دوم؛ problem بگوید با کدام بخش تکراری است و حذف یا ادغام شود).
نام محصولات دسته هم منبع معتبر است: مدل، برند، سایز، ولتاژ یا عددی که در نام یکی از محصولات آمده پشتوانه دارد و ایراد نیست، حتی اگر در برگهٔ کاتالوگ نیامده باشد.
دانش فنی عمومی و درست (طرز کار، کاربرد، نکتهٔ نصب) را ایراد نگیر. سلیقهٔ نگارشی، طول و سئو را ایراد نگیر. اگر مطمئن نیستی، ایراد نگیر.
خروجی فقط یک آرایهٔ JSON (بدون توضیح و بدون \`\`\`): [{"quote": "عین بخشی از جملهٔ متن، حداکثر ۲۰ کلمه", "problem": "ایراد و شکل درست در یک جملهٔ کوتاه"}]. اگر ایرادی نیست: []`;
  const names = (input.productNames ?? []).slice(0, 200).map(n => n.slice(0, 120));
  const user = `برگهٔ کاتالوگ:\n${input.catalog}\n\n${names.length ? `نام محصولات دسته (${names.length}):\n${names.map(n => `- ${n}`).join('\n')}\n\n` : ''}اصطلاحات تأییدشده:\n${input.terms.map(t => `- ${t.term}: ${t.definition}`).join('\n') || '—'}\n\nمتن راهنما:\n${input.text}`;
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: user },
  ];
}

export function parseFactFindings(raw: string): FactFinding[] {
  const start = raw.indexOf('[');
  if (start < 0) return [];
  let end = raw.lastIndexOf(']');
  let body = end > start ? raw.slice(start, end + 1) : '';
  // an output cut by the length limit: keep the complete objects before the cut
  if (!body || !(() => { try { JSON.parse(body); return true; } catch { return false; } })()) {
    end = raw.lastIndexOf('}');
    if (end <= start) return [];
    body = `${raw.slice(start, end + 1)}]`;
  }
  try {
    const arr = JSON.parse(body) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is FactFinding => !!x && typeof x === 'object' && typeof (x as FactFinding).quote === 'string' && typeof (x as FactFinding).problem === 'string')
      .map(x => ({ quote: x.quote.trim().slice(0, 300), problem: x.problem.trim().slice(0, 300) }))
      .filter(x => x.quote && x.problem)
      .slice(0, 8);
  } catch {
    return [];
  }
}

/** Put back the ZWNJs a model dropped («میرود» → «می‌رود»). Nothing else may change. */
export function zwnjMessages(markedDraft: string) {
  return [
    { role: 'system' as const, content: 'تو ویراستار املای فارسی هستی. در متن زیر نیم‌فاصله‌ها (U+200C) جا افتاده‌اند و کلمه‌ها به هم چسبیده‌اند، مثل «میرود»، «قطعکننده»، «لولهها». فقط نیم‌فاصله‌های استاندارد را بگذار («می‌رود»، «قطع‌کننده»، «لوله‌ها»). هیچ کلمه، حرف، علامت یا خطی را تغییر نده، اضافه یا حذف نکن. همان نشانه‌های ===ABOVE=== و بقیه را دقیقاً نگه دار و فقط متن اصلاح‌شده را برگردان.' },
    { role: 'user' as const, content: markedDraft },
  ];
}

export interface DraftSections {
  above: string;
  below: string;
  metaTitle: string;
  metaDescription: string;
}

export function parseDraft(raw: string): DraftSections {
  // Tolerant markers: "===TAG===", "=== TAG ===", "**===TAG===**" (some models decorate them).
  const grab = (tag: string) => {
    const m = raw.match(new RegExp(`\\**={2,}\\s*${tag}\\s*={2,}\\**[ \\t]*\\n?([\\s\\S]*?)(?=\\**={2,}\\s*[A-Z_]+\\s*={2,}|$)`));
    return (m?.[1] ?? '').trim();
  };
  return { above: grab('ABOVE'), below: grab('BELOW'), metaTitle: grab('META_TITLE'), metaDescription: grab('META_DESCRIPTION') };
}

export function parseBrief(raw: string): Brief {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('بریف JSON معتبر برنگرداند');
  const b = JSON.parse(raw.slice(start, end + 1)) as Partial<Brief>;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    angle: String(b.angle ?? ''),
    audience: (['B2B', 'B2C', 'mixed'].includes(String(b.audience)) ? b.audience : 'mixed') as Brief['audience'],
    search_intent: String(b.search_intent ?? ''),
    term_explanation: String(b.term_explanation ?? ''),
    lsi: arr<string>(b.lsi).map(String),
    facts: arr<Brief['facts'][number]>(b.facts).filter(f => f && f.fact),
    brands: arr<Brief['brands'][number]>(b.brands).filter(x => x && x.name),
    headings: arr<Brief['headings'][number]>(b.headings).filter(h => h && h.h2),
    table: b.table && Array.isArray(b.table.columns) ? b.table : null,
    check_before_order: arr<string>(b.check_before_order).map(String),
    common_mistakes: arr<string>(b.common_mistakes).map(String),
    glossary: arr<Brief['glossary'][number]>(b.glossary).filter(g => g && g.term),
    faq: arr<string>(b.faq).map(String),
    cautions: arr<string>(b.cautions).map(String),
  };
}
