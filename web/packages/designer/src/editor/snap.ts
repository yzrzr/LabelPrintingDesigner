import type { Rect } from './geometry';

export type SnapKind = 'page' | 'margin' | 'element' | 'guide' | 'grid';

export interface SnapTarget {
  pos: number;
  kind: SnapKind;
  /** Extent along the other axis, for drawing the guide line. */
  span?: [number, number];
}

export interface SnapTargets {
  x: SnapTarget[];
  y: SnapTarget[];
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  from: number;
  to: number;
  kind: SnapKind;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

export interface SnapOptions {
  /** Snap distance in mm (screen threshold / scale). */
  threshold: number;
  /** Grid size in mm; 0 disables grid snapping. */
  grid?: number;
  /** Grid origin in page mm. */
  gridOrigin?: { x: number; y: number };
}

export function buildTargets(opts: {
  page: { w: number; h: number };
  margin?: { top?: number; right?: number; bottom?: number; left?: number };
  others: Rect[];
  guides?: { x: number[]; y: number[] };
  container?: Rect;
}): SnapTargets {
  const { page } = opts;
  const x: SnapTarget[] = [];
  const y: SnapTarget[] = [];
  const full: [number, number] = [0, page.h];
  const fullX: [number, number] = [0, page.w];
  x.push({ pos: 0, kind: 'page', span: full }, { pos: page.w / 2, kind: 'page', span: full }, { pos: page.w, kind: 'page', span: full });
  y.push({ pos: 0, kind: 'page', span: fullX }, { pos: page.h / 2, kind: 'page', span: fullX }, { pos: page.h, kind: 'page', span: fullX });
  const m = opts.margin;
  if (m) {
    if (m.left) x.push({ pos: m.left, kind: 'margin', span: full });
    if (m.right) x.push({ pos: page.w - m.right, kind: 'margin', span: full });
    if (m.top) y.push({ pos: m.top, kind: 'margin', span: fullX });
    if (m.bottom) y.push({ pos: page.h - m.bottom, kind: 'margin', span: fullX });
  }
  const c = opts.container;
  if (c) {
    const sy: [number, number] = [c.y, c.y + c.h];
    const sx: [number, number] = [c.x, c.x + c.w];
    x.push({ pos: c.x, kind: 'element', span: sy }, { pos: c.x + c.w / 2, kind: 'element', span: sy }, { pos: c.x + c.w, kind: 'element', span: sy });
    y.push({ pos: c.y, kind: 'element', span: sx }, { pos: c.y + c.h / 2, kind: 'element', span: sx }, { pos: c.y + c.h, kind: 'element', span: sx });
  }
  for (const r of opts.others) {
    const sy: [number, number] = [r.y, r.y + r.h];
    const sx: [number, number] = [r.x, r.x + r.w];
    x.push({ pos: r.x, kind: 'element', span: sy }, { pos: r.x + r.w / 2, kind: 'element', span: sy }, { pos: r.x + r.w, kind: 'element', span: sy });
    y.push({ pos: r.y, kind: 'element', span: sx }, { pos: r.y + r.h / 2, kind: 'element', span: sx }, { pos: r.y + r.h, kind: 'element', span: sx });
  }
  for (const g of opts.guides?.x ?? []) x.push({ pos: g, kind: 'guide', span: full });
  for (const g of opts.guides?.y ?? []) y.push({ pos: g, kind: 'guide', span: fullX });
  return { x, y };
}

const EPS = 1e-6;

/** Find the best adjustment for a set of moving edges against targets on one axis. */
function snapAxis(edges: number[], targets: SnapTarget[], threshold: number): { d: number; hits: SnapTarget[]; edge: number } | null {
  let best: { d: number; edge: number } | null = null;
  for (const e of edges)
    for (const t of targets) {
      const d = t.pos - e;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d) - EPS)) best = { d, edge: e };
    }
  if (!best) return null;
  const d = best.d;
  const hits = targets.filter((t) => edges.some((e) => Math.abs(e + d - t.pos) < 1e-4));
  return { d, hits, edge: best.edge };
}

function gridAdjust(edge: number, grid: number, origin: number): number {
  return Math.round((edge - origin) / grid) * grid + origin - edge;
}

function guidesFor(axis: 'x' | 'y', hits: SnapTarget[], moved: Rect): SnapGuide[] {
  const out: SnapGuide[] = [];
  const seen = new Set<number>();
  for (const t of hits) {
    const key = Math.round(t.pos * 1000);
    if (seen.has(key)) continue;
    seen.add(key);
    const [a0, a1] = axis === 'x' ? [moved.y, moved.y + moved.h] : [moved.x, moved.x + moved.w];
    const span = t.span ?? [a0, a1];
    out.push({ axis, pos: t.pos, from: Math.min(span[0], a0), to: Math.max(span[1], a1), kind: t.kind });
  }
  return out;
}

/** Snap a moving rectangle (page mm). Object snapping wins over grid snapping. */
export function snapMove(r: Rect, targets: SnapTargets, opts: SnapOptions): SnapResult {
  const xs = [r.x, r.x + r.w / 2, r.x + r.w];
  const ys = [r.y, r.y + r.h / 2, r.y + r.h];
  let dx = 0;
  let dy = 0;
  const sx = snapAxis(xs, targets.x, opts.threshold);
  const sy = snapAxis(ys, targets.y, opts.threshold);
  if (sx) dx = sx.d;
  else if (opts.grid) dx = gridAdjust(r.x, opts.grid, opts.gridOrigin?.x ?? 0);
  if (sy) dy = sy.d;
  else if (opts.grid) dy = gridAdjust(r.y, opts.grid, opts.gridOrigin?.y ?? 0);
  const moved = { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
  return { dx, dy, guides: [...(sx ? guidesFor('x', sx.hits, moved) : []), ...(sy ? guidesFor('y', sy.hits, moved) : [])] };
}

/** Snap one point (resize handle or line endpoint). */
export function snapPoint(p: { x: number; y: number }, axes: { x: boolean; y: boolean }, targets: SnapTargets, opts: SnapOptions): SnapResult {
  let dx = 0;
  let dy = 0;
  const sx = axes.x ? snapAxis([p.x], targets.x, opts.threshold) : null;
  const sy = axes.y ? snapAxis([p.y], targets.y, opts.threshold) : null;
  if (sx) dx = sx.d;
  else if (axes.x && opts.grid) dx = gridAdjust(p.x, opts.grid, opts.gridOrigin?.x ?? 0);
  if (sy) dy = sy.d;
  else if (axes.y && opts.grid) dy = gridAdjust(p.y, opts.grid, opts.gridOrigin?.y ?? 0);
  const at = { x: p.x + dx, y: p.y + dy, w: 0, h: 0 };
  return { dx, dy, guides: [...(sx ? guidesFor('x', sx.hits, at) : []), ...(sy ? guidesFor('y', sy.hits, at) : [])] };
}
