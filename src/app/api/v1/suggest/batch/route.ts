/**
 * GET  /api/v1/suggest/batch            — progress of the bulk Suggest job (server half of the site-wide keyword research).
 * GET  /api/v1/suggest/batch?export=csv — results as CSV (same columns as the Suggest sheet).
 * GET  /api/v1/suggest/batch?token=…    — the same CSV through a single-use 30-minute link ({ action: "export-token" }).
 * POST /api/v1/suggest/batch { action: "start" | "resume" | "stop" | "queue", set?: "b" | "c" | "d" | "e" } — start fresh, resume, or stop. ?set= on GET too.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { readBoundedJson } from '@/lib/request-body';
import { batchStatus, exportCsv, exportToken, queueBatch, redeemExportToken, SETS, startBatch, stopBatch, type SetName } from '@/lib/content/suggestBatch';

const setOf = (v: unknown): SetName => (SETS.includes(v as SetName) ? (v as SetName) : 'b');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const token = params.get('token');
  if (token) {
    const tokenSet = await redeemExportToken(token);
    if (!tokenSet) return apiError(403, 'invalid_token', 'لینک دانلود نامعتبر یا منقضی است.');
    return new Response(await exportCsv(tokenSet), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="suggest-server-${tokenSet}.csv"`, 'Cache-Control': 'no-store' },
    });
  }
  const denied = requireApiKey(request);
  if (denied) return denied;
  const set = setOf(params.get('set'));
  if (params.get('export') === 'csv') {
    return new Response(await exportCsv(set), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="suggest-server-${set}.csv"`, 'Cache-Control': 'no-store' },
    });
  }
  return Response.json({ ok: true, set, ...(await batchStatus(set)) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJson(request)) as Record<string, unknown>;
  } catch {
    return apiError(400, 'invalid_json', 'بدنهٔ درخواست JSON معتبر نیست.');
  }
  try {
    const set = setOf(body.set);
    if (body.action === 'stop') return Response.json({ ok: true, set, ...(await stopBatch(set)) });
    if (body.action === 'start') return Response.json({ ok: true, set, ...(await startBatch(true, set)) });
    if (body.action === 'resume') return Response.json({ ok: true, set, ...(await startBatch(false, set)) });
    if (body.action === 'queue') return Response.json({ ok: true, set, ...(await queueBatch(set)) });
    if (body.action === 'export-token') return Response.json({ ok: true, set, token: await exportToken(set), expiresInMinutes: 30 });
  } catch (error) {
    return apiError(503, 'unavailable', (error as Error).message);
  }
  return apiError(400, 'invalid_action', 'action باید start، resume یا stop باشد.');
}
