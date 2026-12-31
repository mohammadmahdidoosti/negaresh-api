/** Resolve current model capabilities before sending strict provider-routing filters. */
export interface ModelCapabilities {
  id: string;
  supported_parameters: string[];
  context_length?: number;
  top_provider?: { max_completion_tokens?: number | null; context_length?: number | null };
  reasoning?: { mandatory?: boolean; supported_efforts?: string[] };
}
let catalog: { expires: number; models: ModelCapabilities[] } | undefined;

export async function modelCapabilities(model: string, signal?: AbortSignal): Promise<ModelCapabilities> {
  if (!catalog || Date.now() >= catalog.expires) {
    const response = await fetch('https://openrouter.ai/api/v1/models', {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`OpenRouter model catalog unavailable (${response.status})`);
    const body = await response.json() as { data?: ModelCapabilities[] };
    if (!Array.isArray(body.data)) throw new Error('Invalid OpenRouter model catalog');
    catalog = { expires: Date.now() + 300_000, models: body.data };
  }
  const found = catalog.models.find(item => item.id === model);
  if (!found || !Array.isArray(found.supported_parameters)) throw new Error(`Configured OpenRouter model unavailable: ${model}`);
  // top_provider is one endpoint, often the cheapest with the smallest output cap; the widest endpoint decides
  const cap = found.top_provider?.max_completion_tokens;
  if (typeof cap === 'number' && cap > 0 && cap < 16_000) {
    const widest = await widestOutput(model, signal).catch(() => undefined);
    if (widest !== undefined) return { ...found, top_provider: { ...found.top_provider, max_completion_tokens: widest } };
  }
  return found;
}

const widestCache = new Map<string, { expires: number; value: number | null }>();
/** The largest output any live endpoint of the model accepts (null = an endpoint without a cap). */
export async function widestOutput(model: string, signal?: AbortSignal): Promise<number | null> {
  const hit = widestCache.get(model);
  if (hit && Date.now() < hit.expires) return hit.value;
  const response = await fetch(`https://openrouter.ai/api/v1/models/${model.split('/').map(encodeURIComponent).join('/')}/endpoints`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`OpenRouter endpoints unavailable (${response.status})`);
  const body = await response.json() as { data?: { endpoints?: Array<{ max_completion_tokens?: number | null; status?: number }> } };
  const value = widestOf(body.data?.endpoints ?? []);
  widestCache.set(model, { expires: Date.now() + 300_000, value });
  return value;
}

export function widestOf(endpoints: Array<{ max_completion_tokens?: number | null; status?: number }>): number | null {
  const live = endpoints.filter(e => e.status === undefined || e.status === 0);
  if (!live.length) throw new Error('no live endpoints');
  if (live.some(e => e.max_completion_tokens == null || e.max_completion_tokens <= 0)) return null;
  return Math.max(...live.map(e => e.max_completion_tokens as number));
}

export function supportedSampling(capabilities: ModelCapabilities, temperature: number, reasoningDefault = false) {
  const supports = new Set(capabilities.supported_parameters);
  return {
    ...(supports.has('temperature') ? { temperature } : {}),
    ...(supports.has('reasoning') && !reasoningDefault ? {
      reasoning: capabilities.reasoning?.mandatory
        ? (capabilities.reasoning.supported_efforts?.includes('low') ? { effort: 'low' } : { enabled: true })
        : { enabled: false },
    } : {}),
  };
}

/** UTF-8 bytes are a conservative admission estimate, not a model tokenizer. */
export function validateModelCapacity(capabilities: ModelCapabilities, inputBytes: number, outputTokens: number) {
  // modelCapabilities already replaced a small top_provider cap with the widest live endpoint's
  const outputLimit = capabilities.top_provider?.max_completion_tokens;
  if (typeof outputLimit === 'number' && outputLimit > 0 && outputTokens > outputLimit) {
    throw new Error('سقف خروجی مدل برای این طول مقاله کافی نیست؛ مدل با ظرفیت خروجی بیشتر انتخاب کنید.');
  }
  if (typeof capabilities.context_length === 'number' && capabilities.context_length > 0 && inputBytes + outputTokens > capabilities.context_length) {
    throw new Error('متن و زمینه از ظرفیت محافظه‌کارانه مدل بیشتر است؛ ورودی را کوتاه کنید یا مدل بزرگ‌تری انتخاب کنید.');
  }
}

/**
 * Live cheapest routing (owner, 31 Dec 2026): providers ranked by what one of OUR calls would cost there —
 * input price × our average input tokens + output price × our average output tokens (our cost is mostly output,
 * so OpenRouter's own price sort, which looks at input, picks wrong). Prices come from the model's live endpoints.
 */
export interface EndpointPrice { tag: string; name: string; prompt: number; completion: number; cacheRead: number; uptime?: number }

export async function endpointPrices(model: string, signal?: AbortSignal): Promise<EndpointPrice[]> {
  const response = await fetch(`https://openrouter.ai/api/v1/models/${model.split('/').map(encodeURIComponent).join('/')}/endpoints`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`OpenRouter endpoints unavailable (${response.status})`);
  type E = { tag?: string; provider_name?: string; status?: number; uptime_last_30m?: number | null; pricing?: { prompt?: string; completion?: string; input_cache_read?: string } };
  const body = await response.json() as { data?: { endpoints?: E[] } };
  return (body.data?.endpoints ?? [])
    .filter(e => e.tag && (e.status === undefined || e.status === 0))
    .map(e => ({ tag: e.tag!, name: e.provider_name ?? e.tag!, prompt: Number(e.pricing?.prompt ?? NaN), completion: Number(e.pricing?.completion ?? NaN), cacheRead: Number(e.pricing?.input_cache_read ?? 0) || 0, ...(typeof e.uptime_last_30m === 'number' ? { uptime: e.uptime_last_30m } : {}) }))
    .filter(e => Number.isFinite(e.prompt) && Number.isFinite(e.completion));
}

/**
 * Endpoints cheapest first for our token mix; unhealthy ones (uptime under 90 %) go last. Where we have at least
 * 50 of our own calls on a provider in the last day, what it really charged us per call wins over its price list
 * (some bill more than they post, e.g. reasoning tokens). Pure.
 */
export function rankByCost(endpoints: EndpointPrice[], mix: { prompt: number; completion: number }, observed: Map<string, { calls: number; usdPerCall: number }> = new Map()) {
  const inT = mix.prompt > 0 ? mix.prompt : 1000;
  const outT = mix.completion > 0 ? mix.completion : 1000;
  return endpoints
    .map(e => {
      const listed = e.prompt * inT + e.completion * outT;
      const seen = observed.get(e.name);
      return { ...e, listed, perCall: seen && seen.calls >= 50 ? seen.usdPerCall : listed, healthy: e.uptime === undefined || e.uptime >= 90 };
    })
    .sort((a, b) => Number(b.healthy) - Number(a.healthy) || a.perCall - b.perCall);
}
