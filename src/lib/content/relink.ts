/**
 * Runs the internal links refresh over every category with content (newest result per category), in the
 * background, several at a time (CONTENT_RELINK_CONCURRENCY, default 8; a run can ask for its own, up to 16). Status in Redis («relink:state»); weekly from the daily schedule.
 */
import { relinkCategory } from './publish';
import { getResult, kv, listResults } from './store';
import { getCategory } from './taxonomy';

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
export async function startRelink(concurrency?: number): Promise<boolean> {
  if (flag.running) return false;
  const client = await kv();
  if (!client || !(await client.set(LOCK, '1', { NX: true, EX: 600 }))) return false;
  flag.running = true;
  const renew = setInterval(() => void client.expire(LOCK, 600).catch(() => undefined), 120_000);
  void runRelink(concurrency).finally(() => {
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

async function runRelink(concurrency?: number) {
  const client = await kv();
  if (!client) return;
  const newest = new Map<string, { resultId: string; createdAt: string }>();
  for (const r of await listResults()) {
    // a text held back by QA was never published: the page keeps its last published text
    if (r.qa?.level === 'fail') continue;
    // a category without products is noindex (or merged away): its page is not worth a read and a write
    if (!((getCategory(r.category.id)?.products ?? 0) > 0)) continue;
    const prev = newest.get(r.category.id);
    if (!prev || r.createdAt > prev.createdAt) newest.set(r.category.id, { resultId: r.resultId, createdAt: r.createdAt });
  }
  const queue = [...newest.values()].map(v => v.resultId);
  await client.set(WORKERS, String(relinkWorkers(concurrency)));
  let target = relinkWorkers(concurrency);
  const poll = setInterval(() => void client.get(WORKERS).then(v => (target = relinkWorkers(Number(v) || undefined))).catch(() => undefined), 15_000);
  const state = { startedAt: new Date().toISOString(), workers: target, total: queue.length, done: 0, updated: 0, same: 0, unpublished: 0, missing: 0, errors: 0, lastErrors: [] as string[] };
  const save = () => client.set(STATE, JSON.stringify(state)).catch(() => undefined);
  await save();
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
          if (r) state[await relinkCategory(r)] += 1;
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
  await save();
  await client.set(RELINK_LAST, new Date().toISOString());
}
