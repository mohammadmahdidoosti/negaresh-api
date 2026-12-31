import { modelCapabilities, supportedSampling, validateModelCapacity } from "./openrouter";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { reserveAttempt, recordMetadata, finishAttempt, BudgetError, type UsageMetadata } from "./usage-ledger";
import { validateLengthOptions } from "./length";
import { validateInput } from "./text";

export interface ExecutionContext { runId: string; signal?: AbortSignal; }
export function createExecutionContext(signal?: AbortSignal): ExecutionContext { return { runId: randomUUID(), signal }; }
function numericEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${name}`);
  return value;
}

/** Provider-agnostic streaming transport and single-flow entry points. */
import { buildAnalysisSystemPrompt, buildAnalysisUserPrompt } from "./prompt";
import { extractJson, validateEeatAnalysis } from "./analysis";
import { runWritingLoop, type LlmOptions, type WritingStepHandler } from "./refinement";
import type { EeatAnalysis, HumanizeRequest } from "./types";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * OpenRouter provider routing for the calls made inside a scope (a campaign's category), else from the environment:
 * LLM_PROVIDER_ONLY="deepinfra/fp8/flex,deepinfra/fp8" (tested providers only), LLM_PROVIDER_SORT=price.
 */
export interface ProviderPrefs {
  only?: string[];
  /** Try these providers in this order (OpenRouter `order`); used instead of `sort`. */
  order?: string[];
  sort?: "price" | "throughput" | "latency";
  allowFallbacks?: boolean;
}
export const providerScope = new AsyncLocalStorage<ProviderPrefs>();

/**
 * Per-model approved providers: LLM_PROVIDER_ROUTES="deepseek/deepseek-v4-flash-0731=relace/fp4|wafer/us; other/model=x|y".
 * Only that model is routed, in the listed order (first = preferred; OpenRouter's price sort looks at the input price
 * only, while our cost is mostly output); every other model keeps OpenRouter's default routing.
 */
export function routeFor(model: string, raw = process.env.LLM_PROVIDER_ROUTES ?? ""): string[] | undefined {
  for (const part of raw.split(";")) {
    const [m, list] = part.split("=");
    if (m?.trim() && m.trim() === model.trim()) {
      const only = (list ?? "").split("|").map(s => s.trim()).filter(Boolean);
      return only.length ? only : undefined;
    }
  }
  return undefined;
}

/**
 * Live cheapest route per model (owner, 31 Dec 2026): refreshed every 15 minutes in the background from the model's
 * endpoints and our own token mix; the CHEAPEST_TOP cheapest healthy endpoints, in that order. Off with LLM_ROUTE_CHEAPEST=off.
 */
const CHEAPEST_TOP = 6;
const cheapest = new Map<string, { at: number; order: string[]; refreshing?: boolean; table?: unknown }>();
export function cheapestRouteInfo() {
  return Object.fromEntries([...cheapest.entries()].map(([m, v]) => [m, { at: new Date(v.at).toISOString(), order: v.order, table: v.table }]));
}
export async function refreshCheapest(model: string) {
  const { endpointPrices, rankByCost } = await import('./openrouter');
  const { tokenMix } = await import('./usage-ledger');
  const mix = tokenMix(model);
  const seen = new Map(mix.byProvider.map(p => [p.provider, { calls: p.calls, usdPerCall: p.usd / p.calls }]));
  const ranked = rankByCost(await endpointPrices(model), mix, seen);
  const order = [...new Set(ranked.filter(r => r.healthy).map(r => r.tag))].slice(0, CHEAPEST_TOP);
  const observed = new Map(mix.byProvider.map(p => [p.provider, p]));
  cheapest.set(model, {
    at: Date.now(),
    order,
    table: {
      mix: { calls: mix.calls, prompt: Math.round(mix.prompt), completion: Math.round(mix.completion) },
      ranked: ranked.slice(0, 15).map(r => ({ tag: r.tag, name: r.name, perCallUsd: Number(r.perCall.toFixed(7)), listedUsd: Number(r.listed.toFixed(7)), in: r.prompt * 1e6, out: r.completion * 1e6, uptime: r.uptime, healthy: r.healthy, observed: observed.get(r.name) ? { calls: observed.get(r.name)!.calls, usdPerCall: Number((observed.get(r.name)!.usd / observed.get(r.name)!.calls).toFixed(7)) } : undefined })),
    },
  });
  return cheapest.get(model)!;
}
function cheapestFor(model: string): string[] | undefined {
  if (process.env.LLM_ROUTE_CHEAPEST === 'off' || !/openrouter\.ai/.test(process.env.LLM_BASE_URL ?? 'openrouter.ai')) return undefined;
  const hit = cheapest.get(model);
  if (!hit || Date.now() - hit.at > 15 * 60_000) {
    if (!hit?.refreshing) {
      if (hit) hit.refreshing = true;
      else cheapest.set(model, { at: 0, order: [], refreshing: true });
      void refreshCheapest(model).catch(() => {
        const h = cheapest.get(model);
        if (h) h.refreshing = false;
      });
    }
  }
  return hit?.order.length ? hit.order : undefined;
}

export function providerPrefs(model?: string): ProviderPrefs {
  const scoped = providerScope.getStore();
  if (scoped) return scoped;
  const routed = model ? routeFor(model) : undefined;
  if (routed) return { only: routed, order: routed, allowFallbacks: true };
  const live = model ? cheapestFor(model) : undefined;
  if (live) return { only: live, order: live, allowFallbacks: true };
  const only = (process.env.LLM_PROVIDER_ONLY ?? "").split(",").map(s => s.trim()).filter(Boolean);
  const sort = process.env.LLM_PROVIDER_SORT?.trim();
  return { ...(only.length ? { only } : {}), ...(sort === "price" || sort === "throughput" || sort === "latency" ? { sort } : {}) };
}

/** The `provider` object of an OpenRouter request. */
export function providerField(maxInput: number, maxOutput: number, prefs: ProviderPrefs = providerPrefs()) {
  return {
    max_price: { prompt: maxInput, completion: maxOutput },
    require_parameters: true,
    ...(prefs.only?.length ? { only: prefs.only, allow_fallbacks: prefs.allowFallbacks ?? true } : {}),
    ...(prefs.order?.length ? { order: prefs.order } : prefs.sort ? { sort: prefs.sort } : {}),
  };
}

/** Keep streaming until the provider completes; allow one retry for transient failures. */
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1_500;
const MAX_RETRY_AFTER_MS = 30_000;

const DEFAULT_WRITER_MODEL = "google/gemini-3.8-flash";
const DEFAULT_CRITIC_MODEL = "openai/gpt-5.6-luna";
const DEFAULT_REFINER_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const DEFAULT_FALLBACK_MODEL = "deepseek/deepseek-v4.1-flash-1214";

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  writerModel: string;
  criticModel: string;
  refinerModel: string;
  fallbackModel: string;
}

export class HumanizerError extends Error {
  constructor(
    message: string,
    readonly status: number = 502,
  ) {
    super(message);
    this.name = "HumanizerError";
  }
}

class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs: number | null = null,
    readonly provider?: string,
    readonly upstreamThrottled = false,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

function resolveRoleModel(roleValue: string | undefined, shared: string | undefined, fallback: string): string {
  return roleValue?.trim() || shared?.trim() || fallback;
}

/** Read provider config from the environment; null when API_KEY or LLM_BASE_URL is missing. */
export function getLlmConfig(): LlmConfig | null {
  const apiKey = process.env.API_KEY?.trim();
  const baseUrl = process.env.LLM_BASE_URL?.trim();
  if (!apiKey || !baseUrl) return null;
  const shared = process.env.LLM_MODEL?.trim();
  return {
    apiKey,
    baseUrl,
    writerModel: resolveRoleModel(process.env.LLM_WRITER_MODEL, shared, DEFAULT_WRITER_MODEL),
    criticModel: resolveRoleModel(process.env.LLM_CRITIC_MODEL, shared, DEFAULT_CRITIC_MODEL),
    refinerModel: resolveRoleModel(process.env.LLM_REFINER_MODEL, shared, DEFAULT_REFINER_MODEL),
    fallbackModel: resolveRoleModel(process.env.LLM_FALLBACK_MODEL, shared, DEFAULT_FALLBACK_MODEL),
  };
}

function openRouterHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const referer = process.env.OPENROUTER_HTTP_REFERER?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const title = process.env.OPENROUTER_APP_TITLE?.trim() || "Persian Humanizer";
  if (referer) headers["HTTP-Referer"] = referer;
  if (title) headers["X-OpenRouter-Title"] = title;
  return headers;
}

function resolveAttemptModel(config: LlmConfig, requested: string, attempt: number, useFallback = true): string {
  if (useFallback && attempt > 1 && config.fallbackModel && config.fallbackModel !== requested) {
    return config.fallbackModel;
  }
  return requested;
}

/** Short structured log line so failures are diagnosable, not a generic crash. */
function logLlmFailure(scope: string, fields: Record<string, unknown>): void {
  console.error(`[humanizer] ${scope}:`, JSON.stringify(fields));
}

/** Pull the real undici cause out of a wrapped fetch error. */
function extractCause(error: unknown): string {
  if (error instanceof Error && error.cause) {
    const cause = error.cause as { code?: string; message?: string };
    return cause.code ?? cause.message ?? String(error.cause);
  }
  return "";
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = extractCause(error);
  return cause ? `${message} (cause: ${cause})` : message;
}

const RETRYABLE_PATTERN =
  /socket|closed|terminated|other side closed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR|fetch failed|network/i;

/** Retry a dropped stream or a temporary upstream gateway/availability response. */
function isRetryableProviderError(error: unknown): boolean {
  if (error instanceof ProviderHttpError) return [429, 502, 503, 504].includes(error.status) && (error.retryAfterMs === null || error.retryAfterMs <= MAX_RETRY_AFTER_MS);
  if (error instanceof HumanizerError) return false;
  return RETRYABLE_PATTERN.test(describeError(error));
}

function retryDelay(error: unknown): number {
  if (error instanceof ProviderHttpError && error.retryAfterMs !== null) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(RETRY_DELAY_MS, error.retryAfterMs));
  }
  return RETRY_DELAY_MS;
}

/** Map LLM/network failures to a short Persian message for the UI. */
export function formatLlmError(error: unknown): string {
  const message = describeError(error);

  if (/socket|closed|terminated|ECONNRESET|EPIPE|UND_ERR|fetch failed|network|ECONNREFUSED|ENOTFOUND/i.test(message)) {
    return "اتصال به سرور مدل در میانه پاسخ قطع شد. یک بار تلاش مجدد انجام شد اما ناموفق بود — لطفاً دوباره تلاش کنید.";
  }
  if (message.includes("401") || message.includes("403")) {
    return "کلید API نامعتبر است. لطفاً `API_KEY` در `.env.local` را بررسی کنید.";
  }
  if (error instanceof BudgetError) return error.message;
  if (error instanceof ProviderHttpError && error.status === 404) return "مدل انتخاب‌شده یا endpoint سازگار با تنظیمات آن در دسترس نیست؛ تنظیم مدل، پارامترها و محدودیت قیمت را بررسی کنید.";
  if (error instanceof ProviderHttpError && error.status === 402) return "اعتبار قابل استفاده یا سقف هزینه کلید API کافی نیست؛ موجودی حساب و محدودیت همین کلید را بررسی کنید.";
  if (error instanceof ProviderHttpError && error.status === 429) {
    const seconds = Math.ceil((error.retryAfterMs ?? 30_000) / 1000);
    return `سرویس مدل محدودیت درخواست یا سهمیه اعمال کرده است. موجودی حساب این محدودیت را رفع نمی‌کند. حدود ${seconds} ثانیه بعد دوباره امتحان کنید؛ جزئیات محدودیت در گزارش سرور ثبت شده است.`;
  }
  if (error instanceof ProviderHttpError && [502, 503, 504].includes(error.status)) {
    return "سرویس مدل موقتاً شلوغ یا در دسترس نبود. یک بار تلاش مجدد انجام شد؛ لطفاً کمی بعد دوباره امتحان کنید.";
  }
  if (message.includes("empty response")) {
    return "مدل پاسخ خالی برگرداند. لطفاً دوباره تلاش کنید.";
  }

  // the provider's own short reason (already redacted in callLlmOnce) so an unknown refusal can be diagnosed from the job
  if (error instanceof ProviderHttpError) {
    const reason = error.message.replace(/^LLM API responded \d+:\s*/, "").replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]").slice(0, 200);
    return `خطا در ارتباط با سرویس مدل (${error.status}${reason ? `: ${reason}` : ""}). لطفاً دوباره تلاش کنید.`;
  }
  return "خطا در ارتباط با سرویس مدل. لطفاً دوباره تلاش کنید.";
}

function parseApiErrorBody(detail: string): string | null {
  try {
    const parsed = JSON.parse(detail) as { error?: { message?: string } };
    return parsed.error?.message?.trim() || null;
  } catch {
    return null;
  }
}

function providerErrorDetails(detail: string, key: string): { provider?: string; upstream?: string } {
  try {
    const parsed = JSON.parse(detail) as { error?: { metadata?: { provider_name?: string; raw?: unknown } } };
    const metadata = parsed.error?.metadata;
    const raw = metadata?.raw;
    let message: unknown;
    if (typeof raw === 'string') {
      try { const value = JSON.parse(raw); message = value?.error?.message ?? value?.message; }
      catch { message = raw; }
    }
    // Only the diagnostic message, never entire provider bodies or request payloads.
    const clean = typeof message === 'string' ? message.split(key).join('[redacted]').replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 400) : undefined;
    return { provider: metadata?.provider_name, upstream: clean };
  } catch { return {}; }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
}

interface StreamResult {
  content: string;
  finishReason: string | null;
}

/** Accumulate streamed content, including a final SSE line without a newline. */
/** A stream that sends nothing for this long is treated as stalled (the provider keeps the connection open). */
const STREAM_IDLE_MS = Number(process.env.LLM_STREAM_IDLE_MS) || 60_000;
/** One attempt (headers + whole stream) may take at most this long. */
const ATTEMPT_TIMEOUT_MS = Number(process.env.LLM_ATTEMPT_TIMEOUT_MS) || 300_000;

export async function readSseStream(body: ReadableStream<Uint8Array>, onMetadata: (value: UsageMetadata) => void = () => {}, signal?: AbortSignal, idleMs = STREAM_IDLE_MS): Promise<StreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const abort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let seenId: string | undefined;
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  let completed = false;
  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (payload === "[DONE]") { completed = true; return; }
    let parsed: { id?: string; model?: string; provider?: string; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; completion_tokens_details?: { reasoning_tokens?: number } }; error?: { message?: string; code?: number }; choices?: Array<{ finish_reason?: string | null; delta?: { content?: string } }> };
    try { parsed = JSON.parse(payload); } catch { return; }
    const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    if ((parsed.id && parsed.id !== seenId) || parsed.usage || parsed.choices?.[0]?.finish_reason) {
      seenId = parsed.id ?? seenId;
      onMetadata({ generationId: parsed.id, model: parsed.model, provider: parsed.provider,
        promptTokens: finite(parsed.usage?.prompt_tokens), completionTokens: finite(parsed.usage?.completion_tokens),
        reasoningTokens: finite(parsed.usage?.completion_tokens_details?.reasoning_tokens), cost: finite(parsed.usage?.cost),
        finishReason: parsed.choices?.[0]?.finish_reason });
    }
    if (parsed.error) throw new ProviderHttpError(parsed.error.code ?? 502, `LLM stream error: ${parsed.error.message ?? "unknown"}`);
    const choice = parsed.choices?.[0];
    if (typeof choice?.delta?.content === "string") content += choice.delta.content;
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  };
  try {
    while (!completed) {
      signal?.throwIfAborted();
      let idle: ReturnType<typeof setTimeout> | undefined;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          idle = setTimeout(() => reject(new ProviderHttpError(504, `LLM stream stalled: no data for ${Math.round(idleMs / 1000)} s`)), idleMs);
        }),
      ]).finally(() => clearTimeout(idle));
      if (done) {
        consume(buffer + decoder.decode());
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) consume(line);
    }
    signal?.throwIfAborted();
    if (!completed && !finishReason) throw new Error("network stream terminated before completion");
    return { content, finishReason };
  } finally {
    signal?.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** The DeepSeek model every job uses (2026-12-26: older DeepSeek ids are no longer used anywhere). */
export const CURRENT_DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1214';
/** Any older DeepSeek V4 / V4.1 Flash id (from env, a saved campaign or a request) becomes the current one. Pure. */
export function currentModel(model: string): string {
  return /^deepseek\/deepseek-v4(\.1)?-flash(-\d{4})?$/.test(model) ? CURRENT_DEEPSEEK : model;
}

/** One streaming attempt. The caller owns its deadline and cancellation signal. */
async function callLlmOnce(
  messages: Array<{ role: "system" | "user"; content: string }>,
  config: LlmConfig,
  options: LlmOptions,
  model: string,
  context: ExecutionContext,
  attempt: number,
): Promise<string> {
  model = currentModel(model);
  const url = `${config.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const startedAt = Date.now();
  context.signal?.throwIfAborted();
  const openRouter = new URL(config.baseUrl).hostname === 'openrouter.ai';
  const capabilities = openRouter ? await modelCapabilities(model, context.signal) : null;
  const sampling = capabilities ? supportedSampling(capabilities, options.temperature, process.env.LLM_REASONING === 'default') : { temperature: options.temperature };
  const maxInput = options.maxInputPrice ?? numericEnv('LLM_MAX_INPUT_PRICE', 1);
  const maxOutput = options.maxOutputPrice ?? numericEnv('LLM_MAX_OUTPUT_PRICE', 5);
  const inputBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8') + 1024;
  if (capabilities) validateModelCapacity(capabilities, inputBytes, options.maxTokens);
  const reservation = (inputBytes * maxInput + options.maxTokens * maxOutput) / 1_000_000;
  const ledgerId = reserveAttempt(context.runId, options.stage ?? 'writing', attempt, model, reservation);
  // a deadline of its own, so a provider that accepts the request and then goes silent cannot hold a job forever
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new ProviderHttpError(504, `LLM attempt timed out after ${Math.round(ATTEMPT_TIMEOUT_MS / 1000)} s`)), ATTEMPT_TIMEOUT_MS);
  const signal = context.signal ? AbortSignal.any([context.signal, deadline.signal]) : deadline.signal;
  // a retry starts at the next listed provider, in case the first one is the one that stalled
  const prefs = providerPrefs(model);
  const routed = prefs.order?.length && attempt > 1 ? { ...prefs, order: [...prefs.order.slice(1), prefs.order[0]] } : prefs;
  try {
    const response = await fetch(url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        ...openRouterHeaders(),
      },
      body: JSON.stringify({
        model, ...sampling, max_tokens: options.maxTokens,
        stream: true, messages,
        ...(openRouter ? {
          provider: providerField(maxInput, maxOutput, routed),
        } : {}),
      }),
    });
    if (!response.ok || !response.body) {
      const detail = (await response.text().catch(() => "")).split(config.apiKey).join("[redacted]").replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
      const apiMessage = parseApiErrorBody(detail);
      const diagnostic = providerErrorDetails(detail, config.apiKey);
      if (diagnostic.provider) recordMetadata(ledgerId, { provider: diagnostic.provider });
      logLlmFailure("http error", { status: response.status, durationMs: Date.now() - startedAt, ...diagnostic });
      throw new ProviderHttpError(
        response.status,
        `LLM API responded ${response.status}: ${(apiMessage ?? detail).slice(0, 300)}`,
        parseRetryAfter(response.headers.get("retry-after")),
        diagnostic.provider,
        /temporarily rate-limited upstream/i.test(diagnostic.upstream ?? ""),
      );
    }
    const { content, finishReason } = await readSseStream(response.body, metadata => recordMetadata(ledgerId, metadata), signal);
    if (finishReason === "length" && !options.allowTruncated) throw new HumanizerError("پاسخ مدل به سقف طول رسید و کامل نشد. لطفاً متن را کوتاه تر کنید.");
    if (!content.trim() && !options.allowEmpty) throw new Error("LLM API returned an empty response");
    // Do not normalize JSON or strip quotes in the transport layer.
    finishAttempt(ledgerId, "completed", Date.now() - startedAt);
    return content.trim();
  } catch (caught) {
    // our own deadline surfaces as an abort: report it as a retryable 504, not as a cancellation
    const error = deadline.signal.aborted && !context.signal?.aborted ? deadline.signal.reason : caught;
    finishAttempt(ledgerId, context.signal?.aborted ? "canceled" : "failed", Date.now() - startedAt, error instanceof ProviderHttpError ? error.status : undefined);
    context.signal?.throwIfAborted();
    logLlmFailure("fetch failure", { model, durationMs: Date.now() - startedAt, error: describeError(error) });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** One retry for transient failures or short 429 backoff; never retry cancellation. */
async function callLlm(
  messages: Array<{ role: "system" | "user"; content: string }>,
  config: LlmConfig,
  options: LlmOptions,
  context: ExecutionContext,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    context.signal?.throwIfAborted();
    const model = lastError instanceof ProviderHttpError && lastError.status === 429 && !lastError.upstreamThrottled ? options.model : resolveAttemptModel(config, options.model, attempt, options.useFallback !== false);
    try {
      return await callLlmOnce(messages, config, options, model, context, attempt);
    } catch (error) {
      context.signal?.throwIfAborted();
      lastError = error;
      const willRetry = attempt < MAX_ATTEMPTS && isRetryableProviderError(error);
      const nextModel = error instanceof ProviderHttpError && error.status === 429 && !error.upstreamThrottled
        ? options.model : resolveAttemptModel(config, options.model, attempt + 1, options.useFallback !== false);
      logLlmFailure(willRetry ? "retrying" : "giving up", {
        attempt,
        url: `${config.baseUrl.replace(/\/$/, "")}/chat/completions`,
        model,
        ...(willRetry && nextModel !== model ? { nextModel } : {}),
        error: describeError(error),
      });
      if (!willRetry) break;
      await delay(retryDelay(error), undefined, { signal: context.signal });
    }
  }
  throw lastError;
}

