/**
 * POST /api/v1/content/prune { confirm: true, dry?, keep? } — remove old content versions (keep the newest `keep`,
 * default 2, plus the published one) and old relink backups (newest kept). dry: only count.
 * POST { compress: true }: rewrite stored results compressed, in the background (GET shows the last run).
 */
import { requireApiKey } from '@/lib/api/auth';
import { compressStoredResults, kv, pruneResults } from '@/lib/content/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { confirm?: boolean; dry?: boolean; keep?: number; compress?: boolean };
  if (body.compress) {
    const started = new Date().toISOString();
    void compressStoredResults()
      .then(r => kv().then(c => c?.set('content:compress:last', JSON.stringify({ started, ended: new Date().toISOString(), ...r }))))
      .catch(e => kv().then(c => c?.set('content:compress:last', JSON.stringify({ started, error: String(e) }))));
    return Response.json({ ok: true, started });
  }
  if (!body.dry && body.confirm !== true) return Response.json({ ok: false, error: 'confirm:true لازم است.' }, { status: 400 });
  try {
    return Response.json({ ok: true, ...(await pruneResults({ dry: body.dry === true, keep: body.keep })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const c = await kv();
  const last = c ? await c.get('content:compress:last') : null;
  return Response.json({ ok: true, compress: last ? JSON.parse(last) : null });
}
