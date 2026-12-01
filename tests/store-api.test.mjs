import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { buildStoreOverlay, mergeOverlay } = await jiti.import("../src/lib/content/daily.ts");
const { productDataFromBrief } = await jiti.import("../src/lib/content/site.ts");

test("store API list: known categories get counts, new ones hang under their parent or the path", () => {
  const byWp = { 11287: { id: "8", level: 4 }, 1936: { id: "300", level: 2 } };
  const bySlug = { "پمپ-آب": { id: "2072", level: 2 } };
  // like categoryByPath: the deepest known ancestor along the names
  const byPath = names => (names.join(">").startsWith("پمپ و الکتروپمپ>پمپ آب") ? { id: "2072", level: 2 } : undefined);
  const items = [
    { id: 11287, name: "جک", slug: "jack", parent: 1936, count: 17 },
    { id: 500, name: "پمپ آب", slug: encodeURIComponent("پمپ-آب"), parent: 10, count: 210 },
    { id: 900, name: "زیر &amp; دسته", slug: "zir", parent: 1936, count: 3, path: ["x"] },
    { id: 901, name: "نوه", slug: "nave", parent: 900, count: 2 },
    { id: 902, name: "یتیم", slug: "yatim", parent: 777, count: 4, path: ["پمپ و الکتروپمپ", "پمپ آب", "ناشناخته"] },
  ];
  const { overlay, ids } = buildStoreOverlay(items, { byWp: n => byWp[n], bySlug: s => bySlug[s], byPath });
  assert.deepEqual(ids, ["8", "2072", "w900", "w901", "w902"]);
  assert.deepEqual(overlay.counts, { "8": 17, "2072": 210 });
  assert.equal(overlay.wpIds["2072"], 500);
  assert.equal(overlay.wpIds["w900"], 900);
  assert.deepEqual(overlay.added[0], { id: "w900", name: "زیر & دسته", level: 3, parent: "300", slug: "zir", products: 3 });
  assert.equal(overlay.added[1].parent, "w900");
  assert.equal(overlay.added[1].level, 4);
  assert.equal(overlay.added[2].parent, "2072");
});

test("a partial store overlay is merged into the saved one, not replacing it", () => {
  const base = { at: "a", counts: { "1": 5, "2": 9 }, added: [{ id: "w7", name: "قدیمی", level: 3, parent: "1", slug: "q", products: 0 }], wpIds: { "1": 10 } };
  const add = { at: "b", counts: { "2": 12 }, added: [{ id: "w7", name: "قدیمی", level: 3, parent: "1", slug: "q", products: 4 }, { id: "w8", name: "نو", level: 2, parent: null, slug: "n", products: 1 }], wpIds: { w8: 8 } };
  const m = mergeOverlay(base, add);
  assert.deepEqual(m.counts, { "1": 5, "2": 12 });
  assert.equal(m.added.length, 2);
  assert.equal(m.added.find(a => a.id === "w7").products, 4);
  assert.deepEqual(m.wpIds, { "1": 10, w8: 8 });
  assert.equal(m.at, "b");
});

