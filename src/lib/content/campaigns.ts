/**
 * Bulk generation ("campaigns"): a persistent queue of categories in Redis, worked through by this
 * server process with the shared pipeline slots. Survives restarts and redeploys: a category whose worker
 * stopped sending heartbeats (process killed) goes back to the front of the queue. Heartbeats, not "process
 * start", decide this, because a rolling update runs the old and the new container side by side for a while.
 *
 * Keys (per campaign id):
 *   content:campaigns              zset of campaign ids by creation time
 *   content:campaign:<id>          JSON {id,label,createdAt,status,options,total,maxUsd,...}
 *   content:campaign:<id>:queue    list of category ids still to do (left = next)
 *   content:campaign:<id>:inflight hash category id -> {instance, at}: being generated now, with a heartbeat
 *   content:campaign:<id>:stats    hash done/failed/skipped/microUsd
 *   content:campaign:<id>:log      list of recent outcomes (newest first, capped)
 */
import { randomUUID } from 'node:crypto';

/** This process. Inflight entries carry it, so another container never steals live work. */
const INSTANCE = randomUUID();
const HEARTBEAT_MS = 30_000;
/** No heartbeat for this long = the worker is gone (a category takes ~1–3 minutes). */
const STALE_MS = 3 * 60_000;
import { acquireSlot, maxConcurrency, PipelineError } from '@/lib/api/runner';
import { defaultHumanize, runCategoryContent, type ContentRequest } from './pipeline';
import { providerScope } from '@/lib/humanizer';
import { PROMPT_VERSION } from './prompts';
import { publishCategory } from './publish';
import { getResult, kv, listResults } from './store';
import { findCategory, searchCategories, wpTermIdOf } from './taxonomy';
import { hintBriefs, storeApiConfigured } from './storeApi';
import type { QualityLevel } from '@/lib/types';

export type CampaignStatus = 'running' | 'paused' | 'done' | 'canceled';

export interface CampaignOptions {
  draftModel?: string;
  briefModel?: string;
  /** Model that checks drafts against the catalog and makes the facts-only repair. */
  factCheckModel?: string;
  humanizerWriter?: string;
  humanize?: boolean;
  humanizerQuality?: QualityLevel;
  naturalDraft?: boolean;
  catalogFacts?: boolean;
  freeLength?: boolean;
  /** Keep each page's current guide and add only what is missing (see ContentRequest.strengthen). */
  strengthen?: boolean;
  /** Publish each result to the store right after it is made (QA not failed, meta title and description present). */
  autoPublish?: boolean;
  /** OpenRouter providers this campaign may use (provider slugs/tags), cheapest first when providerSort is 'price'. */
  providers?: string[];
  providerSort?: 'price';
  /** With `providers`: false = only those, never another provider (a provider test). */
  providerFallbacks?: boolean;
}

export interface Campaign {
  id: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  status: CampaignStatus;
  /** Why it stopped (budget reached, canceled, …). */
  note?: string;
  options: CampaignOptions;
  total: number;
  maxUsd?: number;
  promptVersion: string;
}

export interface CampaignView extends Campaign {
  queued: number;
  inflight: string[];
  done: number;
  failed: number;
  skipped: number;
  spentUsd: number;
  published?: number;
  held?: number;
  publishFailed?: number;
}

export interface CampaignLogEntry {
  at: string;
  categoryId: string;
  name: string;
  outcome: 'done' | 'failed' | 'skipped';
  resultId?: string;
  qa?: string;
  usd?: number | null;
  error?: string;
  /** autoPublish: 'published' | 'held: <reason>' | 'failed: <error>' */
  publish?: string;
}

const K = {
  index: 'content:campaigns',
  meta: (id: string) => `content:campaign:${id}`,
  queue: (id: string) => `content:campaign:${id}:queue`,
  inflight: (id: string) => `content:campaign:${id}:inflight`,
  stats: (id: string) => `content:campaign:${id}:stats`,
  log: (id: string) => `content:campaign:${id}:log`,
};
const LOG_KEEP = 300;

