/**
 * GET  /api/v1/suggest/batch            — progress of the bulk Suggest job (server half of the site-wide keyword research).
 * GET  /api/v1/suggest/batch?export=csv — results as CSV (same columns as the Suggest sheet).
 * POST /api/v1/suggest/batch { action: "start" | "resume" | "stop" } — start fresh, resume, or stop.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { readBoundedJson } from '@/lib/request-body';
import { batchStatus, exportCsv, startBatch, stopBatch } from '@/lib/content/suggestBatch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (new URL(request.url).searchParams.get('export') === 'csv') {
    return new Response(await exportCsv(), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="suggest-server-half.csv"', 'Cache-Control': 'no-store' },
    });
  }
  return Response.json({ ok: true, ...(await batchStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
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
    if (body.action === 'stop') return Response.json({ ok: true, ...(await stopBatch()) });
    if (body.action === 'start') return Response.json({ ok: true, ...(await startBatch(true)) });
    if (body.action === 'resume') return Response.json({ ok: true, ...(await startBatch(false)) });
  } catch (error) {
    return apiError(503, 'unavailable', (error as Error).message);
  }
  return apiError(400, 'invalid_action', 'action باید start، resume یا stop باشد.');
}
