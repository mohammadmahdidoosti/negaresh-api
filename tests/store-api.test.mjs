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

test("per-model provider routes: only the named model is limited to its approved providers", async () => {
  const { routeFor, providerPrefs, providerField } = await jiti.import("../src/lib/humanizer.ts");
  const raw = "deepseek/deepseek-v4-flash-0731=relace/fp4|wafer/us; x/y=a";
  assert.deepEqual(routeFor("deepseek/deepseek-v4-flash-0731", raw), ["relace/fp4", "wafer/us"]);
  assert.deepEqual(routeFor("x/y", raw), ["a"]);
  assert.equal(routeFor("openai/gpt-5.6-luna", raw), undefined);
  process.env.LLM_PROVIDER_ROUTES = raw;
  assert.deepEqual(providerPrefs("deepseek/deepseek-v4-flash-0731"), { only: ["relace/fp4", "wafer/us"], order: ["relace/fp4", "wafer/us"], allowFallbacks: true });
  // the listed order is sent as `order` (not a price sort, which looks at the input price only)
  { const f = providerField(1, 5, providerPrefs("deepseek/deepseek-v4-flash-0731")); assert.deepEqual(f.order, ["relace/fp4", "wafer/us"]); assert.equal(f.sort, undefined); }
  assert.deepEqual(providerPrefs("google/gemini-3.8-flash"), {});
  delete process.env.LLM_PROVIDER_ROUTES;
});

test("store sync: unknown parents are read and placed, earlier live categories are placed again, twins are grouped", async () => {
  const { buildStoreOverlay, twinGroups } = await jiti.import("../src/lib/content/daily.ts");
  const byWp = { 29106: undefined, 1: { id: "1600", level: 1 }, 63151: { id: "w63151", level: 1 } };
  const lookup = { byWp: n => byWp[n], bySlug: () => undefined, byPath: () => undefined };
  const items = [
    { id: 40348, name: "قفل", slug: "qofl", parent: 29106, count: 816 },
    { id: 40280, name: "قفل صنعتی", slug: "qofl-s", parent: 29106, count: 816 },
    { id: 63151, name: "کابل قفل", slug: "kabl", parent: 500, count: 97 },
  ];
  const ancestors = [
    { id: 29106, name: "قفل و یراق‌آلات", slug: "yaraq", parent: 1, count: 0 },
    { id: 500, name: "قفل موتور", slug: "motor", parent: 1, count: 0 },
  ];
  const { overlay, ids } = buildStoreOverlay(items, lookup, ancestors);
  assert.deepEqual(ids, ["w40348", "w40280", "w63151"]);
  const by = Object.fromEntries(overlay.added.map(a => [a.id, a]));
  assert.equal(by.w29106.parent, "1600");
  assert.equal(by.w29106.level, 2);
  assert.equal(by.w40348.parent, "w29106");
  assert.equal(by.w40348.level, 3);
  assert.equal(by.w63151.parent, "w500");
  assert.equal(by.w63151.level, 3);
  const t = twinGroups([...items, { id: 9, parent: 29106, count: 3 }, { id: 10, parent: 29106, count: 3 }]);
  assert.deepEqual(t.get(40348), [40280]);
  assert.deepEqual(t.get(40280), [40348]);
  assert.equal(t.has(63151), false);
  assert.equal(t.has(9), false);
});

test("twin categories: the draft and meta prompts give this page its own angle and name the other page", async () => {
  const { twinRules } = await jiti.import("../src/lib/content/prompts.ts");
  const { metaMessages } = await jiti.import("../src/lib/content/meta.ts");
  const r = twinRules("قفل", ["قفل صنعتی"]);
  assert.ok(r.includes("«قفل صنعتی»"));
  assert.ok(r.includes("زاویه را از نام «قفل»"));
  const m = metaMessages({ name: "قفل", path: "x", above: "y", brands: [], facts: [], families: [], twins: ["قفل صنعتی"] });
  assert.ok(JSON.stringify(m).includes("کلمهٔ کلیدی این صفحه فقط «قفل»"));
  const plain = metaMessages({ name: "قفل", path: "x", above: "y", brands: [], facts: [], families: [] });
  assert.ok(!JSON.stringify(plain).includes("همین کالاها را دارد"));
});

