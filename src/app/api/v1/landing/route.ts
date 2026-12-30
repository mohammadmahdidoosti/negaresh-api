/**
 * Dealer / maker landing pages. GET ?kind=brand|maker&id=term_id: what the store has for the page.
 * POST { kind, id, name, products?, dry? }: write its text, FAQ and SEO fields (dry: only generate and check).
 */
import { requireApiKey } from '@/lib/api/auth';
import { readLanding, writeLanding, type LandingKind } from '@/lib/content/landing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const kindOf = (v: unknown): LandingKind | null => (v === 'brand' || v === 'maker' ? v : null);

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const u = new URL(request.url);
  const kind = kindOf(u.searchParams.get('kind'));
  const id = Number(u.searchParams.get('id'));
  if (!kind || !(id > 0)) return Response.json({ ok: false, error: 'kind و id لازم است.' }, { status: 400 });
  const r = await readLanding(kind, id);
  return Response.json({ ok: r.status === 200, status: r.status, data: r.data, error: r.error });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as { kind?: string; id?: number; name?: string; products?: string[]; dry?: boolean };
  const kind = kindOf(b.kind);
  if (!kind || !(Number(b.id) > 0) || !b.name) return Response.json({ ok: false, error: 'kind، id و name لازم است.' }, { status: 400 });
  try {
    return Response.json({ ok: true, ...(await writeLanding(kind, Number(b.id), b.name, { products: Array.isArray(b.products) ? b.products.map(String) : undefined, dry: b.dry === true })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
