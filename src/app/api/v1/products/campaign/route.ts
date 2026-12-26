/**
 * Product campaign (product descriptions for many products, in the background):
 *   GET   /api/v1/products/campaign — state, counters, queue length, last 50 log entries
 *   POST  /api/v1/products/campaign { items: [{ id, keyword?, phrases? }] (≤ 20,000) | bundle: 'd' (a shipped list in data/product-campaign-<bundle>.json.gz), label?, save? (default true), concurrency? (1–64, default 4), maxUsd? (default 5), skipSavedSince? (ISO: skip products saved since then), notBefore? (ISO: start then) }
 *   PATCH /api/v1/products/campaign { action: 'pause' | 'resume' | 'cancel', maxUsd?, concurrency? }
 * Only the SEO title and description, short and full description and image alt are written; the product's name stays.
 */
import { apiError, requireApiKey } from '@/lib/api/auth';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanItems, controlProductCampaign, productCampaignStatus, startProductCampaign } from '@/lib/content/productCampaign';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  return Response.json({ ok: true, ...(await productCampaignStatus()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  let body: Record<string, unknown>;
  // a list of thousands of products is larger than the usual 256 KB body limit
  try {
    const text = await request.text();
    if (text.length > 4_000_000) return apiError(413, 'too_large', 'حجم درخواست بیش از ۴ مگابایت است.');
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return apiError(400, 'invalid_json', 'بدنهٔ درخواست JSON معتبر نیست.');
  }
  // bundle: a list shipped with the app (too large to paste through the browser)
  let raw: unknown = body.items;
  if (typeof body.bundle === 'string') {
    if (!/^[a-z0-9-]{1,32}$/.test(body.bundle)) return apiError(400, 'invalid_bundle', 'نام bundle معتبر نیست.');
    try {
      const dir = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
      raw = JSON.parse(gunzipSync(readFileSync(join(dir, `product-campaign-${body.bundle}.json.gz`))).toString('utf8'));
    } catch {
      return apiError(404, 'no_bundle', 'این bundle پیدا نشد.');
    }
  }
  const items = cleanItems(raw);
  if (!items.length || items.length > 20_000) return apiError(400, 'invalid_items', 'items باید ۱ تا ۲۰٬۰۰۰ کالا باشد.');
  try {
    const state = await startProductCampaign({
      items,
      label: typeof body.label === 'string' ? body.label : undefined,
      save: body.save !== false,
      concurrency: typeof body.concurrency === 'number' ? body.concurrency : undefined,
      maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : undefined,
      skipSavedSince: typeof body.skipSavedSince === 'string' ? body.skipSavedSince : undefined,
      notBefore: typeof body.notBefore === 'string' ? body.notBefore : undefined,
    });
    return Response.json({ ok: true, state }, { status: 202 });
  } catch (error) {
    return apiError(409, 'campaign_open', error instanceof Error ? error.message : String(error));
  }
}

export async function PATCH(request: Request) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { action?: string; maxUsd?: number; concurrency?: number };
  if (!['pause', 'resume', 'cancel'].includes(body.action ?? '')) return apiError(400, 'invalid_action', "action باید 'pause'، 'resume' یا 'cancel' باشد.");
  try {
    const state = await controlProductCampaign(body.action as 'pause' | 'resume' | 'cancel', { maxUsd: body.maxUsd, concurrency: body.concurrency });
    return Response.json({ ok: true, state });
  } catch (error) {
    return apiError(404, 'no_campaign', error instanceof Error ? error.message : String(error));
  }
}
