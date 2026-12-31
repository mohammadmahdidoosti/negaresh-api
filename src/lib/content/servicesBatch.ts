/**
 * Every khadamat page (owner, 30 Dec 2026: «همهٔ ۱٬۲۷۴ موضوع»). Rows of the services sheet's «صفحه‌های خدمت» tab
 * (data/service-pages.json.gz: area, topic, title, type, item, brand, searches) are written with the service writer
 * (services.ts draft(): partner-technician copy and its QA) and published on khadamat.caravansanat.com.
 * - a row whose topic already has a page in the store is skipped (title words compared with every existing page);
 * - «ساخت و تولید سفارشی» rows are fabrication pages (/services/), every other type a repair-style page (/repair/);
 *   install / maintenance / refill pages get their own guidance so the «علامت» buttons become situations;
 * - on-site / warranty / dealer sentences are cut from the draft (no second model call); a draft that still fails QA
 *   is not saved (the row is «held» and gets one more run later);
 * - order: most-searched first, areas taken in turn. A run is one background queue in Redis.
 * Owner's plan: a pilot of 20 published first; then every row written as a draft at once, and `srv:daily` drafts
 * published each day at 03:30 Tehran (150 a day from 31 Dec 2026).
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createExecutionContext } from '@/lib/humanizer';
import { usageSummary } from '@/lib/usage-ledger';
import { magSlug } from './mag';
import { draft, listServices, type ServiceInput } from './services';
import { norm } from './taxonomy';
import { kv } from './store';
import { wpSend } from './wp';

export interface SrvRow {
  row: number; area: string; topic: string; title: string; type: string; item: string; brand: string; n: number; q: string[];
  /** Rental pages (data/rental-pages.json): kind and the rental pillar they hang under. */
  kind?: 'rental';
  parent?: number;
  /** City pages: the city, and the address of the service page they hang under. */
  city?: string;
  parentSlug?: string;
}
const K = { queue: 'srv:queue', state: 'srv:state', log: 'srv:log', lock: 'srv:lock', done: 'srv:done', held: 'srv:held', count: 'srv:count', drafts: 'srv:drafts', daily: 'srv:daily', auto: 'srv:auto', dailyLast: 'srv:daily:last' };

/**
 * City pages (owner, 30 Dec 2026: Tehran and Karaj): a sheet row gets its own city page only when at least two of its
 * real searches name the city (one search is not a separate intent). The city searches lead, the rest give context. Pure.
 */
export const SRV_CITIES = ['تهران', 'کرج'] as const;
export function cityRows(rows: SrvRow[]): SrvRow[] {
  const out: SrvRow[] = [];
  for (const r of rows) {
    if (r.kind || r.city) continue;
    SRV_CITIES.forEach((city, i) => {
      const hits = r.q.filter(q => q.includes(city));
      if (hits.length < 2) return;
      out.push({ ...r, row: 100000 + r.row * 10 + i + 1, city, parentSlug: srvSlug(srvService(r)), n: hits.length, q: [...hits, ...r.q.filter(q => !hits.includes(q) && !SRV_CITIES.some(c => q.includes(c)))].slice(0, 30) });
    });
  }
  return out;
}

let rowsCache: SrvRow[] | null = null;
export function srvRows(): SrvRow[] {
  if (!rowsCache) {
    const sheet = JSON.parse(gunzipSync(readFileSync(path.join(process.cwd(), 'data', 'service-pages.json.gz'))).toString('utf8')) as SrvRow[];
    const rent = JSON.parse(readFileSync(path.join(process.cwd(), 'data', 'rental-pages.json'), 'utf8')) as SrvRow[];
    rowsCache = [...sheet, ...rent, ...cityRows(sheet)];
  }
  return rowsCache;
}

/** The page's main keyword: the sheet title without its bracketed list. Pure. */
export function srvService(r: Pick<SrvRow, 'title'>): string {
  return r.title.replace(/\s*[(（][^)）]*[)）]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

const words = (s: string) => new Set(norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w.length > 1 && w !== 'و'));
/** Share of the larger title's words found in the other (0..1): «تعمیر پکیج» vs «تعمیر پکیج بوتان» is 0.67. Pure. */
export function sameTopic(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.max(x.size, y.size);
}