/** Single LLM completion for other pipelines (e.g. category content), with the same retries, ledger and caps. */
export async function generateText(
  messages: Array<{ role: "system" | "user"; content: string }>,
  options: LlmOptions,
  context = createExecutionContext(),
): Promise<string> {
  const config = getLlmConfig();
  if (!config) throw new HumanizerError("پیکربندی مدل ناقص است. API_KEY و LLM_BASE_URL را تنظیم کنید.", 503);
  try {
    return await callLlm(messages, config, options, context);
  } catch (error) {
    context.signal?.throwIfAborted();
    if (error instanceof HumanizerError) throw error;
    throw new HumanizerError(formatLlmError(error), error instanceof ProviderHttpError ? error.status : 502);
  }
}

/** Shared writing loop: generate + optional critic + at most one refine. */
/** Optional per-call model overrides (content pipeline experiments); the web tool never passes them. */
export interface RoleModelOverrides {
  writerModel?: string;
  criticModel?: string;
  refinerModel?: string;
}

export async function rewriteText(
  req: HumanizeRequest,
  onStep?: WritingStepHandler,
  context = createExecutionContext(),
  models: RoleModelOverrides = {},
) {
  const invalid = validateInput(req.text) || validateLengthOptions(req.targetWords, req.wordTolerance);
  if (invalid) throw new HumanizerError(invalid, 400);
  const config = getLlmConfig();
  if (!config) {
    throw new HumanizerError(
      "پیکربندی مدل ناقص است. API_KEY و LLM_BASE_URL را در .env.local وارد کنید.",
      503,
    );
  }
  try {
    return await runWritingLoop(
      req,
      (messages, options) => callLlm(messages, config, options, context),
      {
        writerModel: models.writerModel || config.writerModel,
        criticModel: models.criticModel || config.criticModel,
        refinerModel: models.refinerModel || config.refinerModel,
        onStep,
        combinedReview: process.env.LLM_COMBINED_REVIEW !== "false",
        signal: context.signal,
      },
    );
  } catch (error) {
    context.signal?.throwIfAborted();
    if (error instanceof HumanizerError) throw error;
    throw new HumanizerError(formatLlmError(error), error instanceof ProviderHttpError ? error.status : 502);
  }
}

