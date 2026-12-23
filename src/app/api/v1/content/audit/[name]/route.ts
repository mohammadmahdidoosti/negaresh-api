/**
 * GET /api/v1/content/audit/<name> — a CSV of the category audit shipped with the app (data/audit/<name>.csv.gz),
 * e.g. r6-merge, r6-sep, r6-clean, r6-pend. Public on purpose so a Google Sheet can load it with IMPORTDATA: it holds
 * only public category names, term ids, product counts and addresses, and touches neither the store nor Redis.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  const clean = name.replace(/\.csv$/, '');
  if (!/^[a-z0-9-]{1,30}$/.test(clean)) return new Response('not found', { status: 404 });
  try {
    const dir = process.env.CONTENT_DATA_DIR || join(process.cwd(), 'data');
    const body = gunzipSync(readFileSync(join(dir, 'audit', `${clean}.csv.gz`)));
    return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  } catch {
    return new Response('not found', { status: 404 });
  }
}