const SKIP_Q = /(آموزش|نحوه|فیلم|ویدیو|ویدئو|دانلود|\bpdf\b|کلیپ|در[\s\u200c]*محل|ضمانت|گارانتی|نمایندگی|مجاز|رسمی|شبانه[\s\u200c]*روزی|فوری)/i;
/** Searches worth answering on a service page: DIY lessons and videos belong to articles; «در محل», warranty and dealer searches only push the writer into promises QA rejects. Pure. */
export function srvSearches(q: string[]): string[] {
  const ok = q.filter(x => !SKIP_Q.test(x));
  return (ok.length ? ok : q).slice(0, 30);
}

const GUIDE: Record<string, string> = {
  'نصب': 'این صفحهٔ «نصب» است و نصب ذاتاً در محل مشتری انجام می‌شود. بخش‌های «علامت» را به شکل موقعیت یا نیاز نصب بنویس (مثلاً «روی دیوار بتنی» یا «جایگزین دستگاه قدیمی»): در جدول، ستون اول «نکتهٔ نصب»، ستون دوم «چرا مهم است» و ستون سوم «خودتان» یا «کار نصاب». بخش «عوامل مؤثر بر هزینهٔ نصب» (بدون عدد) و «پیش از آمدن نصاب چه آماده کنید» را بنویس.',
  'سرویس و نگهداری': 'این صفحهٔ «سرویس و نگهداری» است. بخش‌های «علامت» نشانه‌هایی است که می‌گوید وقت سرویس رسیده (مثل «صدای غیرعادی» یا «افت فشار»). یک بخش «چه کارهایی در سرویس انجام می‌شود» و یک بخش «هر چند وقت یک بار» (با «معمولاً»، بدون قول) بنویس.',
  'شارژ و پر کردن': 'این صفحهٔ «شارژ و پر کردن» است. بخش‌های «علامت» نشانه‌های نیاز به شارژ است. نکته‌های ایمنی را صریح بنویس و کارهای پرخطر را به همکار بسپار.',
  'سایر': 'خدمت را دقیق از روی جست‌وجوها بشناس و بخش‌های «علامت» را مشکل‌ها یا نیازهای واقعی همین خدمت بنویس.',
};

export function srvInput(r: SrvRow): ServiceInput {
  const service = srvService(r);
  const fab = r.type === 'ساخت و تولید سفارشی';
  if (r.kind === 'rental') {
    return {
      kind: 'rental',
      service,
      keywords: srvSearches(r.q).map(q => ({ q })),
      partCategories: r.item ? [r.item] : undefined,
      slug: srvSlug(service.replace(/^(اجاره|کرایه)\s+/, '')),
      parent: r.parent || undefined,
      words: r.n >= 4 ? 1000 : 800,
    };
  }
  return {
    kind: fab ? 'fabrication' : 'repair',
    service,
    keywords: srvSearches(r.q).map(q => ({ q })),
    partCategories: r.item ? [r.item] : undefined,
    onsite: r.type === 'نصب' ? true : undefined,
    guide: [GUIDE[r.type] ?? '', r.type === 'نصب' ? '' : 'عبارت‌های «در محل»، «اعزام»، «ضمانت»، «گارانتی» و «نمایندگی» را اصلاً ننویس، حتی برای رد کردن؛ اگر لازم شد فقط بگو تعمیرکار همکار پس از بررسی شرایط را اعلام می‌کند.', r.brand ? `برند این صفحه: ${r.brand} (فقط همین برند را برجسته کن؛ از نمایندگی یا رسمی بودن حرف نزن).` : ''].filter(Boolean).join('\n') || undefined,
    slug: r.city ? srvSlug(r.city) : srvSlug(service),
    ...(r.city ? { city: r.city, words: 900 } : { words: r.n >= 10 ? 1300 : r.n >= 4 ? 1000 : 800 }),
  };
}

/** Address from the main keyword: at most 6 words, «و» not counted (it is dropped). Pure. */
export function srvSlug(service: string): string {
  return magSlug(service.split(/\s+/).filter(w => w !== 'و').join(' '));
}

