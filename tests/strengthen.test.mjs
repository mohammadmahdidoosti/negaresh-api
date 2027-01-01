import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tryNative: false, alias: { "@": new URL("../src", import.meta.url).pathname } });
const { storeGuideMarkdown, findGaps, hasGaps, covered, mergeAdditions, parseAdditions, unionSheets, mergedSources } = await jiti.import("../src/lib/content/strengthen.ts");

test("the store's description HTML becomes the pipeline's Markdown; published link blocks are dropped", () => {
  const html = `<div class="term-description"><div><h2>راهنمای خرید <strong>پمپ آب</strong></h2>
<p>برای انتخاب <a href="https://caravansanat.com/product-category/x/">پمپ آب</a> به &nbsp;دبی نگاه کنید.</p>
<ul><li>دبی</li><li><b>ارتفاع</b> پمپاژ</li></ul>
<table><tr><th>نوع</th><th>کاربرد</th></tr><tr><td>محیطی</td><td>خانگی</td></tr></table>
<h3>کالاهای پرجستجو در این دسته</h3><ul><li><a href="u">پمپ ۱ اسب</a></li></ul>
<h3>دسته‌های مرتبط</h3><ul><li><a href="v">پمپ</a></li></ul><!-- negaresh:related --></div></div>`;
  const md = storeGuideMarkdown(html);
  assert.ok(md.startsWith("## راهنمای خرید پمپ آب"), md);
  assert.ok(md.includes("برای انتخاب پمپ آب به دبی نگاه کنید."));
  assert.ok(md.includes("- **ارتفاع** پمپاژ"));
  assert.ok(md.includes("| نوع | کاربرد |") && md.includes("| محیطی | خانگی |"));
  assert.ok(!md.includes("کالاهای پرجستجو") && !md.includes("دسته‌های مرتبط") && !md.includes("href"));
});

test("gaps: sheet items the text already answers are left out; new types and brands are found", () => {
  const above = "پمپ آب خانگی برای افزایش فشار آب ساختمان به کار می‌رود و انواع آن در لیست زیر آمده است تا با توجه به نیاز ساختمان انتخاب کنید و بدون دردسر نصب شود.";
  const below = "## انتخاب پمپ آب\n\nدبی و ارتفاع پمپاژ مهم است. برند پمپیران رایج است.\n\n## سوالات متداول\n\n### پمپ آب خانگی چند اسب باشد؟\n\nبسته به طبقات.";
  assert.equal(covered("پمپ آب خانگی چند اسب باشد", below), true);
  assert.equal(covered("پمپ آب طبقاتی چیست", below), false);
  const g = findGaps({
    above, below,
    sheet: { buy: [], questions: ["پمپ آب خانگی چند اسب باشد", "پمپ آب طبقاتی چیست"], sections: ["انتخاب پمپ آب", "نصب پمپ آب"], products: [], at: "" },
    types: [{ name: "پمپ طبقاتی", count: 12 }, { name: "پمپ تک", count: 1 }],
    brands: [{ brand: "پمپیران", count: 30 }, { brand: "لئو", count: 9 }],
  });
  assert.deepEqual(g.questions, ["پمپ آب طبقاتی چیست"]);
  assert.deepEqual(g.sections, ["نصب پمپ آب"]);
  assert.deepEqual(g.types, ["پمپ طبقاتی (12)"]);
  assert.deepEqual(g.brands, ["لئو"]);
  assert.equal(g.needAbove, false);
  assert.equal(hasGaps(g), true);
  assert.equal(hasGaps({ questions: [], sections: [], types: [], brands: [], needAbove: false }), false);
});

test("additions: sections go before the FAQ, questions join it; without a FAQ one is opened at the end", () => {
  const below = "## مقدمه\n\nمتن.\n\n## سوالات متداول دربارهٔ پمپ\n\n### سؤال قدیمی؟\n\nجواب.\n\n## خرید از کاروان صنعت\n\nدعوت.";
  const add = parseAdditions("===ABOVE===\nخالی بگذار.\n===SECTIONS===\n## نصب پمپ\n\nنکته.\n===FAQ===\n### پمپ طبقاتی چیست؟\n\nپاسخ.\n===END===");
  assert.equal(add.above, "");
  const md = mergeAdditions(below, add, "پمپ");
  assert.ok(md.indexOf("## نصب پمپ") < md.indexOf("## سوالات متداول"));
  assert.ok(md.indexOf("### پمپ طبقاتی چیست؟") > md.indexOf("### سؤال قدیمی؟"));
  assert.ok(md.indexOf("### پمپ طبقاتی چیست؟") < md.indexOf("## خرید از کاروان صنعت"));
  const md2 = mergeAdditions("## الف\n\nمتن.", { sections: "", faq: "### سؤال؟\n\nپاسخ." }, "پمپ");
  assert.ok(md2.endsWith("## سوالات متداول دربارهٔ پمپ\n\n### سؤال؟\n\nپاسخ."));
  // nothing to add: the text is unchanged
  assert.equal(mergeAdditions(below, { sections: "", faq: "" }, "پمپ"), below);
});

test("sheets of merged categories join the survivor's, own items first and without repeats", () => {
  const own = { buy: ["قیمت پمپ"], questions: ["پمپ چیست"], sections: [], products: [{ anchor: "a", url: "https://x/1" }], at: "t" };
  const other = { buy: ["قیمت پمپ", "خرید پمپ"], questions: ["پمپ  چیست", "پمپ چند اسب"], sections: ["نصب"], products: [{ anchor: "b", url: "https://x/1" }, { anchor: "c", url: "https://x/2" }], at: "u" };
  const u = unionSheets(own, [other, null]);
  assert.deepEqual(u.buy, ["قیمت پمپ", "خرید پمپ"]);
  assert.deepEqual(u.questions, ["پمپ چیست", "پمپ چند اسب"]);
  assert.deepEqual(u.products.map(p => p.anchor), ["a", "c"]);
  assert.equal(unionSheets(null, [null]), null);
  // the merge map shipped with the app: 50695 «لوازم تحریر» went into 29278
  assert.ok(mergedSources(29278).includes(50695));
  assert.deepEqual(mergedSources(undefined), []);
});

