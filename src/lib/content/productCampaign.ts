/**
 * Product campaign: product descriptions for a list of products (each with the phrase people search for it),
 * in the background, several at a time, saved to the store with the product-content API (SEO title and
 * description, short and full description, image alt — the product's own name is never changed). One campaign at
 * a time; state, queue and log in Redis, so a restart picks it up again on the next status read.
 */
import { createExecutionContext } from '@/lib/humanizer';
import { usageSummary } from '@/lib/usage-ledger';
import { draftProduct, getProduct, productItem, type LinkTarget } from './products';
import { kv } from './store';
import { storeApiPost } from './storeApi';

const K = { state: 'pcamp:state', stats: 'pcamp:stats', queue: 'pcamp:queue', log: 'pcamp:log', lock: 'pcamp:lock' };

export interface ProductCampaignItem { id: number; keyword?: string }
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
    const x = typeof raw === 'number' ? { id: raw } : (raw as { id?: unknown; keyword?: unknown }) ?? {};
    const id = Number(x.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const keyword = typeof x.keyword === 'string' ? x.keyword.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    out.push(keyword ? { id, keyword } : { id });
  }
  return out;
}

/** The product's own categories as the links its text may use (store addresses only). Pure. */
export function categoryLinks(categories: Array<{ name: string; url?: string }> | undefined): LinkTarget[] {
  return (categories ?? [])
    .filter(c => c.name && typeof c.url === 'string' && /^https:\/\/caravansanat\.com\//.test(c.url))
    .slice(0, 4)
    .map(c => ({ name: c.name, url: c.url! }));
}

// counters live in a hash (hIncrBy), so workers never overwrite each other's counts
async function readState(): Promise<ProductCampaignState | null> {
  const client = await kv();
  const raw = client ? await client.get(K.state) : null;
  if (!raw || !client) return null;
  const s = JSON.parse(raw) as ProductCampaignState;
  const c = await client.hGetAll(K.stats);
  for (const k of ['done', 'saved', 'held', 'failed'] as const) s[k] = Number(c[k] ?? 0);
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
  return { running: flag.running, queued, state, log };
}

export async function startProductCampaign(opts: { items: ProductCampaignItem[]; label?: string; save?: boolean; concurrency?: number; maxUsd?: number }) {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const current = await readState();
  if (current && (current.status === 'running' || current.status === 'paused')) throw new Error('یک کمپین محصول هنوز باز است؛ اول آن را تمام یا لغو کنید.');
  await client.del([K.queue, K.log, K.stats]);
  for (let i = 0; i < opts.items.length; i += 500) await client.rPush(K.queue, opts.items.slice(i, i + 500).map(x => JSON.stringify(x)));
  const now = new Date().toISOString();
  const state: ProductCampaignState = {
    id: now,
    label: (opts.label ?? 'کمپین محصول').slice(0, 120),
    status: 'running',
    save: opts.save !== false,
    concurrency: Math.max(1, Math.min(8, Math.floor(opts.concurrency ?? 4))),
    maxUsd: Math.max(0.01, Math.min(50, opts.maxUsd ?? 5)),
    total: opts.items.length,
    done: 0,
    saved: 0,
    held: 0,
    failed: 0,
    spentUsd: 0,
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
  if (typeof patch.concurrency === 'number') s.concurrency = Math.max(1, Math.min(8, Math.floor(patch.concurrency)));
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
  if (!(await client.set(K.lock, '1', { NX: true, EX: 600 }))) return;
  flag.running = true;
  const renew = setInterval(() => void client.expire(K.lock, 600).catch(() => undefined), 120_000);
  let state = await readState();
  try {
    const worker = async (slot: number) => {
      for (;;) {
        state = (await readState()) ?? state;
        if (!state || state.status !== 'running') return;
        if (slot >= state.concurrency) {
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
          const p = await getProduct(item.id);
          entry.name = p.name;
          const { draft, issues } = await draftProduct(p, categoryLinks(p.categories), { keyword: item.keyword, ctx });
          if (issues.length) {
            outcome = 'held';
            entry.issues = issues.slice(0, 4);
          } else {
            await storeApiPost('/product-content', { preview: !state.save, items: [productItem(item.id, draft)] });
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
        if (usd > 0) await client.hIncrBy(K.stats, 'microUsd', Math.round(usd * 1e6));
        await client.lPush(K.log, JSON.stringify(entry));
        await client.lTrim(K.log, 0, 499);
      }
    };
    await Promise.all(Array.from({ length: 8 }, (_, i) => worker(i)));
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
