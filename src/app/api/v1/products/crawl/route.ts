/**
 * Crawled products' text (column P of the crawl sheet). GET: status. POST { dry?, maxUsd? }: read the sheet now —
 * dry only counts; otherwise starts the campaign (it also runs every night at 02:00 Tehran by itself).
 * POST { all: true, concurrency?, maxUsd? }: every pending product at once instead of the nightly 3,000.
 * POST { categories: true, dry?, maxUsd? }: a category campaign for the crawl's categories (column J) without text yet.
 */
import { requireApiKey } from '@/lib/api/auth';
import { createCampaign, plannedCategories, categoriesWithCurrentResult } from '@/lib/content/campaigns';
import { crawlCategoryIds, crawlTextStatus, readCrawlSheet, runCrawlText } from '@/lib/content/crawl';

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
  const body = (await request.json().catch(() => ({}))) as { dry?: boolean; maxUsd?: number; resetTries?: boolean; all?: boolean; concurrency?: number; categories?: boolean };
  try {
    if (body.categories) {
      const refs = crawlCategoryIds(await readCrawlSheet());
      const todo = plannedCategories({ categories: refs, skip: await categoriesWithCurrentResult() });
      if (body.dry) return Response.json({ ok: true, named: refs.length, known: plannedCategories({ categories: refs }).length, todo: todo.length });
      const c = await createCampaign({ label: 'دسته‌های کراول', categories: refs, onlyMissing: true, maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : 10 });
      return Response.json({ ok: true, named: refs.length, campaign: { id: c.id, total: c.total } });
    }
    return Response.json({ ok: true, ...(await runCrawlText({ dry: body.dry === true, maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : undefined, resetTries: body.resetTries === true, all: body.all === true, concurrency: typeof body.concurrency === 'number' ? body.concurrency : undefined })) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
