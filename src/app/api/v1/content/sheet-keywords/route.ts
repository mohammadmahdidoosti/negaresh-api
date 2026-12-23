/**
 * Keyword-sheet data per category (Phase 1: strengthen existing categories).
 * POST /api/v1/content/sheet-keywords { items: [{ wpTermId | catId, buy[], questions[], sections[], products[{anchor,url}] }] }
 *   — store it for the next (re)generation of each category. Writes nothing to the store; publishing stays a separate step.
 *   Items replace what a category had. Up to 1000 items per call (the body limit decides first).
 * POST { bundle: "p1", offset, limit } — the same from the data shipped with the app (up to 2000 per call);
 *   answers with the next offset and the total, so the caller loops until next is null.
 * GET  /api/v1/content/sheet-keywords?catId=… | ?wpTermId=… — what one category has.
 * GET  /api/v1/content/sheet-keywords — how many categories have data.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { readBoundedJson } from '@/lib/request-body';
import { getSheetKeywords, importSheetKeywords, resolveSheetCategory, sheetBundle, sheetKeywordCategories } from '@/lib/content/sheetKeywords';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  let body: { items?: unknown; bundle?: unknown; offset?: unknown; limit?: unknown };
  try {
    body = (await readBoundedJson(request)) as typeof body;
  } catch {
    return apiError(400, 'invalid_json', 'بدنهٔ درخواست JSON معتبر نیست یا بزرگ است.');
  }
  if (typeof body.bundle === 'string') {
    let all: Array<Record<string, unknown>>;
    try {
      all = sheetBundle(body.bundle);
    } catch (error) {
      return apiError(404, 'bundle_not_found', error instanceof Error ? error.message : String(error));
    }
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
    const limit = Math.min(2000, Math.max(1, Math.floor(Number(body.limit) || 1000)));
    const slice = all.slice(offset, offset + limit);
    try {
      const r = await importSheetKeywords(slice);
      const next = offset + slice.length < all.length ? offset + slice.length : null;
      return Response.json({ ok: true, total: all.length, offset, next, saved: r.saved, empty: r.empty, unknown: r.unknown, categories: r.categories });
    } catch (error) {
      return apiError(502, 'save_failed', error instanceof Error ? error.message : String(error));
    }
  }
  const items = Array.isArray(body.items) ? (body.items.filter(x => x && typeof x === 'object') as Array<Record<string, unknown>>) : [];
  if (!items.length) return apiError(400, 'no_items', 'items خالی است.');
  if (items.length > 1000) return apiError(400, 'too_many', 'حداکثر ۱۰۰۰ مورد در هر درخواست.');
  try {
    const r = await importSheetKeywords(items);
    return Response.json({ ok: true, saved: r.saved, empty: r.empty, unknown: r.unknown, categories: r.categories });
  } catch (error) {
    return apiError(502, 'save_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const catId = url.searchParams.get('catId') ?? undefined;
  const wpTermId = url.searchParams.get('wpTermId') ?? undefined;
  if (catId || wpTermId) {
    const id = resolveSheetCategory({ catId, wpTermId });
    if (!id) return apiError(404, 'not_found', 'دسته پیدا نشد.');
    return Response.json({ ok: true, catId: id, data: await getSheetKeywords(id) }, { headers: { 'Cache-Control': 'no-store' } });
  }
  const all = await sheetKeywordCategories();
  return Response.json({ ok: true, categories: all.length }, { headers: { 'Cache-Control': 'no-store' } });
}
