/**
 * Product campaign: product descriptions for a list of products (each with the phrase people search for it),
 * in the background, several at a time, saved to the store with the product-content API (SEO title and
 * description, short and full description, image alt — the product's own name is never changed). One campaign at
 * a time; state, queue and log in Redis, so a restart picks it up again on the next status read.
 */
import { createExecutionContext } from '@/lib/humanizer';
import { usageSummary } from '@/lib/usage-ledger';
import { categoryUrl } from './links';
import { checkProductDraft, draftProduct, FORBIDDEN, getProductBatched, productItem, type LinkTarget, type ProductDraft } from './products';
import { categoryByWpId } from './taxonomy';
import { kv } from './store';
import { storeApiPost } from './storeApi';

const K = { state: 'pcamp:state', stats: 'pcamp:stats', queue: 'pcamp:queue', log: 'pcamp:log', lock: 'pcamp:lock', outcome: 'pcamp:outcome' };

/** anchor + categoryId: the link to that category is named `anchor` and put first (crawled colour variants → the model's category, model name as anchor) */
export interface ProductCampaignItem { id: number; keyword?: string; phrases?: string[]; anchor?: string; categoryId?: number }
export interface ProductCampaignState {
  id: string;
  label: string;
  status: 'running' | 'paused' | 'done' | 'cancelled';
  save: boolean;
  concurrency: number;
  maxUsd: number;
  total: number;
  done: number;
  saved: number;
  held: number;
  failed: number;
  spentUsd: number;
  /** products already saved by Negaresh since this time (the store's history) are skipped without a draft */
  skipSavedSince?: string;
  /** do not start before this time (a night run started by day) */
  notBefore?: string;
  skipped?: number;
  createdAt: string;
  updatedAt: string;
}

const g = globalThis as { __negareshPcamp?: { running: boolean } };
const flag = (g.__negareshPcamp ??= { running: false });

/** Items from a request body: product ids (positive integers), each once, with an optional search phrase. Pure. */
export function cleanItems(input: unknown): ProductCampaignItem[] {
  const seen = new Set<number>();
  const out: ProductCampaignItem[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const x = typeof raw === 'number' ? { id: raw } : (raw as { id?: unknown; keyword?: unknown; phrases?: unknown; anchor?: unknown; categoryId?: unknown }) ?? {};
    const id = Number(x.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const keyword = typeof x.keyword === 'string' ? x.keyword.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    // other searches for the same product (the sheets' buy phrases): up to 8, each short
    const phrases = (Array.isArray(x.phrases) ? x.phrases : [])
      .filter((v): v is string => typeof v === 'string')
      .map(v => v.replace(/\s+/g, ' ').trim().slice(0, 120))
      .filter((v, i, a) => v && v !== keyword && a.indexOf(v) === i)
      .slice(0, 8);
    const anchor = typeof x.anchor === 'string' ? x.anchor.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const categoryId = Number(x.categoryId);
    out.push({ id, ...(keyword ? { keyword } : {}), ...(phrases.length ? { phrases } : {}), ...(anchor && Number.isInteger(categoryId) && categoryId > 0 ? { anchor, categoryId } : {}) });
  }
  return out;
}

/** The product's own categories as the links its text may use (store addresses; by term id when the API gives no address). */
export function categoryLinks(categories: Array<{ id?: number; name: string; url?: string }> | undefined): LinkTarget[] {
  const out: LinkTarget[] = [];
  for (const c of categories ?? []) {
    let url = typeof c.url === 'string' && /^https:\/\/caravansanat\.com\//.test(c.url) ? c.url : '';
    if (!url && c.id) {
      const cat = categoryByWpId(Number(c.id));
      if (cat) url = categoryUrl(cat);
    }
    if (c.name && url && !out.some(l => l.url === url)) out.push({ name: c.name, url });
    if (out.length >= 4) break;
  }
  return out;
}

/** The item's category link named by its anchor and put first (added when the product's own categories lack it). */
export function anchoredLinks(links: LinkTarget[], item: Pick<ProductCampaignItem, 'anchor' | 'categoryId'>): LinkTarget[] {
  if (!item.anchor || !item.categoryId) return links;
  const cat = categoryByWpId(item.categoryId);
  if (!cat) return links;
  const url = categoryUrl(cat);
  return [{ name: item.anchor, url }, ...links.filter(l => l.url !== url)].slice(0, 4);
}

/** Links to addresses the text was not given become plain text (the model sometimes invents category addresses). Pure. */
export function stripUnknownLinks(md: string, links: LinkTarget[]): string {
  const canon = (u: string) => { try { return decodeURI(u).replace(/\/?$/, '/'); } catch { return u; } };
  const allowed = new Set(links.map(l => canon(l.url)));
  return md.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, text: string, url: string) => (allowed.has(canon(url)) ? m : text));
}

