/**
 * Keyword-sheet data per category (Phase 1: strengthen existing categories).
 * POST /api/v1/content/sheet-keywords { items: [{ wpTermId | catId, buy[], questions[], sections[], products[{anchor,url}] }] }
 *   — store it for the next (re)generation of each category. Writes nothing to the store; publishing stays a separate step.
 *   Items replace what a category had. Up to 1000 items per call (the body limit decides first).
 * GET  /api/v1/content/sheet-keywords?catId=… | ?wpTermId=… — what one category has.
 * GET  /api/v1/content/sheet-keywords — how many categories have data.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { readBoundedJson } from '@/lib/request-body';
import { getSheetKeywords, importSheetKeywords, resolveSheetCategory, sheetKeywordCategories } from '@/lib/content/sheetKeywords';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  let body: { items?: unknown };
  try {
    body = (await readBoundedJson(request)) as { items?: unknown };
  } catch {
    return apiError(400, 'invalid_json', 'بدنهٔ درخواست JSON معتبر نیست یا بزرگ است.');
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
