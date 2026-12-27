/**
 * Weekly (Friday 03:00 Tehran): send the store the product-category URLs that had Google impressions in the last
 * 28 days (ending 3 days ago, Google's lag). Store side: POST /wp-json/caravan/v1/gsc-impressions — since 27 Dec 2026
 * the store only keeps these lists for reports (latest + dated copy); its noindex rule stays on the 23 Azar data.
 * The last part of each batch carries force:true, as the store expects.
 */
import { searchAnalytics } from './gsc';
import { kv } from './store';
import { StoreApiError, storeApiPost } from './storeApi';

export const GSC_SYNC_LAST = 'gsc-sync:last';
// small parts: large request bodies between the two servers get cut (MTU), 100 rows ≈ 12 KB
const PART = 100;
const day = (d: Date) => d.toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function categoryImpressions(days = 90): Promise<Array<{ url: string; impressions: number }>> {
  const end = new Date(Date.now() - 3 * 86400_000);
  const start = new Date(end.getTime() - (days - 1) * 86400_000);
  const rows = new Map<string, number>();
  for (let startRow = 0; startRow < 200_000; startRow += 25_000) {
    const r = (await searchAnalytics({
      startDate: day(start),
      endDate: day(end),
      dimensions: ['page'],
      filters: [{ dimension: 'page', operator: 'contains', expression: '/product-category/' }],
      rowLimit: 25_000,
      startRow,
    })) as { rows?: Array<{ keys?: string[]; impressions: number }> };
    const got = r.rows ?? [];
    for (const row of got) {
      const url = row.keys?.[0];
      if (url && url.includes('/product-category/') && row.impressions > 0) rows.set(url, (rows.get(url) ?? 0) + row.impressions);
    }
    if (got.length < 25_000) break;
  }
  return [...rows].map(([url, impressions]) => ({ url, impressions }));
}

export function splitParts<T>(rows: T[], size = PART): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < rows.length; i += size) parts.push(rows.slice(i, i + size));
  return parts;
}

export const GSC_SYNC_DAYS = 28;

/** True once in the weekly window: Friday 03:xx Tehran (UTC+3:30, no DST), and the last sync is 5+ days old. */
export function weeklySyncDue(now: number, last: string | null): boolean {
  const t = new Date(now + 3.5 * 3600_000);
  if (t.getUTCDay() !== 5 || t.getUTCHours() !== 3) return false;
  return !last || now - Date.parse(last) > 5 * 24 * 3600_000;
}

export async function syncCategoryImpressions(opts: { force?: boolean; days?: number } = {}) {
  const rows = await categoryImpressions(opts.days ?? GSC_SYNC_DAYS);
  if (!rows.length) throw new Error('Search Console هیچ صفحهٔ دسته‌ای برنگرداند؛ چیزی فرستاده نشد.');
  const parts = splitParts(rows);
  const batch_id = `neg-${day(new Date()).replace(/-/g, '')}-${Date.now() % 100000}`;
  let last: unknown = null;
  for (let i = 0; i < parts.length; i++) {
    const body: Record<string, unknown> = { batch_id, part: i + 1, total_parts: parts.length, rows: parts[i] };
    if (opts.force && i === parts.length - 1) body.force = true;
    for (let attempt = 0; ; attempt++) {
      try {
        last = await storeApiPost('/gsc-impressions', body, { timeoutMs: 60_000 });
        break;
      } catch (error) {
        const status = error instanceof StoreApiError ? error.status : 0;
        if ((status === 429 || status === 0 || status >= 500) && attempt < 4) {
          await sleep(status === 429 ? 30_000 : 5_000);
          continue;
        }
        throw error;
      }
    }
    await sleep(1_100);
  }
  const client = await kv();
  await client?.set(GSC_SYNC_LAST, new Date().toISOString());
  return { rows: rows.length, parts: parts.length, batch_id, result: last };
}