/** Most-searched first, areas in turn. Pure. */
export function srvOrder(rows: SrvRow[]): SrvRow[] {
  const by = new Map<string, SrvRow[]>();
  for (const r of [...rows].sort((a, b) => b.n - a.n)) by.set(r.area, [...(by.get(r.area) ?? []), r]);
  const lists = [...by.values()];
  const out: SrvRow[] = [];
  for (let i = 0; out.length < rows.length; i++) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

/** An existing page covers this topic: nearly the same words, or all of the page's words inside a slightly longer title. Pure. */
export function covered(service: string, page: string): boolean {
  if (sameTopic(service, page) >= 0.8) return true;
  const x = words(page);
  const y = words(service);
  if (x.size < 2) return false;
  for (const w of x) if (!y.has(w)) return false;
  return x.size / y.size > 0.6; // «تعمیر پرس هیدرولیک» does not cover «پرس شیلنگ هیدرولیک و تعمیر دستگاه پرس شیلنگ» (3 of 5)
}

/** Rows not written yet and without a page in the store. */
export async function srvPending() {
  const client = await kv();
  const done = new Set(client ? (await client.sMembers(K.done)).map(Number) : []);
  const pages = await listServices();
  const titles = pages.map(p => p.title);
  const exists: SrvRow[] = [];
  const pending: SrvRow[] = [];
  for (const r of srvRows()) {
    if (done.has(r.row)) continue;
    const s = srvService(r);
    const has = r.city ? titles.some(t => t.includes(r.city!) && sameTopic(`${s} ${r.city}`, t) >= 0.6) : titles.some(t => covered(s, t));
    if (has) exists.push(r);
    else pending.push(r);
  }
  return { pending: srvOrder(pending), exists, done: done.size, pages: pages.length };
}

const g = globalThis as { __negareshSrv?: { running: boolean } };
const flag = (g.__negareshSrv ??= { running: false });

export async function startSrv(opts: { rows?: number[]; limit?: number; publish?: boolean; force?: boolean; concurrency?: number; maxUsd?: number; label?: string }) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const st = await client.get(K.state);
  if (st && JSON.parse(st).status === 'running') throw new Error('یک اجرای صفحه‌های خدمات هنوز باز است.');
  const { pending } = await srvPending();
  const want = opts.rows?.length ? new Set(opts.rows) : null;
  const pick = (want ? pending.filter(r => want.has(r.row)) : pending).slice(0, Math.max(1, Math.min(1300, opts.limit ?? 20)));
  await client.del([K.queue, K.log, K.count]);
  if (pick.length) await client.rPush(K.queue, pick.map(r => JSON.stringify(r)));
  const state = { id: new Date().toISOString(), label: opts.label ?? 'صفحه‌های خدمات', status: 'running', publish: opts.publish !== false, force: !!opts.force, concurrency: Math.max(1, Math.min(8, opts.concurrency ?? 4)), maxUsd: Math.max(0.05, Math.min(20, opts.maxUsd ?? 1)), total: pick.length, done: 0, saved: 0, held: 0, failed: 0, spentUsd: 0 };
  await client.set(K.state, JSON.stringify(state));
  void runSrv();
  return { ...state, rows: pick.map(r => ({ row: r.row, area: r.area, title: r.title, type: r.type, n: r.n })) };
}

export async function srvStatus() {
  const client = await kv();
  if (!client) return null;
  const st = await client.get(K.state);
  if (st && JSON.parse(st).status === 'running' && !flag.running && !(await client.get(K.lock))) void runSrv();
  const count = await client.hGetAll(K.count);
  const state = st ? { ...JSON.parse(st), ...Object.fromEntries(Object.entries(count).map(([k, v]) => [k, k === 'spentUsd' ? Number(Number(v).toFixed(4)) : Number(v)])) } : null;
  return { running: flag.running, state, drafts: await client.lLen(K.drafts), queued: await client.lLen(K.queue), log: (await client.lRange(K.log, 0, 99)).map(l => JSON.parse(l)), done: await client.sCard(K.done), daily: Number((await client.get(K.daily)) ?? 0) };
}

/** Move service drafts to the WordPress trash (reversible) and take them out of the daily publishing queue. */
export async function trashSrvDrafts(ids: number[]) {
  const client = await kv();
  const out: Array<{ id: number; ok: boolean; error?: string }> = [];
  for (const id of ids) {
    if (client) await client.lRem(K.drafts, 0, String(id));
    const r = await wpSend<unknown>(`/wp-json/wp/v2/services/${id}?_method=DELETE`, {});
    out.push({ id, ok: r.status === 200, ...(r.status === 200 ? {} : { error: `${r.status} ${r.error ?? ''}` }) });
  }
  return out;
}

/** Rows held twice (left out); `retrySrv` + a `force` run writes them again with promise sentences cut. */
export async function heldRows(): Promise<number[]> {
  const client = await kv();
  if (!client) return [];
  return Object.keys(await client.hGetAll(K.held)).map(Number);
}