test("twins: a missing mention of the twin page is added after the first paragraph; brand sentences are counted", async () => {
  const { ensureTwinMention, brandSentences } = await jiti.import("../src/lib/content/pipeline.ts");
  const md = "## انتخاب قفل\nقفل امنیت درب را تأمین می‌کند. برند بنز رایج است.\n\n## نصب\nمتن.";
  const out = ensureTwinMention(md, ["قفل صنعتی"]);
  assert.ok(out.includes("برند بنز رایج است. اگر دنبال قفل صنعتی هستید، صفحهٔ قفل صنعتی را هم ببینید."));
  assert.equal(ensureTwinMention(out, ["قفل صنعتی"]), out);
  assert.equal(ensureTwinMention("بدون تیتر صفحهٔ قفل صنعتی را ببینید.", ["قفل صنعتی"]), "بدون تیتر صفحهٔ قفل صنعتی را ببینید.");
  assert.equal(brandSentences("قفل بنز خوب است. کلون هم هست. این جمله برند ندارد.\n## بنز\n- کلون، نینو", ["بنز (BENZ)", "کلون", "نینو"]), 3);
});

test("twins: the twin «قفل» is not mentioned by the page's own name «قفل صنعتی»", async () => {
  const { ensureTwinMention } = await jiti.import("../src/lib/content/pipeline.ts");
  const md = "## انواع قفل صنعتی\nقفل صنعتی برای درب حیاط است.";
  const out = ensureTwinMention(md, ["قفل"], "قفل صنعتی");
  assert.ok(out.includes("اگر دنبال قفل هستید، صفحهٔ قفل را هم ببینید."));
});

test("twins: plural forms of the twin word are not a pointer to the twin page", async () => {
  const { ensureTwinMention } = await jiti.import("../src/lib/content/pipeline.ts");
  const md = "## انواع قفل صنعتی\nقفل‌های صنعتی و قفل برقی را مقایسه کنید.";
  assert.ok(ensureTwinMention(md, ["قفل"], "قفل صنعتی").includes("صفحهٔ قفل را هم ببینید"));
  const has = "## الف\nبرای انواع دیگر، صفحهٔ «قفل» را ببینید.";
  assert.equal(ensureTwinMention(has, ["قفل"], "قفل صنعتی"), has);
});

test("generic words in the store's brand field are not brands", async () => {
  const { isGenericBrand } = await jiti.import("../src/lib/content/site.ts");
  assert.equal(isGenericBrand("میکسر (Mixer)"), true);
  assert.equal(isGenericBrand("کلاسیک (CLASSIC)"), true);
  assert.equal(isGenericBrand("بوش (Bosch)"), false);
  assert.equal(isGenericBrand("پنتاکس"), false);
  assert.equal(isGenericBrand("پنتاکس", ["پمپ پنتاکس"]), false);
  assert.equal(isGenericBrand("میراب", ["شیر صنعتی"]), false);
});

test("profiles of the new store groups load and are valid", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../data/profiles/", import.meta.url);
  const files = readdirSync(dir).filter(f => f.startsWith("P1_w"));
  assert.equal(files.length, 19);
  for (const f of files) {
    const p = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    assert.match(p.id, /^w\d+$/);
    assert.ok(p.name && p.audience_desc && p.tone && p.core_lsi.length >= 5 && p.section_rules.include.length >= 3 && p.cautions.length >= 3);
    assert.deepEqual(p.brands_in_store, []);
    assert.ok(["formal", "standard"].includes(p.humanizer.voice));
  }
});

