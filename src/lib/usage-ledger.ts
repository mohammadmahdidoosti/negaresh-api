/** Server-only accounting. No prompts, article text, keys, or public API are stored here. */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface UsageMetadata {
  generationId?: string;
  model?: string;
  provider?: string;
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  cost?: number;
  finishReason?: string | null;
}

export class BudgetError extends Error {}

/**
 * One connection per process (opening the file, re-running the schema and closing it on every call blocked the
 * event loop under load). WAL + synchronous=NORMAL: a crash can lose the last few rows, never corrupt the file.
 */
let shared: { path: string; db: DatabaseSync } | undefined;
function database() {
  const path = resolve(process.env.LLM_USAGE_DB || '.local/usage.sqlite');
  if (shared?.path === path) return shared.db;
  const publicRelative = relative(resolve('public'), path);
  if (publicRelative !== '..' && !publicRelative.startsWith(`..${sep}`) && !isAbsolute(publicRelative)) {
    throw new Error('LLM_USAGE_DB must be outside public/');
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, stage TEXT NOT NULL, attempt INTEGER NOT NULL,
      requested_model TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT,
      state TEXT NOT NULL, reserved_usd REAL NOT NULL, cost_usd REAL,
      generation_id TEXT, actual_model TEXT, provider TEXT, prompt_tokens INTEGER,
      completion_tokens INTEGER, reasoning_tokens INTEGER, finish_reason TEXT,
      http_status INTEGER, duration_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS attempts_run_id ON attempts(run_id);`);
  if (shared) {
    try { shared.db.close(); } catch { /* already closed */ }
  }
  shared = { path, db };
  return db;
}

export function reserveAttempt(runId: string, stage: string, attempt: number, model: string, reserve: number) {
  if (!Number.isFinite(reserve) || reserve < 0) throw new BudgetError('Invalid usage reservation');
  const db = database();
  let open = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    open = true;
    const configured = process.env.LLM_BUDGET_USD?.trim();
    const limit = configured ? Number(configured) : null;
    if (limit !== null && (!Number.isFinite(limit) || limit < 0)) throw new BudgetError('Invalid LLM_BUDGET_USD');
    // the whole-history sum is needed only for a budget limit; without one it was a full scan on every call
    const row = limit === null ? { committed: 0 } : (db.prepare('SELECT COALESCE(SUM(COALESCE(cost_usd, reserved_usd)),0) AS committed FROM attempts').get() as { committed: number });
    if (limit !== null && row.committed + reserve > limit) {
      throw new BudgetError('بودجه داخلی درخواست‌ها کافی نیست؛ ثبت هزینه‌ها را در سرور بررسی کنید.');
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO attempts (id,run_id,stage,attempt,requested_model,started_at,state,reserved_usd)
      VALUES (?,?,?,?,?,?,'pending',?)`).run(id, runId, stage, attempt, model, new Date().toISOString(), reserve);
    db.exec('COMMIT');
    open = false;
    return id;
  } catch (error) {
    if (open) db.exec('ROLLBACK');
    throw error;
  }
}

export function recordMetadata(id: string, metadata: UsageMetadata) {
  const db = database();
  db.prepare(`UPDATE attempts SET generation_id=COALESCE(?,generation_id), actual_model=COALESCE(?,actual_model),
    provider=COALESCE(?,provider), prompt_tokens=COALESCE(?,prompt_tokens), completion_tokens=COALESCE(?,completion_tokens),
    reasoning_tokens=COALESCE(?,reasoning_tokens), cost_usd=COALESCE(?,cost_usd), finish_reason=COALESCE(?,finish_reason) WHERE id=?`)
    .run(metadata.generationId ?? null, metadata.model ?? null, metadata.provider ?? null, metadata.promptTokens ?? null,
      metadata.completionTokens ?? null, metadata.reasoningTokens ?? null, metadata.cost ?? null, metadata.finishReason ?? null, id);
}

export function finishAttempt(id: string, outcome: string, duration: number, status?: number) {
  const db = database();
  // HTTP rejections without a generation are unbilled. Interrupted generations retain their reservation.
  db.prepare(`UPDATE attempts SET state=?,ended_at=?,duration_ms=?,http_status=?,
    cost_usd=CASE WHEN ? IN (400,401,402,403,404,413,422,429) AND generation_id IS NULL THEN COALESCE(cost_usd,0) ELSE cost_usd END WHERE id=?`)
    .run(outcome, new Date().toISOString(), duration, status ?? null, status ?? null, id);
}

export function usageSummary(runId?: string) {
  const db = database();
  return db.prepare(`SELECT COUNT(*) AS attempts, COALESCE(SUM(cost_usd),0) AS knownCostUsd,
    COALESCE(SUM(CASE WHEN cost_usd IS NULL THEN reserved_usd ELSE 0 END),0) AS unsettledReserveUsd,
    COALESCE(SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END),0) AS unsettledAttempts,
    COALESCE(SUM(prompt_tokens),0) AS promptTokens, COALESCE(SUM(completion_tokens),0) AS completionTokens,
    COALESCE(SUM(reasoning_tokens),0) AS reasoningTokens FROM attempts ${runId ? 'WHERE run_id=?' : ''}`)
    .get(...(runId ? [runId] : []));
}

/** Cost per stage and model for one run (content pipeline reporting). */
export function usageByStage(runId: string) {
  const db = database();
  return db.prepare(`SELECT stage, COALESCE(actual_model, requested_model) AS model, COUNT(*) AS calls,
    COALESCE(SUM(cost_usd),0) AS usd, COALESCE(SUM(prompt_tokens),0) AS promptTokens,
    COALESCE(SUM(completion_tokens),0) AS completionTokens, COALESCE(SUM(reasoning_tokens),0) AS reasoningTokens,
    GROUP_CONCAT(COALESCE(finish_reason,'?')) AS finish FROM attempts WHERE run_id=? GROUP BY stage, model ORDER BY usd DESC`)
    .all(runId) as Array<{ stage: string; model: string; calls: number; usd: number; promptTokens: number; completionTokens: number; reasoningTokens: number; finish: string }>;
}

export function unsettledGenerations() {
  const db = database();
  return db.prepare('SELECT id,generation_id FROM attempts WHERE cost_usd IS NULL AND generation_id IS NOT NULL').all() as Array<{ id: string; generation_id: string }>;
}

/** Our real token mix for a model (average prompt / completion tokens per call), and what each provider actually cost. */
export function tokenMix(model: string, hours = 24) {
  const db = database();
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const mix = db.prepare(`SELECT COUNT(*) AS calls, AVG(prompt_tokens) AS prompt, AVG(completion_tokens) AS completion FROM attempts
    WHERE COALESCE(actual_model, requested_model) LIKE ? AND started_at >= ? AND prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL`)
    .get(`${model}%`, since) as { calls: number; prompt: number | null; completion: number | null };
  const byProvider = db.prepare(`SELECT provider, COUNT(*) AS calls, SUM(cost_usd) AS usd, SUM(prompt_tokens) AS prompt, SUM(completion_tokens) AS completion FROM attempts
    WHERE COALESCE(actual_model, requested_model) LIKE ? AND started_at >= ? AND provider IS NOT NULL AND cost_usd IS NOT NULL GROUP BY provider ORDER BY calls DESC`)
    .all(`${model}%`, since) as Array<{ provider: string; calls: number; usd: number; prompt: number; completion: number }>;
  return { calls: mix.calls, prompt: mix.prompt ?? 0, completion: mix.completion ?? 0, byProvider };
}
