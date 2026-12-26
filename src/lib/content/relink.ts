/**
 * Runs the internal links refresh over every category with content (newest result per category), in the
 * background, several at a time (CONTENT_RELINK_CONCURRENCY, default 8; a run can ask for its own, up to 16). Status in Redis («relink:state»); weekly from the daily schedule.
 */
import { relinkCategory, relinkPlan } from './publish';
import { storeApiPost } from './storeApi';
import { applyMerged, knownMerged, mergedFromErrors, probeMerged, rememberMerged, restoreMerged, syncMergedFromStore } from './merged';
import { getResult, kv, listResults } from './store';
import { planLinks, resetLinkDictionary, structuralLinks } from './links';
import { childrenOf, getCategory, searchCategories, wpTermIdOf } from './taxonomy';
import { inboundCounts, resetInbound } from './inbound';
import { planFoster, saveFoster, setFoster } from './foster';

const STATE = 'relink:state';
const LOCK = 'relink:lock';
export const RELINK_LAST = 'relink:last';
/** Live worker count of the running refresh (PATCH /relink changes it without a restart). */
const WORKERS = 'relink:workers';
const g = globalThis as { __negareshRelink?: { running: boolean } };
const flag = (g.__negareshRelink ??= { running: false });

export async function relinkStatus() {
  const client = await kv();
  const raw = client ? await client.get(STATE) : null;
  const locked = client ? !!(await client.get(LOCK)) : false;
  return { running: flag.running || locked, ...(raw ? JSON.parse(raw) : {}) };
}

/** Change the worker count of the running refresh (1–16); picked up within 15 seconds. */
export async function setRelinkWorkers(n: number): Promise<number> {
  const client = await kv();
  const w = relinkWorkers(n);
  if (client) await client.set(WORKERS, String(w));
  return w;
}

/** One run at a time across route bundles and instances (Redis lock, renewed while running). */
export async function startRelink(concurrency?: number, opts: { linkingToSince?: number; mergedFix?: boolean; foster?: boolean } = {}): Promise<boolean> {
  if (flag.running) return false;
  const client = await kv();
  if (!client || !(await client.set(LOCK, '1', { NX: true, EX: 90 }))) return false;
  flag.running = true;
  const renew = setInterval(() => void client.expire(LOCK, 90).catch(() => undefined), 30_000);
  void runRelink(concurrency, opts).finally(() => {
    clearInterval(renew);
    flag.running = false;
    void client.del(LOCK).catch(() => undefined);
  });
  return true;
}

/** Workers for one run: the asked number, else the env, else 8; between 1 and 16 (pure). */
export function relinkWorkers(asked?: number, env = process.env.CONTENT_RELINK_CONCURRENCY): number {
  const n = Number.isFinite(asked) && asked! > 0 ? asked! : Number(env) > 0 ? Number(env) : 8;
  return Math.max(1, Math.min(16, Math.floor(n)));
}