/** Campaign jobs use at most this many of the shared pipeline slots, leaving room for the panel. */
const envConcurrency = () => {
  const n = Number(process.env.CONTENT_CAMPAIGN_CONCURRENCY ?? 2);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 2;
};
/** A runtime setting (Redis) overrides the env value without a redeploy; it always leaves 2 slots for the panel. */
const CONCURRENCY_KEY = 'content:campaign:concurrency';
export const concurrencyCeiling = () => Math.max(1, Math.min(80, maxConcurrency() - 2));
const concurrencyCache = { value: null as number | null, at: 0 };
async function concurrency(): Promise<number> {
  if (Date.now() - concurrencyCache.at > 10_000) {
    concurrencyCache.at = Date.now();
    const raw = await (await kv())?.get(CONCURRENCY_KEY).catch(() => null);
    const n = Number(raw);
    concurrencyCache.value = raw && Number.isInteger(n) && n >= 1 ? n : null;
  }
  return concurrencyCache.value === null ? envConcurrency() : Math.min(concurrencyCache.value, concurrencyCeiling());
}

/** The campaign concurrency now, and where it comes from. */
export async function campaignConcurrency(): Promise<{ value: number; source: 'runtime' | 'env'; ceiling: number }> {
  concurrencyCache.at = 0;
  const value = await concurrency();
  return { value, source: concurrencyCache.value === null ? 'env' : 'runtime', ceiling: concurrencyCeiling() };
}

/** Set (or with null clear) the runtime concurrency; running campaigns follow it within a few seconds. */
export async function setCampaignConcurrency(n: number | null) {
  const r = await client();
  if (n === null) await r.del(CONCURRENCY_KEY);
  else {
    if (!Number.isInteger(n) || n < 1 || n > concurrencyCeiling()) {
      throw new CampaignError(`هم‌زمانی باید عددی بین ۱ و ${concurrencyCeiling()} باشد.`, 400, 'invalid_concurrency');
    }
    await r.set(CONCURRENCY_KEY, String(n));
  }
  const now = await campaignConcurrency();
  void tick();
  return now;
}

export class CampaignError extends Error {
  constructor(message: string, public status = 400, public code = 'campaign_error') {
    super(message);
  }
}

async function client() {
  const c = await kv();
  if (!c) throw new CampaignError('برای تولید انبوه، ذخیره‌ساز Redis (REDIS_URL) لازم است.', 503, 'store_unavailable');
  return c;
}

type Kv = NonNullable<Awaited<ReturnType<typeof kv>>>;
/** Inflight ids, also from the first version's plain set (until recover() migrates it). */
async function inflightIds(r: Kv, id: string): Promise<string[]> {
  return (await r.type(K.inflight(id))) === 'set' ? r.sMembers(K.inflight(id)) : r.hKeys(K.inflight(id));
}

async function readMeta(id: string): Promise<Campaign | null> {
  const raw = await (await client()).get(K.meta(id));
  return raw ? (JSON.parse(raw) as Campaign) : null;
}

async function writeMeta(c: Campaign): Promise<void> {
  c.updatedAt = new Date().toISOString();
  await (await client()).set(K.meta(c.id), JSON.stringify(c));
}

export async function getCampaign(id: string): Promise<CampaignView | null> {
  const c = await readMeta(id);
  if (!c) return null;
  const r = await client();
  const [queued, inflight, stats] = await Promise.all([r.lLen(K.queue(id)), inflightIds(r, id), r.hGetAll(K.stats(id))]);
  return {
    ...c,
    queued,
    inflight,
    done: Number(stats.done ?? 0),
    failed: Number(stats.failed ?? 0),
    skipped: Number(stats.skipped ?? 0),
    spentUsd: Number(stats.microUsd ?? 0) / 1e6,
    ...(c.options.autoPublish ? { published: Number(stats.published ?? 0), held: Number(stats.held ?? 0), publishFailed: Number(stats.publishFailed ?? 0) } : {}),
  };
}

export async function listCampaigns(): Promise<CampaignView[]> {
  const ids = await (await client()).zRange(K.index, 0, -1, { REV: true });
  const out: CampaignView[] = [];
  for (const id of ids) {
    const v = await getCampaign(id);
    if (v) out.push(v);
  }
  return out;
}

export async function campaignLog(id: string, limit = 100): Promise<CampaignLogEntry[]> {
  const rows = await (await client()).lRange(K.log(id), 0, Math.max(0, limit - 1));
  return rows.map(r => JSON.parse(r) as CampaignLogEntry);
}

