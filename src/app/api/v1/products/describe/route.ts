/**
 * POST /api/v1/products/describe — write product descriptions with the store's product-content API.
 *   body: { ids: number[] (≤ 50), save?: boolean (default false = preview only), links?: [{ name, url }] }
 * Runs as a background job; poll GET /api/v1/jobs/{id}. Drafts that fail the checks are never sent.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { publicOrigin } from '@/lib/api/http';
import { createTask, QueueFullError, serializeJob } from '@/lib/api/jobs';
import { readBoundedJson } from '@/lib/request-body';
import { describeProducts, type LinkTarget } from '@/lib/content/products';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJson(request)) as Record<string, unknown>;
  } catch {
    return apiError(400, 'invalid_json', 'بدنهٔ درخواست JSON معتبر نیست.');
  }
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length || ids.length > 50) return apiError(400, 'invalid_ids', 'ids باید ۱ تا ۵۰ شناسهٔ کالا باشد.');
  const links: LinkTarget[] = (Array.isArray(body.links) ? body.links : [])
    .filter((l): l is LinkTarget => !!l && typeof (l as LinkTarget).name === 'string' && typeof (l as LinkTarget).url === 'string' && /^https:\/\/caravansanat\.com\//.test((l as LinkTarget).url))
    .slice(0, 12);
  const save = body.save === true;
  try {
    const job = createTask('products', ({ signal, onStep }) => describeProducts(ids, links, { save, signal, onStep: s => onStep({ stage: s.stage, message: s.detail ?? '', at: new Date().toISOString() }) }), { count: ids.length, save });
    return Response.json({ ok: true, job: serializeJob(job, publicOrigin(request)) }, { status: 202 });
  } catch (error) {
    if (error instanceof QueueFullError) return apiError(429, 'queue_full', error.message, { 'Retry-After': '60' });
    throw error;
  }
}
