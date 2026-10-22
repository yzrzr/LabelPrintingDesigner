// Image binarization, layout-rules §9.
import { exceedsPixels, ImageDecodeError, MAX_BITMAP_PIXELS, scaledDimTooLarge } from './limits';

export interface GrayImage {
  width: number;
  height: number;
  /** 8-bit luminance after compositing on white. */
  gray: Uint8Array;
}

export interface ImageProvider {
  /** undefined: not loaded yet; null: failed. */
  get(src: string): GrayImage | null | undefined;
  load(src: string): Promise<GrayImage | null>;
  /** Why `get` is null, when the loader reported a reason. */
  failure?(src: string): unknown;
}

/** RGBA (non-premultiplied) → white-composited 8-bit gray, Y = (299R + 587G + 114B + 500) / 1000. */
export function rgbaToGray(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): GrayImage {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3];
    const comp = (c: number) => Math.floor((c * a + 255 * (255 - a) + 127) / 255);
    const r = comp(rgba[i * 4]);
    const g = comp(rgba[i * 4 + 1]);
    const b = comp(rgba[i * 4 + 2]);
    gray[i] = Math.floor((299 * r + 587 * g + 114 * b + 500) / 1000);
  }
  return { width, height, gray };
}

export interface ScaleRegion {
  /** Origin inside the dw × dh target, in pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Bilinear scale of a gray image to dw × dh (pixel-centre mapping).
 * When `region` is set, only that window of the target is written. Sampling
 * coordinates are identical to scaling the full target and then cropping.
 */
export function scaleBilinear(img: GrayImage, dw: number, dh: number, region?: ScaleRegion): Uint8Array {
  const { width: iw, height: ih, gray } = img;
  if (exceedsPixels(iw, ih) || scaledDimTooLarge(dw) || scaledDimTooLarge(dh)) throw new ImageDecodeError('图片尺寸超出上限', 'image-too-large');
  const rx = region?.x ?? 0;
  const ry = region?.y ?? 0;
  const rw = region?.w ?? dw;
  const rh = region?.h ?? dh;
  if (!Number.isInteger(rx) || !Number.isInteger(ry) || !Number.isInteger(rw) || !Number.isInteger(rh) || rx < 0 || ry < 0 || rw < 0 || rh < 0 || rx + rw > dw || ry + rh > dh) {
    throw new ImageDecodeError('缩放区域超出目标尺寸');
  }
  if (rw > 0 && rh > Math.floor(MAX_BITMAP_PIXELS / rw)) throw new ImageDecodeError('图片尺寸超出上限', 'image-too-large');
  const out = new Uint8Array(rw * rh);
  if (!rw || !rh) return out;
  const sxScale = iw / dw;
  const syScale = ih / dh;
  for (let j = 0; j < rh; j++) {
    const y = ry + j;
    let sy = (y + 0.5) * syScale - 0.5;
    if (sy < 0) sy = 0;
    if (sy > ih - 1) sy = ih - 1;
    const y0 = Math.floor(sy);
    const y1 = Math.min(ih - 1, y0 + 1);
    const fy = sy - y0;
    for (let i = 0; i < rw; i++) {
      const x = rx + i;
      let sx = (x + 0.5) * sxScale - 0.5;
      if (sx < 0) sx = 0;
      if (sx > iw - 1) sx = iw - 1;
      const x0 = Math.floor(sx);
      const x1 = Math.min(iw - 1, x0 + 1);
      const fx = sx - x0;
      const top = gray[y0 * iw + x0] * (1 - fx) + gray[y0 * iw + x1] * fx;
      const bot = gray[y1 * iw + x0] * (1 - fx) + gray[y1 * iw + x1] * fx;
      out[j * rw + i] = Math.round(top * (1 - fy) + bot * fy);
    }
  }
  return out;
}

const BAYER8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

export function binarize(
  gray: Uint8Array,
  w: number,
  h: number,
  mode: 'none' | 'floyd-steinberg' | 'ordered',
  threshold: number,
): Uint8Array {
  const out = new Uint8Array(w * h);
  if (mode === 'none') {
    for (let i = 0; i < w * h; i++) out[i] = gray[i] < threshold ? 1 : 0;
  } else if (mode === 'ordered') {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        out[y * w + x] = gray[y * w + x] < BAYER8[y % 8][x % 8] * 4 + 2 + (threshold - 128) ? 1 : 0;
  } else {
    const err = new Int32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const old = gray[i] + err[i];
        const nv = old < threshold ? 0 : 255;
        out[i] = nv === 0 ? 1 : 0;
        const e = old - nv;
        if (x + 1 < w) err[i + 1] += Math.trunc((e * 7) / 16);
        if (y + 1 < h) {
          if (x > 0) err[i + w - 1] += Math.trunc((e * 3) / 16);
          err[i + w] += Math.trunc((e * 5) / 16);
          if (x + 1 < w) err[i + w + 1] += Math.trunc((e * 1) / 16);
        }
      }
    }
  }
  return out;
}

/** Simple in-memory provider backed by an async loader. */
export class CachedImageProvider implements ImageProvider {
  private cache = new Map<string, GrayImage | null>();
  private failures = new Map<string, unknown>();
  private pending = new Map<string, Promise<GrayImage | null>>();

  constructor(private loader: (src: string) => Promise<GrayImage>, private onLoaded?: (src: string) => void) {}

  get(src: string) {
    if (this.cache.has(src)) return this.cache.get(src);
    void this.load(src);
    return undefined;
  }

  failure(src: string): unknown {
    return this.failures.get(src);
  }

  load(src: string): Promise<GrayImage | null> {
    if (this.cache.has(src)) return Promise.resolve(this.cache.get(src)!);
    let p = this.pending.get(src);
    if (!p) {
      p = this.loader(src).then(
        (img) => {
          this.failures.delete(src);
          return img;
        },
        (err) => {
          this.failures.set(src, err);
          return null;
        },
      );
      p.then((img) => {
        this.cache.set(src, img);
        this.pending.delete(src);
        this.onLoaded?.(src);
      });
      this.pending.set(src, p);
    }
    return p;
  }
}
