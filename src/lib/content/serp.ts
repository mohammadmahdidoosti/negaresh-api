/**
 * Google results through Serper (https://serper.dev), for deciding whether two names need one page or two.
 * Needs SERPER_API_KEY in the environment. Results are cached in memory for the process lifetime.
 */
const cache = new Map<string, string[]>();

export function serpConfigured(): boolean {
  return Boolean(process.env.SERPER_API_KEY);
}

export function normUrl(u: string): string {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\./, '') + decodeURI(x.pathname)).replace(/\/+$/, '').toLowerCase();
  } catch {
    return u.toLowerCase();
  }
}

export async function serpTop10(q: string, gl = 'ir', hl = 'fa'): Promise<string[]> {
  const key = `${gl}|${hl}|${q}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': process.env.SERPER_API_KEY ?? '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ q, gl, hl, num: 10 }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Serper ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { organic?: Array<{ link: string }> };
  const urls = (j.organic ?? []).slice(0, 10).map((o) => normUrl(o.link));
  cache.set(key, urls);
  return urls;
}

export function overlap(a: string[], b: string[]): { urls: number; domains: number } {
  const dom = (u: string) => u.split('/')[0];
  const sb = new Set(b);
  const da = new Set(a.map(dom));
  const db = new Set(b.map(dom));
  return { urls: a.filter((u) => sb.has(u)).length, domains: [...da].filter((d) => db.has(d)).length };
}

export interface SerpFull {
  q: string;
  organic: Array<{ title: string; link: string; snippet: string }>;
  related: string[];
  questions: string[];
}

/** One Google result page through Serper with what keyword research needs: results, related searches, People also ask. */
export async function serpFull(q: string, gl = 'ir', hl = 'fa'): Promise<SerpFull> {
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': process.env.SERPER_API_KEY ?? '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ q, gl, hl, num: 10 }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Serper ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as {
    organic?: Array<{ title?: string; link: string; snippet?: string }>;
    relatedSearches?: Array<{ query: string }>;
    peopleAlsoAsk?: Array<{ question: string }>;
  };
  return {
    q,
    organic: (j.organic ?? []).slice(0, 10).map(o => ({ title: o.title ?? '', link: o.link, snippet: (o.snippet ?? '').slice(0, 200) })),
    related: (j.relatedSearches ?? []).map(x => x.query).filter(Boolean),
    questions: (j.peopleAlsoAsk ?? []).map(x => x.question).filter(Boolean),
  };
}