test("after a cut: empty headings and header-only tables go, headings with subsections stay", async () => {
  const { dropEmptyHeadings } = await jiti.import("../src/lib/content/pipeline.ts");
  const md = "## الف\n\nمتن.\n\n## سوالات متداول\n\n### سؤال بی‌جواب؟\n\n### سؤال با جواب؟\n\nجواب.\n\n## جدول\n\n| a | b |\n| --- | --- |\n\n## خالی\n\n## پایان\n\nدعوت.";
  const out = dropEmptyHeadings(md);
  assert.ok(!out.includes("سؤال بی‌جواب") && !out.includes("## خالی") && !out.includes("## جدول") && !out.includes("| a |"));
  assert.ok(out.includes("## سوالات متداول") && out.includes("### سؤال با جواب؟") && out.includes("## پایان"));
  assert.equal(dropEmptyHeadings("## الف\n\nمتن."), "## الف\n\nمتن.");
});

test("brand gaps: one entry per brand, a brand named in its Latin form is covered", () => {
  const g = findGaps({ above: "متن بالای لیست با بیش از بیست و پنج کلمه برای اینکه نیاز به نوشتن دوباره نباشد و همه چیز درست بماند و تست بگذرد و کار تمام شود.", below: "## الف\n\nبرند LS رایج است.", sheet: null, types: [], brands: [{ brand: "ال‌اس", count: 5 }, { brand: "ال‌اس (LS)", count: 4 }, { brand: "هیمل", count: 3 }, { brand: "هیمل (Himel)", count: 2 }] });
  assert.deepEqual(g.brands, ["ال‌اس", "هیمل"]);
});

test("loose text in the store description keeps its paragraphs; a cut never drops a long paragraph whole", async () => {
  const md = storeGuideMarkdown("<h2>الف</h2>متن اول.<br><br>متن دوم.\n\nمتن سوم.");
  assert.equal(md, "## الف\n\nمتن اول.\n\nمتن دوم.\n\nمتن سوم.");
  const { cutUnsupported } = await jiti.import("../src/lib/content/pipeline.ts");
  const long = "جملهٔ اول درست است. " + "جملهٔ میانی ".repeat(80) + "جملهٔ آخر هم درست است.";
  const r = cutUnsupported({ above: "", below: `## الف\n\n${long}` }, ["این عبارت در متن نیست و چند جمله را می‌گیرد. دوم"]);
  assert.equal(r.removed.length, 0);
  const r2 = cutUnsupported({ above: "", below: "## الف\n\nسایز ۱۲ دارد. رنگ قرمز هم دارد. بقیه درست است." }, ["سایز ۱۲ دارد. رنگ قرمز"]);
  assert.ok(r2.below.includes("بقیه درست است.") && !r2.below.includes("سایز ۱۲"));
});

test("brand the category no longer carries: its sentences, list items and table rows are cut, headings stay", async () => {
  const { cutBrandMentions } = await jiti.import("../src/lib/content/pipeline.ts");
  const d = { above: "برقگیر برای حفاظت است. برند پارس فانال هم دارد.", below: "## برندها\n\n- پارس فانال: مدل‌های تک‌فاز\n- هیمل: سه‌فاز\n\n| برند | نوع |\n| --- | --- |\n| پارس فانال | تک‌فاز |\n\nمحصولات پارس‌فانالی نیست. پارس فانال، برند رایج است. انتخاب به ولتاژ بستگی دارد." };
  const r = cutBrandMentions(d, ["پارس فانال"]);
  assert.equal(r.above, "برقگیر برای حفاظت است.");
  assert.ok(!r.below.includes("- پارس فانال") && !r.below.includes("| پارس فانال |") && r.below.includes("- هیمل: سه‌فاز"));
  assert.ok(r.below.includes("انتخاب به ولتاژ بستگی دارد.") && !r.below.includes("پارس فانال، برند"));
  assert.equal(r.removed.length, 4);
});

test("category-products answer: any wrapper, stock as boolean / string / number, inactive sellers marked", async () => {
  const { parseCategoryProducts } = await jiti.import("../src/lib/content/storeApi.ts");
  assert.deepEqual(parseCategoryProducts({ products: [{ id: 1, name: "الف", instock: "instock", seller: true }, { id: 2, name: "ب", instock: "outofstock", seller: 0 }, { id: 3, name: "" }] }),
    [{ id: 1, name: "الف", inStock: true, seller: true }, { id: 2, name: "ب", inStock: false, seller: false }]);
  assert.equal(parseCategoryProducts([{ id: 5, name: "ج", instock: true }])[0].seller, true);
  assert.deepEqual(parseCategoryProducts({ items: "x" }), []);
});

test("brand in a heading: the heading goes with its section; nested headings under it too", async () => {
  const { cutBrandMentions } = await jiti.import("../src/lib/content/pipeline.ts");
  const d = { above: "متن بالا.", below: "## انواع\n\nنوع اول خوب است.\n\n### آیا حاشیه‌زن اشتیل در این دسته وجود دارد؟\n\nخیر، در حال حاضر موجود نیست.\n\n#### جزئیات\n\nتوضیح.\n\n### نکته نگهداری\n\nروغن‌کاری کنید.\n\n## علم دوش حمام میراب/قهرمان\n\nمتن." };
  const r = cutBrandMentions(d, ["اشتیل", "میراب"]);
  assert.ok(r.below.includes("نوع اول خوب است.") && r.below.includes("### نکته نگهداری") && r.below.includes("روغن‌کاری کنید."));
  assert.ok(!r.below.includes("اشتیل") && !r.below.includes("موجود نیست") && !r.below.includes("جزئیات") && !r.below.includes("میراب"));
  assert.equal(r.removed.length, 2);
});

