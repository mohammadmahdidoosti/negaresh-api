/**
 * GET  /api/v1/services/drafts?id=<post id> — one service page as the store holds it (read-only).
 * POST /api/v1/services/drafts { action: "preview" | "draft", service, keywords, partCategories?, cities?, onsite?,
 *   reviewer?, prices?, notes?, slug?, parent?, words?, id? }   (id = rewrite that existing draft)
 * - preview: the service page (text, FAQ, meta, REST payload, QA) without writing anything.
 * - draft:   the same page saved as a DRAFT `cs_service` in the store (refused when QA fails). Nothing is published.
 */
import { requireApiKey } from '@/lib/api/auth';
import { draft, inspect, preview, type ServiceInput } from '@/lib/content/services';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 600;

const fail = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status });

const list = (v: unknown, max: number) => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean).slice(0, max) : []);

function parseServiceInput(b: Record<string, unknown>): ServiceInput | string {
  if (typeof b.service !== 'string' || !b.service.trim()) return 'service لازم است.';
  const keywords = Array.isArray(b.keywords)
    ? b.keywords
        .map(k => (typeof k === 'string' ? { q: k } : k && typeof k === 'object' ? { q: String((k as { q?: unknown }).q ?? ''), volume: Number((k as { volume?: unknown }).volume) || undefined, intent: typeof (k as { intent?: unknown }).intent === 'string' ? String((k as { intent?: unknown }).intent) : undefined } : { q: '' }))
        .filter(k => k.q.trim())
        .slice(0, 60)
    : [];
  if (!keywords.length) return 'keywords لازم است.';
  const prices = Array.isArray(b.prices)
    ? b.prices
        .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
        .map(p => ({ job: String(p.job ?? '').trim(), range: String(p.range ?? '').trim(), note: p.note ? String(p.note).trim() : undefined }))
        .filter(p => p.job && p.range)
        .slice(0, 20)
    : [];
  return {
    service: b.service,
    keywords,
    partCategories: list(b.partCategories, 6),
    cities: list(b.cities, 40),
    onsite: b.onsite === true,
    reviewer: typeof b.reviewer === 'string' ? b.reviewer : undefined,
    prices,
    notes: typeof b.notes === 'string' ? b.notes.slice(0, 3000) : undefined,
    slug: typeof b.slug === 'string' ? b.slug : undefined,
    parent: Number(b.parent) > 0 ? Number(b.parent) : undefined,
    id: Number(b.id) > 0 ? Number(b.id) : undefined,
    clusters: Array.isArray(b.clusters)
      ? b.clusters
          .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
          .map(c => ({ name: String(c.name ?? '').trim(), url: String(c.url ?? '').trim(), covers: String(c.covers ?? '').trim() }))
          .filter(c => c.name && /^https?:\/\//.test(c.url))
          .slice(0, 12)
      : undefined,
    pillar: b.pillar && typeof b.pillar === 'object' && typeof (b.pillar as { url?: unknown }).url === 'string' && /^https?:\/\//.test(String((b.pillar as { url?: unknown }).url))
      ? { name: String((b.pillar as { name?: unknown }).name ?? '').trim(), url: String((b.pillar as { url?: unknown }).url) }
      : undefined,
    words: Number(b.words) || undefined,
  };
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!(id > 0)) return fail(400, 'bad_request', 'id لازم است.');
  try {
    return Response.json({ ok: true, page: await inspect(id) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return fail(502, 'inspect_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const input = parseServiceInput(body);
  if (typeof input === 'string') return fail(400, 'bad_request', input);
  try {
    if (body.action === 'preview') return Response.json({ ok: true, ...(await preview(input)) });
    if (body.action === 'draft') return Response.json({ ok: true, ...(await draft(input)) });
    return fail(400, 'unknown_action', 'action باید preview یا draft باشد.');
  } catch (error) {
    return fail(502, 'service_failed', error instanceof Error ? error.message : String(error));
  }
}
