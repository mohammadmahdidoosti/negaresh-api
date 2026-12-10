/** Validation for error-code rows sent to the store (developer doc section 13). */
export const str = (v: unknown, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).trim().slice(0, max));
const list = (v: unknown, n = 12) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[،,؛;]\s*/) : []).map(x => str(x, 300)).filter(Boolean).slice(0, n);
export const slug = (v: unknown) => (/^[a-z][a-z_-]{1,29}$/.test(str(v)) ? str(v) : '');

export interface ErrorCodeItem {
  device: string; brand: string; brand_label: string; series: string; code: string; aliases: string[];
  title: string; meaning: string; causes: string[]; safe_steps: string[]; needs_tech: 'بله' | 'خیر' | 'گاهی';
  danger: boolean; part_cats: number[]; anchor: string; reviewed_by?: string; reviewed_at?: string;
  popular?: number; article?: number;
}

export function cleanErrorCode(raw: Record<string, unknown>): { item?: ErrorCodeItem; error?: string } {
  const device = slug(raw.device), brand = slug(raw.brand), code = str(raw.code, 60), title = str(raw.title, 200);
  if (!device || !brand) return { error: 'device و brand لازم است (حروف کوچک انگلیسی)' };
  if (!code || !title) return { error: `کد یا عنوان خالی است (${code || '?'})` };
  const tech = str(raw.needs_tech);
  const reviewedAt = str(raw.reviewed_at, 30);
  if (reviewedAt && !/^\d{4}-\d{2}-\d{2}/.test(reviewedAt)) return { error: `reviewed_at باید تاریخ میلادی باشد (${code})` };
  const anchor = (str(raw.anchor, 60) || code).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'code';
  return {
    item: {
      device, brand, brand_label: str(raw.brand_label, 60), series: str(raw.series, 120), code, aliases: list(raw.aliases),
      title, meaning: str(raw.meaning) || title, causes: list(raw.causes), safe_steps: list(raw.safe_steps, 6),
      needs_tech: tech === 'بله' || tech === 'خیر' ? tech : 'گاهی',
      danger: raw.danger === true || str(raw.danger) === 'بله',
      part_cats: (Array.isArray(raw.part_cats) ? raw.part_cats : []).map(Number).filter(n => Number.isInteger(n) && n > 0),
      anchor,
      ...(str(raw.reviewed_by, 80) ? { reviewed_by: str(raw.reviewed_by, 80) } : {}),
      ...(reviewedAt ? { reviewed_at: reviewedAt.slice(0, 10) } : {}),
      ...(Number(raw.popular) > 0 ? { popular: Math.round(Number(raw.popular)) } : {}),
      ...(Number.isInteger(Number(raw.article)) && Number(raw.article) > 0 ? { article: Number(raw.article) } : {}),
    },
  };
}

