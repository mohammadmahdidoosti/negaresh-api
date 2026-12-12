import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { splitFaq } = await jiti.import("../src/lib/content/publish.ts");
const { pickQuestions } = await jiti.import("../src/lib/content/pipeline.ts");

test("splitFaq takes the FAQ section out of the guide", () => {
  const md = "## انواع کنتاکتور\nمتن.\n\n## سوالات متداول دربارهٔ کنتاکتور\n\n### کنتاکتور چیست؟\nکلیدی برای قطع و وصل بار.\n\n### NO و NC یعنی چه؟\nکنتاکت باز و بسته.\n\n## نکته‌های نصب\nمتن آخر.";
  const r = splitFaq(md);
  assert.equal(r.faq.length, 2);
  assert.equal(r.faq[0].q, "کنتاکتور چیست؟");
  assert.match(r.faq[1].a, /باز و بسته/);
  assert.ok(!/سوالات متداول/.test(r.md));
  assert.match(r.md, /## نکته‌های نصب/);
  assert.match(r.md, /## انواع کنتاکتور/);
});

test("splitFaq leaves a guide without FAQ unchanged", () => {
  const md = "## انواع\nمتن.";
  assert.deepEqual(splitFaq(md), { md, faq: [] });
});

test("pickQuestions keeps on-topic questions, how-to first, no dealers", () => {
  const rows = [
    { q: "قیمت کنتاکتور", intent: "قیمت و خرید" },
    { q: "نحوه نصب کنتاکتور", intent: "آموزش و نصب" },
    { q: "نمایندگی کنتاکتور اشنایدر", intent: "نمایندگی و فروشنده" },
    { q: "تفاوت کنتاکتور و کلید اتوماتیک", intent: "مقایسه" },
    { q: "دانلود فیلم کنتاکتور", intent: "نامرتبط" },
    { q: "رله شیشه ای", intent: "عمومی" },
  ];
  const q = pickQuestions(rows, "کنتاکتور");
  assert.deepEqual(q, ["نحوه نصب کنتاکتور", "تفاوت کنتاکتور و کلید اتوماتیک", "قیمت کنتاکتور"]);
});

const { parseProductDraft, checkProductDraft, attributesText } = await jiti.import("../src/lib/content/products.ts");

test("parseProductDraft reads the labelled parts", () => {
  const raw = "عنوان سئو: کنتاکتور ۳۲ آمپر اشنایدر LC1D32\nتوضیح متا: کنتاکتور سه‌فاز ۳۲ آمپر اشنایدر با بوبین ۲۲۰ ولت برای راه‌اندازی موتور و مدار فرمان تابلو برق صنعتی و تأسیساتی؛ مشخصات و کاربرد.\nتوضیح کوتاه: کنتاکتور LC1D32 اشنایدر یک کلید قدرت سه‌فاز ۳۲ آمپر است که با بوبین ۲۲۰ ولت کار می‌کند و برای قطع و وصل موتورها و بارهای صنعتی در تابلو برق به کار می‌رود و با بی‌متال هم‌خانواده نصب می‌شود.\nمتن تصویر: کنتاکتور ۳۲ آمپر اشنایدر\nمتن کامل:\n## معرفی\nمتن.";
  const d = parseProductDraft(raw);
  assert.match(d.seoTitle, /LC1D32/);
  assert.match(d.bodyMd, /## معرفی/);
  assert.equal(d.imageAlt, "کنتاکتور ۳۲ آمپر اشنایدر");
});

test("checkProductDraft blocks forbidden claims and unknown links", () => {
  const d = { seoTitle: "کنتاکتور", seoDescription: "x".repeat(130), shortDescription: "ک ".repeat(30), imageAlt: "", bodyMd: "بهترین کنتاکتور [دسته](https://caravansanat.com/x/) " + "کلمه ".repeat(150) };
  const issues = checkProductDraft(d, []);
  assert.ok(issues.some(i => /بهترین/.test(i)));
  assert.ok(issues.some(i => /لینک ناشناخته/.test(i)));
});

test("attributesText handles object and array forms", () => {
  assert.match(attributesText({ id: 1, name: "a", attributes: { "ولتاژ": "220" } }), /ولتاژ: 220/);
  assert.match(attributesText({ id: 1, name: "a", attributes: [{ label: "آمپر", value: "32" }] }), /آمپر: 32/);
});

test("product draft: bold labels parse and encoded links of allowed categories pass", () => {
  const raw = "**عنوان سئو:** کنتاکتور ۳۲ آمپر\n**توضیح متا:** متن\n**توضیح کوتاه:** کوتاه\n**متن تصویر:** تصویر\n**متن کامل:**\n## معرفی\nبه [کنتاکتور](https://caravansanat.com/product-category/%DA%A9%D9%86%D8%AA%D8%A7%DA%A9%D8%AA%D9%88%D8%B1/) سر بزنید.";
  const d = parseProductDraft(raw);
  assert.equal(d.seoTitle, "کنتاکتور ۳۲ آمپر");
  assert.match(d.bodyMd, /## معرفی/);
  const issues = checkProductDraft(d, [{ name: "کنتاکتور", url: "https://caravansanat.com/product-category/کنتاکتور/" }]);
  assert.ok(!issues.some(i => /لینک ناشناخته/.test(i)));
});

test('product header: header-only reply parses', async () => {
  const { parseProductDraft } = await jiti.import('../src/lib/content/products.ts');
  const h = parseProductDraft('عنوان سئو: کنتاکتور ۹ آمپر\nتوضیح متا: متن متا\nتوضیح کوتاه: یک دو سه\nمتن تصویر: کنتاکتور\nمتن کامل:\n');
  assert.equal(h.seoTitle, 'کنتاکتور ۹ آمپر');
  assert.equal(h.imageAlt, 'کنتاکتور');
});
