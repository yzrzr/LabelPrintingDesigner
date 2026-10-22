// Pure-JS image decode. Samples stay as stored in the file: PNG ancillary
// colour chunks (gAMA, cHRM, iCCP, sRGB, cICP) are dropped before decode so
// gamma and ICC are never applied. This matches Go's image/png, which ignores
// those chunks. JPEG is decoded by jpeg-js (no ICC). Nothing here uses canvas,
// so premultiplied-alpha rounding and browser colour management cannot change
// the gray pixels the designer previews.
import { convertIndexedToRgb, decode as decodePng, type DecodedPng } from 'fast-png';
import { decode as decodeJpeg } from 'jpeg-js';
import { GifReader } from 'omggif';
import { rgbaToGray, type GrayImage } from './image';
import { exceedsPixels, ImageDecodeError, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from './limits';

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const PNG_DROP = new Set(['gAMA', 'cHRM', 'iCCP', 'sRGB', 'cICP']);

export function sniffImage(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a)
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61)
    return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)
    return 'image/webp';
  return null;
}

function readU32(bytes: Uint8Array, off: number): number {
  return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
}

/** Remove colour-management chunks. Other chunks, including their CRCs, stay intact. */
export function stripPngColorChunks(bytes: Uint8Array): Uint8Array {
  if (sniffImage(bytes) !== 'image/png') return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let off = 8;
  let changed = false;
  while (off + 12 <= bytes.length) {
    const len = readU32(bytes, off);
    const end = off + 12 + len;
    if (end > bytes.length) break;
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    if (PNG_DROP.has(type)) changed = true;
    else parts.push(bytes.subarray(off, end));
    off = end;
    if (type === 'IEND') break;
  }
  if (!changed) return bytes;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function byteLimitMessage(): string {
  return `图片超过 ${MAX_IMAGE_BYTES / (1024 * 1024)} MB 上限`;
}

function pixelLimitMessage(): string {
  return `图片像素数超出 ${MAX_IMAGE_PIXELS} 的上限`;
}

function assertByteLength(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageDecodeError(byteLimitMessage());
}

function sampleAt(data: DecodedPng['data'], depth: number, index: number): number {
  const v = depth === 16 ? (data as Uint16Array)[index] : (data as Uint8Array)[index];
  return depth === 16 ? v >> 8 : v;
}

/** Expand a decoded PNG to non-premultiplied 8-bit RGBA. tRNS is a hard colour key (alpha 0). */
function pngToRgba(png: DecodedPng): Uint8Array {
  const w = png.width;
  const h = png.height;
  if (exceedsPixels(w, h)) throw new ImageDecodeError(pixelLimitMessage());
  const n = w * h;
  if (png.palette) {
    const expanded = convertIndexedToRgb(png);
    const ch = png.palette[0]?.length ?? 3;
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = expanded[i * ch] ?? 0;
      rgba[i * 4 + 1] = expanded[i * ch + 1] ?? 0;
      rgba[i * 4 + 2] = expanded[i * ch + 2] ?? 0;
      rgba[i * 4 + 3] = ch === 4 ? (expanded[i * ch + 3] ?? 255) : 255;
    }
    return rgba;
  }
  const depth = png.depth;
  const ch = png.channels;
  if (depth !== 8 && depth !== 16) throw new ImageDecodeError(`暂不支持 ${depth} 位 PNG`);
  const data = png.data;
  const expected = n * ch;
  if (data.length !== expected) throw new ImageDecodeError('PNG 像素数据长度不正确');
  const tr = png.transparency;
  const rgba = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const at = (c: number) => sampleAt(data, depth, i * ch + c);
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    if (ch === 1 || ch === 2) {
      r = g = b = at(0);
      if (ch === 2) a = at(1);
      else if (tr && tr.length >= 1 && (depth === 16 ? (data as Uint16Array)[i] : at(0)) === tr[0]) a = 0;
    } else if (ch === 3 || ch === 4) {
      r = at(0);
      g = at(1);
      b = at(2);
      if (ch === 4) a = at(3);
      else if (tr && tr.length >= 3) {
        const raw = (c: number) => (depth === 16 ? (data as Uint16Array)[i * 3 + c] : at(c));
        if (raw(0) === tr[0] && raw(1) === tr[1] && raw(2) === tr[2]) a = 0;
      }
    } else throw new ImageDecodeError('不支持的 PNG 颜色类型');
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = a;
  }
  return rgba;
}

function assertPngHeader(bytes: Uint8Array) {
  if (bytes.length < 24) return;
  const type = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (type !== 'IHDR') return;
  const w = readU32(bytes, 16);
  const h = readU32(bytes, 20);
  if (exceedsPixels(w, h)) throw new ImageDecodeError(pixelLimitMessage());
}

function decodePngBytes(bytes: Uint8Array): GrayImage {
  assertPngHeader(bytes);
  let png: DecodedPng;
  try {
    png = decodePng(stripPngColorChunks(bytes));
  } catch (e) {
    throw new ImageDecodeError(e instanceof Error ? `PNG 解码失败：${e.message}` : 'PNG 解码失败');
  }
  return rgbaToGray(pngToRgba(png), png.width, png.height);
}