/** Words that can simply be swapped; any other banned word takes its sentence with it. */
const SWAP: Array<[RegExp, string]> = [[/اورجینال/g, 'اصلی']];
/** Superlatives dropped from a title or meta line (the line still reads without them). */
const DROP_WORD = /\s*(بهترین|ارزان[‌\s]?ترین)\s*/g;

/**
 * A banned word fixed where it stands instead of writing the text again: «اورجینال» becomes «اصلی», «بهترین» is
 * dropped from a title or meta line, and in the texts the sentence with the banned word is removed. Pure.
 */
/** A title over 65 characters cut at its last « | », «،» or word break within 60 (never empty). Pure. */
export function shortenTitle(t: string, max = 60): string {
  const s = (t ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= 65) return s;
  const head = s.slice(0, max + 1);
  for (const sep of [' | ', ' – ', ' - ', '،']) {
    const i = head.lastIndexOf(sep);
    if (i >= 20) return head.slice(0, i).trim();
  }
  const sp = head.lastIndexOf(' ');
  return (sp >= 20 ? head.slice(0, sp) : head.slice(0, max)).trim();
}

/** A short description under 20 words filled from the body's first plain sentences (40–60 words). Pure. */
export function fillShortDescription(short: string, bodyMd: string): string {
  if ((short ?? '').split(/\s+/).filter(Boolean).length >= 20) return short;
  const plain = (bodyMd ?? '').split('\n').filter(l => l.trim() && !/^\s*(#|[-*|]|\d+\.)/.test(l)).join(' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  const words = plain.split(' ');
  if (words.length < 20) return short;
  let out = words.slice(0, 55).join(' ');
  const end = Math.max(out.lastIndexOf('.'), out.lastIndexOf('؛'));
  if (end > 0 && out.slice(0, end).split(' ').length >= 25) out = out.slice(0, end + 1);
  return out;
}

export function fixBannedWords(d: ProductDraft): ProductDraft {
  const swap = (t: string) => SWAP.reduce((acc, [re, to]) => acc.replace(re, to), t);
  const dropSentences = (t: string) =>
    t
      .split('\n')
      .map(line => {
        const fixed = swap(line);
        if (!FORBIDDEN.test(fixed)) return fixed;
        if (/^\s*#/.test(fixed)) return fixed.replace(new RegExp(FORBIDDEN.source, 'g'), '').replace(/\s{2,}/g, ' ');
        return fixed.split(/(?<=[.!؟?])\s+/).filter(x => !FORBIDDEN.test(x)).join(' ');
      })
      .filter((line, i, all) => line.trim() || (all[i - 1] ?? '').trim())
      .join('\n');
  const short = (t: string) => {
    const fixed = swap(t).replace(DROP_WORD, ' ').trim();
    return FORBIDDEN.test(fixed) ? fixed.replace(new RegExp(`[^،.؛]*(${FORBIDDEN.source})[^،.؛]*[،.؛]?`, 'g'), '').replace(/\s{2,}/g, ' ').trim() : fixed;
  };
  return { ...d, seoTitle: short(d.seoTitle), seoDescription: short(d.seoDescription), shortDescription: dropSentences(d.shortDescription), bodyMd: dropSentences(d.bodyMd), imageAlt: short(d.imageAlt) };
}

async function readState(): Promise<ProductCampaignState | null> {
  const client = await kv();
  const raw = client ? await client.get(K.state) : null;
  if (!raw || !client) return null;
  const s = JSON.parse(raw) as ProductCampaignState;
  const c = await client.hGetAll(K.stats);
  for (const k of ['done', 'saved', 'held', 'failed'] as const) s[k] = Number(c[k] ?? 0);
  s.skipped = Number(c.skipped ?? 0);
  s.spentUsd = Number(c.microUsd ?? 0) / 1e6;
  return s;
}

/** Saves status and settings (the counters are not part of it). */
async function writeState(s: ProductCampaignState) {
  const client = await kv();
  s.updatedAt = new Date().toISOString();
  const { done: _d, saved: _s, held: _h, failed: _f, spentUsd: _u, ...rest } = s;
  await client?.set(K.state, JSON.stringify(rest));
}

export async function productCampaignStatus() {
  const client = await kv();
  const state = await readState();
  // a run lost to a restart: carry on
  if (state?.status === 'running' && !flag.running && client && !(await client.get(K.lock))) void run();
  const log = client ? (await client.lRange(K.log, 0, 49)).map(l => JSON.parse(l)) : [];
  const queued = client ? await client.lLen(K.queue) : 0;
  const lastBatch = client ? await client.get('pcamp:lastBatch') : null;
  // ids per outcome (held / failed), so a rerun can take exactly those
  const outcomes = client ? await client.hGetAll(K.outcome) : {};
  const byOutcome: Record<string, number[]> = {};
  for (const [id, o] of Object.entries(outcomes)) if (o === 'held' || o === 'failed') (byOutcome[o] ??= []).push(Number(id));
  return { running: flag.running, queued, state, log, lastBatch, store: storeGauge(), heldIds: byOutcome.held ?? [], failedIds: byOutcome.failed ?? [] };
}

export async function startProductCampaign(opts: { items: ProductCampaignItem[]; label?: string; save?: boolean; concurrency?: number; maxUsd?: number; skipSavedSince?: string; notBefore?: string }) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const current = await readState();
  if (current && (current.status === 'running' || current.status === 'paused')) throw new Error('یک کمپین محصول هنوز باز است؛ اول آن را تمام یا لغو کنید.');
  await client.del([K.queue, K.log, K.stats, K.outcome]);
  for (let i = 0; i < opts.items.length; i += 500) await client.rPush(K.queue, opts.items.slice(i, i + 500).map(x => JSON.stringify(x)));
  const now = new Date().toISOString();
  const state: ProductCampaignState = {
    id: now,
    label: (opts.label ?? 'کمپین محصول').slice(0, 120),
    status: 'running',
    save: opts.save !== false,
    concurrency: Math.max(1, Math.min(256, Math.floor(opts.concurrency ?? 4))),
    maxUsd: Math.max(0.01, Math.min(50, opts.maxUsd ?? 5)),
    total: opts.items.length,
    done: 0,
    saved: 0,
    held: 0,
    failed: 0,
    spentUsd: 0,
    ...(opts.skipSavedSince && !Number.isNaN(Date.parse(opts.skipSavedSince)) ? { skipSavedSince: new Date(opts.skipSavedSince).toISOString() } : {}),
    ...(opts.notBefore && !Number.isNaN(Date.parse(opts.notBefore)) ? { notBefore: new Date(opts.notBefore).toISOString() } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await writeState(state);
  void run();
  return state;
}

export async function controlProductCampaign(action: 'pause' | 'resume' | 'cancel', patch: { maxUsd?: number; concurrency?: number } = {}) {
  const s = await readState();
  if (!s) throw new Error('کمپین محصولی وجود ندارد.');
  if (typeof patch.maxUsd === 'number') s.maxUsd = Math.max(0.01, Math.min(50, patch.maxUsd));
  if (typeof patch.concurrency === 'number') s.concurrency = Math.max(1, Math.min(256, Math.floor(patch.concurrency)));
  if (action === 'pause' && s.status === 'running') s.status = 'paused';
  if (action === 'resume' && s.status === 'paused') s.status = 'running';
  if (action === 'cancel' && (s.status === 'running' || s.status === 'paused')) s.status = 'cancelled';
  await writeState(s);
  if (s.status === 'running') void run();
  return s;
}

async function run() {
  if (flag.running) return;
  const client = await kv();
  if (!client) return;
  if (!(await client.set(K.lock, '1', { NX: true, EX: 90 }))) return;
  flag.running = true;
  const renew = setInterval(() => void client.expire(K.lock, 90).catch(() => undefined), 30_000);
  let state = await readState();
  try {
    const worker = async (slot: number) => {
      for (;;) {
        state = (await readState()) ?? state;
        if (!state || state.status !== 'running') return;
        if (state.notBefore && Date.now() < Date.parse(state.notBefore)) {
          await new Promise(r => setTimeout(r, Math.min(60_000, Date.parse(state!.notBefore!) - Date.now() + 100)));
          continue;
        }
        if (slot >= state.concurrency) {
          // a spare worker: wait while there is work for the others, stop when the queue is empty
          if ((await client.lLen(K.queue)) === 0) return;
          await new Promise(r => setTimeout(r, 5000));
          continue;
        }
        if (state.spentUsd >= state.maxUsd) {
          state.status = 'paused';
          await writeState(state);
          return;
        }
        const raw = await client.lPop(K.queue);
        if (!raw) return;
        const item = JSON.parse(raw) as ProductCampaignItem;
        const ctx = createExecutionContext();
        const entry: Record<string, unknown> = { at: new Date().toISOString(), id: item.id, keyword: item.keyword };
        let outcome: 'saved' | 'held' | 'failed' = 'failed';
        try {
          const p = await getProductBatched(item.id);
          entry.name = p.name;
          if (state.skipSavedSince && savedSince(p, state.skipSavedSince)) {
            entry.outcome = 'skipped';
            await client.hIncrBy(K.stats, 'skipped', 1);
            await client.hSet(K.outcome, String(item.id), 'skipped');
            continue;
          }
          const links = anchoredLinks(categoryLinks(p.categories), item);
          let { draft, issues } = await draftProduct(p, links, { keyword: item.keyword, phrases: item.phrases, ctx });
          // invented addresses: keep the text, drop the links
          if (issues.some(i => i.startsWith('لینک ناشناخته'))) {
            draft = { ...draft, bodyMd: stripUnknownLinks(draft.bodyMd, links) } as ProductDraft;
            issues = checkProductDraft(draft, links);
          }
          // a banned word («بهترین»، «گارانتی»…): fixed where it stands, no new draft
          if (issues.some(i => i.startsWith('کلمهٔ ممنوع'))) {
            draft = fixBannedWords(draft);
            issues = checkProductDraft(draft, links);
          }
          // a long title or a thin short description: shortened / filled from the draft itself, no new draft
          if (issues.some(i => i.startsWith('عنوان سئو') || i.startsWith('توضیح کوتاه'))) {
            draft = { ...draft, seoTitle: shortenTitle(draft.seoTitle || item.keyword || p.name), shortDescription: fillShortDescription(draft.shortDescription, draft.bodyMd) } as ProductDraft;
            issues = checkProductDraft(draft, links);
          }
          if (issues.length) {
            outcome = 'held';
            entry.seoTitle = draft.seoTitle;
            entry.issues = issues.slice(0, 4);
          } else {
            await saveBatched(!state.save, productItem(item.id, draft));
            outcome = 'saved';
            entry.seoTitle = draft.seoTitle;
          }
        } catch (error) {
          entry.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        }
        const usd = Number((usageSummary(ctx.runId) as { knownCostUsd?: number }).knownCostUsd ?? 0);
        entry.outcome = outcome;
        entry.usd = Number(usd.toFixed(5));
        await client.hIncrBy(K.stats, 'done', 1);
        await client.hIncrBy(K.stats, outcome, 1);
        await client.hSet(K.outcome, String(item.id), outcome);
        if (usd > 0) await client.hIncrBy(K.stats, 'microUsd', Math.round(usd * 1e6));
        await client.lPush(K.log, JSON.stringify(entry));
        await client.lTrim(K.log, 0, 499);
      }
    };
    await Promise.all(Array.from({ length: Math.max(64, Math.min(256, state?.concurrency ?? 64)) }, (_, i) => worker(i)));
    const s = await readState();
    if (s && s.status === 'running' && (await client.lLen(K.queue)) === 0) {
      s.status = 'done';
      await writeState(s);
    }
  } finally {
    clearInterval(renew);
    flag.running = false;
    await client.del(K.lock).catch(() => undefined);
  }
}

/** Wait the store asks for in a 429 answer (retry_after seconds; 25 if it gives none), capped at 90. Pure. */
export function retryAfterMs(message: string): number {
  const m = /"retry_after"\s*:\s*(\d+)/.exec(message);
  const sec = m ? Number(m[1]) : 25;
  return Math.min(90, Math.max(1, sec)) * 1000 + 500;
}

/** A 429 means the store refused the request without writing, so it is safe to send again (up to 4 tries). */
async function postWithRetry(body: unknown): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await storeApiPost('/product-content', body);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 429 || attempt >= 4) throw error;
      await new Promise(resolve => setTimeout(resolve, retryAfterMs(error instanceof Error ? error.message : '')));
    }
  }
}

