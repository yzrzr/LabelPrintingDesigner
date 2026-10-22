import { elementBounds, type LabelElement } from '@labelkit/core';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export function boundsOf(el: LabelElement, origin: Point = { x: 0, y: 0 }): Rect {
  const b = elementBounds(el);
  return { x: b.x + origin.x, y: b.y + origin.y, w: b.w, h: b.h };
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function rectContains(r: Rect, p: Point, pad = 0): boolean {
  return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function normRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Hit test in container-local mm. `tol` is the pointer tolerance in mm. */
export function hitElement(el: LabelElement, p: Point, tol: number): boolean {
  if (el.type === 'line') {
    const a = { x: el.x, y: el.y };
    const b = { x: el.x + el.props.x2, y: el.y + el.props.y2 };
    return distToSegment(p, a, b) <= Math.max(tol, (el.props.thickness ?? 0.25) / 2);
  }
  const b = boundsOf(el);
  const padX = Math.max(0, tol - b.w / 2);
  const padY = Math.max(0, tol - b.h / 2);
  return p.x >= b.x - padX && p.x <= b.x + b.w + padX && p.y >= b.y - padY && p.y <= b.y + b.h + padY;
}

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'p1' | 'p2';

export const BOX_HANDLES: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function handlePoint(r: Rect, h: HandleId): Point {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  switch (h) {
    case 'nw':
      return { x: r.x, y: r.y };
    case 'n':
      return { x: cx, y: r.y };
    case 'ne':
      return { x: r.x + r.w, y: r.y };
    case 'e':
      return { x: r.x + r.w, y: cy };
    case 'se':
      return { x: r.x + r.w, y: r.y + r.h };
    case 's':
      return { x: cx, y: r.y + r.h };
    case 'sw':
      return { x: r.x, y: r.y + r.h };
    case 'w':
      return { x: r.x, y: cy };
    default:
      return { x: cx, y: cy };
  }
}

/** Which bounds edges a box handle moves. */
export function handleEdges(h: HandleId): { left: boolean; right: boolean; top: boolean; bottom: boolean } {
  return {
    left: h === 'nw' || h === 'w' || h === 'sw',
    right: h === 'ne' || h === 'e' || h === 'se',
    top: h === 'nw' || h === 'n' || h === 'ne',
    bottom: h === 'sw' || h === 's' || h === 'se',
  };
}

export const MIN_SIZE = 0.5;

/**
 * Resize visual bounds `r` by moving the edges of handle `h` to pointer `p`.
 * `keepRatio` preserves the aspect ratio (corner handles only).
 */
export function resizeRect(r: Rect, h: HandleId, p: Point, keepRatio = false): Rect {
  const e = handleEdges(h);
  let x0 = r.x;
  let y0 = r.y;
  let x1 = r.x + r.w;
  let y1 = r.y + r.h;
  if (e.left) x0 = Math.min(p.x, x1 - MIN_SIZE);
  if (e.right) x1 = Math.max(p.x, x0 + MIN_SIZE);
  if (e.top) y0 = Math.min(p.y, y1 - MIN_SIZE);
  if (e.bottom) y1 = Math.max(p.y, y0 + MIN_SIZE);
  if (keepRatio && (e.left || e.right) && (e.top || e.bottom) && r.w > 0 && r.h > 0) {
    const ratio = r.w / r.h;
    const w = x1 - x0;
    const hgt = y1 - y0;
    if (w / hgt > ratio) {
      const nw = hgt * ratio;
      if (e.left) x0 = x1 - nw;
      else x1 = x0 + nw;
    } else {
      const nh = w / ratio;
      if (e.top) y0 = y1 - nh;
      else y1 = y0 + nh;
    }
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Element geometry fields (x, y, width, height) for new visual bounds (handles 90°/270° rotation). */
export function geometryForBounds(el: LabelElement, b: Rect): { x: number; y: number; width: number; height: number } {
  if (el.rotation === 90 || el.rotation === 270) {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    return { x: cx - b.h / 2, y: cy - b.w / 2, width: b.h, height: b.w };
  }
  return { x: b.x, y: b.y, width: b.w, height: b.h };
}

/** Round to 0.01 mm to keep exported JSON tidy (model precision is 0.1 mm in the UI). */
export function r2(v: number): number {
  return Math.round(v * 100) / 100;
}