/** Categories with products, most products first (the most important pages first). */
export function plannedCategories(opts: { categories?: string[]; limit?: number; skip?: Set<string> }): string[] {
  const ids = opts.categories?.length
    ? opts.categories.map(ref => findCategory(ref)?.id).filter((x): x is string => !!x)
    : searchCategories('', { hasProducts: true, limit: 100_000 })
        .sort((a, b) => b.products - a.products)
        .map(c => c.id);
  const unique = [...new Set(ids)].filter(id => !opts.skip?.has(id));
  return opts.limit && opts.limit > 0 ? unique.slice(0, opts.limit) : unique;
}

/** Category ids that already have a result of the current prompt version made with live product data. */
export async function categoriesWithCurrentResult(): Promise<Set<string>> {
  const done = new Set<string>();
  for (const r of await listResults()) {
    const siteOk = r.qa?.checks?.find(c => c.id === 'site-data')?.level === 'pass';
    // a result held back by QA was never published: the category still has no text, so it is made again
    if (r.promptVersion === PROMPT_VERSION && siteOk && r.qa?.level !== 'fail') done.add(r.category.id);
  }
  return done;
}

/** Categories waiting or being made in running or paused campaigns (so a new campaign does not repeat them). */
export async function plannedElsewhere(exceptLabelPrefix?: string): Promise<Set<string>> {
  const r = await client();
  const out = new Set<string>();
  for (const id of await r.zRange(K.index, 0, -1)) {
    const c = await readMeta(id);
    if (!c || (c.status !== 'running' && c.status !== 'paused')) continue;
    if (exceptLabelPrefix && c.label.startsWith(exceptLabelPrefix)) continue;
    for (const x of await r.lRange(K.queue(id), 0, -1)) out.add(x);
    for (const x of await inflightIds(r, id)) out.add(x);
  }
  return out;
}

export async function createCampaign(input: {
  label: string;
  categories?: string[];
  limit?: number;
  onlyMissing?: boolean;
  maxUsd?: number;
  options?: CampaignOptions;
}): Promise<CampaignView> {
  // strengthening works on pages that already have text, so it never skips them
  const skip = input.onlyMissing === false || input.options?.strengthen ? undefined : await categoriesWithCurrentResult();
  const ids = plannedCategories({ categories: input.categories, limit: input.limit, skip });
  if (!ids.length) throw new CampaignError('دسته‌ای برای تولید نماند (همه نتیجهٔ نسخهٔ فعلی را دارند یا فهرست خالی است).', 400, 'nothing_to_do');
  const now = new Date().toISOString();
  const c: Campaign = {
    id: randomUUID(),
    label: input.label.slice(0, 80) || `تولید انبوه ${now.slice(0, 10)}`,
    createdAt: now,
    updatedAt: now,
    status: 'running',
    options: input.options ?? {},
    total: ids.length,
    ...(input.maxUsd && input.maxUsd > 0 ? { maxUsd: input.maxUsd } : {}),
    promptVersion: PROMPT_VERSION,
  };
  const r = await client();
  await r.multi()
    .set(K.meta(c.id), JSON.stringify(c))
    .zAdd(K.index, { score: Date.parse(now), value: c.id })
    .rPush(K.queue(c.id), ids)
    .exec();
  startCampaignWorker();
  return (await getCampaign(c.id))!;
}

export async function setCampaignStatus(id: string, action: 'pause' | 'resume' | 'cancel'): Promise<CampaignView> {
  const c = await readMeta(id);
  if (!c) throw new CampaignError('این تولید انبوه پیدا نشد.', 404, 'not_found');
  if (c.status === 'done' || c.status === 'canceled') throw new CampaignError('این تولید انبوه تمام شده است.', 409, 'finished');
  if (action === 'pause') c.status = 'paused';
  if (action === 'resume') {
    c.status = 'running';
    delete c.note;
  }
  if (action === 'cancel') {
    c.status = 'canceled';
    c.note = 'لغو شد';
    await (await client()).del(K.queue(id));
  }
  await writeMeta(c);
  if (c.status === 'running') startCampaignWorker();
  return (await getCampaign(id))!;
}

// ---------------------------------------------------------------- worker

type Runner = (req: ContentRequest) => Promise<{ resultId: string; qa: { level: string }; cost: { usd: number | null } }>;
let runner: Runner = runCategoryContent;
/** Tests only: replace the pipeline. */
export function setCampaignRunnerForTests(fn: Runner | null): void {
  runner = fn ?? runCategoryContent;
}