test("usage ledger: one shared connection, per-run summary, budget limit still enforced", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const before = process.env.LLM_USAGE_DB;
  process.env.LLM_USAGE_DB = join(mkdtempSync(join(tmpdir(), "ledger-")), "u.sqlite");
  const L = await jiti.import("../src/lib/usage-ledger.ts");
  const a = L.reserveAttempt("run-a", "content-draft", 1, "m", 0.01);
  L.recordMetadata(a, { cost: 0.004, promptTokens: 10, completionTokens: 20, provider: "Relace" });
  L.finishAttempt(a, "done", 1000, 200);
  L.reserveAttempt("run-b", "content-brief", 1, "m", 0.02);
  assert.equal(L.usageSummary("run-a").knownCostUsd, 0.004);
  assert.equal(L.usageByStage("run-a")[0].stage, "content-draft");
  process.env.LLM_BUDGET_USD = "0.03";
  assert.throws(() => L.reserveAttempt("run-c", "content-meta", 1, "m", 0.01), /بودجه/);
  assert.ok(L.reserveAttempt("run-c", "content-meta", 1, "m", 0.005)); // 0.004 + 0.02 + 0.005 ≤ 0.03
  delete process.env.LLM_BUDGET_USD;
  if (before === undefined) delete process.env.LLM_USAGE_DB; else process.env.LLM_USAGE_DB = before;
});

test("brief requests carry the hinted next categories (5 per request) and are shared through a short cache", async () => {
  const S = await jiti.import("../src/lib/content/storeApi.ts");
  const realFetch = globalThis.fetch;
  const calls = [];
  process.env.STORE_CONTENT_API_KEY = "test-key";
  globalThis.fetch = async url => {
    const ids = new URL(String(url)).searchParams.get("ids").split(",").map(Number);
    calls.push(ids);
    await new Promise(r => setTimeout(r, 20));
    return new Response(JSON.stringify({ items: ids.map(id => ({ id, name: `c${id}`, count: 3, in_stock: 3, price_min: null, price_max: null, brands: [], attributes: {}, children: [], products: [] })) }), { status: 200 });
  };
  try {
    S.resetBriefCacheForTests();
    S.hintBriefs([12, 13, 14, 15, 16, 17].reverse());
    // two jobs at once: one request for 11 plus four hinted ids; 12 rides along, no request of its own
    const [a, b] = await Promise.all([S.briefsOf([11]), S.briefsOf([12])]);
    assert.equal(a.get(11).name, "c11");
    assert.equal(b.get(12).name, "c12");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [11, 12, 13, 14, 15]);
    // later jobs for 13..15 come from the cache; 16 needs a request (which takes 17 along)
    await S.briefsOf([13, 14, 15]);
    assert.equal(calls.length, 1);
    await S.briefsOf([16]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], [16, 17]);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.STORE_CONTENT_API_KEY;
    S.resetBriefCacheForTests();
  }
});

test("a stalled model stream fails with a retryable timeout instead of hanging", async () => {
  const { readSseStream } = await jiti.import("../src/lib/humanizer.ts");
  const enc = new TextEncoder();
  const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"سلام"}}]}\n')); /* then silence */ } });
  const t0 = Date.now();
  await assert.rejects(readSseStream(body, () => {}, undefined, 150), err => err.status === 504 && /stalled/.test(err.message));
  assert.ok(Date.now() - t0 < 2000);
  const ok = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\ndata: [DONE]\n')); c.close(); } });
  assert.equal((await readSseStream(ok, () => {}, undefined, 150)).content, "hi");
});

test("WordPress writes go at most WP_WRITE_CONCURRENCY at a time", async () => {
  const W = await jiti.import("../src/lib/content/wp.ts");
  const realFetch = globalThis.fetch;
  let active = 0, peak = 0;
  globalThis.fetch = async () => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 20)); active--; return new Response("{}", { status: 200 }); };
  try {
    await Promise.all(Array.from({ length: 12 }, (_, i) => W.wpSend(`/wp-json/wp/v2/product_cat/${i}`, {})));
    assert.ok(peak <= 4 && peak >= 2, `peak ${peak}`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
