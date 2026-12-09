import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { parseServiceDraft, checkServiceDraft, servicePayload, serviceMessages } = await jiti.import("../src/lib/content/services.ts");

const RAW = `عنوان سئو: تعمیر لیفتراک | خرابی‌های رایج و ثبت درخواست تعمیر
توضیح متا: تعمیر لیفتراک دیزلی، گازسوز و برقی با تعمیرکاران همکار کاروان صنعت؛ خرابی‌های رایج دکل، هیدرولیک و گیربکس را بشناسید و درخواست تعمیر ثبت کنید.
معرفی: کاروان صنعت درخواست تعمیر لیفتراک شما را می‌گیرد و آن را با تعمیرکاران همکار هماهنگ می‌کند.
# تعمیر لیفتراک
## خرابی‌های رایج لیفتراک
نشتی جک بالابر و کند شدن دکل از رایج‌ترین خرابی‌هاست.
### سیستم هیدرولیک
پمپ هیدرولیک و کاسه‌نمدها.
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
  assert.match(d.bodyMd, /^## خرابی‌های رایج لیفتراک/m);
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
