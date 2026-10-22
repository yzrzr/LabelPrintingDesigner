import type { Rect } from './geometry';

export type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

export interface Item {
  id: string;
  rect: Rect;
}

/** Translation per item to align it with `ref`. */
export function alignItems(items: Item[], kind: AlignKind, ref: Rect): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  for (const { id, rect: r } of items) {
    let dx = 0;
    let dy = 0;
    switch (kind) {
      case 'left':
        dx = ref.x - r.x;
        break;
      case 'hcenter':
        dx = ref.x + ref.w / 2 - (r.x + r.w / 2);
        break;
      case 'right':
        dx = ref.x + ref.w - (r.x + r.w);
        break;
      case 'top':
        dy = ref.y - r.y;
        break;
      case 'vcenter':
        dy = ref.y + ref.h / 2 - (r.y + r.h / 2);
        break;
      case 'bottom':
        dy = ref.y + ref.h - (r.y + r.h);
        break;
    }
    out.set(id, { dx, dy });
  }
  return out;
}

/** Equal gaps between items (first and last stay put). Needs at least 3 items. */
export function distributeItems(items: Item[], axis: 'x' | 'y'): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  if (items.length < 3) return out;
  const pos = (r: Rect) => (axis === 'x' ? r.x : r.y);
  const size = (r: Rect) => (axis === 'x' ? r.w : r.h);
  const sorted = [...items].sort((a, b) => pos(a.rect) - pos(b.rect) || a.id.localeCompare(b.id));
  const first = sorted[0].rect;
  const last = sorted[sorted.length - 1].rect;
  const span = pos(last) + size(last) - pos(first);
  const total = sorted.reduce((s, it) => s + size(it.rect), 0);
  const gap = (span - total) / (sorted.length - 1);
  let cursor = pos(first);
  for (const it of sorted) {
    const d = cursor - pos(it.rect);
    out.set(it.id, axis === 'x' ? { dx: d, dy: 0 } : { dx: 0, dy: d });
    cursor += size(it.rect) + gap;
  }
  return out;
}