test("a category brief becomes the product data the pipeline reads", () => {
  const brief = {
    id: 25110,
    name: "پمپ آب طبقاتی عمودی",
    count: 14,
    in_stock: 9,
    price_min: 18500000,
    price_max: 96000000,
    brands: [{ name: "پنتاکس", source: "tax", count: 6 }, { name: "لئو", source: "name", count: 3 }],
    attributes: { "قدرت موتور": ["1.5 اسب", "3 اسب"] },
    children: [{ id: 1, name: "طبقاتی استیل", count: 5 }],
    products: [
      { id: 1, name: "پمپ طبقاتی عمودی پنتاکس مدل U5V-200/7T 220 ولت", in_stock: true, price: 41000000, link: "x" },
      { id: 2, name: "پمپ طبقاتی عمودی لئو 3 اسب", in_stock: false, price: null, link: "y" },
    ],
  };
  const d = productDataFromBrief(brief, "https://caravansanat.com/product-category/%d9%be/", ["پنتاکس"]);
  assert.equal(d.live.wpId, 25110);
  assert.equal(d.live.count, 14);
  assert.equal(d.live.link, "https://caravansanat.com/product-category/پ/");
  assert.equal(d.total, 14);
  assert.equal(d.inStockRatio, 0.64);
  assert.equal(d.brands[0].brand, "پنتاکس");
  assert.ok(d.brands.some(b => b.brand === "لئو"));
  assert.deepEqual(d.specs["قدرت موتور"], ["1.5 اسب", "3 اسب"]);
  assert.equal(d.allNames.length, 2);
  assert.deepEqual(d.catalog.subcategories, [{ name: "طبقاتی استیل", count: 5 }]);
  assert.equal(d.error, undefined);
});

test("provider routing: tested providers only, cheapest first, inside a campaign's scope", async () => {
  const { providerField, providerScope } = await jiti.import("../src/lib/humanizer.ts");
  delete process.env.LLM_PROVIDER_ONLY;
  delete process.env.LLM_PROVIDER_SORT;
  assert.deepEqual(providerField(1, 5), { max_price: { prompt: 1, completion: 5 }, require_parameters: true });
  const inScope = providerScope.run({ only: ["deepinfra/fp8/flex"], sort: "price", allowFallbacks: false }, () => providerField(1, 5));
  assert.deepEqual(inScope, { max_price: { prompt: 1, completion: 5 }, require_parameters: true, only: ["deepinfra/fp8/flex"], allow_fallbacks: false, sort: "price" });
  process.env.LLM_PROVIDER_ONLY = "deepinfra/fp8/flex, deepinfra/fp8";
  process.env.LLM_PROVIDER_SORT = "price";
  assert.deepEqual(providerField(1, 5).only, ["deepinfra/fp8/flex", "deepinfra/fp8"]);
  assert.equal(providerField(1, 5).allow_fallbacks, true);
  delete process.env.LLM_PROVIDER_ONLY;
  delete process.env.LLM_PROVIDER_SORT;
});

test("strict facts: flagged sentences, rows and list items are removed, headings stay", async () => {
  const { removeFlaggedSentences } = await jiti.import("../src/lib/content/pipeline.ts");
  const draft = {
    above: "شیر صنعتی جریان را قطع و وصل می‌کند. گلوب‌ولو در کلاس‌های ۳۰۰ و ۸۰۰ موجود است.",
    below: "## انتخاب شیر\nبدنه از استیل است. بدنهٔ فولادی و استنلس استیل ۳۰۴ و ۳۱۶ برای سیالات فرآیندی مناسب است.\n\n- فشار ۲ پوند برای شیر قطع‌کن گاز کافی است\n- سایز را با لوله مقایسه کنید\n\n| مدل | فشار |\n|---|---|\n| X | فشار ۲ پوند برای شیر قطع‌کن گاز کافی است |",
    metaTitle: "t",
    metaDescription: "d",
  };
  const out = removeFlaggedSentences(draft, ["گلوب‌ولو در کلاس‌های ۳۰۰ و ۸۰۰ موجود است", "بدنهٔ فولادی و استنلس استیل ۳۰۴ و ۳۱۶ برای سیالات فرآیندی", "فشار ۲ پوند برای شیر قطع‌کن گاز"]);
  assert.equal(out.removed, 4);
  assert.equal(out.draft.above, "شیر صنعتی جریان را قطع و وصل می‌کند.");
  assert.ok(out.draft.below.includes("## انتخاب شیر"));
  assert.ok(out.draft.below.includes("بدنه از استیل است."));
  assert.ok(!out.draft.below.includes("۳۱۶"));
  assert.ok(out.draft.below.includes("- سایز را با لوله مقایسه کنید"));
  assert.ok(!out.draft.below.includes("پوند"));
});