/** Put rows back in the queue of pending rows (e.g. held ones after a prompt fix). */
export async function retrySrv(rows: number[]) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  if (!rows.length) return 0;
  await client.sRem(K.done, rows.map(String));
  await client.hDel(K.held, rows.map(String));
  return rows.length;
}

export async function stopSrv() {
  const client = await kv();
  if (!client) return null;
  const st = await client.get(K.state);
  if (!st) return null;
  const s = JSON.parse(st);
  if (s.status === 'running') s.status = 'stopped';
  await client.set(K.state, JSON.stringify(s));
  return s;
}

let pageCache: { at: number; pages: Awaited<ReturnType<typeof listServices>> } | null = null;
async function parentOf(slugs: string[]): Promise<number | null> {
  if (!pageCache || Date.now() - pageCache.at > 10 * 60_000) pageCache = { at: Date.now(), pages: await listServices() };
  for (const slug of slugs) {
    const p = pageCache.pages.find(x => x.slug === slug && x.parent === 0) ?? pageCache.pages.find(x => x.slug === slug);
    if (p) return p.id;
  }
  return null;
}

async function writeOne(r: SrvRow, publish: boolean, force = false) {
  const input = srvInput(r);
  if (r.city && r.parentSlug) {
    // pages written before 30 Dec 13:00 counted «و» in their 6-word address
    const parent = await parentOf([r.parentSlug, magSlug(srvService(r))]);
    if (!parent) return { outcome: 'held' as const, issues: [`صفحهٔ مادر «${r.parentSlug}» پیدا نشد`] };
    input.parent = parent;
  }
  // One model call per page: promise sentences are cut from the text instead of writing it again.
  const out = await draft({ ...input, stripPromises: true, force });
  if (!out.saved) return { outcome: 'held' as const, issues: out.qa.checks.filter(c => c.level === 'fail').map(c => `${c.name}${c.detail ? `: ${c.detail}` : ''}`) };
  let published = false;
  if (publish) {
    const p = await wpSend<{ link?: string }>(`/wp-json/wp/v2/services/${out.draftId}`, { status: 'publish' });
    published = p.status === 200;
  }
  return { outcome: 'saved' as const, id: out.draftId, published, qa: out.qa.level, words: out.qa.words, slug: input.slug };
}

async function runSrv() {
  if (flag.running) return;
  const client = await kv();
  if (!client) return;
  if (!(await client.set(K.lock, '1', { NX: true, EX: 120 }))) return;
  flag.running = true;
  const renew = setInterval(() => void client.expire(K.lock, 120).catch(() => undefined), 40_000);
  try {
    const read = async () => JSON.parse((await client.get(K.state)) ?? '{}');
    const worker = async () => {
      for (;;) {
        const s = await read();
        if (s.status !== 'running') return;
        if (Number((await client.hGet(K.count, 'spentUsd')) ?? 0) >= s.maxUsd) {
          s.status = 'paused';
          await client.set(K.state, JSON.stringify(s));
          return;
        }
        const raw = await client.lPop(K.queue);
        if (!raw) return;
        const r = JSON.parse(raw) as SrvRow;
        const before = Date.now();
        const entry: Record<string, unknown> = { at: new Date().toISOString(), row: r.row, title: r.title, type: r.type };
        let outcome = 'failed';
        const ctx = createExecutionContext();
        try {
          const out = await writeOne(r, s.publish, !!s.force);
          Object.assign(entry, out);
          outcome = out.outcome;
          // A held row gets one more run later (prompt fixes land between runs); after two holds it stays out.
          if (out.outcome === 'saved') {
            await client.sAdd(K.done, String(r.row));
            await client.hDel(K.held, String(r.row));
          } else if ((await client.hIncrBy(K.held, String(r.row), 1)) >= 2) await client.sAdd(K.done, String(r.row));
        } catch (error) {
          entry.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        }
        // draft() runs its own contexts; the ledger total for the run is read back by the state's spentUsd below.
        const usd = Number((usageSummary(ctx.runId) as { knownCostUsd?: number }).knownCostUsd ?? 0) || 0.004;
        entry.outcome = outcome;
        entry.sec = Math.round((Date.now() - before) / 1000);
        await client.hIncrBy(K.count, 'done', 1);
        await client.hIncrBy(K.count, outcome, 1);
        await client.hIncrByFloat(K.count, 'spentUsd', usd);
        if (outcome === 'saved' && !s.publish && entry.id) await client.rPush(K.drafts, String(entry.id));
        await client.lPush(K.log, JSON.stringify(entry));
        await client.lTrim(K.log, 0, 1999);
      }
    };
    const s = await read();
    await Promise.all(Array.from({ length: s.concurrency ?? 4 }, () => worker()));
    const end = await read();
    if (end.status === 'running' && (await client.lLen(K.queue)) === 0) {
      end.status = 'done';
      await client.set(K.state, JSON.stringify(end));
    }
  } finally {
    clearInterval(renew);
    flag.running = false;
    await client.del(K.lock).catch(() => undefined);
  }
}

