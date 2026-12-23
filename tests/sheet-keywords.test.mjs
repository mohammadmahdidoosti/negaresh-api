import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { normalizeSheetItem, cleanProducts, resolveSheetCategory, SHEET_LIMITS } = await jiti.import("../src/lib/content/sheetKeywords.ts");
const { descriptionHtml } = await jiti.import("../src/lib/content/publish.ts");
const { briefMessages } = await jiti.import("../src/lib/content/prompts.ts");
const { metaMessages } = await jiti.import("../src/lib/content/meta.ts");
const { findCategory, wpTermIdOf } = await jiti.import("../src/lib/content/taxonomy.ts");

test("sheet items are trimmed, deduplicated and capped", () => {
  const buy = Array.from({ length: 30 }, (_, i) => `موتور آسانسور ${i}`);
  const d = normalizeSheetItem({ buy: [" قیمت موتور  آسانسور ", "قیمت موتور آسانسور", ...buy], questions: ["", "موتور گیرلس چیست"], sections: "x" });
  assert.equal(d.buy[0], "قیمت موتور آسانسور");
  assert.equal(d.buy.length, SHEET_LIMITS.buy);
  assert.deepEqual(d.questions, ["موتور گیرلس چیست"]);
  assert.deepEqual(d.sections, []);
});