/**
 * Separate structured call: analyze the rewritten text for E-E-A-T gaps,
 * unsourced claims and placeholders. Best-effort: on failure returns null
 * and the rewrite itself is still delivered with a warning.
 */
export async function analyzeEeat(
  rewritten: string,
  req: HumanizeRequest,
  context = createExecutionContext(),
): Promise<EeatAnalysis | null> {
  const config = getLlmConfig();
  if (!config) return null;

  try {
    const raw = await callLlm(
      [
        { role: "system", content: buildAnalysisSystemPrompt(req) },
        {
          role: "user",
          content: buildAnalysisUserPrompt(req, rewritten),
        },
      ],
      config,
      { temperature: 0.2, maxTokens: 2_048, model: config.criticModel, stage: "analysis" },
      context,
    );
    const parsed = extractJson(raw) as Record<string, unknown>;
    if (!parsed || !['gaps', 'unsourcedClaims', 'placeholders'].every(key => Array.isArray(parsed[key]))) throw new Error('Invalid E-E-A-T schema');
    const analysis = validateEeatAnalysis(parsed);
    analysis.unsourcedClaims = analysis.unsourcedClaims.filter((claim) =>
      rewritten.includes(claim.quote),
    );
    analysis.placeholders = analysis.placeholders.filter((placeholder) =>
      rewritten.includes(placeholder.marker),
    );
    return analysis;
  } catch (error) {
    context.signal?.throwIfAborted();
    console.error(
      "[humanizer] E-E-A-T analysis failed:",
      JSON.stringify({ error: describeError(error) }),
    );
    return null;
  }
}
