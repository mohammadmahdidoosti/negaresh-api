/**
 * Google overlap test for many category pairs (the category audit), run on the server from a pair list shipped with
 * the app (data/serp-pairs-<set>.json.gz: [[idA, nameA, idB, nameB], …]). Rule: top-10 shared URLs ≥3 → one page,
 * ≤1 → two pages; at exactly 2 the pair is tested again with «قیمت» before both names (sum ≥4 → one page).
 * Results are kept in Redis per pair, so a restart resumes where it stopped.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { overlap, serpConfigured, serpTop10 } from './serp';
import { kv } from './store';

const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
const RES = (set: string) => `serp:batch:${set}:results`;
const META = (set: string) => `serp:batch:${set}:meta`;
export type SerpPair = [number, string, number, string];
export interface SerpPairResult { i: number; a: number; b: number; shared: number; price?: number; verdict: 'merge' | 'separate'; error?: string }

export function pairsOf(set: string): SerpPair[] {
  if (!/^[a-z0-9-]{1,20}$/.test(set)) throw new Error('نام مجموعه نامعتبر است.');
  return JSON.parse(gunzipSync(readFileSync(join(DATA, `serp-pairs-${set}.json.gz`))).toString('utf8')) as SerpPair[];
}

export function verdictOf(shared: number, price?: number): 'merge' | 'separate' {
  if (shared >= 3) return 'merge';
  if (shared <= 1) return 'separate';
  return (price ?? 0) + shared >= 4 ? 'merge' : 'separate';
}

const running = new Set<string>();

export async function startSerpBatch(set: string, concurrency = 4): Promise<{ total: number; done: number; started: boolean }> {
  if (!serpConfigured()) throw new Error('SERPER_API_KEY تنظیم نشده.');
  const pairs = pairsOf(set);
  const c = await kv();
  if (!c) throw new Error('Redis در دسترس نیست.');
  const done = new Set(Object.keys(await c.hGetAll(RES(set))).map(Number));
  if (running.has(set)) return { total: pairs.length, done: done.size, started: false };
  running.add(set);
  await c.hSet(META(set), { total: String(pairs.length), startedAt: new Date().toISOString(), status: 'running' });
  const todo = pairs.map((p, i) => [i, p] as const).filter(([i]) => !done.has(i));
  void (async () => {
    let next = 0;
    let stopped = false;
    const worker = async () => {
      while (next < todo.length) {
        const [i, [a, an, b, bn]] = todo[next++];
        let r: SerpPairResult;
        try {
          const shared = overlap(await serpTop10(an), await serpTop10(bn)).urls;
          let price: number | undefined;
          if (shared === 2) price = overlap(await serpTop10(`قیمت ${an}`), await serpTop10(`قیمت ${bn}`)).urls;
          r = { i, a, b, shared, ...(price !== undefined ? { price } : {}), verdict: verdictOf(shared, price) };
        } catch (error) {
          r = { i, a, b, shared: -1, verdict: 'separate', error: error instanceof Error ? error.message.slice(0, 120) : String(error) };
          if (/Serper (401|402|403)/.test(r.error ?? '')) { next = todo.length; stopped = true; await c.hSet(META(set), { status: 'stopped', note: r.error! }); return; }
        }
        if (!r.error) await c.hSet(RES(set), String(i), JSON.stringify(r));
      }
    };
    try {
      await Promise.all(Array.from({ length: concurrency }, worker));
      const left = pairs.length - Object.keys(await c.hGetAll(RES(set))).length;
      if (!stopped) await c.hSet(META(set), { status: left ? 'partial' : 'done', finishedAt: new Date().toISOString(), left: String(left) });
    } finally {
      running.delete(set);
    }
  })();
  return { total: pairs.length, done: done.size, started: true };
}

export async function serpBatchStatus(set: string, withResults = false) {
  const c = await kv();
  if (!c) return null;
  const meta = await c.hGetAll(META(set));
  const res = await c.hGetAll(RES(set));
  const results = Object.values(res).map(v => JSON.parse(v) as SerpPairResult);
  return {
    set, ...meta, running: running.has(set), done: results.length,
    merge: results.filter(r => r.verdict === 'merge').length,
    ...(withResults ? { results: results.sort((x, y) => x.i - y.i) } : {}),
  };
}
