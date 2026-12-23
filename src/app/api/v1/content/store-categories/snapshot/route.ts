/**
 * GET /api/v1/content/store-categories/snapshot — the stored list of the store's product categories:
 * { at, source, total, withProducts, sitemap, rows: [[termId, name, slug, parentTermId, productCount, inSitemap], …] }.
 * Public on purpose: these are the facts every category page shows. It serves the stored copy only (taken by an
 * authenticated POST to /api/v1/content/store-categories) and never calls the store, so it cannot be used to load it.
 */
import { storedSnapshot } from '@/lib/content/storeSnapshot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await storedSnapshot();
  if (!s) return Response.json({ ok: false, error: { code: 'no_snapshot', message: 'هنوز فهرستی گرفته نشده.' } }, { status: 404 });
  return Response.json({ ok: true, ...s }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