test("only our own product pages are kept as product links, one per anchor", () => {
  const p = cleanProducts([
    { anchor: "موتور ویتور", url: "https://caravansanat.com/product/موتور-ویتور/" },
    { anchor: "موتور ویتور", url: "https://caravansanat.com/product/دیگر/" },
    { anchor: "رقیب", url: "https://example.com/product/x/" },
    { anchor: "دسته", url: "https://caravansanat.com/product-category/x/" },
    { anchor: "http", url: "http://caravansanat.com/product/y/" },
  ]);
  assert.equal(p.length, 1);
  assert.match(p[0].url, /^https:\/\/caravansanat\.com\/product\//);
});

test("the sheet's term ids resolve to categories", () => {
  const cat = findCategory("زانو");
  assert.equal(resolveSheetCategory({ catId: cat.id }), cat.id);
  const wp = wpTermIdOf(cat.id);
  if (wp) assert.equal(resolveSheetCategory({ wpTermId: wp }), cat.id);
  assert.equal(resolveSheetCategory({ wpTermId: "abc" }), undefined);
});

test("sheet products are linked in the published guide", () => {
  const cat = findCategory("زانو");
  const url = "https://caravansanat.com/product/%D8%B2%D8%A7%D9%86%D9%88-110/";
  const result = { category: { id: cat.id, name: "زانو" }, content: { below: "## انواع زانو\n\nمتن." }, sheet: { buy: 1, questions: 0, sections: 0, products: [{ anchor: "زانو ۱۱۰ پلیکا", url }] } };
  const { html } = descriptionHtml(result);
  assert.match(html, /<h3>کالاهای پرجستجو در این دسته<\/h3>/);
  assert.ok(html.includes(`href="${url}"`));
  assert.doesNotMatch(descriptionHtml({ ...result, sheet: undefined }).html, /کالاهای پرجستجو/);
});

test("brief and meta prompts carry the sheet's purchase searches", () => {
  const sys = briefMessages({ category: { name: "زانو", path: "x", level: 2, synonyms: "", productCount: 5, tier: "small" }, l1Profile: null, l2Profile: null, buyPhrases: ["قیمت زانو پلیکا"], siblings: [], children: [], products: { sample: [], brands: [], specs: {} } });
  assert.match(sys[0].content, /buyPhrases/);
  assert.match(sys[1].content, /قیمت زانو پلیکا/);
  const m = metaMessages({ name: "زانو", path: "x", above: "y", brands: [], facts: [], families: [], buyPhrases: ["قیمت زانو پلیکا"] });
  assert.match(m[0].content, /عبارت‌های خرید پرجستجو/);
  assert.match(m[1].content, /قیمت زانو پلیکا/);
  assert.doesNotMatch(metaMessages({ name: "زانو", path: "x", above: "y", brands: [], facts: [], families: [] })[0].content, /عبارت‌های خرید پرجستجو/);
});

test("the shipped sheet data loads, in priority order, with term ids", async () => {
  const { sheetBundle } = await jiti.import("../src/lib/content/sheetKeywords.ts");
  const b = sheetBundle("p1");
  assert.ok(b.length > 20000);
  assert.ok(Number.isInteger(b[0].wpTermId));
  assert.ok(Array.isArray(b[0].buy));
  assert.throws(() => sheetBundle("../x"));
});

test("claims the checker still flags are cut by code: row, list item or sentence, never a heading", async () => {
  const { cutUnsupported } = await jiti.import("../src/lib/content/pipeline.ts");
  const d = {
    above: "تایمر راه پله برای روشنایی است. مدل TM-C20E با ولتاژ ۲۵۰ ولت کار می‌کند. نصبش ساده است.",
    below: "## انواع تایمر\n\n| برند | مدل | ولتاژ |\n|---|---|---|\n| سینوتایمر | TM-C20E | ۲۵۰ ولت AC |\n| برنا | LST | ۲۲۰ |\n\n- برنج قهوه‌ای درجه یک هاشمی هم هست\n- برنج طارم\n\n## برنج قهوه‌ای درجه یک\n\nمتن.",
  };
  const r = cutUnsupported(d, ["سینوتایمر | TM-C20E | ۲۵۰ ولت AC", "مدل TM-C20E با ولتاژ ۲۵۰ ولت", "برنج قهوه‌ای درجه یک", "جمله‌ای که نیست در متن"]);
  assert.doesNotMatch(r.below, /سینوتایمر/);
  assert.match(r.below, /برنا/);
  assert.doesNotMatch(r.above, /۲۵۰/);
  assert.match(r.above, /نصبش ساده است/);
  assert.doesNotMatch(r.below, /- برنج قهوه‌ای/);
  assert.match(r.below, /## برنج قهوه‌ای درجه یک/);
  assert.equal(r.removedQuotes.length, 3);
});

test("the catalog checker sees the product names, so a real model in a title is not flagged", async () => {
  const { factCheckMessages } = await jiti.import("../src/lib/content/prompts.ts");
  const m = factCheckMessages({ name: "تایمر راه پله", catalog: "شمارش از همهٔ ۱۸ محصول", terms: [], text: "مدل PFSS-18E", productNames: ["تایمر راه پله مدل PFSS-18E، ولتاژ 220 پارس فانال"] });
  assert.match(m[0].content, /نام محصولات دسته هم منبع معتبر است/);
  assert.match(m[1].content, /PFSS-18E، ولتاژ 220/);
  assert.doesNotMatch(factCheckMessages({ name: "x", catalog: "c", terms: [], text: "t" })[1].content, /نام محصولات دسته/);
});

test("a checker answer cut by the length limit keeps its complete findings", async () => {
  const { parseFactFindings } = await jiti.import("../src/lib/content/prompts.ts");
  const cut = '[{"quote":"ولتاژ ۲۵۰ ولت","problem":"در کاتالوگ نیست"},{"quote":"IP20","problem":"بی‌پشتوانه"},{"quote":"نیمه';
  assert.equal(parseFactFindings(cut).length, 2);
  assert.equal(parseFactFindings('[{"quote":"a b c","problem":"x"}]').length, 1);
  assert.deepEqual(parseFactFindings("هیچ"), []);
});

test("after a cut, the next sentence does not start with a connective that leaned on it", async () => {
  const { cutUnsupported } = await jiti.import("../src/lib/content/pipeline.ts");
  const r = cutUnsupported({ above: "", below: "مدل موبایلی برای گوشی ساخته شده با ابعاد ۳۰ سانتی. پس اگر با گوشی عکاسی می‌کنید، مدل موبایلی مناسب است." }, ["مدل موبایلی برای گوشی ساخته شده با ابعاد ۳۰"]);
  assert.equal(r.below, "اگر با گوشی عکاسی می‌کنید، مدل موبایلی مناسب است.");
});

test("the store snapshot keeps id, decoded slug, parent and count of every category", async () => {
  const { snapshotOf } = await jiti.import("../src/lib/content/storeSnapshot.ts");
  const s = snapshotOf([{ id: 5, name: "زانو", slug: encodeURIComponent("زانو"), parent: 0, count: 12 }, { id: 6, name: "خالی", slug: "x", parent: 5, count: 0 }], "t");
  assert.deepEqual(s.rows[0], [5, "زانو", "زانو", 0, 12]);
  assert.equal(s.total, 2);
  assert.equal(s.withProducts, 1);
});

test("the taxonomy snapshot uses store term ids for rows and parents", async () => {
  const { snapshotFromTaxonomy } = await jiti.import("../src/lib/content/storeSnapshot.ts");
  const { findCategory, wpTermIdOf } = await jiti.import("../src/lib/content/taxonomy.ts");
  const s = snapshotFromTaxonomy("t");
  assert.equal(s.source, "taxonomy");
  assert.ok(s.total > 1000);
  const cat = findCategory("زانو");
  const wp = wpTermIdOf(cat.id);
  if (wp) assert.ok(s.rows.some(r => r[0] === wp && r[1] === cat.name));
});

test("sitemap URLs mark the indexable rows; URLs no row matches are counted", async () => {
  const { markIndexable, slugOfUrl } = await jiti.import("../src/lib/content/storeSnapshot.ts");
  assert.equal(slugOfUrl("https://caravansanat.com/product-category/%D8%B2%D8%A7%D9%86%D9%88/"), "زانو");
  const s = markIndexable({ at: "t", total: 2, withProducts: 2, rows: [[1, "زانو", "زانو", 0, 9], [2, "سه راهی", "سه-راهی", 0, 1]] }, new Set(["زانو", "تبدیل"]));
  assert.equal(s.rows[0][5], 1);
  assert.equal(s.rows[1][5], 0);
  assert.equal(s.sitemap.unmatched, 1);
});

test("Google overlap rule for the category audit: ≥3 merge, ≤1 separate, 2 decided by the «قیمت» test", async () => {
  const { verdictOf, pairsOf } = await jiti.import("../src/lib/content/serpBatch.ts");
  assert.equal(verdictOf(3), "merge");
  assert.equal(verdictOf(1), "separate");
  assert.equal(verdictOf(2, 2), "merge");
  assert.equal(verdictOf(2, 1), "separate");
  const p = pairsOf("r6");
  assert.ok(p.length > 2000 && typeof p[0][1] === "string" && Number.isInteger(p[0][0]));
});
