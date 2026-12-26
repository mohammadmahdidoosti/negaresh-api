/**
 * «Foster» links: a category that Negaresh's own texts link to fewer than 3 times (a child past its parent's first 8,
 * next to siblings that have no text, or in a family whose parent has no text) gets links from nearby pages that do
 * have text: siblings first, then cousins, then its parent's siblings. Each donor page takes at most a few, added to
 * its «related categories» block. The plan is made by a relink run (foster mode) and kept in Redis, so new texts and
 * restarts keep the same links.
 */
import { kv } from './store';

const KEY = 'links:foster';
const g = globalThis as { __negareshFoster?: Map<string, string[]> };

/** The extra targets of one donor page (category ids). */
export function fosterFor(donorId: string): string[] {
  return g.__negareshFoster?.get(donorId) ?? [];
}

export function setFoster(map: Map<string, string[]>): void {
  g.__negareshFoster = map;
}

export async function loadFoster(): Promise<number> {
  const client = await kv();
  const raw = client ? await client.get(KEY) : null;
  if (!raw) return 0;
  try {
    const map = new Map(Object.entries(JSON.parse(raw) as Record<string, string[]>));
    setFoster(map);
    return map.size;
  } catch {
    return 0;
  }
}

export async function saveFoster(map: Map<string, string[]>): Promise<void> {
  setFoster(map);
  const client = await kv();
  if (client) await client.set(KEY, JSON.stringify(Object.fromEntries(map)));
}

/**
 * Which donor pages link to which needy categories (pure). needy: most important first; donorsOf: candidate donor ids
 * in order of preference (pages with text only, not already linking to it); each needy category gets up to
 * want − inbound new donors, and no donor takes more than cap.
 */
export function planFoster(
  needy: Array<{ id: string; inbound: number }>,
  donorsOf: (id: string) => string[],
  opts: { want?: number; cap?: number } = {},
): Map<string, string[]> {
  const want = opts.want ?? 3;
  const cap = opts.cap ?? 4;
  const out = new Map<string, string[]>();
  for (const n of needy) {
    let need = want - n.inbound;
    if (need <= 0) continue;
    for (const d of donorsOf(n.id)) {
      if (need <= 0) break;
      if (d === n.id) continue;
      const list = out.get(d) ?? [];
      if (list.length >= cap || list.includes(n.id)) continue;
      list.push(n.id);
      out.set(d, list);
      need--;
    }
  }
  return out;
}