interface WorkerState {
  started: boolean;
  active: number;
  ticking: boolean;
  again?: boolean;
  /** "campaignId|categoryId" being generated by this process */
  mine: Set<string>;
}
const g = globalThis as typeof globalThis & { __negareshCampaignWorker?: WorkerState };
const worker: WorkerState = (g.__negareshCampaignWorker ??= { started: false, active: 0, ticking: false, mine: new Set() });

/** Categories whose worker stopped sending heartbeats go back to the front of their queue. */
async function recover(): Promise<void> {
  const r = await kv();
  if (!r) return;
  const now = Date.now();
  for (const id of await r.zRange(K.index, 0, -1)) {
    if ((await r.type(K.inflight(id))) === 'set') {
      // first version kept a plain set: hand those back to the queue once
      const old = await r.sMembers(K.inflight(id));
      await r.multi().del(K.inflight(id)).lPush(K.queue(id), old.length ? old : ['']).exec();
      if (!old.length) await r.lRem(K.queue(id), 1, '');
      continue;
    }
    const entries = await r.hGetAll(K.inflight(id));
    const stale = Object.entries(entries)
      .filter(([, v]) => {
        try {
          const e = JSON.parse(v) as { instance: string; at: number };
          return e.instance !== INSTANCE && now - e.at > STALE_MS;
        } catch {
          return true; // unreadable entry (older format): treat as abandoned
        }
      })
      .map(([catId]) => catId);
    if (stale.length) {
      await r.multi().lPush(K.queue(id), stale).hDel(K.inflight(id), stale).exec();
      console.log(`[campaigns] ${id}: ${stale.length} abandoned categories re-queued`);
    }
  }
}

/** Keep this process's inflight entries fresh. */
async function heartbeat(): Promise<void> {
  const r = await kv();
  if (!r || worker.mine.size === 0) return;
  const at = Date.now();
  for (const key of worker.mine) {
    const [id, catId] = key.split('|');
    await r.hSet(K.inflight(id), catId, JSON.stringify({ instance: INSTANCE, at }));
  }
}

/** Oldest running campaign that still has queued categories. */
async function nextCampaign(): Promise<Campaign | null> {
  const r = await kv();
  if (!r) return null;
  for (const id of await r.zRange(K.index, 0, -1)) {
    const c = await readMeta(id);
    if (c?.status !== 'running') continue;
    if ((await r.lLen(K.queue(id))) > 0) return c;
    await finishIfEmpty(c);
  }
  return null;
}

async function finishIfEmpty(c: Campaign): Promise<void> {
  const r = await client();
  if ((await r.lLen(K.queue(c.id))) === 0 && (await inflightIds(r, c.id)).length === 0) {
    const fresh = await readMeta(c.id);
    if (fresh?.status === 'running') {
      fresh.status = 'done';
      fresh.note = 'همهٔ دسته‌ها انجام شد';
      await writeMeta(fresh);
    }
  }
}

async function tick(): Promise<void> {
  if (worker.ticking) {
    // a tick is running and may already have looked at the queues: make it look again
    worker.again = true;
    return;
  }
  worker.ticking = true;
  worker.again = false;
  try {
    await recover();
    while (worker.active < (await concurrency())) {
      const c = await nextCampaign();
      if (!c) break;
      const r = await client();
      const categoryId = await r.lPop(K.queue(c.id));
      if (!categoryId) continue;
      // the next categories ride along in brief requests (5 per request) instead of one request each
      if (storeApiConfigured()) {
        const next = await r.lRange(K.queue(c.id), 0, 9).catch(() => [] as string[]);
        hintBriefs(next.map(id => wpTermIdOf(id) ?? 0).reverse());
      }
      await r.hSet(K.inflight(c.id), categoryId, JSON.stringify({ instance: INSTANCE, at: Date.now() }));
      worker.mine.add(`${c.id}|${categoryId}`);
      worker.active += 1;
      void runOne(c, categoryId).finally(() => {
        worker.active -= 1;
        void tick();
      });
    }
  } catch (error) {
    console.error('[campaigns] tick failed:', error);
  } finally {
    worker.ticking = false;
    if (worker.again) void tick();
  }
}

