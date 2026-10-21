// IR document types (spec/schema/ir-1.0.json) and 1-bit packing helpers.
import type { Warning } from '../expr';

export type IrOp = { op: 'bitmap' | 'text' | 'barcode' | 'qrcode' | 'line' | 'rect'; elementId?: string; [k: string]: unknown };

export interface IrPage {
  index: number;
  record?: number;
  page?: number;
  pages?: number;
  copies: number;
  ops: IrOp[];
}

export interface IrDocument {
  irVersion: string;
  templateId?: string;
  dpi: number;
  widthDots: number;
  heightDots: number;
  printDirection?: 0 | 180;
  media?: { type?: string; gapMm?: number; offsetMm?: number; gapDots?: number; offsetDots?: number };
  warnings: Warning[];
  pages: IrPage[];
}

/** Pack a 0/1 buffer into rows of ceil(w/8) bytes, MSB first, 1 = black; returns base64. */
export function packBits(bits: Uint8Array, w: number, h: number): string {
  return bytesToBase64(packBitsRaw(bits, w, h));
}

export function packBitsRaw(bits: Uint8Array, w: number, h: number): Uint8Array {
  const stride = Math.ceil(w / 8);
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (bits[y * w + x]) out[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
