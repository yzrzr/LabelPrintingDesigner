import type { Rotation } from '../model/types';

/**
 * A 1-bit drawing surface in element-box-local coordinates. (ox, oy) is the
 * position of pixel (0, 0) relative to the element box's top-left; it can be
 * negative when content overflows the box (barcodes).
 */
export class LocalMask {
  ink: Uint8Array;
  cover: Uint8Array | null;

  constructor(
    public w: number,
    public h: number,
    public ox = 0,
    public oy = 0,
    withCover = false,
  ) {
    this.ink = new Uint8Array(Math.max(0, w * h));
    this.cover = withCover ? new Uint8Array(Math.max(0, w * h)) : null;
  }

  fillRect(x: number, y: number, w: number, h: number, target: 'ink' | 'cover' = 'ink', value = 1) {
    const buf = target === 'ink' ? this.ink : this.cover!;
    const x0 = Math.max(0, x - this.ox);
    const y0 = Math.max(0, y - this.oy);
    const x1 = Math.min(this.w, x + w - this.ox);
    const y1 = Math.min(this.h, y + h - this.oy);
    for (let yy = y0; yy < y1; yy++) buf.fill(value, yy * this.w + x0, yy * this.w + Math.max(x0, x1));
  }

  set(x: number, y: number, v = 1, target: 'ink' | 'cover' = 'ink') {
    const u = x - this.ox;
    const t = y - this.oy;
    if (u < 0 || t < 0 || u >= this.w || t >= this.h) return;
    (target === 'ink' ? this.ink : this.cover!)[t * this.w + u] = v;
  }
}

/** Positioned mask in page dots. cover = null means cover equals ink. */
export interface PageMask {
  x: number;
  y: number;
  w: number;
  h: number;
  ink: Uint8Array;
  cover: Uint8Array | null;
}

/**
 * Rotate a local mask around the element box (bw × bh at page (x0, y0)) per
 * layout-rules §3 and return it in page coordinates.
 */
export function placeMask(m: LocalMask, x0: number, y0: number, bw: number, bh: number, rotation: Rotation = 0): PageMask {
  if (!rotation) return { x: x0 + m.ox, y: y0 + m.oy, w: m.w, h: m.h, ink: m.ink, cover: m.cover };
  // Rotated box top-left and mapping of box-local (u, v).
  let tlx = x0;
  let tly = y0;
  let map: (u: number, v: number) => [number, number];
  if (rotation === 90) {
    tlx = x0 + Math.floor((bw - bh) / 2);
    tly = y0 + Math.floor((bh - bw) / 2);
    map = (u, v) => [bh - 1 - v, u];
  } else if (rotation === 270) {
    tlx = x0 + Math.floor((bw - bh) / 2);
    tly = y0 + Math.floor((bh - bw) / 2);
    map = (u, v) => [v, bw - 1 - u];
  } else {
    map = (u, v) => [bw - 1 - u, bh - 1 - v];
  }
  const c1 = map(m.ox, m.oy);
  const c2 = map(m.ox + m.w - 1, m.oy + m.h - 1);
  const minX = Math.min(c1[0], c2[0]);
  const minY = Math.min(c1[1], c2[1]);
  const swap = rotation === 90 || rotation === 270;
  const nw = swap ? m.h : m.w;
  const nh = swap ? m.w : m.h;
  const ink = new Uint8Array(nw * nh);
  const cover = m.cover ? new Uint8Array(nw * nh) : null;
  for (let j = 0; j < m.h; j++) {
    for (let i = 0; i < m.w; i++) {
      const src = j * m.w + i;
      const [u, v] = map(m.ox + i, m.oy + j);
      const dst = (v - minY) * nw + (u - minX);
      ink[dst] = m.ink[src];
      if (cover) cover[dst] = m.cover![src];
    }
  }
  return { x: tlx + minX, y: tly + minY, w: nw, h: nh, ink, cover };
}

/** Composite a mask onto a page bitmap: where cover, result = ink (layout-rules §2). */
export function composite(page: Uint8Array, pw: number, ph: number, m: PageMask) {
  const cover = m.cover ?? m.ink;
  for (let j = 0; j < m.h; j++) {
    const py = m.y + j;
    if (py < 0 || py >= ph) continue;
    for (let i = 0; i < m.w; i++) {
      const px = m.x + i;
      if (px < 0 || px >= pw) continue;
      const k = j * m.w + i;
      if (cover[k]) page[py * pw + px] = m.ink[k];
    }
  }
}

/** Merge several page masks (in draw order) into one covering their union. */
export function mergeMasks(masks: PageMask[]): PageMask | null {
  if (!masks.length) return null;
  const x = Math.min(...masks.map((m) => m.x));
  const y = Math.min(...masks.map((m) => m.y));
  const x1 = Math.max(...masks.map((m) => m.x + m.w));
  const y1 = Math.max(...masks.map((m) => m.y + m.h));
  const w = x1 - x;
  const h = y1 - y;
  const ink = new Uint8Array(w * h);
  const cover = new Uint8Array(w * h);
  for (const m of masks) {
    const c = m.cover ?? m.ink;
    for (let j = 0; j < m.h; j++)
      for (let i = 0; i < m.w; i++) {
        const k = j * m.w + i;
        if (!c[k]) continue;
        const d = (m.y + j - y) * w + (m.x + i - x);
        ink[d] = m.ink[k];
        cover[d] = 1;
      }
  }
  return { x, y, w, h, ink, cover };
}
