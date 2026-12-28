/**
 * POST /api/v1/content/prune { confirm: true, dry?, keep? } — remove old content versions (keep the newest `keep`,
 * default 2, plus the published one) and old relink backups (newest kept). dry: only count.
 */
import { requireApiKey } from '@/lib/api/auth';
import { pruneResults } from '@/lib/content/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { confirm?: boolean; dry?: boolean; keep?: number };
  if (!body.dry && body.confirm !== true) return Response.json({ ok: false, error: 'confirm:true لازم است.' }, { status: 400 });
  try {
    return Response.json({ ok: true, ...(await pruneResults({ dry: body.dry === true, keep: body.keep })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