test("brand taken out of a meta description keeps the list readable", async () => {
  const { cutBrandFromMeta } = await jiti.import("../src/lib/content/pipeline.ts");
  assert.equal(cutBrandFromMeta("دستگاه دوخت پدالی، ریلی و کن سیلر با برندهای اس‌کاام، مکانیک و البرز؛ عرض‌های 60 تا 140", ["البرز"]),
    "دستگاه دوخت پدالی، ریلی و کن سیلر با برندهای اس‌کاام و مکانیک؛ عرض‌های 60 تا 140");
  assert.equal(cutBrandFromMeta("خرید یخچال با برند دانفوس و امبراکو در کاروان", ["دانفوس"]), "خرید یخچال با برند امبراکو در کاروان");
  assert.equal(cutBrandFromMeta("کمپرسور دانفوس، امبراکو و ال‌جی؛ مشخصات", ["امبراکو"]), "کمپرسور دانفوس و ال‌جی؛ مشخصات");
  assert.equal(cutBrandFromMeta("شیر توکار با برند البرز. ارسال به همه شهرها", ["البرز"]), "شیر توکار. ارسال به همه شهرها");
  assert.equal(cutBrandFromMeta("بدون برند", ["البرز"]), "بدون برند");
});

test("product links: research list first, each product and anchor once, capped", async () => {
  const { mergeProductLinks } = await jiti.import("../src/lib/content/productLinks.ts");
  const a = [{ anchor: "موتور آسانسور ویتور", url: "https://caravansanat.com/product/a/" }, { anchor: "موتور آسانسور ویتور", url: "https://caravansanat.com/product/b/" }, { anchor: "[x]", url: "https://caravansanat.com/product/c/" }];
  const b = [{ anchor: "دیگر", url: "https://caravansanat.com/product/a/" }, { anchor: "بی‌آدرس", url: "/product/d/" }, { anchor: "تابلو", url: "https://caravansanat.com/product/e/" }];
  assert.deepEqual(mergeProductLinks([a, b], 12).map(p => p.url.slice(-2)), ["a/", "c/", "e/"]);
  assert.equal(mergeProductLinks([a, b], 2).length, 2);
  assert.equal(mergeProductLinks([a], 12)[1].anchor, "x");
});

test("inbound buckets", async () => {
  const { bucketOf } = await jiti.import("../src/lib/content/inbound.ts");
  assert.deepEqual([0, 1, 2, 3, 5, 6, 10, 11].map(bucketOf), ["0", "1", "2", "3-5", "3-5", "6-10", "6-10", "11+"]);
});

test("links refresh workers", async () => {
  const { relinkWorkers } = await jiti.import("../src/lib/content/relink.ts");
  assert.equal(relinkWorkers(undefined, undefined), 8);
  assert.equal(relinkWorkers(undefined, "4"), 4);
  assert.equal(relinkWorkers(12, "4"), 12);
  assert.equal(relinkWorkers(40), 16);
});

test("sibling links: neighbours on both sides, wrapping, every sibling linked", async () => {
  const { neighbours } = await jiti.import("../src/lib/content/links.ts");
  const L = ["a", "b", "c", "d", "e", "f", "g"].map(id => ({ id }));
  assert.deepEqual(neighbours(L, "d", 4).map(x => x.id), ["e", "c", "f", "b"]);
  assert.deepEqual(neighbours(L, "a", 4).map(x => x.id), ["b", "g", "c", "f"]);
  assert.deepEqual(neighbours(L.slice(0, 3), "b", 4).map(x => x.id), ["c", "a"]);
  assert.deepEqual(neighbours([{ id: "x" }], "x", 4), []);
  const inbound = {}; for (const c of L) for (const t of neighbours(L, c.id, 4)) inbound[t.id] = (inbound[t.id] ?? 0) + 1;
  assert.ok(L.every(c => inbound[c.id] === 4));
});

test("product campaign items and category links", async () => {
  const { cleanItems, categoryLinks } = await jiti.import("../src/lib/content/productCampaign.ts");
  assert.deepEqual(cleanItems([5, { id: "7", keyword: "  آینه  بغل 206 " }, { id: 5 }, { id: -1 }, { id: 2.5 }, "x"]), [{ id: 5 }, { id: 7, keyword: "آینه بغل 206" }]);
  assert.deepEqual(categoryLinks([{ name: "آینه بغل", url: "https://caravansanat.com/product-category/a/" }, { name: "بی‌آدرس" }, { name: "بیرون", url: "https://x.com/" }]), [{ name: "آینه بغل", url: "https://caravansanat.com/product-category/a/" }]);
});

test("product text: invented links become plain text", async () => {
  const { stripUnknownLinks } = await jiti.import("../src/lib/content/productCampaign.ts");
  const md = "روغن [بهران](https://karavansanat.com/category/behran/) و [روغن موتور](https://caravansanat.com/product-category/oil/).";
  assert.equal(stripUnknownLinks(md, [{ name: "روغن موتور", url: "https://caravansanat.com/product-category/oil/" }]), "روغن بهران و [روغن موتور](https://caravansanat.com/product-category/oil/).");
});

test("product text: banned words fixed in place", async () => {
  const { fixBannedWords } = await jiti.import("../src/lib/content/productCampaign.ts");
  const d = fixBannedWords({ seoTitle: "بهترین میکروفون یقه‌ای", seoDescription: "میکروفون یقه‌ای هالی لند، با گارانتی معتبر، برای ضبط", shortDescription: "این کالا اورجینال است. با ارسال رایگان.", bodyMd: "## معرفی\n\nاین میکروفون بهترین گزینه است. قیمت آن ۲ میلیون تومان است. باتری آن قوی است.", imageAlt: "میکروفون" });
  assert.equal(d.seoTitle, "میکروفون یقه‌ای");
  assert.ok(!/گارانتی/.test(d.seoDescription) && d.seoDescription.includes("هالی لند"));
  assert.equal(d.shortDescription, "این کالا اصلی است.");
  assert.ok(!d.bodyMd.includes("بهترین") && !d.bodyMd.includes("تومان") && d.bodyMd.includes("باتری آن قوی است.") && d.bodyMd.includes("## معرفی"));
});

test("merged categories from the batch endpoint's errors", async () => {
  const { mergedFromErrors } = await jiti.import("../src/lib/content/merged.ts");
  assert.deepEqual(mergedFromErrors([{ id: 4180, error: "merged_category" }, { id: 5, error: "not_found" }, { id: "6259", error: "merged_category" }, null]), [4180, 6259]);
  assert.deepEqual(mergedFromErrors(undefined), []);
});