/**
 * The store limits requests, not products: saves are gathered and sent up to 20 per request, one request at a time
 * (a batch goes when 20 are waiting or 3 seconds after the last arrival). Each caller learns its own product's result.
 */
type Pending = { preview: boolean; item: { id: number }; resolve: () => void; reject: (e: unknown) => void };
const batcher = (globalThis as { __pcampBatch?: { queue: Pending[]; timer?: ReturnType<typeof setTimeout> } }).__pcampBatch ??= { queue: [] };

function saveBatched(preview: boolean, item: { id: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    batcher.queue.push({ preview, item, resolve, reject });
    if (batcher.timer) clearTimeout(batcher.timer);
    if (batcher.queue.length >= 20) void flushBatch();
    else batcher.timer = setTimeout(() => void flushBatch(), 3000);
  });
}

/** Ids the store did not save in a batch answer: items with ok/saved false ({ items: [{ id, ok, saved }] }) or listed in errors. Pure. */
export function refusedIds(answer: unknown, preview = false): Set<number> {
  const a = answer as { items?: unknown; errors?: unknown } | null;
  const out = new Set<number>();
  for (const it of Array.isArray(a?.items) ? a.items : []) {
    const x = it as { id?: unknown; ok?: unknown; saved?: unknown };
    if (x?.ok === false || (!preview && x?.saved === false)) out.add(Number(x.id));
  }
  for (const e of Array.isArray(a?.errors) ? a.errors : []) out.add(Number((e as { id?: unknown })?.id));
  return new Set([...out].filter(n => Number.isInteger(n) && n > 0));
}