/** Daily publishing (owner, 30 Dec 2026: «همه رو الان بنویس ببر پیش‌نویس ولی انتشار بگذار روزانه»): at 03:30 Tehran
 * the next `srv:daily` drafts written by the batch (in writing order: most-searched first, areas in turn) go live. */
export function srvDailyDue(now: number, last: string | null): boolean {
  const t = new Date(now + 3.5 * 3600_000);
  if (t.getUTCHours() !== 3 || t.getUTCMinutes() < 30) return false;
  return last !== t.toISOString().slice(0, 10);
}

export async function setSrvDaily(n: number) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const v = Math.max(0, Math.min(400, Math.round(n)));
  await client.set(K.daily, String(v));
  return v;
}

/** Publish the next n batch drafts; returns what went live. */
export async function publishSrvDrafts(n: number) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const out: Array<{ id: number; ok: boolean; link?: string }> = [];
  for (let i = 0; i < n; i++) {
    const id = await client.lPop(K.drafts);
    if (!id) break;
    const r = await wpSend<{ link?: string }>(`/wp-json/wp/v2/services/${id}`, { status: 'publish' });
    const ok = r.status === 200;
    if (!ok && r.status !== 404) await client.rPush(K.drafts, id);
    out.push({ id: Number(id), ok, link: r.data?.link ? decodeURI(r.data.link) : undefined });
  }
  await client.lPush('srv:published', JSON.stringify({ at: new Date().toISOString(), n: out.filter(o => o.ok).length }));
  await client.lTrim('srv:published', 0, 99);
  return out;
}

/** Owner, 30 Dec 2026 («اسکجول کن»): with `srv:auto` on, every 10 minutes a stalled run is resumed and, when a run
 * is done, the next 400 pending rows are written as drafts, until nothing is left. */
export async function setSrvAuto(on: boolean) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  await client.set(K.auto, on ? '1' : '0');
  return on;
}

async function autoTick() {
  const client = await kv();
  if (!client || (await client.get(K.auto)) !== '1') return;
  const st = await client.get(K.state);
  const s = st ? JSON.parse(st) : null;
  if (s?.status === 'running') {
    if (!flag.running && !(await client.get(K.lock))) void runSrv();
    return;
  }
  if (s?.status === 'paused' || s?.status === 'stopped') return;
  const { pending } = await srvPending();
  if (!pending.length) {
    await client.set(K.auto, '0');
    return;
  }
  const r = await startSrv({ limit: 400, publish: false, concurrency: 8, maxUsd: 4, label: `صفحه‌های خدمات — پیش‌نویس (خودکار) ${new Date().toISOString().slice(0, 16)}` });
  console.log('[srv-auto] started', r.total);
}

export function startSrvSchedule(): void {
  const g2 = globalThis as { __negareshSrvTimer?: unknown };
  if (g2.__negareshSrvTimer) return;
  const tick = async () => {
    await autoTick().catch(error => console.error('[srv-auto]', error));
    try {
      const client = await kv();
      if (!client) return;
      const n = Number((await client.get(K.daily)) ?? 0);
      if (!(n > 0) || !srvDailyDue(Date.now(), await client.get(K.dailyLast))) return;
      if (!(await client.set('srv:daily:lock', '1', { NX: true, EX: 3 * 3600 }))) return;
      await client.set(K.dailyLast, new Date(Date.now() + 3.5 * 3600_000).toISOString().slice(0, 10));
      const r = await publishSrvDrafts(n);
      console.log('[srv-daily] published', r.filter(x => x.ok).length);
    } catch (error) {
      console.error('[srv-daily]', error);
    }
  };
  g2.__negareshSrvTimer = setInterval(tick, 10 * 60_000);
  setTimeout(() => void autoTick().catch(() => undefined), 60_000);
}