test("foster plan: needy categories get donors up to 3 links, no donor over its cap", async () => {
  const { planFoster } = await jiti.import("../src/lib/content/foster.ts");
  const donors = { a: ["d1", "d2", "d3", "d4"], b: ["d1", "d2"], c: ["d1"], done: ["d1"] };
  const plan = planFoster([{ id: "a", inbound: 0 }, { id: "b", inbound: 1 }, { id: "c", inbound: 2 }, { id: "done", inbound: 3 }], id => donors[id], { want: 3, cap: 2 });
  assert.deepEqual(Object.fromEntries(plan), { d1: ["a", "b"], d2: ["a", "b"], d3: ["a"] });
});

test("foster links show in the donor's related block, without repeats", async () => {
  const { setFoster } = await jiti.import("../src/lib/content/foster.ts");
  const { structuralLinks } = await jiti.import("../src/lib/content/links.ts");
  const { searchCategories, childrenOf, getCategory } = await jiti.import("../src/lib/content/taxonomy.ts");
  const parent = searchCategories("", { hasProducts: true, limit: 50000 }).find(c => childrenOf(c).length >= 12);
  const kids = childrenOf(parent);
  const donor = kids[0], far = kids[Math.floor(kids.length / 2)];
  const before = structuralLinks(donor.id).siblings.map(t => t.id);
  assert.ok(!before.includes(far.id) || kids.length < 6);
  setFoster(new Map([[donor.id, [far.id, far.id, before[0], parent.id]]]));
  const after = structuralLinks(donor.id).siblings.map(t => t.id);
  setFoster(new Map());
  assert.equal(after.filter(id => id === far.id).length, 1);
  assert.equal(after.length, new Set(after).size);
  assert.ok(!after.includes(parent.id));
  assert.ok(getCategory(far.id));
});

test("product campaign items keep other search phrases (deduped, max 8, not the keyword)", async () => {
  const { cleanItems } = await jiti.import("../src/lib/content/productCampaign.ts");
  const ph = ["روتر سیسکو 2811", " قیمت  روتر سیسکو 2811 ", "قیمت روتر سیسکو 2811", 5, "a", "b", "c", "d", "e", "f", "g"];
  assert.deepEqual(cleanItems([{ id: 9, keyword: "روتر سیسکو 2811", phrases: ph }]), [{ id: 9, keyword: "روتر سیسکو 2811", phrases: ["قیمت روتر سیسکو 2811", "a", "b", "c", "d", "e", "f", "g"] }]);
  const { productMessages } = await jiti.import("../src/lib/content/products.ts");
  const m = productMessages({ id: 9, name: "روتر", categories: [] }, [], "روتر سیسکو 2811", ["قیمت روتر سیسکو 2811"]);
  assert.ok(m[1].content.includes("«قیمت روتر سیسکو 2811»"));
});

test("product campaign waits what the store's 429 asks", async () => {
  const { retryAfterMs } = await jiti.import("../src/lib/content/productCampaign.ts");
  assert.equal(retryAfterMs('429 {"code":"caravan_rate_limited","data":{"status":429,"retry_after":24}}'), 24500);
  assert.equal(retryAfterMs("429"), 25500);
  assert.equal(retryAfterMs('"retry_after":500'), 90500);
});

test("product campaign batch answers: refused ids", async () => {
  const { refusedIds } = await jiti.import("../src/lib/content/productCampaign.ts");
  assert.deepEqual([...refusedIds({ saved: 3, errors: [{ id: 5, error: "not_found" }, { id: "7" }, {}] })], [5, 7]);
  const ans = { preview: false, items: [{ id: 1, ok: true, saved: true }, { id: 2, ok: false, error: "x" }, { id: 3, ok: true, saved: false }] };
  assert.deepEqual([...refusedIds(ans)].sort(), [2, 3]);
  assert.deepEqual([...refusedIds(ans, true)], [2]);
  assert.equal(refusedIds(null).size, 0);
});

test("product campaign skips products Negaresh already saved", async () => {
  const { savedSince } = await jiti.import("../src/lib/content/productCampaign.ts");
  const p = { history: [{ version: "x", time: "2026-12-26T08:03:15+00:00", fields: ["short_description", "description"] }] };
  assert.equal(savedSince(p, "2026-12-26T07:00:00Z"), true);
  assert.equal(savedSince(p, "2026-12-26T09:00:00Z"), false);
  assert.equal(savedSince({ history: [{ time: "2026-12-26T10:00:00Z", fields: ["image_alt"] }] }, "2026-12-26T07:00:00Z"), false);
  assert.equal(savedSince({}, "2026-12-26T07:00:00Z"), false);
});

test("the store's merge list: ids; mark and restore", async () => {
  const { mergedIdsFrom } = await jiti.import("../src/lib/content/merged.ts");
  assert.deepEqual(mergedIdsFrom({ items: [{ id: 4272, target: 4271 }, { id: "12769", target: 4519 }, {}], total: 2 }), [4272, 12769]);
  assert.deepEqual(mergedIdsFrom(null), []);
  const { markMerged, restoreMerged, searchCategories, wpTermIdOf, getCategory } = await jiti.import("../src/lib/content/taxonomy.ts");
  const c = searchCategories("", { hasProducts: true, limit: 100000 }).find(x => wpTermIdOf(x.id));
  if (!c) return;
  const before = c.products;
  assert.equal(markMerged(new Set([wpTermIdOf(c.id)])), 1);
  assert.equal(getCategory(c.id).products, 0);
  restoreMerged();
  assert.equal(getCategory(c.id).products, before);
});

test("batch product read answer: products by id, refused ones null", async () => {
  const { productsFrom } = await jiti.import("../src/lib/content/products.ts");
  const m = productsFrom({ items: [{ id: 5, name: "a" }, { id: "7", name: "b" }, { id: 9, error: "not_found" }, {}], count: 3 });
  assert.equal(m.get(5).name, "a");
  assert.equal(m.get(7).id, 7);
  assert.equal(m.get(9), null);
  assert.equal(m.size, 3);
});

