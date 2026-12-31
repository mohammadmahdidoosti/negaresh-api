/**
 * Crawled products (2026-12): the crawler uploads products to the store and writes their ids into column P of the
 * crawl sheet («کراول»). Every night at 02:00 Tehran Negaresh reads the sheet and writes the text of the products it
 * has not written yet, through the product campaign: E is the row's search phrase, O its other searches (« | »).
 * On model rows (K = «صفحهٔ کالای مدل») E is the product's keyword and the row's category J (the model's category)
 * is linked with E as its anchor — colour variants all point to their model. On other rows E is only a phrase, so
 * 24 products of one category do not all compete for the category's own search.
 * CRAWL_TEXT=off stops it; CRAWL_DAILY_MAX_USD sets the nightly budget (default 1).
 */
import { accessToken } from './gsc';
import { productCampaignStatus, startProductCampaign, type ProductCampaignItem } from './productCampaign';
import { kv } from './store';

export const CRAWL_SHEET = process.env.CRAWL_SHEET_ID?.trim() || '1ItqFM7TvZqVAxZmqYhIuUGDhfwmHJ5TIbmOgkkeb8wk';
export const CRAWL_LABEL = 'متن کالاهای کراول';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const K = { done: 'crawl:done', tries: 'crawl:tries', last: 'crawl:last', harvested: 'crawl:harvested', report: 'crawl:report' };
const MAX_TRIES = 2;
const NIGHT_CAP = 3000;

export interface CrawlRow { row: number; e: string; j: string; k: string; o: string; p: string }

