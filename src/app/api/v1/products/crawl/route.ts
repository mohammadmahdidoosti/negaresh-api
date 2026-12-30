/**
 * Crawled products' text (column P of the crawl sheet). GET: status. POST { dry?, maxUsd? }: read the sheet now —
 * dry only counts; otherwise starts the campaign (it also runs every night at 02:00 Tehran by itself).
 */
import { requireApiKey } from '@/lib/api/auth';
import { crawlTextStatus, runCrawlText } from '@/lib/content/crawl';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, ...(await crawlTextStatus()) });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { dry?: boolean; maxUsd?: number; resetTries?: boolean };
  try {
    return Response.json({ ok: true, ...(await runCrawlText({ dry: body.dry === true, maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : undefined, resetTries: body.resetTries === true })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