test("older DeepSeek ids run on the current one", async () => {
  const { currentModel } = await jiti.import("../src/lib/humanizer.ts");
  for (const m of ["deepseek/deepseek-v4-flash-0731", "deepseek/deepseek-v4.1-flash-1017", "deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-flash"]) assert.equal(currentModel(m), "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(currentModel("deepseek/deepseek-v4.1-flash-1214"), "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(currentModel("anthropic/claude-sonnet-5.5"), "anthropic/claude-sonnet-5.5");
});

test("product drafts: long titles shortened, thin short descriptions filled from the body", async () => {
  const { shortenTitle, fillShortDescription } = await jiti.import("../src/lib/content/productCampaign.ts");
  const t = "پرینتر سه بعدی کریلیتی K1 Max | سرعت ۶۰۰ میلی‌متر، حجم چاپ بزرگ و کالیبراسیون خودکار";
  assert.equal(shortenTitle(t), "پرینتر سه بعدی کریلیتی K1 Max");
  assert.equal(shortenTitle("کوتاه"), "کوتاه");
  assert.ok(shortenTitle("الف ".repeat(40)).length <= 60);
  const body = "## معرفی\nاین دستگاه " + "کلمه ".repeat(30) + "است. جملهٔ دوم " + "واژه ".repeat(30) + "است.\n## کاربردها\n- مورد";
  const f = fillShortDescription("کوتاه", body);
  assert.ok(f.split(" ").length >= 20 && !f.includes("##"));
  assert.equal(fillShortDescription("یک دو سه چهار پنج شش هفت هشت نه ده یازده دوازده سیزده چهارده پانزده شانزده هفده هجده نوزده بیست", body).startsWith("یک"), true);
});

test("banned words are whole words: «امپریال» is not «ریال»", async () => {
  const { FORBIDDEN } = await jiti.import("../src/lib/content/products.ts");
  assert.equal(FORBIDDEN.test("تشک زایس امپریال"), false);
  assert.equal(FORBIDDEN.test("قیمت ۲۰۰ هزار ریال"), true);
  assert.equal(FORBIDDEN.test("بهترین انتخاب"), true);
  assert.equal(FORBIDDEN.test("تخفیف‌دار"), true);
});

test("weekly category-impressions sync: Friday 03:xx Tehran only, once a week", async () => {
  const { weeklySyncDue } = await jiti.import("../src/lib/content/gscSync.ts");
  const fri3 = Date.parse("2027-01-01T23:40:00Z"); // Sat 03:10 Tehran → no
  assert.equal(weeklySyncDue(fri3, null), false);
  const ok = Date.parse("2026-12-31T23:40:00Z"); // Fri 1 Jan 03:10 Tehran
  assert.equal(weeklySyncDue(ok, null), true);
  assert.equal(weeklySyncDue(ok, "2026-12-14T00:00:00Z"), true);
  assert.equal(weeklySyncDue(ok, "2026-12-31T23:31:00Z"), false);
  assert.equal(weeklySyncDue(Date.parse("2027-01-01T00:40:00Z"), null), false); // Fri 04:10 Tehran
});

test("crawl sheet → product items: model rows take E as keyword and anchor, others only as a phrase", async () => {
  const { crawlItems, crawlNightDue } = await jiti.import("../src/lib/content/crawl.ts");
  const rows = [
    { row: 2, e: "گوشی پزشکی لیتمن کلاسیک 3", j: "گوشی پزشکی لیتمن (51234)", k: "صفحهٔ کالای مدل", o: "قیمت گوشی پزشکی لیتمن کلاسیک 3 | گوشی پزشکی لیتمن کلاسیک 3 | لیتمن کلاسیک ۳ اصل", p: "901, 902" },
    { row: 3, e: "خرید چای چینی", j: "چای چینی (2464)", k: "زیردستهٔ برند/خودرو", o: "چای چینی | خرید چای چینی ارزان", p: "903 902" },
    { row: 4, e: "x", j: "y (1)", k: "", o: "", p: "" },
  ];
  const items = crawlItems(rows, id => id === 901);
  assert.deepEqual(items.map(i => i.id), [902, 903]);
  assert.equal(items[0].keyword, "گوشی پزشکی لیتمن کلاسیک 3");
  assert.equal(items[0].anchor, "گوشی پزشکی لیتمن کلاسیک 3");
  assert.equal(items[0].categoryId, 51234);
  assert.deepEqual(items[0].phrases, ["لیتمن کلاسیک ۳ اصل"]);
  assert.equal(items[1].keyword, undefined);
  assert.equal(items[1].anchor, undefined);
  assert.deepEqual(items[1].phrases, ["چای چینی"]);
  assert.equal(crawlNightDue(Date.parse("2026-12-27T22:40:00Z"), null), true); // 02:10 Tehran
  assert.equal(crawlNightDue(Date.parse("2026-12-27T22:40:00Z"), "2026-12-28"), false);
  assert.equal(crawlNightDue(Date.parse("2026-12-27T21:40:00Z"), null), false);
});

test("mag: article split into body, FAQ and SEO lines; old-post overlap; pilot pick", async () => {
  const { splitArticle, overlap, pickPilot } = await jiti.import("../src/lib/content/mag.ts");
  const md = "# شیر برقی چیست\n\nمقدمه.\n\n## انواع\n\nمتن.\n\n## سؤالات متداول\n\n### شیر برقی چطور کار می‌کند؟\nبا بوبین.\n\n### کجا استفاده می‌شود؟\nدر لوله‌کشی.\n\nعنوان سئو: شیر برقی چیست و چطور کار می‌کند\nتوضیح متا: راهنمای شیر برقی.";
  const p = splitArticle(md);
  assert.equal(p.title, "شیر برقی چیست");
  assert.ok(!p.body.includes("سؤالات متداول"));
  assert.equal(p.faq.length, 2);
  assert.equal(p.faq[0].a, "با بوبین.");
  assert.equal(p.seoTitle, "شیر برقی چیست و چطور کار می‌کند");
  assert.ok(overlap("شیر برقی چیست؟", "شیر برقی چیست و انواع آن") >= 0.6);
  const rows = [
    { row: 2, site: "۱. سایت الف", title: "شیر برقی چیست", intent: "explain", shop: ["شیر برقی"], q: ["a", "b"] },
    { row: 3, site: "۱. سایت الف", title: "نصب پمپ آب", intent: "how-to", shop: ["پمپ آب"], q: ["a"] },
    { row: 4, site: "۱. سایت الف", title: "انتخاب پمپ", intent: "how-to", shop: ["پمپ"], q: ["a", "b", "c"] },
    { row: 5, site: "۲. سایت ب", title: "کود اوره", intent: "choose", shop: [], q: ["a"] },
  ];
  const pick = pickPilot(rows, ["شیر برقی چیست؟"], 2);
  assert.deepEqual(pick.map(r => r.row), [4]);
});

test("mag: «ارزان‌ترین» softened, «بهترین» kept for people's questions", async () => {
  const { softenBanned } = await jiti.import("../src/lib/content/mag.ts");
  assert.equal(softenBanned("بهترین برند و ارزان ترین مدل"), "بهترین برند و مقرون‌به‌صرفه‌ترین مدل");
  assert.equal(softenBanned("امپریال"), "امپریال");
});

test("mag: main query and self-claims", async () => {
  const { mainQuery, SELF_CLAIM } = await jiti.import("../src/lib/content/mag.ts");
  assert.equal(mainQuery({ title: "عنوان بلند", q: ["صدای منبع اگزوز بلوچی پراید", "x"] }), "صدای منبع اگزوز بلوچی پراید");
  assert.equal(mainQuery({ title: "عنوان", q: ["یک جست و جوی خیلی بلند با بیش از شش کلمه در آن", "کوتاه"] }), "کوتاه");
  assert.equal(SELF_CLAIM.test("## بهترین مارک پمپ آب کدام است؟"), false);
  assert.equal(SELF_CLAIM.test("کاروان صنعت بهترین انتخاب است"), true);
  assert.equal(SELF_CLAIM.test("با بهترین قیمت"), true);
});

test("mag: «مجاز/فوری» free in the technical sense, banned next to selling words", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/lib/content/mag.ts", import.meta.url), "utf8");
  const m = src.match(/const FORBID = (\/.*\/);/);
  const FORBID = eval(m[1]);
  assert.equal(FORBID.test("ولتاژ مجاز موتور"), false);
  assert.equal(FORBID.test("اقدام فوری در صورت نشتی"), false);
  assert.equal(FORBID.test("فروشنده مجاز"), true);
  assert.equal(FORBID.test("ارسال فوری"), true);
  assert.equal(FORBID.test("تخفیف ویژه"), true);
});

