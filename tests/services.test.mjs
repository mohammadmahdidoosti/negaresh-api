import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { parseServiceDraft, checkServiceDraft, servicePayload, serviceMessages, addSymptomAnchors, softenDraft } = await jiti.import("../src/lib/content/services.ts");

const RAW = `عنوان سئو: تعمیر لیفتراک: عیب‌یابی و هزینهٔ تقریبی
توضیح متا: تعمیر لیفتراک دیزلی، گازسوز و برقی با تعمیرکاران همکار کاروان صنعت؛ خرابی‌های رایج دکل، هیدرولیک و گیربکس را بشناسید و درخواست تعمیر ثبت کنید.
معرفی: کاروان صنعت درخواست تعمیر لیفتراک شما را می‌گیرد و آن را با تعمیرکاران همکار هماهنگ می‌کند.
# تعمیر لیفتراک
## علامت: روشن نمی‌شود | لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل
بیشتر وقت‌ها علت باتری یا سوخت‌رسانی است.
| علت احتمالی | نشانه | چه کسی |
|---|---|---|
| باتری ضعیف | استارت کند | خودتان چک کنید |
**چک‌های ساده و بی‌خطر:**
- کابل باتری را ببینید.
## علامت: دکل بالا نمی‌رود | دکل لیفتراک بالا نمی‌رود یا خودش پایین می‌آید
نشتی جک بالابر و کند شدن دکل از رایج‌ترین خرابی‌هاست.
## علامت: فرمان سنگین است | فرمان لیفتراک سنگین شده
پمپ هیدرولیک و کاسه‌نمدها.
## علامت: فرمان سنگین است | فرمان لیفتراک گیر می‌کند
اوربیتال فرمان.
## عوامل مؤثر بر هزینهٔ تعمیر
نوع موتور، قطعه و تعمیر در محل.
## سؤالات متداول
### تعمیر در محل انجام می‌شود؟
بله، برای بیشتر خرابی‌ها تعمیرکار به محل می‌آید.
### قطعه را خودم بخرم؟
می‌توانید قطعه را از کاروان صنعت تهیه کنید.
### چقدر طول می‌کشد؟
به نوع خرابی بستگی دارد.
`;

