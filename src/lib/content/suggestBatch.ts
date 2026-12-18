/**
 * Bulk Google Suggest (depth 1) for the category-name seeds in data/kw-seeds-b.json — the server's half of the
 * site-wide keyword research (the other half runs in the owner's Google Sheet). One request at a time with a pause,
 * longer pauses when Google refuses, progress and results in Redis so a restart or redeploy resumes where it stopped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { kv } from './store';

const DATA = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
/** Seed sets: «b» = round 1 (category names, server half), «c» = round 2 (depth 2, server part), «d» = round 2 leftovers the sheet could not finish, «e» = question words (چیست، چطور، تعمیر، فرق، بهترین) for categories with few questions. */
export const SETS = ['b', 'c', 'd', 'e'] as const;
export type SetName = (typeof SETS)[number];
const keysOf = (set: SetName) => ({ state: `kw${set}:state`, cursor: `kw${set}:cursor`, res: `kw${set}:res`, stats: `kw${set}:stats` });
const GAP_MS = Number(process.env.SUGGEST_BATCH_GAP_MS ?? 700);

type Seed = [group: string, seed: string];
const g = globalThis as { __kwSeeds?: Partial<Record<SetName, Seed[]>>; __kwRunning?: Partial<Record<SetName, boolean>> };

export const norm = (s: string) => (s || '').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ' ').replace(/\s+/g, ' ').trim();

/** A seed file is either [[group, seed], …] or a plain list of queries (the group is then the row number). */
function seeds(set: SetName): Seed[] {
  g.__kwSeeds ??= {};
  if (!g.__kwSeeds[set]) {
    const raw = JSON.parse(readFileSync(join(DATA, `kw-seeds-${set}.json`), 'utf8')) as (Seed | string)[];
    g.__kwSeeds[set] = raw.map((r, i) => (typeof r === 'string' ? [String(i), r] : r));
  }
  return g.__kwSeeds[set]!;
}