test("mag: navigational and file/video searches are dropped", async () => {
  const { usableSearches } = await jiti.import("../src/lib/content/mag.ts");
  assert.deepEqual(usableSearches(["مراقبت از موی فر", "مراقبت از موی فر نی نی سایت", "فیلم آموزش نصب آیفون", "دانلود فاکتور فروش", "reset dvr dahua 16 canales", "ریست dvr داهوا"]), ["مراقبت از موی فر", "ریست dvr داهوا"]);
});

test("mag: lifestyle and health topics out of scope", async () => {
  const { inScope } = await jiti.import("../src/lib/content/mag.ts");
  assert.equal(inScope({ site: "۷. سایت خانه، خوراک و سبک زندگی", area: "مواد غذایی و نوشیدنی" }), false);
  assert.equal(inScope({ site: "۹. سایت سلامت، آزمایشگاه و ایمنی", area: "پزشکی و سلامت" }), false);
  assert.equal(inScope({ site: "۹. سایت سلامت، آزمایشگاه و ایمنی", area: "اطفا و اعلام حریق" }), true);
  assert.equal(inScope({ site: "۴. سایت تاسیسات و ساختمان", area: "شیرآلات" }), true);
});

test("mag: clean short slug", async () => {
  const { magSlug } = await jiti.import("../src/lib/content/mag.ts");
  assert.equal(magSlug("چسب قطره‌ای چطوری پاک میشه؟"), "چسب-قطره-ای-چطوری-پاک-میشه");
  assert.equal(magSlug("بهترین باتری موبایل: ساختار، ظرفیت و راهنمای انتخاب"), "بهترین-باتری-موبایل-ساختار-ظرفیت-و");
});

test("mag daily publishing window: 05:xx Tehran once a day", async () => {
  const { magDailyDue } = await jiti.import("../src/lib/content/mag.ts");
  assert.equal(magDailyDue(Date.parse("2026-12-29T01:40:00Z"), null), true); // 05:10 Tehran
  assert.equal(magDailyDue(Date.parse("2026-12-29T01:40:00Z"), "2026-12-29"), false);
  assert.equal(magDailyDue(Date.parse("2026-12-29T00:40:00Z"), null), false);
});

test("services batch: main keyword, same topic, searches, order, kind", async () => {
  const m = await jiti.import("../src/lib/content/servicesBatch.ts");
  assert.equal(m.srvService({ title: "تعمیر آبگرمکن (ترموکوپل، بوبین و رگلاتور)" }), "تعمیر آبگرمکن");
  assert.ok(m.sameTopic("تعمیر پمپ آب", "تعمیر پمپ آب") >= 0.75);
  assert.ok(m.sameTopic("تعمیر پکیج بوتان", "تعمیر پکیج") < 0.8);
  assert.ok(m.sameTopic("تعمیر موتور برق خودرو", "تعمیر موتور برق") < 0.8);
  assert.deepEqual(m.srvSearches(["آموزش تعمیر فرز", "تعمیر فرز"]), ["تعمیر فرز"]);
  const o = m.srvOrder([{ area: "a", n: 1 }, { area: "a", n: 9 }, { area: "b", n: 5 }]);
  assert.deepEqual(o.map(r => r.n), [9, 5, 1]);
  const fab = m.srvInput({ row: 2, area: "a", topic: "t", title: "خدمات CNC سنگ", type: "ساخت و تولید سفارشی", item: "", brand: "", n: 8, q: ["سی ان سی سنگ"] });
  assert.equal(fab.kind, "fabrication");
  const ins = m.srvInput({ row: 3, area: "a", topic: "t", title: "نصب دوش اضطراری", type: "نصب", item: "", brand: "", n: 1, q: ["نصب دوش اضطراری"] });
  assert.equal(ins.kind, "repair");
  assert.equal(ins.onsite, true);
  assert.equal(ins.slug, "نصب-دوش-اضطراری");
  const { srvSlug } = m;
  assert.equal(srvSlug("تعمیر فلاش تانک و فلوتر توالت فرنگی"), "تعمیر-فلاش-تانک-فلوتر-توالت-فرنگی");
});