const clean = (s: string) =>
  s
    .replace(/(^|\s)(قیمت|خرید(\s+آنلاین)?|ارزان)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Sheet rows → campaign items, one per product id in P (the first row that names an id wins). Pure. */
export function crawlItems(rows: CrawlRow[], skip: (id: number) => boolean = () => false): ProductCampaignItem[] {
  const out: ProductCampaignItem[] = [];
  const seen = new Set<number>();
  for (const r of rows) {
    const ids = (r.p.match(/\d+/g) ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (!ids.length) continue;
    const e = clean(r.e);
    const model = r.k.includes('مدل');
    const catId = Number(/\((\d+)\)\s*$/.exec(r.j)?.[1] ?? 0);
    const others = r.o
      .split('|')
      .map(clean)
      .filter((v, i, a) => v && v !== e && a.indexOf(v) === i);
    const phrases = (model ? others : [e, ...others]).filter(Boolean).slice(0, 8);
    for (const id of ids) {
      if (seen.has(id) || skip(id)) continue;
      seen.add(id);
      out.push({
        id,
        ...(model && e ? { keyword: e } : {}),
        ...(phrases.length ? { phrases } : {}),
        ...(model && e && catId ? { anchor: e, categoryId: catId } : {}),
      });
    }
  }
  return out;
}

/** The crawl sheet's columns E, J, K, O, P (one batchGet; the service account needs Viewer access to the sheet). */
export async function readCrawlSheet(): Promise<CrawlRow[]> {
  const cols = ['E', 'J', 'K', 'O', 'P'];
  const ranges = cols.map(c => `ranges=${encodeURIComponent(`'کراول'!${c}2:${c}`)}`).join('&');
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CRAWL_SHEET}/values:batchGet?${ranges}&majorDimension=COLUMNS`, {
    headers: { Authorization: `Bearer ${await accessToken(SHEETS_SCOPE)}` },
    signal: AbortSignal.timeout(120_000),
  });
  const data = (await res.json()) as { valueRanges?: Array<{ values?: string[][] }>; error?: { message?: string } };
  if (!res.ok) throw new Error(`خواندن شیت کراول ناموفق بود: ${data.error?.message ?? res.status}`);
  const [e, j, k, o, p] = (data.valueRanges ?? []).map(v => v.values?.[0] ?? []);
  const n = Math.max(p?.length ?? 0, 0);
  const rows: CrawlRow[] = [];
  for (let i = 0; i < n; i++) {
    if (!p?.[i]?.trim()) continue;
    rows.push({ row: i + 2, e: e?.[i] ?? '', j: j?.[i] ?? '', k: k?.[i] ?? '', o: o?.[i] ?? '', p: p[i] });
  }
  return rows;
}

/** Outcomes of the last crawl campaign → done / tries (once per campaign). */
async function harvest() {
  const client = await kv();
  if (!client) return;
  const st = await productCampaignStatus();
  const s = st.state;
  if (!s || s.label !== CRAWL_LABEL || s.status === 'running' || s.status === 'paused') return;
  if ((await client.get(K.harvested)) === s.id) return;
  const outcomes = await client.hGetAll('pcamp:outcome');
  const done: string[] = [];
  for (const [id, o] of Object.entries(outcomes)) {
    if (o === 'saved' || o === 'skipped') done.push(id);
    // only a held text counts as a try; a failure (no credit, store down) is retried without limit
    else if (o === 'held') await client.hIncrBy(K.tries, id, 1);
  }
  if (done.length) await client.sAdd(K.done, done);
  await client.set(K.harvested, s.id);
}

/** Read the sheet and start the night's campaign (dry: only count). */
export async function runCrawlText(opts: { dry?: boolean; maxUsd?: number; resetTries?: boolean; all?: boolean; concurrency?: number } = {}) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  if (opts.resetTries) await client.del(K.tries);
  await harvest();
  const rows = await readCrawlSheet();
  const done = new Set(await client.sMembers(K.done));
  const tries = await client.hGetAll(K.tries);
  const items = crawlItems(rows, id => done.has(String(id)) || Number(tries[String(id)] ?? 0) >= MAX_TRIES);
  const report = { at: new Date().toISOString(), rows: rows.length, pending: items.length, done: done.size, started: 0 };
  if (!opts.dry && items.length) {
    const st = await productCampaignStatus();
    if (st.state && (st.state.status === 'running' || st.state.status === 'paused')) throw new Error('یک کمپین محصول هنوز باز است.');
    // all: every pending product now (owner, 31 Dec 2026: «تو ۲-۳ ساعت جمع کنیم»), not the nightly 3,000
    const night = opts.all ? items : items.slice(0, NIGHT_CAP);
    await startProductCampaign({ items: night, label: CRAWL_LABEL, save: true, concurrency: opts.concurrency ?? 16, maxUsd: opts.maxUsd ?? (Number(process.env.CRAWL_DAILY_MAX_USD) || 1) });
    report.started = night.length;
  }
  if (!opts.dry) await client.set(K.report, JSON.stringify(report));
  return { ...report, sample: items.slice(0, 3) };
}

/** Category ids named in column J («name (id)») of rows that have products: the crawl's categories. Pure. */
export function crawlCategoryIds(rows: CrawlRow[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (!/\d/.test(r.p)) continue;
    const id = /\((\d+)\)\s*$/.exec(r.j.trim())?.[1];
    if (id) out.add(id);
  }
  return [...out];
}

export async function crawlTextStatus() {
  const client = await kv();
  const report = client ? await client.get(K.report) : null;
  return { enabled: process.env.CRAWL_TEXT !== 'off', last: client ? await client.get(K.last) : null, report: report ? JSON.parse(report) : null, done: client ? await client.sCard(K.done) : 0 };
}

/** True in the nightly window: 02:xx Tehran (UTC+3:30, no DST), once per Tehran day. Pure. */
export function crawlNightDue(now: number, last: string | null): boolean {
  const t = new Date(now + 3.5 * 3600_000);
  if (t.getUTCHours() !== 2) return false;
  return last !== t.toISOString().slice(0, 10);
}

export function startCrawlSchedule(): void {
  const g = globalThis as { __negareshCrawlTimer?: unknown };
  if (g.__negareshCrawlTimer || process.env.CRAWL_TEXT === 'off') return;
  const tick = async () => {
    try {
      const client = await kv();
      if (!client) return;
      await harvest();
      const last = await client.get(K.last);
      if (!crawlNightDue(Date.now(), last)) return;
      if (!(await client.set('crawl:lock', '1', { NX: true, EX: 3 * 3600 }))) return;
      await client.set(K.last, new Date(Date.now() + 3.5 * 3600_000).toISOString().slice(0, 10));
      const r = await runCrawlText();
      console.log('[crawl-text]', r.rows, r.pending, r.started);
    } catch (error) {
      console.error('[crawl-text]', error);
    }
  };
  g.__negareshCrawlTimer = setInterval(tick, 10 * 60_000);
}