async function runOne(c: Campaign, categoryId: string): Promise<void> {
  const r = await client();
  const name = findCategory(categoryId)?.name ?? categoryId;
  const entry: CampaignLogEntry = { at: '', categoryId, name, outcome: 'done' };
  let release: (() => void) | undefined;
  try {
    release = await acquireSlot();
    const req: ContentRequest = {
      category: categoryId,
      label: c.label,
      ...(c.options.draftModel ? { draftModel: c.options.draftModel } : {}),
      ...(c.options.briefModel ? { briefModel: c.options.briefModel } : {}),
      ...(c.options.factCheckModel ? { factCheckModel: c.options.factCheckModel } : {}),
      ...(c.options.humanizerWriter ? { humanizerWriter: c.options.humanizerWriter } : {}),
      ...(c.options.humanizerQuality ? { humanizerQuality: c.options.humanizerQuality } : {}),
      ...(typeof c.options.naturalDraft === 'boolean' ? { naturalDraft: c.options.naturalDraft } : {}),
      ...(typeof c.options.catalogFacts === 'boolean' ? { catalogFacts: c.options.catalogFacts } : {}),
      ...(typeof c.options.freeLength === 'boolean' ? { freeLength: c.options.freeLength } : {}),
      ...(c.options.strengthen ? { strengthen: true } : {}),
      humanize: typeof c.options.humanize === 'boolean' ? c.options.humanize : defaultHumanize(),
    };
    const prefs = c.options.providers?.length
      ? { only: c.options.providers, ...(c.options.providerSort ? { sort: c.options.providerSort } : {}), allowFallbacks: c.options.providerFallbacks ?? true }
      : undefined;
    const result = prefs ? await providerScope.run(prefs, () => runner(req)) : await runner(req);
    entry.resultId = result.resultId;
    entry.qa = result.qa.level;
    entry.usd = result.cost.usd;
    await r.hIncrBy(K.stats(c.id), 'done', 1);
    if (result.cost.usd) await r.hIncrBy(K.stats(c.id), 'microUsd', Math.round(result.cost.usd * 1e6));
    const full = c.options.autoPublish ? await getResult(result.resultId) : null;
    if (c.options.autoPublish) {
      const hold = full ? publishHold(full) : 'نتیجه در ذخیره‌ساز پیدا نشد';
      if (hold) {
        entry.publish = `held: ${hold}`;
        await r.hIncrBy(K.stats(c.id), 'held', 1);
      } else {
        try {
          const p = await publishWithRetry(full!);
          entry.publish = p.descriptionWritten && p.excerptWritten && p.rankMath === 'ok' ? 'published' : `partial: desc=${p.descriptionWritten} excerpt=${p.excerptWritten} rm=${p.rankMath}`;
          await r.hIncrBy(K.stats(c.id), 'published', 1);
        } catch (error) {
          entry.publish = `failed: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`;
          await r.hIncrBy(K.stats(c.id), 'publishFailed', 1);
          // the text is ready and passed QA: the daily rule publishes it again
          await r.sAdd(PUBLISH_RETRY, result.resultId);
        }
      }
    }
  } catch (error) {
    // out of provider credit: put the category back and pause, instead of failing the whole queue one by one
    if (outOfCredit(error)) {
      entry.outcome = 'skipped';
      entry.error = 'اعتبار مدل تمام شده؛ صف متوقف شد.';
      await r.lPush(K.queue(c.id), categoryId);
      const fresh = await readMeta(c.id);
      if (fresh && fresh.status === 'running') {
        fresh.status = 'paused';
        fresh.note = 'اعتبار OpenRouter تمام شد؛ بعد از شارژ یا عوض کردن کلید، ادامه بدهید.';
        await writeMeta(fresh);
      }
      return;
    }
    const noProducts = error instanceof PipelineError && error.code === 'no_products';
    entry.outcome = noProducts ? 'skipped' : 'failed';
    entry.error = error instanceof Error ? error.message.slice(0, 300) : String(error);
    await r.hIncrBy(K.stats(c.id), noProducts ? 'skipped' : 'failed', 1);
    if (!noProducts) console.error(`[campaigns] ${c.id} ${categoryId} failed:`, error);
  } finally {
    release?.();
    entry.at = new Date().toISOString();
    worker.mine.delete(`${c.id}|${categoryId}`);
    await r.multi().hDel(K.inflight(c.id), categoryId).lPush(K.log(c.id), JSON.stringify(entry)).lTrim(K.log(c.id), 0, LOG_KEEP - 1).exec();
    await afterOne(c.id);
  }
}