/** The store's own words about one product of a batch answer (for the log). Pure. */
function storeNote(answer: unknown, id: number): string {
  const a = answer as { items?: unknown[]; errors?: unknown[] } | null;
  const hit = [...(a?.items ?? []), ...(a?.errors ?? [])].find(x => Number((x as { id?: unknown })?.id) === id);
  return JSON.stringify(hit ?? {}).slice(0, 150);
}

/**
 * Up to STORE_LANES batches go to the store at once (owner, 31 Dec 2026: two lanes, watched). The store's own speed
 * is the gauge: the fastest seconds-per-product seen is the baseline; when the recent average is 2× slower than
 * that (the site is under load; 2× since 31 Dec 2026, owner: «هر چی سریع‌تر بهتر»), it drops to one lane for 10 minutes, then tries two again.
 */
const STORE_LANES = Math.max(1, Math.min(4, Number(process.env.PCAMP_STORE_LANES) || 2));
const gauge = (globalThis as { __pcampGauge?: { lanes: number; base?: number; avg?: number; slowUntil: number; samples: number } }).__pcampGauge ??= { lanes: 0, slowUntil: 0, samples: 0 };

/** New gauge after one batch: seconds per product, the best seen, a moving average, and when to slow down. Pure. */
export function nextGauge(g: { base?: number; avg?: number; slowUntil: number; samples: number }, secPerItem: number, now: number) {
  const base = g.base === undefined ? secPerItem : Math.min(g.base, secPerItem);
  const avg = g.avg === undefined ? secPerItem : g.avg * 0.7 + secPerItem * 0.3;
  const samples = g.samples + 1;
  const slow = samples >= 3 && avg > base * 2;
  return { base, avg, samples, slowUntil: slow ? now + 10 * 60_000 : g.slowUntil };
}