async function suggestOnce(q: string): Promise<string[]> {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&hl=fa&gl=ir&ie=utf-8&oe=utf-8&q=${encodeURIComponent(norm(q))}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw Object.assign(new Error(`Suggest HTTP ${res.status}`), { status: res.status });
  const data = (await res.json()) as [string, string[]];
  return (Array.isArray(data?.[1]) ? data[1] : []).map(norm).filter(Boolean);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface BatchStatus {
  state: string;
  cursor: number;
  total: number;
  done: number;
  withSuggestions: number;
  failures: number;
  lastError?: string;
  updatedAt?: string;
}

export async function batchStatus(set: SetName = 'b'): Promise<BatchStatus> {
  const K = keysOf(set);
  const client = await kv();
  const total = seeds(set).length;
  if (!client) return { state: 'no-redis', cursor: 0, total, done: 0, withSuggestions: 0, failures: 0 };
  const [state, cursor, stats] = await Promise.all([client.get(K.state), client.get(K.cursor), client.get(K.stats)]);
  const s = stats ? (JSON.parse(stats) as Partial<BatchStatus>) : {};
  return {
    state: state ?? 'idle',
    cursor: Number(cursor ?? 0),
    total,
    done: Number(cursor ?? 0),
    withSuggestions: s.withSuggestions ?? 0,
    failures: s.failures ?? 0,
    lastError: s.lastError,
    updatedAt: s.updatedAt,
  };
}

/** The worker loop. Only one runs per process; the state key lets a restarted process pick the job up again. */
async function run(set: SetName): Promise<void> {
  g.__kwRunning ??= {};
  if (g.__kwRunning[set]) return;
  g.__kwRunning[set] = true;
  const K = keysOf(set);
  try {
    const client = await kv();
    if (!client) return;
    const list = seeds(set);
    const st = await batchStatus(set);
    let i = st.cursor;
    let withSuggestions = st.withSuggestions;
    let failures = st.failures;
    let streak = 0;
    let lastError: string | undefined;
    while (i < list.length) {
      if ((await client.get(K.state)) !== 'running') return;
      const [group, seed] = list[i];
      let out: string[] | null = null;
      for (let k = 0; k < 4 && out === null; k++) {
        try {
          out = await suggestOnce(seed);
        } catch (error) {
          lastError = String((error as Error).message).slice(0, 120);
          await sleep(3000 + 5000 * k);
        }
      }
      if (out === null) {
        failures++;
        streak++;
        // Google is refusing: back off hard instead of hammering (10 min, then retry the same seed).
        if (streak >= 3) {
          await client.set(K.stats, JSON.stringify({ withSuggestions, failures, lastError: `مکث: ${lastError}`, updatedAt: new Date().toISOString() }));
          await sleep(10 * 60_000);
          streak = 0;
          continue;
        }
      } else {
        streak = 0;
        if (out.length) withSuggestions++;
        await client.hSet(K.res, String(i), JSON.stringify([group, seed, out]));
      }
      i++;
      await client.set(K.cursor, String(i));
      if (i % 20 === 0 || i === list.length) {
        await client.set(K.stats, JSON.stringify({ withSuggestions, failures, lastError, updatedAt: new Date().toISOString() }));
      }
      await sleep(GAP_MS);
    }
    await client.set(K.stats, JSON.stringify({ withSuggestions, failures, lastError, updatedAt: new Date().toISOString() }));
    await client.set(K.state, 'done');
    // Start the next set waiting in line, so two sets never hit Google at the same time.
    for (const next of SETS) {
      if (next !== set && (await client.get(keysOf(next).state)) === 'queued') {
        await client.set(keysOf(next).state, 'running');
        setTimeout(() => void run(next), 1000);
        break;
      }
    }
  } catch (error) {
    console.error('[suggest-batch]', error);
  } finally {
    g.__kwRunning[set] = false;
  }
}

export async function startBatch(fresh = false, set: SetName = 'b'): Promise<BatchStatus> {
  const K = keysOf(set);
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  if (fresh) await client.del([K.cursor, K.res, K.stats]);
  await client.set(K.state, 'running');
  void run(set);
  return batchStatus(set);
}

/** Put a set in line: it starts by itself when the running set finishes (or now, if nothing is running). */
export async function queueBatch(set: SetName): Promise<BatchStatus> {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const busy = await Promise.all(SETS.filter(x => x !== set).map(async x => (await client.get(keysOf(x).state)) === 'running'));
  if (!busy.some(Boolean)) return startBatch(true, set);
  await client.del([keysOf(set).cursor, keysOf(set).res, keysOf(set).stats]);
  await client.set(keysOf(set).state, 'queued');
  return batchStatus(set);
}

export async function stopBatch(set: SetName = 'b'): Promise<BatchStatus> {
  const client = await kv();
  if (client) await client.set(keysOf(set).state, 'stopped');
  return batchStatus(set);
}

/** Resume after a restart (called from instrumentation). */
export async function resumeBatchIfRunning(): Promise<void> {
  const client = await kv();
  if (!client) return;
  for (const set of SETS) if ((await client.get(keysOf(set).state)) === 'running') void run(set);
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** CSV in the same columns as the sheet's «Suggest» tab: group, seed, parent query, depth, suggestion. */
export async function exportCsv(set: SetName = 'b'): Promise<string> {
  const K = keysOf(set);
  const client = await kv();
  const lines = ['گروه,کلمه‌ی اولیه,کلمه‌ی جستجوشده (والد),عمق,پیشنهاد گوگل'];
  if (!client) return lines.join('\n');
  const all = await client.hGetAll(K.res);
  const keys = Object.keys(all).map(Number).sort((a, b) => a - b);
  for (const k of keys) {
    const [group, seed, out] = JSON.parse(all[String(k)]) as [string, string, string[]];
    if (!out.length) lines.push([group, seed, seed, '1', ''].map(csvCell).join(','));
    for (const s of out) lines.push([group, seed, seed, '1', s].map(csvCell).join(','));
  }
  return '﻿' + lines.join('\n');
}

/** A single-use download link for one set's CSV (valid 30 minutes), so the file can be fetched without the API key. */
export async function exportToken(set: SetName): Promise<string> {
  const client = await kv();
  if (!client) throw new Error('Redis در دسترس نیست.');
  const token = randomBytes(24).toString('hex');
  await client.set(`kwexport:${token}`, set, { EX: 30 * 60 });
  return token;
}

/** The set a token was issued for, consuming the token; null when it is unknown or expired. */
export async function redeemExportToken(token: string): Promise<SetName | null> {
  if (!/^[a-f0-9]{48}$/.test(token)) return null;
  const client = await kv();
  if (!client) return null;
  const set = await client.getDel(`kwexport:${token}`);
  return set && SETS.includes(set as SetName) ? (set as SetName) : null;
}