test("services daily window: 03:30–03:59 Tehran once a day", async () => {
  const { srvDailyDue } = await jiti.import("../src/lib/content/servicesBatch.ts");
  assert.equal(srvDailyDue(Date.parse("2026-12-29T00:05:00Z"), null), true); // 03:35 Tehran
  assert.equal(srvDailyDue(Date.parse("2026-12-29T00:05:00Z"), "2026-12-29"), false);
  assert.equal(srvDailyDue(Date.parse("2026-12-28T23:50:00Z"), null), false); // 03:20
});

test("services batch: a page covers a slightly longer title", async () => {
  const { covered } = await jiti.import("../src/lib/content/servicesBatch.ts");
  assert.equal(covered("تعمیر چرخ خیاطی صنعتی و راسته‌دوز", "تعمیر چرخ خیاطی صنعتی"), true);
  assert.equal(covered("تعمیر دوچرخه", "تعمیر لیفتراک"), false);
  assert.equal(covered("تعمیر قفل و زبانه قفل درب", "تعمیر پمپ آب"), false);
});

test("services batch: promise-shaped searches are left out", async () => {
  const { srvSearches } = await jiti.import("../src/lib/content/servicesBatch.ts");
  assert.deepEqual(srvSearches(["تعمیر قفل درب در محل", "تعمیر قفل درب", "تعمیر قفل با ضمانت"]), ["تعمیر قفل درب"]);
});

test("service drafts: promise sentences are cut, not rewritten", async () => {
  const { stripPromises, checkServiceDraft } = await jiti.import("../src/lib/content/services.ts");
  const d = {
    h1: "تعمیر لباسشویی", seoTitle: "تعمیر لباسشویی: عیب‌یابی و هزینهٔ تقریبی", metaDescription: "عیب‌یابی لباسشویی و هزینهٔ تقریبی هر کار؛ درخواست تعمیر را ثبت کنید و تعمیرکار همکار بررسی می‌کند.",
    excerpt: "لباسشویی‌تان آب را تخلیه نمی‌کند؟ علت‌ها را ببینید.",
    bodyMd: "## علامت: تخلیه نمی‌کند | لباسشویی تخلیه نمی‌کند\nپمپ تخلیه گرفته است. تعمیرکار همکار تعمیر در محل انجام می‌دهد. فیلتر را تمیز کنید.\n| علت | نشانه | چه کسی |\n|---|---|---|\n| پمپ | صدا | کار تعمیرکار در محل |\n- اعزام تعمیرکار به منزل\n## نگهداری\nفیلتر را هر ماه تمیز کنید.",
    faq: [{ q: "تعمیر در محل انجام می‌شود؟", a: "بله." }, { q: "چرا آب نمی‌رود؟", a: "پمپ یا فیلتر." }, { q: "ضمانت دارد؟", a: "بله." }, { q: "هزینه به چه بستگی دارد؟", a: "به قطعه." }],
    symptoms: [{ id: "a", label: "تخلیه نمی‌کند", title: "لباسشویی تخلیه نمی‌کند" }],
  };
  const s = stripPromises(d);
  assert.ok(!/در محل|اعزام|ضمانت/.test(s.bodyMd + s.faq.map(f => f.q + f.a).join(" ")));
  assert.ok(s.bodyMd.includes("پمپ تخلیه گرفته است."));
  assert.ok(s.bodyMd.includes("فیلتر را تمیز کنید."));
  assert.equal(s.faq.length, 2);
  const qa = checkServiceDraft(s, { service: "تعمیر لباسشویی" });
  assert.ok(!qa.checks.some(c => c.level === "fail" && /محل|ضمانت/.test(c.name)));
});

test("mag: banned sentences are cut, not rewritten", async () => {
  const { stripBanned } = await jiti.import("../src/lib/content/mag.ts");
  const p = stripBanned({ title: "راهنمای پمپ آب", seoTitle: "پمپ آب", seoDesc: "راهنمای انتخاب پمپ آب.", body: "## انتخاب\nپمپ را با فشار انتخاب کنید. این مدل گارانتی دارد. دبی هم مهم است.\n- خرید با تخفیف\n- دبی", faq: [{ q: "گارانتی دارد؟", a: "بله" }, { q: "دبی چیست؟", a: "حجم آب." }] });
  assert.ok(!/گارانتی|تخفیف/.test(p.body + p.faq.map(f => f.q + f.a).join(" ")));
  assert.ok(p.body.includes("دبی هم مهم است."));
  assert.equal(p.faq.length, 1);
});

test("mag: bulk pick skips written, unscreened and near-duplicate rows", async () => {
  const { pickBulk } = await jiti.import("../src/lib/content/mag.ts");
  const r = (row, site, title, n) => ({ row, site, area: "شیرآلات", title, intent: "how", shop: ["x"], q: Array(n).fill("q") });
  const rows = [r(2, "الف", "تعمیر شیر آب", 9), r(3, "الف", "تعمیر شیر آب ساده", 5), r(4, "ب", "انتخاب پمپ", 7), r(5, "ب", "کابل برق", 3), r(6, "ب", "لوله", 2)];
  const out = pickBulk(rows, [], new Set([6]), new Set([2, 3, 4, 5, 6]), 10);
  assert.deepEqual(out.map(x => x.row), [2, 4, 5]);
});