/** Provider says the account has no credit left (OpenRouter 402). */
export function outOfCredit(error: unknown): boolean {
  const m = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number })?.status;
  return status === 402 || /\b402\b|insufficient (credits|balance)|more credits|out of credits/i.test(m);
}

/** Why a result must not go to the store by itself (null: it may). */
/** Results whose publishing failed (network, store down); the daily rule tries them again. */
export const PUBLISH_RETRY = 'publish:retry';

/** A store hiccup ("fetch failed") should not leave a ready category without text: try twice more, 30 s apart. */
async function publishWithRetry(result: Parameters<typeof publishCategory>[0], waitMs = 30_000) {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await publishCategory(result);
    } catch (error) {
      last = error;
      if (attempt < 2) await new Promise(res => setTimeout(res, waitMs));
    }
  }
  throw last;
}

/** Publish again what failed to publish before; returns how many went through. */
export async function retryFailedPublishes(): Promise<{ tried: number; published: number }> {
  const r = await client();
  const ids = await r.sMembers(PUBLISH_RETRY);
  let published = 0;
  for (const id of ids) {
    const full = await getResult(id);
    if (!full || publishHold(full)) {
      await r.sRem(PUBLISH_RETRY, id);
      continue;
    }
    try {
      await publishCategory(full);
      await r.sRem(PUBLISH_RETRY, id);
      published += 1;
    } catch (error) {
      console.error('[publish retry]', id, error);
    }
  }
  return { tried: ids.length, published };
}

export function publishHold(result: { qa: { level: string }; content: { metaTitle?: string; metaDescription?: string; above?: string; below?: string } }): string | null {
  if (result.qa.level === 'fail') return 'QA ناموفق';
  if (!result.content.metaTitle?.trim()) return 'عنوان متا ندارد';
  if (!result.content.metaDescription?.trim()) return 'توضیح متا ندارد';
  if (!result.content.above?.trim() || !result.content.below?.trim()) return 'متن ناقص';
  return null;
}

/** Budget check and completion after each category. */
async function afterOne(id: string): Promise<void> {
  const c = await readMeta(id);
  if (!c || c.status !== 'running') return;
  const stats = await (await client()).hGetAll(K.stats(id));
  const spent = Number(stats.microUsd ?? 0) / 1e6;
  if (c.maxUsd && spent >= c.maxUsd) {
    c.status = 'paused';
    c.note = `سقف هزینه (${c.maxUsd} دلار) رسید؛ برای ادامه سقف را بالا ببرید یا ادامه بدهید.`;
    await writeMeta(c);
    return;
  }
  await finishIfEmpty(c);
}

/** Start (or nudge) the background worker. Safe to call often. */
export function startCampaignWorker(): void {
  if (!worker.started) {
    worker.started = true;
    // keep looking for work: a resume, a new campaign or a free slot
    setInterval(() => void tick(), 15_000).unref?.();
    setInterval(() => void heartbeat(), HEARTBEAT_MS).unref?.();
    // categories the store merged away stay out of links and related blocks after a restart
    // the store's merge list at start and every 6 hours (a merged category gets no links or related blocks)
    void import('./merged').then(m => m.applyMerged().then(() => m.syncMergedFromStore())).catch(() => undefined);
    setInterval(() => void import('./merged').then(m => m.syncMergedFromStore()).catch(() => undefined), 6 * 3600_000).unref?.();
    void import('./foster').then(m => m.loadFoster()).catch(() => undefined);
    // a product campaign lost to a restart carries on without anyone opening its status
    setInterval(() => void import('./productCampaign').then(m => m.productCampaignStatus()).catch(() => undefined), 60_000).unref?.();
  }
  void tick();
}

/** For /api/v1/health: is bulk work running right now? */
export function campaignActivity() {
  return { active: worker.active };
}

/** Raise the budget of a paused/running campaign. */
export async function setCampaignBudget(id: string, maxUsd: number | null): Promise<CampaignView> {
  const c = await readMeta(id);
  if (!c) throw new CampaignError('این تولید انبوه پیدا نشد.', 404, 'not_found');
  if (maxUsd && maxUsd > 0) c.maxUsd = maxUsd;
  else delete c.maxUsd;
  await writeMeta(c);
  return (await getCampaign(id))!;
}