test("service draft: labels, H1 and FAQ are split out; the FAQ leaves the body", () => {
  const d = parseServiceDraft(RAW);
  assert.equal(d.h1, "تعمیر لیفتراک");
  assert.match(d.seoTitle, /^تعمیر لیفتراک/);
  assert.ok(d.metaDescription.length > 100);
  assert.match(d.excerpt, /تعمیرکاران همکار/);
  assert.equal(d.faq.length, 3);
  assert.equal(d.faq[0].q, "تعمیر در محل انجام می‌شود؟");
  assert.ok(!/سؤالات متداول/.test(d.bodyMd));
  assert.ok(!/عنوان سئو|توضیح متا|معرفی:/.test(d.bodyMd));
  assert.equal(d.symptoms.length, 4);
  assert.deepEqual(d.symptoms[0], { id: "روشن-نمی-شود", label: "روشن نمی‌شود", title: "لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل" });
  assert.equal(d.symptoms[3].id, "فرمان-سنگین-است-2");
  assert.match(d.bodyMd, /^## لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل$/m);
  assert.ok(!/علامت:/.test(d.bodyMd));
});

test("service QA: false claims, prices, addresses and unrequested on-site promises fail; a clean draft does not", () => {
  const ok = parseServiceDraft(RAW); // its FAQ promises on-site repair
  const clean = { ...ok, faq: ok.faq.slice(1), bodyMd: ok.bodyMd.replace("و تعمیر در محل", "و نوع خرابی") };
  const svc = { service: "تعمیر لیفتراک" };
  assert.notEqual(checkServiceDraft(clean, svc).level, "fail");
  assert.notEqual(checkServiceDraft(ok, { ...svc, onsite: true }).level, "fail");
  assert.equal(checkServiceDraft(ok, svc).level, "fail");
  for (const bad of ["تکنسین‌های ما در محل حاضر می‌شوند.", "ما نمایندگی رسمی تویوتا هستیم.", "دستمزد از ۵۰۰ هزار تومان شروع می‌شود.", "آدرس: خیابان آزادی پلاک ۲", "بهترین تعمیرکار شهر", "تعمیرکاران همکار به محل شما اعزام می‌شوند.", "تعمیر در محل انجام می‌شود.", "در سریع‌ترین زمان ممکن تأمین می‌شود."]) {
    assert.equal(checkServiceDraft({ ...clean, bodyMd: `${clean.bodyMd}\n\n${bad}` }, svc).level, "fail", bad);
  }
  assert.notEqual(checkServiceDraft({ ...clean, bodyMd: `${clean.bodyMd}\n\nدستگاه را در محلی امن متوقف کنید.` }, svc).level, "fail");
  assert.equal(checkServiceDraft({ ...clean, h1: "سرویس لیفتراک" }, svc).level, "fail");
});

test("service payload: always a draft, prices only from the owner, meta keys of the brief", () => {
  const d = parseServiceDraft(RAW);
  const p = servicePayload(d, "<h2>x</h2>", { service: "تعمیر لیفتراک", keywords: [{ q: "تعمیر لیفتراک" }], cities: ["تهران", "اصفهان"], onsite: true, reviewer: "مهندس الف" }, [12, 34], "2026-12-09");
  assert.equal(p.status, "draft");
  assert.equal(p.slug, "تعمیر-لیفتراک");
  assert.equal(p.title, "تعمیر لیفتراک");
  assert.equal(p.meta.cs_srv_prices, "[]");
  assert.equal(p.meta.cs_srv_prices_updated, "");
  assert.equal(p.meta.cs_srv_part_cats, "12,34");
  assert.equal(p.meta.cs_srv_cities, "تهران، اصفهان");
  assert.equal(p.meta.cs_srv_onsite, true);
  assert.equal(JSON.parse(p.meta.cs_srv_faq).length, 3);
  const priced = servicePayload(d, "", { service: "تعمیر لیفتراک", keywords: [], prices: [{ job: "تعویض کاسه‌نمد جک", range: "۲ تا ۴ میلیون" }, { job: "", range: "x" }] }, [], "2026-12-09");
  assert.equal(JSON.parse(priced.meta.cs_srv_prices).length, 1);
  assert.equal(priced.meta.cs_srv_prices_updated, "2026-12-09");
});

test("service prompt: partner wording, no prices, keywords and owner facts included", () => {
  const [sys, user] = serviceMessages({ service: "تعمیر بیل مکانیکی", keywords: [{ q: "تعمیر بیل مکانیکی", volume: 50 }, { q: "قطعات بیل مکانیکی" }], cities: ["اصفهان"], onsite: true });
  assert.match(sys.content, /تعمیرکاران همکار/);
  assert.match(sys.content, /هیچ عدد قیمت/);
  assert.match(user.content, /قطعات بیل مکانیکی/);
  assert.match(user.content, /شهرهای تحت پوشش: اصفهان/);
  assert.match(user.content, /تعمیر در محل/);
});

test("service HTML: problem sections get their anchor id and end with the request placeholder; other sections do not", () => {
  const { markdownToSafeHtml } = { markdownToSafeHtml: (x) => x };
  const html = `<p>intro</p><h2>لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل</h2><p>a</p><h2>دکل لیفتراک بالا نمی‌رود یا خودش پایین می‌آید</h2><p>b</p><h2>عوامل مؤثر بر هزینهٔ تعمیر</h2><p>c</p>`;
  const sy = [
    { id: "روشن-نمی‌شود", label: "روشن نمی‌شود", title: "لیفتراک روشن نمی‌شود: علت‌ها و راه‌حل" },
    { id: "دکل-بالا-نمی‌رود", label: "دکل \"بالا\" نمی‌رود", title: "دکل لیفتراک بالا نمی‌رود یا خودش پایین می‌آید" },
  ];
  const out = addSymptomAnchors(markdownToSafeHtml(html), sy);
  assert.match(out, /<h2 id="روشن-نمی‌شود">/);
  assert.match(out, /<h2 id="دکل-بالا-نمی‌رود">/);
  assert.match(out, /<h2>عوامل مؤثر/);
  assert.equal((out.match(/cs-srv-cta/g) || []).length, 2);
  assert.match(out, /<p>a<\/p>\n<div class="cs-srv-cta" data-issue="روشن نمی‌شود"><\/div>\n<h2 id="دکل/);
  assert.match(out, /data-issue="دکل &quot;بالا&quot; نمی‌رود"><\/div>\n<h2>عوامل/);
  assert.equal(addSymptomAnchors(html, []), html);
});


test("cluster pages: the pillar link is kept when present and added after the first paragraph when missing", async () => {
  const { ensurePillarLink } = await jiti.import("../src/lib/content/services.ts");
  const p = { name: "تعمیر لیفتراک", url: "https://caravansanat.com/repair/تعمیر-لیفتراک/" };
  const withLink = `<p>متن <a href="https://caravansanat.com/repair/%D8%AA%D8%B9%D9%85%DB%8C%D8%B1-%D9%84%DB%8C%D9%81%D8%AA%D8%B1%D8%A7%DA%A9">تعمیر لیفتراک</a></p><h2>x</h2>`;
  assert.equal(ensurePillarLink(withLink, p), withLink);
  const out = ensurePillarLink("<p>اول</p><p>دوم</p>", p);
  assert.match(out, /^<p>اول<\/p>\n<p>این راهنما بخشی از <a href="https:\/\/caravansanat.com\/repair\/تعمیر-لیفتراک\/">تعمیر لیفتراک<\/a>/);
});

test("pillar prompt lists cluster pages; cluster prompt links the pillar", () => {
  const [, u1] = serviceMessages({ service: "تعمیر لیفتراک", keywords: [{ q: "تعمیر لیفتراک" }], clusters: [{ name: "تعمیر لیفتراک برقی", url: "https://caravansanat.com/repair/تعمیر-لیفتراک/برقی/", covers: "باتری، شارژر، برد" }] });
  assert.match(u1.content, /راهنمای کامل/);
  assert.match(u1.content, /\[تعمیر لیفتراک برقی\]\(https:\/\/caravansanat.com\/repair\/تعمیر-لیفتراک\/برقی\/\)/);
  const [, u2] = serviceMessages({ service: "تعمیر لیفتراک برقی", keywords: [{ q: "تعمیر لیفتراک برقی" }], pillar: { name: "تعمیر لیفتراک", url: "https://caravansanat.com/repair/تعمیر-لیفتراک/" } });
  assert.match(u2.content, /زیرمجموعهٔ «تعمیر لیفتراک»/);
});

test("pillar: every cluster page is listed in the closing guides block", async () => {
  const { addClusterGuides } = await jiti.import("../src/lib/content/services.ts");
  const out = addClusterGuides("<p>x</p>", "تعمیر لیفتراک", [
    { name: "تعمیر لیفتراک برقی", url: "https://caravansanat.com/repair/تعمیر-لیفتراک/برقی/", covers: "باتری و شارژر" },
    { name: "تعمیر جک پالت", url: "https://caravansanat.com/repair/تعمیر-لیفتراک/جک-پالت/", covers: "" },
  ]);
  assert.match(out, /<h2 id="rahnama">راهنماهای تخصصی تعمیر لیفتراک<\/h2>/);
  assert.equal((out.match(/<li><a href=/g) || []).length, 2);
  assert.equal(addClusterGuides("<p>x</p>", "s", []), "<p>x</p>");
});

test("service QA warns when the SEO title lacks «هزینه»", () => {
  const d = parseServiceDraft(RAW);
  const ok = checkServiceDraft(d, { service: "تعمیر لیفتراک" }).checks.find(c => c.name === "هزینه در عنوان");
  assert.equal(ok.level, "pass");
  const bad = checkServiceDraft({ ...d, seoTitle: "تعمیر لیفتراک | خرابی‌های رایج" }, { service: "تعمیر لیفتراک" }).checks.find(c => c.name === "هزینه در عنوان");
  assert.equal(bad.level, "warn");
});

test("service QA: «سریال» is not a price, «۲ میلیون تومان» and «ریال» are", () => {
  const d = parseServiceDraft(RAW);
  const svc = { service: "تعمیر لیفتراک" };
  const money = x => checkServiceDraft({ ...d, bodyMd: `${d.bodyMd}\n\n${x}` }, svc).checks.find(c => c.name === "عدد قیمت در متن").level;
  assert.equal(money("پورت سریال و ارتباط RS485 را بررسی کنید."), "pass");
  assert.equal(money("هزینه حدود ۲ میلیون تومان است."), "fail");
  assert.equal(money("مبلغ به ریال اعلام می‌شود."), "fail");
});

test("service QA blocks soft on-site and warranty promises but not «در محلی امن»", () => {
  const raw = parseServiceDraft(RAW);
  const d = { ...raw, faq: raw.faq.slice(1), bodyMd: raw.bodyMd.replace("و تعمیر در محل", "و نوع خرابی") };
  const svc = { service: "تعمیر لیفتراک" };
  const lvl = (x, name) => checkServiceDraft({ ...d, bodyMd: `${d.bodyMd}\n\n${x}` }, svc).checks.find(c => c.name === name).level;
  assert.equal(lvl("برخی خرابی‌ها ممکن است در محل انجام شود.", "قول تعمیر در محل"), "fail");
  assert.equal(lvl("دستگاه را در محلی امن متوقف کنید.", "قول تعمیر در محل"), "pass");
  assert.equal(lvl("دستگاه را در محل امن نگه دارید.", "قول تعمیر در محل"), "pass");
  assert.equal(lvl("تعمیرکاران برای تعمیرات ضمانت ارائه می‌دهند.", "قول ضمانت"), "fail");
  assert.equal(checkServiceDraft({ ...d, bodyMd: `${d.bodyMd}\n\nکار ضمانت دارد.` }, { ...svc, notes: "ضمانت سه‌ماهه" }).checks.find(c => c.name === "قول ضمانت").level, "pass");
});

const FAB_RAW = `عنوان سئو: برش لیزر: سفارش آنلاین و هزینهٔ تقریبی
توضیح متا: سفارش برش لیزر فلزات با کارگاه‌های همکار کاروان صنعت؛ نقشه را بفرستید و هزینهٔ تقریبی را ببینید.
معرفی: نقشه یا نمونهٔ قطعه‌تان را بفرستید تا کارگاه‌های همکار کاروان صنعت قیمت و زمان ساخت را اعلام کنند.
# برش لیزر
## کاربردها
قطعه‌های ورقی، بدنهٔ تابلو برق و براکت‌ها با برش لیزر ساخته می‌شوند. سفارش‌های ۵ هزار قطعه هم انجام می‌شود.
## جنس‌ها و ضخامت‌ها
آهن معمولاً تا حدود ۲۰ میلی‌متر برش می‌خورد.
## عوامل مؤثر بر هزینه
طول برش، ضخامت و تعداد سوراخ‌ها.
## سؤالات متداول
### چه فایلی بفرستم؟
فایل DXF با مقیاس یک‌به‌یک مناسب است.
### ورق را خودم بیاورم؟
بله، یا کارگاه همکار ورق را تهیه می‌کند.
### زمان آماده شدن چقدر است؟
معمولاً چند روز کاری، بسته به حجم سفارش.
`;

test("fabrication: no symptom sections needed; «۵ هزار قطعه» is not a price; payload carries kind, capabilities and a default form", () => {
  const d = parseServiceDraft(FAB_RAW);
  const input = { kind: "fabrication", service: "برش لیزر", keywords: [{ q: "برش لیزر" }], capabilities: [{ label: "آهن", value: "تا حدود ۲۰ میلی‌متر" }] };
  const qa = checkServiceDraft(d, input);
  assert.equal(qa.level === "fail", false, JSON.stringify(qa.checks.filter(c => c.level === "fail")));
  assert.ok(!qa.checks.some(c => c.name === "بخش‌های علامت"));
  const p = servicePayload(d, "<h2>x</h2>", input, []);
  assert.equal(p.meta.cs_srv_kind, "fabrication");
  assert.deepEqual(JSON.parse(p.meta.cs_srv_capabilities), input.capabilities);
  assert.equal(JSON.parse(p.meta.cs_srv_form)[0].type, "file");
  assert.match(p.content, /kind=fabrication/);
});

test("fabrication/rental QA: prices, «شبانه‌روزی», «فوری» and «ناوگان ما» fail; «فوری» is allowed when the owner wrote it", () => {
  const base = parseServiceDraft(FAB_RAW);
  const fab = { kind: "fabrication", service: "برش لیزر", keywords: [{ q: "برش لیزر" }] };
  const bad = (txt, inp = fab) => checkServiceDraft({ ...base, bodyMd: base.bodyMd + "\n" + txt }, inp).level === "fail";
  assert.ok(bad("هر متر حدود ۲ میلیون است."));
  assert.ok(bad("قیمت از ۵۰۰ هزار تومان."));
  assert.ok(bad("خدمات شبانه‌روزی داریم."));
  assert.ok(bad("ارسال فوری به سراسر کشور."));
  const rent = { kind: "rental", service: "برش لیزر", keywords: [{ q: "x" }] };
  assert.ok(bad("ناوگان ما بزرگ است.", rent));
  assert.equal(bad("تحویل دستگاه در محل پروژه انجام می‌شود.", rent), false);
  assert.equal(bad("ارسال فوری ممکن است.", { ...fab, notes: "ارسال فوری داریم" }), false);
});

test("city page: the city must be in the H1; the prompt carries capabilities, fleet and terms", () => {
  const d = parseServiceDraft(FAB_RAW);
  const qa = checkServiceDraft(d, { kind: "rental", service: "برش لیزر", keywords: [{ q: "x" }], city: "تهران" });
  assert.ok(qa.checks.some(c => c.name === "شهر در H1" && c.level === "fail"));
  const m = serviceMessages({ kind: "rental", service: "اجاره جرثقیل", keywords: [{ q: "اجاره جرثقیل" }], fleet: [{ model: "جرثقیل کفی", capacity: "۱۰ تن" }], terms: ["هزینهٔ حمل جدا"], city: "تهران" });
  assert.match(m[0].content, /اجاره/);
  assert.match(m[1].content, /جرثقیل کفی \(۱۰ تن\)/);
  assert.match(m[1].content, /هزینهٔ حمل جدا/);
  assert.match(m[1].content, /صفحهٔ شهری «تهران»/);
});

test("«پلاک» as a name plate is not an address; «پلاک ۱۲» is", () => {
  const base = parseServiceDraft(FAB_RAW);
  const fab = { kind: "fabrication", service: "برش لیزر", keywords: [{ q: "برش لیزر" }] };
  const lvl = txt => checkServiceDraft({ ...base, bodyMd: base.bodyMd + "\n" + txt }, fab).level;
  assert.notEqual(lvl("برای ساخت پلاک و تگ‌های صنعتی کاربرد دارد."), "fail");
  assert.equal(lvl("دفتر در پلاک ۱۲ است."), "fail");
});

test("rental: a security deposit («چک یا ضمانت‌نامه») is not a warranty promise; «ضمانت تعمیر» still fails", () => {
  const base = parseServiceDraft(FAB_RAW);
  const rent = { kind: "rental", service: "برش لیزر", keywords: [{ q: "x" }] };
  const lvl = txt => checkServiceDraft({ ...base, bodyMd: base.bodyMd + "\n" + txt }, rent).level;
  assert.notEqual(lvl("معمولاً مدارک و چک یا ضمانت‌نامه لازم است."), "fail");
  assert.notEqual(lvl("یک چک ضمانت می‌گیرند."), "fail");
  assert.equal(lvl("دستگاه‌ها ضمانت سلامت دارند."), "fail");
});

test("the SEO title drops a trailing «| کاروان صنعت» (Rank Math adds the site name)", () => {
  const d = parseServiceDraft(FAB_RAW.replace("عنوان سئو: برش لیزر: سفارش آنلاین و هزینهٔ تقریبی", "عنوان سئو: برش لیزر: سفارش آنلاین و هزینهٔ تقریبی | کاروان صنعت"));
  assert.equal(d.seoTitle, "برش لیزر: سفارش آنلاین و هزینهٔ تقریبی");
});

test("order/rental drafts: stock «بهترین گزینه/قیمت» and «سریع‌ترین زمان» are softened; «بهترین کارگاه» still fails QA", () => {
  const d = softenDraft({ ...parseServiceDraft(FAB_RAW), bodyMd: "## الف\nاین روش بهترین گزینه است و بهترین قیمت را در سریع‌ترین زمان ممکن می‌گیرید." });
  assert.doesNotMatch(d.bodyMd, /بهترین|سریع/);
  const e = softenDraft({ ...parseServiceDraft(FAB_RAW), bodyMd: "## الف\nبهترین کارگاه تهران." });
  assert.equal(checkServiceDraft(e, { kind: "fabrication", service: "برش لیزر", keywords: [{ q: "x" }] }).level, "fail");
});

test('fabrication: «در محل پروژه» is a fact, a plain «در محل» visit is still a promise', () => {
  const base = { h1: 'سوله سازی', seoTitle: 'سوله سازی: سفارش و هزینه تقریبی', metaDescription: 'سفارش ساخت سوله با کارگاه‌های همکار', excerpt: 'x', faq: [], bodyMd: '## الف\nاسکلت سوله در کارگاه ساخته و در محل پروژه نصب می‌شود.' };
  const ok = checkServiceDraft(base, { service: 'سوله سازی', kind: 'fabrication' });
  assert.equal(ok.checks.find(c => c.name === 'قول تعمیر در محل').level, 'pass');
  const bad = checkServiceDraft({ ...base, bodyMd: '## الف\nتراشکار در محل شما کار را انجام می‌دهد.' }, { service: 'سوله سازی', kind: 'fabrication' });
  assert.equal(bad.checks.find(c => c.name === 'قول تعمیر در محل').level, 'fail');
});

test('«تعمیرگاه ماشین‌آلات» is not «تعمیرگاه ما»', () => {
  const d = { h1: 'سوله سازی', seoTitle: 'سوله سازی: سفارش و هزینه تقریبی', metaDescription: 'x', excerpt: 'x', faq: [], bodyMd: '## الف\nسوله برای تعمیرگاه ماشین‌آلات و انبار کاربرد دارد.' };
  assert.equal(checkServiceDraft(d, { service: 'سوله سازی', kind: 'fabrication' }).checks.find(c => c.name === 'ادعای نادرست').level, 'pass');
  assert.equal(checkServiceDraft({ ...d, bodyMd: '## الف\nدر کارگاه ما ساخته می‌شود.' }, { service: 'سوله سازی', kind: 'fabrication' }).checks.find(c => c.name === 'ادعای نادرست').level, 'fail');
});