test("mag: bulk pick does not repeat a topic already written", async () => {
  const { pickBulk } = await jiti.import("../src/lib/content/mag.ts");
  const r = (row, site, title, n) => ({ row, site, area: "شیرآلات", title, intent: "how", shop: ["x"], q: Array(n).fill("q") });
  const rows = [r(2, "الف", "تعمیر شیر آب", 9), r(3, "الف", "تعمیر شیر آب ساده", 5), r(4, "الف", "انتخاب پمپ", 7)];
  assert.deepEqual(pickBulk(rows, [], new Set([2]), new Set([2, 3, 4]), 10).map(x => x.row), [4]);
});

test("services: city pages only with two or more searches naming the city; rentals as their own pages", async () => {
  const m = await jiti.import("../src/lib/content/servicesBatch.ts");
  const base = { area: "a", topic: "t", type: "تعمیر", item: "", brand: "", n: 4 };
  const rows = [
    { ...base, row: 2, title: "تعمیر کولر گازی", q: ["تعمیر کولر گازی تهران", "تعمیر کولر گازی در تهران", "تعمیر کولر گازی کرج", "تعمیر کولر گازی"] },
    { ...base, row: 3, title: "تعمیر یخچال", q: ["تعمیر یخچال تهران", "تعمیر یخچال"] },
  ];
  const c = m.cityRows(rows);
  assert.equal(c.length, 1);
  assert.equal(c[0].city, "تهران");
  assert.equal(c[0].parentSlug, "تعمیر-کولر-گازی");
  assert.deepEqual(c[0].q, ["تعمیر کولر گازی تهران", "تعمیر کولر گازی در تهران", "تعمیر کولر گازی"]);
  const ci = m.srvInput(c[0]);
  assert.equal(ci.city, "تهران");
  assert.equal(ci.slug, "تهران");
  const rent = m.srvInput({ ...base, row: 200001, title: "اجاره حدیده برقی", type: "اجاره", kind: "rental", parent: 743746, q: ["اجاره حدیده برقی ۳ اینچ"] });
  assert.equal(rent.kind, "rental");
  assert.equal(rent.slug, "حدیده-برقی");
  assert.equal(rent.parent, 743746);
  const all = m.srvRows();
  assert.ok(all.some(r => r.kind === "rental") && all.some(r => r.city));
});

test("services batch: a 3-word page does not cover a different 5-word topic", async () => {
  const { covered } = await jiti.import("../src/lib/content/servicesBatch.ts");
  assert.equal(covered("پرس شیلنگ هیدرولیک و تعمیر دستگاه پرس شیلنگ", "تعمیر پرس هیدرولیک"), false);
});

test("crawl: category ids from column J of rows with products", async () => {
  const { crawlCategoryIds } = await jiti.import("../src/lib/content/crawl.ts");
  const rows = [
    { row: 2, e: "", j: "دریل (1679)", k: "", o: "", p: "12" },
    { row: 3, e: "", j: "دریل (1679)", k: "", o: "", p: "13" },
    { row: 4, e: "", j: "فرز (2001)", k: "", o: "", p: "" },
    { row: 5, e: "", j: "پمپ", k: "", o: "", p: "14" },
  ];
  assert.deepEqual(crawlCategoryIds(rows), ["1679"]);
});

test("llm routing: providers ranked by the cost of one of our calls, not by input price", async () => {
  const { rankByCost } = await jiti.import("../src/lib/openrouter.ts");
  const M = 1e-6;
  const eps = [
    { tag: "morph", name: "Morph", prompt: 0.16 * M, completion: 0.08 * M, cacheRead: 0, uptime: 99 },
    { tag: "doubleword", name: "Doubleword", prompt: 0.05 * M, completion: 0.10 * M, cacheRead: 0, uptime: 99 },
    { tag: "hyperbolic", name: "Hyperbolic", prompt: 0.01 * M, completion: 0.40 * M, cacheRead: 0, uptime: 99 },
    { tag: "down", name: "Down", prompt: 0.01 * M, completion: 0.01 * M, cacheRead: 0, uptime: 40 },
  ];
  const r = rankByCost(eps, { prompt: 850, completion: 1000 });
  assert.deepEqual(r.map(x => x.tag), ["doubleword", "morph", "hyperbolic", "down"]);
  // output-heavy mix: input price matters less
  assert.equal(rankByCost(eps, { prompt: 100, completion: 3000 })[0].tag, "morph");
});

test("llm routing: what a provider really charged us beats its price list (50+ calls)", async () => {
  const { rankByCost } = await jiti.import("../src/lib/openrouter.ts");
  const M = 1e-6;
  const eps = [
    { tag: "doubleword/fp8", name: "Doubleword", prompt: 0.05 * M, completion: 0.10 * M, cacheRead: 0 },
    { tag: "ionstream", name: "Ionstream", prompt: 0.11 * M, completion: 0.10 * M, cacheRead: 0 },
  ];
  const seen = new Map([["Doubleword", { calls: 597, usdPerCall: 0.0005 }], ["Ionstream", { calls: 774, usdPerCall: 0.000266 }]]);
  assert.equal(rankByCost(eps, { prompt: 1420, completion: 1989 }, seen)[0].tag, "ionstream");
  assert.equal(rankByCost(eps, { prompt: 1420, completion: 1989 }, new Map([["Doubleword", { calls: 10, usdPerCall: 0.0005 }]]))[0].tag, "doubleword/fp8");
});

test("product campaign: the store gauge drops to one lane when saves get 2x slower", async () => {
  const { nextGauge } = await jiti.import("../src/lib/content/productCampaign.ts");
  let g = { slowUntil: 0, samples: 0 };
  for (const s of [1.8, 1.9, 1.8]) g = nextGauge(g, s, 1000);
  assert.equal(g.slowUntil, 0);
  for (const s of [5, 5, 5]) g = nextGauge(g, s, 1000);
  assert.ok(g.slowUntil > 1000);
});

test("content store: results are stored compressed and old plain JSON still reads", async () => {
  const { packResult, unpackResult } = await jiti.import("../src/lib/content/store.ts");
  const r = { resultId: "x", category: { id: "w1" }, html: "<p>متن دسته</p>".repeat(500) };
  const z = packResult(r);
  assert.ok(z.startsWith("b1:") && z.length < JSON.stringify(r).length / 4);
  assert.deepEqual(unpackResult(z), r);
  assert.deepEqual(unpackResult(JSON.stringify(r)), r);
});
