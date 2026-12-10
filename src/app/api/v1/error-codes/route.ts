/**
 * Error-code data for the store's error finder (developer doc section 13).
 *
 *   GET  /api/v1/error-codes?device=boiler&brand=butane   → the store's current list
 *   POST /api/v1/error-codes { items: ErrorCode[] }      → validated, then sent to the store
 *
 * The store only shows codes that carry `reviewed_at` (a technician checked them), so
 * unreviewed rows can be stored safely; send `reviewed_at` only after a real review.
 */
import { requireApiKey } from '@/lib/api/auth';
import { wpGet, wpSend } from '@/lib/content/wp';
import { cleanErrorCode, slug, type ErrorCodeItem } from '@/lib/content/errorCodes';

export const dynamic = 'force-dynamic';

const fail = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status });
export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const u = new URL(request.url);
  const q = new URLSearchParams();
  for (const k of ['device', 'brand']) if (slug(u.searchParams.get(k))) q.set(k, slug(u.searchParams.get(k)));
  const r = await wpGet<unknown>(`/wp-json/cs/v1/error-codes?${q}`);
  if (!r.data) return fail(502, 'store_error', r.error ?? `store ${r.status}`);
  return Response.json({ ok: true, data: r.data }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { items?: unknown };
  const raw = Array.isArray(body.items) ? body.items : [];
  if (!raw.length || raw.length > 300) return fail(400, 'bad_items', 'items باید ۱ تا ۳۰۰ ردیف باشد');
  const items: ErrorCodeItem[] = [];
  const errors: string[] = [];
  for (const x of raw) {
    const c = cleanErrorCode((x ?? {}) as Record<string, unknown>);
    if (c.item) items.push(c.item); else errors.push(c.error!);
  }
  if (errors.length) return fail(400, 'invalid', errors.slice(0, 10).join(' | '));
  const r = await wpSend<unknown>('/wp-json/cs/v1/error-codes', { items });
  if (r.status >= 300 || !r.data) return fail(502, 'store_error', r.error ?? `store ${r.status}`);
  return Response.json({ ok: true, sent: items.length, reviewed: items.filter(i => i.reviewed_at).length, store: r.data });
}
