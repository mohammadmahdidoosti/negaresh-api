/**
 * Blog subdomain articles (cs_mag). GET: run status. POST { pilot?: perSite, rows?: [sheet rows], status?: "draft"|"publish",
 * concurrency?, maxUsd?, label? } — writes the articles in the background (drafts unless status "publish").
 * POST { action: "trash", ids } — moves those cs_mag posts to WordPress's trash (restorable).
 * POST { action: "publish" | "unpublish", ids } — status of those posts.
 * POST { bulk: true, limit, status: "draft" } — every screened keep row (not written yet) as a draft, queued for daily publishing.
 * POST { action: "publishDaily", n } — drafts published each day at 05:00 (instead of writing new ones); { action: "publishDrafts", n } now.
 * POST { action: "screen", limit? } — decide, before writing, which sheet rows can bring a buyer (mag:screen).
 */
import { requireApiKey } from '@/lib/api/auth';
import { kv } from '@/lib/content/store';
import { fillShopCats, inScope, magDraftList, magRows, publishMagDrafts, stopMag, setMagPublishDaily, storeCategory, magStatus, screenMag, setMagSlug, setMagStatus, startMag, trashMag } from '@/lib/content/mag';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  if (new URL(request.url).searchParams.get('drafts')) return Response.json({ ok: true, drafts: await magDraftList() }, { headers: { 'Cache-Control': 'no-store' } });
  if (new URL(request.url).searchParams.get('screen') === 'sheet') {
    // the review sheet: every sheet row with its verdict, reason and the store category it was matched to
    const all = (await (await kv())?.hGetAll('mag:screen')) ?? {};
    const clean = (x: string) => x.replace(/[\t\n\r]+/g, ' ');
    const head = ['ردیف شیت', 'سایت', 'حوزه', 'عنوان', 'نیت', 'صفحهٔ فروشگاه (شیت)', 'دستهٔ پیداشده در سایت', 'کالای دسته', 'نتیجه', 'دلیل'];
    const lines = [head.join('\t')];
    for (const r of magRows()) {
      const v = all[String(r.row)];
      const c = storeCategory(r);
      const verdict = !inScope(r) ? 'کنار (سبک زندگی/سلامت)' : v === 'keep' ? 'نوشته می‌شود' : v ? 'رد' : 'بررسی نشده';
      const reason = v && v !== 'keep' ? v.replace(/^skip:/, '') : '';
      lines.push([r.row, r.site, r.area, r.title, r.intent, r.shop.join(' | '), c?.name ?? '', c?.products ?? '', verdict, reason].map(x => clean(String(x))).join('\t'));
    }
    return new Response(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (new URL(request.url).searchParams.get('screen') === 'all') {
    // every verdict, one per line: «row<TAB>keep» or «row<TAB>skip:reason» (for the review sheet)
    const all = (await (await kv())?.hGetAll('mag:screen')) ?? {};
    const text = Object.entries(all).sort((a, b) => Number(a[0]) - Number(b[0])).map(([k, v]) => `${k}\t${v}`).join('\n');
    return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  const screen = await (await kv())?.get('mag:screen:last');
  return Response.json({ ok: true, ...(await magStatus()), screen: screen ? JSON.parse(screen) : null }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as { action?: string; ids?: unknown; pilot?: number; limit?: number; rows?: unknown; status?: string; concurrency?: number; maxUsd?: number; label?: string };
  try {
    if (b.action === 'publish' || b.action === 'unpublish') {
      const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 50) : [];
      return Response.json({ ok: true, results: await setMagStatus(ids, b.action === 'publish' ? 'publish' : 'draft') });
    }
    if (b.action === 'screen') {
      // long (one model call per 60 topics): runs in the background, the summary lands in mag:screen:last
      void screenMag({ limit: typeof b.limit === 'number' ? b.limit : undefined, redoRule: (b as { redoRule?: boolean }).redoRule === true })
        .then(async r => (await kv())?.set('mag:screen:last', JSON.stringify({ at: new Date().toISOString(), ...r })))
        .catch(async e => (await kv())?.set('mag:screen:last', JSON.stringify({ at: new Date().toISOString(), error: String(e) })));
      return Response.json({ ok: true, started: true });
    }
    if (b.action === 'stop') return Response.json({ ok: true, state: await stopMag() });
    if (b.action === 'publishDaily') return Response.json({ ok: true, publishDaily: await setMagPublishDaily(Number((b as { n?: number }).n) || 0) });
    if (b.action === 'publishDrafts') return Response.json({ ok: true, results: await publishMagDrafts(Math.max(0, Math.min(200, Number((b as { n?: number }).n) || 0))) });
    if (b.action === 'fill-shop') return Response.json({ ok: true, results: await fillShopCats() });
    if (b.action === 'slug') {
      const list = Array.isArray(b.ids) ? (b.ids as Array<{ id?: unknown; slug?: unknown }>).filter(x => Number(x?.id) > 0 && typeof x?.slug === 'string').slice(0, 30) : [];
      const results = [];
      for (const x of list) results.push(await setMagSlug(Number(x.id), String(x.slug)));
      return Response.json({ ok: true, results });
    }
    if (b.action === 'trash') {
      const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 100) : [];
      return Response.json({ ok: true, results: await trashMag(ids) });
    }
    const rows = Array.isArray(b.rows) ? b.rows.map(Number).filter(n => Number.isInteger(n) && n > 1).slice(0, 500) : undefined;
    return Response.json({ ok: true, ...(await startMag({ rows, bulk: (b as { bulk?: boolean }).bulk === true, pilot: typeof b.pilot === 'number' ? b.pilot : undefined, limit: typeof b.limit === 'number' ? b.limit : undefined, status: b.status === 'publish' ? 'publish' : 'draft', concurrency: b.concurrency, maxUsd: b.maxUsd, label: typeof b.label === 'string' ? b.label : undefined })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