export function storeLanes(now = Date.now()) {
  return now < gauge.slowUntil ? 1 : STORE_LANES;
}

export function storeGauge() {
  return { lanes: storeLanes(), active: gauge.lanes, basePerItemSec: gauge.base, avgPerItemSec: gauge.avg, slowUntil: gauge.slowUntil ? new Date(gauge.slowUntil).toISOString() : null };
}

async function flushBatch(): Promise<void> {
  if (gauge.lanes >= storeLanes()) return;
  gauge.lanes += 1;
  try {
    while (batcher.queue.length) {
      const preview = batcher.queue[0].preview;
      const take: Pending[] = [];
      for (let i = 0; i < batcher.queue.length && take.length < 20; ) {
        if (batcher.queue[i].preview === preview) take.push(...batcher.queue.splice(i, 1));
        else i++;
      }
      // another lane may open for what is left
      if (batcher.queue.length >= 20 && gauge.lanes < storeLanes()) void flushBatch();
      const started = Date.now();
      try {
        const answer = await postWithRetry({ preview, items: take.map(t => t.item) });
        Object.assign(gauge, nextGauge(gauge, (Date.now() - started) / 1000 / Math.max(1, take.length), Date.now()));
        // the store's last batch answer, for the status (how it reports saved and refused products)
        void kv().then(c => c?.set('pcamp:lastBatch', JSON.stringify({ at: new Date().toISOString(), sent: take.length, sec: Math.round((Date.now() - started) / 100) / 10, lanes: gauge.lanes, answer }).slice(0, 1500))).catch(() => undefined);
        const refused = refusedIds(answer, preview);
        for (const t of take) {
          if (refused.has(t.item.id)) t.reject(new Error(`فروشگاه این کالا را ذخیره نکرد: ${storeNote(answer, t.item.id)}`));
          else t.resolve();
        }
      } catch (error) {
        for (const t of take) t.reject(error);
      }
      if (gauge.lanes > storeLanes()) break;
    }
  } finally {
    gauge.lanes -= 1;
  }
}

/** Did Negaresh already save this product's description since a time? (the store's history: [{ time, fields }]) Pure. */
export function savedSince(p: { history?: unknown; [k: string]: unknown }, since: string): boolean {
  const t0 = Date.parse(since);
  return (Array.isArray(p.history) ? p.history : []).some(h => {
    const x = h as { time?: string; fields?: unknown };
    return Date.parse(x?.time ?? '') >= t0 && Array.isArray(x.fields) && x.fields.includes('description');
  });
}