function decodeJpegBytes(bytes: Uint8Array): GrayImage {
  let raw: { width: number; height: number; data: Uint8Array | Buffer };
  try {
    raw = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: MAX_IMAGE_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 128,
    });
  } catch (e) {
    throw new ImageDecodeError(e instanceof Error ? `JPEG 解码失败：${e.message}` : 'JPEG 解码失败');
  }
  if (exceedsPixels(raw.width, raw.height)) throw new ImageDecodeError(pixelLimitMessage());
  const data = raw.data instanceof Uint8Array ? raw.data : new Uint8Array(raw.data);
  return rgbaToGray(data, raw.width, raw.height);
}

function decodeGifBytes(bytes: Uint8Array): GrayImage {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch (e) {
    throw new ImageDecodeError(e instanceof Error ? `GIF 解码失败：${e.message}` : 'GIF 解码失败');
  }
  if (exceedsPixels(reader.width, reader.height)) throw new ImageDecodeError(pixelLimitMessage());
  const rgba = new Uint8Array(reader.width * reader.height * 4);
  try {
    reader.decodeAndBlitFrameRGBA(0, rgba);
  } catch (e) {
    throw new ImageDecodeError(e instanceof Error ? `GIF 解码失败：${e.message}` : 'GIF 解码失败');
  }
  return rgbaToGray(rgba, reader.width, reader.height);
}

async function nodeWebpModule(): Promise<WebAssembly.Module | undefined> {
  if (typeof process === 'undefined' || process.release?.name !== 'node') return undefined;
  const fsMod = 'node:fs/promises';
  const urlMod = 'node:url';
  const { readFile } = await import(/* @vite-ignore */ fsMod);
  const { fileURLToPath } = await import(/* @vite-ignore */ urlMod);
  const wasmPath = fileURLToPath(new URL('../../node_modules/@jsquash/webp/codec/dec/webp_dec.wasm', import.meta.url));
  return WebAssembly.compile(await readFile(wasmPath));
}

async function decodeWebpBytes(bytes: Uint8Array): Promise<GrayImage> {
  try {
    const mod = await import('@jsquash/webp/decode');
    const wasm = await nodeWebpModule();
    if (wasm) await (mod.init as (module?: WebAssembly.Module) => Promise<void>)(wasm);
    const decode = mod.default;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const image = await decode(buffer);
    if (exceedsPixels(image.width, image.height)) throw new ImageDecodeError(pixelLimitMessage());
    return rgbaToGray(image.data, image.width, image.height);
  } catch (e) {
    if (e instanceof ImageDecodeError) throw e;
    throw new ImageDecodeError(e instanceof Error ? `WebP 解码失败：${e.message}` : 'WebP 解码失败');
  }
}

/**
 * Decode PNG, JPEG or GIF synchronously. WebP is asynchronous; use `decodeImage`.
 * Throws `ImageDecodeError` for an unknown type, a size over the cap, or a corrupt file.
 */
export function decodeImageBytes(bytes: Uint8Array): GrayImage {
  assertByteLength(bytes);
  const mime = sniffImage(bytes);
  if (!mime) throw new ImageDecodeError('只支持 PNG、JPEG、GIF、WebP 图片');
  if (mime === 'image/webp') throw new ImageDecodeError('WebP 需要使用 decodeImage');
  if (mime === 'image/png') return decodePngBytes(bytes);
  if (mime === 'image/jpeg') return decodeJpegBytes(bytes);
  return decodeGifBytes(bytes);
}

/** Decode any supported image, including WebP. */
export async function decodeImage(bytes: Uint8Array): Promise<GrayImage> {
  assertByteLength(bytes);
  const mime = sniffImage(bytes);
  if (!mime) throw new ImageDecodeError('只支持 PNG、JPEG、GIF、WebP 图片');
  if (mime === 'image/webp') return decodeWebpBytes(bytes);
  return decodeImageBytes(bytes);
}

export function dataUrlToBytes(url: string): Uint8Array {
  const comma = url.indexOf(',');
  if (!url.startsWith('data:') || comma < 0) throw new ImageDecodeError('内嵌图片必须是 data URL');
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  try {
    if (/;base64/i.test(meta)) {
      const bin = atob(body.replace(/\s/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  } catch {
    throw new ImageDecodeError('图片 data URL 无法解析');
  }
}

/**
 * Type and size check for an embedded image. PNG, JPEG and GIF are fully decoded
 * so a corrupt or oversized bitmap is rejected before it enters the template.
 * WebP is sniffed here and decoded by `decodeImage` (upload and preview).
 */
export function assertImagePayload(dataUrl: string): { mime: ImageMime; bytes: Uint8Array } {
  if (dataUrl.length > MAX_IMAGE_BYTES * 2) throw new ImageDecodeError(byteLimitMessage());
  const bytes = dataUrlToBytes(dataUrl);
  assertByteLength(bytes);
  const mime = sniffImage(bytes);
  if (!mime) throw new ImageDecodeError('只支持 PNG、JPEG、GIF、WebP 图片');
  if (mime !== 'image/webp') decodeImageBytes(bytes);
  return { mime, bytes };
}
