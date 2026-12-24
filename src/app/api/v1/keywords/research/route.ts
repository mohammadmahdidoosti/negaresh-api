/**
 * Keyword research for any topic (not tied to a store category), in the background:
 * POST { seeds: string[] (≤ 300 Suggest queries), serp?: string[] (≤ 60 queries for Google results through Serper) }
 *   → { id }; GET ?id=… → progress, then { suggestions: {query: [..]}, serp: [{q, organic, related, questions}] }.
 * Suggest is asked one query at a time with a pause (as the category research does); results live in memory for 6 h.
 */
import { randomUUID } from 'node:crypto';
import { apiError, requireApiKey } from '@/lib/api/auth';
import { suggest } from '@/lib/content/keywords';
import { serpConfigured, serpFull, type SerpFull } from '@/lib/content/serp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Job { at: number; total: number; done: number; finished: boolean; suggestions: Record<string, string[]>; serp: SerpFull[]; errors: string[] }
const g = globalThis as unknown as { __kwJobs?: Map<string, Job> };
const jobs = (g.__kwJobs ??= new Map());
const clean = (list: unknown, max: number) =>
  Array.isArray(list) ? [...new Set(list.map(x => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(x => x && x.length <= 120))].slice(0, max) : [];

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { seeds?: unknown; serp?: unknown };
  const seeds = clean(body.seeds, 300);
  const serp = serpConfigured() ? clean(body.serp, 60) : [];
  if (!seeds.length && !serp.length) return apiError(400, 'invalid_body', 'seeds یا serp لازم است.');
  for (const [k, j] of jobs) if (Date.now() - j.at > 6 * 3600_000) jobs.delete(k);
  const id = randomUUID();
  const job: Job = { at: Date.now(), total: seeds.length + serp.length, done: 0, finished: false, suggestions: {}, serp: [], errors: [] };
  jobs.set(id, job);
  void (async () => {
    for (const q of seeds) {
      try {
        job.suggestions[q] = await suggest(q);
      } catch (error) {
        job.errors.push(`${q}: ${error instanceof Error ? error.message.slice(0, 80) : ''}`);
        await new Promise(r => setTimeout(r, 5000));
      }
      job.done++;
      await new Promise(r => setTimeout(r, 400));
    }
    for (const q of serp) {
      try {
        job.serp.push(await serpFull(q));
      } catch (error) {
        job.errors.push(`serp ${q}: ${error instanceof Error ? error.message.slice(0, 80) : ''}`);
      }
      job.done++;
    }
    job.finished = true;
  })();
  return Response.json({ ok: true, id, total: job.total });
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const job = jobs.get(new URL(request.url).searchParams.get('id') ?? '');
  if (!job) return apiError(404, 'not_found', 'این پژوهش پیدا نشد (بعد از ۶ ساعت یا ری‌استارت پاک می‌شود).');
  return Response.json({ ok: true, ...job }, { headers: { 'Cache-Control': 'no-store' } });
}