async function runRelink(concurrency?: number, opts: { linkingToSince?: number; mergedFix?: boolean; foster?: boolean } = {}) {
  const client = await kv();
  if (!client) return;
  // merged categories: with mergedFix, ask the store about every category Negaresh counts products for, then keep only
  // the pages that still link to a merged one; otherwise just take the known ones out of the tree first
  let merged = new Set<number>();
  if (opts.mergedFix) {
    // the store's merge list (one or two requests); the slow probe only when the store can't give it
    const listed = await syncMergedFromStore({ apply: false });
    if (listed === null) {
      const ids = searchCategories('', { hasProducts: true, limit: 1_000_000 }).map(c => wpTermIdOf(c.id)).filter((n): n is number => !!n);
      merged = new Set([...(await knownMerged()), ...(await probeMerged(ids))]);
    } else merged = await knownMerged();
  } else await applyMerged();
  const newest = new Map<string, { resultId: string; createdAt: string }>();
  const results = await listResults();
  const byId = new Map(results.map(r => [r.resultId, r]));
  for (const r of results) {
    // a text held back by QA was never published: the page keeps its last published text
    if (r.qa?.level === 'fail') continue;
    // a category without products is noindex (or merged away): its page is not worth a read and a write
    if (!((getCategory(r.category.id)?.products ?? 0) > 0)) continue;
    const prev = newest.get(r.category.id);
    if (!prev || r.createdAt > prev.createdAt) newest.set(r.category.id, { resultId: r.resultId, createdAt: r.createdAt });
  }
  let queue = [...newest.values()].map(v => v.resultId);
  // only the pages whose links now reach categories made since a store term id (new categories): their parent's
  // subcategory block, their neighbours' sibling block and texts that name them — every other page is unchanged
  if (opts.linkingToSince) {
    const since = opts.linkingToSince;
    const isNew = (id: string) => (wpTermIdOf(id) ?? 0) >= since;
    const keep: string[] = [];
    let step = 0;
    for (const rid of queue) {
      if (++step % 200 === 0) await new Promise(resolve => setImmediate(resolve));
      const r = byId.get(rid);
      if (!r || isNew(r.category.id)) continue;
      const s = structuralLinks(r.category.id, { children: 8, siblings: 4 });
      const targets = [...s.children, ...s.siblings, ...(s.parent ? [s.parent] : []), ...(r.content?.below ? planLinks(r.content.below, r.category.id, 5).map(l => l.target) : [])];
      if (targets.some(t => isNew(t.id))) keep.push(rid);
    }
    queue = keep;
  }
  if (opts.mergedFix) {
    // pages written before a category was taken out still link to it: see the tree as it was, then take them out
    restoreMerged();
    resetLinkDictionary();
    const isMerged = (id: string) => merged.has(wpTermIdOf(id) ?? 0);
    const keep: string[] = [];
    let step = 0;
    for (const rid of queue) {
      if (++step % 200 === 0) await new Promise(resolve => setImmediate(resolve));
      const r = byId.get(rid);
      if (!r || isMerged(r.category.id)) continue;
      const s = structuralLinks(r.category.id, { children: 8, siblings: 4 });
      const targets = [...s.children, ...s.siblings, ...(s.parent ? [s.parent] : []), ...(r.content?.below ? planLinks(r.content.below, r.category.id, 5).map(l => l.target) : [])];
      if (targets.some(t => isMerged(t.id))) keep.push(rid);
    }
    queue = keep;
    await applyMerged(merged);
  }
  // foster: plan links for categories (3+ products) that fewer than 3 texts link to, then refresh only the donor pages
  if (opts.foster) {
    setFoster(new Map());
    const { inbound, withText } = await inboundCounts({ fresh: true });
    const needy = searchCategories('', { hasProducts: true, limit: 1_000_000 })
      .filter(c => c.products >= 3 && (inbound.get(c.id) ?? 0) < 3)
      .sort((a, b) => b.products - a.products)
      .map(c => ({ id: c.id, inbound: inbound.get(c.id) ?? 0 }));
    const linksTo = (donor: string, target: string) => {
      const s = structuralLinks(donor, { children: 8, siblings: 4 });
      return s.parent?.id === target || s.children.some(t => t.id === target) || s.siblings.some(t => t.id === target);
    };
    const donorsOf = (id: string) => fosterDonors(id, withText).filter(d => !linksTo(d, id));
    const plan = planFoster(needy, donorsOf, { want: 3, cap: 4 });
    await saveFoster(plan);
    resetInbound();
    const donors = new Set(plan.keys());
    queue = queue.filter(rid => {
      const r = byId.get(rid);
      return !!r && donors.has(r.category.id);
    });
  }
  await client.set(WORKERS, String(relinkWorkers(concurrency)));
  let target = relinkWorkers(concurrency);
  const poll = setInterval(() => void client.get(WORKERS).then(v => (target = relinkWorkers(Number(v) || undefined))).catch(() => undefined), 15_000);
  const state = { startedAt: new Date().toISOString(), workers: target, total: queue.length, done: 0, updated: 0, same: 0, unpublished: 0, missing: 0, errors: 0, lastErrors: [] as string[] };
  const save = () => client.set(STATE, JSON.stringify(state)).catch(() => undefined);
  await save();
  // writes go to the store's batch endpoint (caravan/v1/category-content: no cache purge per category), 30 at a time
  // and one request at a time; one flush at the end clears the caches and rebuilds the sitemap once.
  // STORE_CATEGORY_CONTENT=off goes back to one wp/v2 write per category.
  const batched = process.env.STORE_CATEGORY_CONTENT !== 'off';
  const pending: Array<{ id: number; description: string }> = [];
  let sending: Promise<void> = Promise.resolve();
  const send = (all = false) => {
    while (pending.length >= 30 || (all && pending.length)) {
      const items = pending.splice(0, 30);
      sending = sending.then(async () => {
        try {
          const r = await storeApiPost<{ saved?: number; unchanged?: number; errors?: unknown[] }>('/category-content', { items });
          // a merged category is not an error: remember it, so it leaves the tree
          const gone = mergedFromErrors(r?.errors);
          if (gone.length) await rememberMerged(gone);
          const errs = (Array.isArray(r?.errors) ? r.errors.length : 0) - gone.length;
          state.missing += gone.length;
          const before = state.updated;
          state.updated += items.length - errs - gone.length;
          // every thousand pages the caches are cleared once, so visitors see the new links before the end
          if (Math.floor(state.updated / 1000) > Math.floor(before / 1000)) await storeApiPost('/category-content/flush', {}).catch(() => undefined);
          if (errs) {
            state.errors += errs;
            state.lastErrors = [`نوشتن گروهی: ${errs} خطا (${JSON.stringify(r.errors).slice(0, 120)})`, ...state.lastErrors].slice(0, 5);
          }
        } catch (error) {
          state.errors += items.length;
          state.lastErrors = [`نوشتن گروهی ناموفق: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`, ...state.lastErrors].slice(0, 5);
        }
      });
    }
  };
  await Promise.all(
    Array.from({ length: 16 }, async (_, slot) => {
      while (queue.length) {
        // a worker above the live count waits (the count can be lowered or raised while running)
        if (slot >= target) {
          await new Promise(resolve => setTimeout(resolve, 5000));
          continue;
        }
        const id = queue.shift()!;
        try {
          const r = await getResult(id);
          if (r && batched) {
            const plan = await relinkPlan(r);
            if (plan.kind === 'write') {
              pending.push({ id: plan.termId, description: plan.html });
              send();
            } else state[plan.kind] += 1;
          } else if (r) state[await relinkCategory(r)] += 1;
        } catch (error) {
          state.errors += 1;
          state.lastErrors = [String(error instanceof Error ? error.message : error).slice(0, 160), ...state.lastErrors].slice(0, 5);
        }
        state.done += 1;
        state.workers = target;
        if (state.done % 25 === 0) await save();
      }
    }),
  );
  clearInterval(poll);
  if (batched) {
    send(true);
    await sending;
    if (state.updated) await storeApiPost('/category-content/flush', {}).catch(() => undefined);
  }
  await save();
  await client.set(RELINK_LAST, new Date().toISOString());
}

/**
 * Pages that could foster a category, best first: siblings with text (starting next to it and wrapping, so the load
 * spreads), then cousins (children of its parent's siblings), then its parent's siblings, then its grandparent.
 */
export function fosterDonors(id: string, withText: Set<string>): string[] {
  const self = getCategory(id);
  if (!self?.parent) return [];
  const parent = getCategory(self.parent);
  if (!parent) return [];
  const out: string[] = [];
  const push = (cid: string) => {
    if (cid !== id && withText.has(cid) && !out.includes(cid)) out.push(cid);
  };
  const sibs = childrenOf(parent);
  const i = Math.max(0, sibs.findIndex(c => c.id === id));
  for (let k = 1; k < sibs.length; k++) push(sibs[(i + k) % sibs.length].id);
  const grand = parent.parent ? getCategory(parent.parent) : undefined;
  const aunts = grand ? childrenOf(grand).filter(c => c.id !== parent.id) : [];
  for (const a of aunts.slice(0, 12)) for (const c of childrenOf(a).slice(0, 6)) push(c.id);
  for (const a of aunts) push(a.id);
  if (grand) push(grand.id);
  return out;
}
