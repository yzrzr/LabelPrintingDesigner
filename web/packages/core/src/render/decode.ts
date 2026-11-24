// Pure-JS image decode. Samples stay as stored in the file: PNG ancillary
// colour chunks (gAMA, cHRM, iCCP, sRGB, cICP) are dropped before decode so
// gamma and ICC are never applied. This matches Go's image/png, which ignores
// those chunks. JPEG is decoded by jpeg-js (no ICC). Nothing here uses canvas,
// so premultiplied-alpha rounding and browser colour management cannot change
// the gray pixels the designer previews. An uploaded JPEG is transcoded to an
// 8-bit grayscale PNG before it is stored, so preview and print decode the same
// PNG. A template that already contains a JPEG is still decoded here; that
// preview is only approximate.
import { Unzlib } from 'fflate';
import { convertIndexedToRgb, decode as decodePng, encode as encodePng, type DecodedPng } from 'fast-png';
import { decode as decodeJpeg } from 'jpeg-js';
import { rgbaToGray, type GrayImage } from './image';
import { exceedsPixels, ImageDecodeError, MAX_DATA_URL_CHARS, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from './limits';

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

/** PNG CRC-32 (IEEE), over the chunk type and data. Same bit walk as the fixture builder. */
function pngCrc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** Drop PNG chunks whose type `drop` accepts. Other chunks, including their CRCs, stay intact. */
function stripPngChunks(bytes: Uint8Array, drop: (type: string) => boolean): Uint8Array {
  if (sniffImage(bytes) !== 'image/png') return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let off = 8;
  let changed = false;
  while (off + 12 <= bytes.length) {
    const len = readU32(bytes, off);
    const end = off + 12 + len;
    if (end > bytes.length) break;
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    if (drop(type)) changed = true;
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

/** Remove colour-management chunks. Other chunks, including their CRCs, stay intact. */
export function stripPngColorChunks(bytes: Uint8Array): Uint8Array {
  return stripPngChunks(bytes, (type) => PNG_DROP.has(type));
}

function byteLimitMessage(): string {
  return `图片超过 ${MAX_IMAGE_BYTES / (1024 * 1024)} MB 上限`;
}

function pixelLimitMessage(): string {
  return `图片像素数超出 ${MAX_IMAGE_PIXELS} 的上限`;
}

function rejectPixels(w: number, h: number) {
  if (exceedsPixels(w, h)) throw new ImageDecodeError(pixelLimitMessage(), 'image-too-large');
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
  rejectPixels(w, h);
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
  if (depth === 1 || depth === 2 || depth === 4) return expandLowGray(png);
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

/** 1/2/4-bit grayscale, scaled the same way as Go's image/png (`sample * 255 / (2^d-1)`). tRNS matches the scaled sample. */
function expandLowGray(png: DecodedPng): Uint8Array {
  const depth = png.depth;
  if (png.channels !== 1 || (depth !== 1 && depth !== 2 && depth !== 4)) throw new ImageDecodeError('不支持的 PNG 颜色类型');
  const scale = depth === 1 ? 0xff : depth === 2 ? 0x55 : 0x11;
  const mask = (1 << depth) - 1;
  const w = png.width;
  const h = png.height;
  const rowBytes = Math.ceil((w * depth) / 8);
  const packed = png.data as Uint8Array;
  if (packed.length !== rowBytes * h) throw new ImageDecodeError('PNG 像素数据长度不正确');
  const rawKey = png.transparency && png.transparency.length >= 1 ? png.transparency[0] & mask : -1;
  const key = rawKey < 0 ? -1 : rawKey * scale;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < w; x++) {
      const bit = x * depth;
      const sample = (packed[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask;
      const ycol = sample * scale;
      const o = (y * w + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = ycol;
      rgba[o + 3] = ycol === key ? 0 : 255;
    }
  }
  return rgba;
}

/** Adam7 pass origin and step. https://www.w3.org/TR/PNG/#8Interlace */
const ADAM7: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function pngFail(message: string): never {
  throw new ImageDecodeError(message.startsWith('PNG') ? message : `PNG 解码失败：${message}`);
}

/** Same 8 KB push size as the zip guard in catalog.ts. One push is inflated before the callback runs. */
const INFLATE_STEP = 8192;

/** A non-interlaced image is one pass that covers every pixel. */
const PASS_NONE: ReadonlyArray<readonly [number, number, number, number]> = [[0, 0, 1, 1]];

const STAGE_START = 0;
const STAGE_IHDR = 1;
const STAGE_PLTE = 2;
const STAGE_TRNS = 3;
const STAGE_IDAT = 4;
const STAGE_AFTER = 5;

interface PngInfo {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlace: number;
  channels: number;
  palette?: Uint8Array;
  trns?: Uint8Array;
  idat: Uint8Array;
}

/** Channels for a PNG colour type, or null when the depth/type pair is not valid. */
function pngChannels(depth: number, colorType: number): number | null {
  const allowed: Record<number, readonly number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  if (!allowed[colorType]?.includes(depth)) return null;
  return channels[colorType] ?? null;
}

/** Uncompressed IDAT size: one filter byte plus the packed samples, for every non-empty pass. */
function pngScanlineBytes(width: number, height: number, depth: number, channels: number, interlace: number): number {
  const passes = interlace === 1 ? ADAM7 : PASS_NONE;
  let total = 0;
  const bits = depth * channels;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = passSpan(width, x0, dx);
    const ph = passSpan(height, y0, dy);
    if (pw <= 0 || ph <= 0) continue;
    total += ph * (1 + Math.ceil((pw * bits) / 8));
  }
  return total;
}

/**
 * Inflate a zlib IDAT and stop once the output passes `expected`.
 * `unzlibSync` (even with an `out` buffer) expands the whole stream first.
 * A short result is incomplete pixel data; anything past `expected` is too long,
 * which is Go's `too much pixel data`.
 */
function inflateIdatBounded(idat: Uint8Array, expected: number): Uint8Array {
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > 40 * 1024 * 1024) pngFail('PNG 像素数据过长');
  const out = new Uint8Array(expected);
  let got = 0;
  let overflow = false;
  const uz = new Unzlib((data) => {
    if (overflow || data.length === 0) return;
    if (got + data.length > expected) {
      overflow = true;
      return;
    }
    out.set(data, got);
    got += data.length;
  });
  try {
    if (idat.length === 0) uz.push(new Uint8Array(0), true);
    else {
      for (let i = 0; i < idat.length; i += INFLATE_STEP) {
        const end = Math.min(idat.length, i + INFLATE_STEP);
        uz.push(idat.subarray(i, end), end === idat.length);
        if (overflow) break;
      }
    }
  } catch {
    pngFail('PNG 数据不完整');
  }
  if (overflow || got > expected) pngFail('PNG 像素数据过长');
  if (got < expected) pngFail('PNG 像素数据不完整');
  return out;
}

/**
 * Walk PNG chunks the way Go's parseChunk does: IHDR once, PLTE and tRNS before IDAT,
 * IDAT consecutive, IEND required. Later IDAT chunks after another chunk are ignored.
 * Adler32 is not checked. Chunk CRC is not checked either, except a truecolor PLTE
 * (colour types 2 and 6): an empty palette, a length that is not a multiple of 3,
 * more than 256 entries, or a bad CRC is rejected. A legal suggested palette is
 * still ignored later.
 */
function readPngInfo(bytes: Uint8Array): PngInfo {
  if (sniffImage(bytes) !== 'image/png') pngFail('PNG 解码失败');
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idats: Uint8Array[] = [];
  let stage = STAGE_START;
  let sawIend = false;
  while (off + 8 <= bytes.length) {
    const len = readU32(bytes, off);
    const end = off + 12 + len;
    if (end > bytes.length) pngFail('PNG 数据不完整');
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      if (stage !== STAGE_START || len !== 13 || data[10] !== 0 || data[11] !== 0 || (data[12] !== 0 && data[12] !== 1)) pngFail(stage !== STAGE_START ? 'PNG 块顺序不正确' : 'PNG 的 IHDR 无效');
      width = readU32(data, 0);
      height = readU32(data, 4);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
      stage = STAGE_IHDR;
    } else if (type === 'PLTE') {
      if (stage !== STAGE_IHDR) pngFail('PNG 块顺序不正确');
      if (colorType !== 2 && colorType !== 3 && colorType !== 6) pngFail('PNG 调色板无效');
      if (colorType === 2 || colorType === 6) {
        // Go parsePLTE rejects these, then ignores a legal suggested palette.
        // Stripping the chunk first would hide the error from fast-png.
        const entries = len / 3;
        if (len === 0 || len % 3 !== 0 || entries > 256) pngFail('PNG 调色板无效');
        const got = readU32(bytes, off + 8 + len);
        if (pngCrc32(bytes.subarray(off + 4, off + 8 + len)) !== got) pngFail('PNG 调色板校验失败');
      }
      palette = Uint8Array.from(data);
      stage = STAGE_PLTE;
    } else if (type === 'tRNS') {
      if (colorType === 4 || colorType === 6) pngFail('PNG 的 tRNS 长度不正确');
      if (colorType === 3) {
        if (stage !== STAGE_PLTE) pngFail('PNG 块顺序不正确');
      } else if (colorType === 2) {
        if (stage !== STAGE_IHDR && stage !== STAGE_PLTE) pngFail('PNG 块顺序不正确');
      } else if (stage !== STAGE_IHDR) pngFail('PNG 块顺序不正确');
      trns = Uint8Array.from(data);
      stage = STAGE_TRNS;
    } else if (type === 'IDAT') {
      if (stage === STAGE_AFTER) {
        // Go ignores a trailing IDAT once a non-IDAT chunk has ended the run.
      } else if (stage < STAGE_IHDR || (stage === STAGE_IHDR && colorType === 3)) pngFail('PNG 块顺序不正确');
      else {
        idats.push(data);
        stage = STAGE_IDAT;
      }
    } else if (type === 'IEND') {
      if (stage !== STAGE_IDAT && stage !== STAGE_AFTER) pngFail('PNG 数据不完整');
      sawIend = true;
      break;
    } else if (stage === STAGE_IDAT) stage = STAGE_AFTER;
    off = end;
  }
  if (!sawIend) pngFail('PNG 数据不完整');
  const channels = pngChannels(depth, colorType);
  if (channels == null) pngFail('不支持的 PNG 颜色类型');
  rejectPixels(width, height);
  if (idats.length === 0) pngFail('PNG 数据不完整');
  const idat = new Uint8Array(idats.reduce((n, p) => n + p.length, 0));
  let wrote = 0;
  for (const part of idats) {
    idat.set(part, wrote);
    wrote += part.length;
  }
  return { width, height, depth, colorType, interlace, channels, palette, trns, idat };
}

function passSpan(full: number, offset: number, step: number): number {
  return Math.floor((full - offset + step - 1) / step);
}

/** Paeth reconstruction, same column walk as Go's image/png filterPaeth. */
function filterPaeth(row: Uint8Array, prev: Uint8Array, bpp: number) {
  for (let i = 0; i < bpp; i++) {
    let a = 0;
    let c = 0;
    for (let j = i; j < row.length; j += bpp) {
      const b = prev[j];
      let pa = b - c;
      let pb = a - c;
      const pc = Math.abs(pa + pb);
      pa = Math.abs(pa);
      pb = Math.abs(pb);
      const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      a = (pred + row[j]) & 0xff;
      row[j] = a;
      c = b;
    }
  }
}

function unfilterRow(filter: number, row: Uint8Array, prev: Uint8Array) {
  const bpp = 1;
  if (filter === 0) return;
  if (filter === 1) {
    for (let i = bpp; i < row.length; i++) row[i] = (row[i] + row[i - bpp]) & 0xff;
    return;
  }
  if (filter === 2) {
    for (let i = 0; i < row.length; i++) row[i] = (row[i] + prev[i]) & 0xff;
    return;
  }
  if (filter === 3) {
    for (let i = 0; i < bpp; i++) row[i] = (row[i] + (prev[i] >> 1)) & 0xff;
    for (let i = bpp; i < row.length; i++) row[i] = (row[i] + ((row[i - bpp] + prev[i]) >> 1)) & 0xff;
    return;
  }
  if (filter === 4) {
    filterPaeth(row, prev, bpp);
    return;
  }
  pngFail('PNG 扫描行过滤器无效');
}

function readSample(row: Uint8Array, x: number, depth: number): number {
  const bit = x * depth;
  return (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

/**
 * 1/2/4-bit grayscale or indexed PNG. fast-png 8 reconstructs an Adam7 pass
 * with a fractional byte width and then reports `Unsupported filter`, and its
 * non-interlaced path disagrees with Go on out-of-range palette indexes.
 * Interlace 0 is a single pass. Samples are scaled the same way as Go's image/png.
 */
function decodeLowBit(info: PngInfo, inflated: Uint8Array): GrayImage {
  const { width, height, depth, colorType, palette, trns } = info;
  if (depth !== 1 && depth !== 2 && depth !== 4) pngFail('PNG 的 IHDR 无效');
  if (colorType !== 0 && colorType !== 3) pngFail('不支持的 PNG 颜色类型');
  const np = palette ? palette.length / 3 : 0;
  if (colorType === 3) {
    if (!palette || palette.length % 3 !== 0 || np < 1 || np > 256 || np > 1 << depth) pngFail('PNG 调色板无效');
  } else if (palette) pngFail('PNG 调色板无效');
  if (colorType === 0 && trns && trns.length !== 2) pngFail('PNG 的 tRNS 长度不正确');
  if (colorType === 3 && trns && trns.length > 256) pngFail('PNG 的 tRNS 长度不正确');

  const scale = depth === 1 ? 0xff : depth === 2 ? 0x55 : 0x11;
  const grayKey = colorType === 0 && trns ? (trns[1] * scale) & 0xff : -1;
  const rgba = new Uint8Array(width * height * 4);
  let pos = 0;
  const take = (n: number): Uint8Array => {
    if (pos + n > inflated.length) pngFail('PNG 像素数据不完整');
    const slice = inflated.subarray(pos, pos + n);
    pos += n;
    return slice;
  };
  const passes = info.interlace === 1 ? ADAM7 : PASS_NONE;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = passSpan(width, x0, dx);
    const ph = passSpan(height, y0, dy);
    if (pw <= 0 || ph <= 0) continue;
    const rowBytes = Math.ceil((pw * depth) / 8);
    const prev = new Uint8Array(rowBytes);
    const row = new Uint8Array(rowBytes);
    for (let y = 0; y < ph; y++) {
      const filter = take(1)[0];
      row.set(take(rowBytes));
      unfilterRow(filter, row, prev);
      const dy0 = y0 + y * dy;
      for (let x = 0; x < pw; x++) {
        const sample = readSample(row, x, depth);
        const dx0 = x0 + x * dx;
        const o = (dy0 * width + dx0) * 4;
        if (colorType === 0) {
          const ycol = sample * scale;
          rgba[o] = rgba[o + 1] = rgba[o + 2] = ycol;
          rgba[o + 3] = ycol === grayKey ? 0 : 255;
        } else {
          const tn = trns?.length ?? 0;
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 255;
          if (sample < np) {
            r = palette![sample * 3];
            g = palette![sample * 3 + 1];
            b = palette![sample * 3 + 2];
            if (sample < tn) a = trns![sample];
          } else if (sample < tn) a = trns![sample];
          rgba[o] = r;
          rgba[o + 1] = g;
          rgba[o + 2] = b;
          rgba[o + 3] = a;
        }
      }
      prev.set(row);
    }
  }
  if (pos !== inflated.length) pngFail('PNG 像素数据过长');
  return rgbaToGray(rgba, width, height);
}

function assertPngHeader(bytes: Uint8Array) {
  if (bytes.length < 24) return;
  const type = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (type !== 'IHDR') return;
  const w = readU32(bytes, 16);
  const h = readU32(bytes, 20);
  rejectPixels(w, h);
}

function decodePngBytes(bytes: Uint8Array): GrayImage {
  assertPngHeader(bytes);
  const info = readPngInfo(bytes);
  const inflated = inflateIdatBounded(info.idat, pngScanlineBytes(info.width, info.height, info.depth, info.channels, info.interlace));
  if (info.depth < 8) return decodeLowBit(info, inflated);
  // Colour types 2 and 6 may carry a suggested palette. Go ignores it.
  // fast-png treats any PLTE as indexed and then rejects the pixels.
  let pngBytes = stripPngColorChunks(bytes);
  if (info.colorType === 2 || info.colorType === 6) pngBytes = stripPngChunks(pngBytes, (type) => type === 'PLTE');
  let png: DecodedPng;
  try {
    png = decodePng(pngBytes);
  } catch (e) {
    throw new ImageDecodeError(e instanceof Error ? `PNG 解码失败：${e.message}` : 'PNG 解码失败');
  }
  return rgbaToGray(pngToRgba(png), png.width, png.height);
}

/** SOF0–SOF15 except DHT, JPG and DAC. Height and width are big-endian, after the sample precision. */
export function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let p = 2;
  while (p + 1 < bytes.length) {
    if (bytes[p] !== 0xff) return null;
    while (p < bytes.length && bytes[p] === 0xff) p++;
    if (p >= bytes.length) return null;
    const marker = bytes[p++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > bytes.length) return null;
    const len = (bytes[p] << 8) | bytes[p + 1];
    if (len < 2 || p + len > bytes.length) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (len < 7) return null;
      return { height: (bytes[p + 3] << 8) | bytes[p + 4], width: (bytes[p + 5] << 8) | bytes[p + 6] };
    }
    p += len;
  }
  return null;
}

function decodeJpegRgba(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const size = jpegDimensions(bytes);
  if (size && exceedsPixels(size.width, size.height)) throw new ImageDecodeError(jpegStoredTooLargeMessage(), 'image-too-large');
  let raw: { width: number; height: number; data: Uint8Array | Buffer };
  try {
    raw = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: MAX_IMAGE_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 128,
    });
  } catch (e) {
    if (e instanceof ImageDecodeError) throw e;
    throw new ImageDecodeError(e instanceof Error ? `JPEG 解码失败：${e.message}` : 'JPEG 解码失败');
  }
  rejectPixels(raw.width, raw.height);
  const data = raw.data instanceof Uint8Array ? raw.data : new Uint8Array(raw.data);
  return { width: raw.width, height: raw.height, data };
}

function decodeJpegBytes(bytes: Uint8Array): GrayImage {
  const raw = decodeJpegRgba(bytes);
  return rgbaToGray(raw.data, raw.width, raw.height);
}

const MAX_GIF_STEPS = 1_000_000;

function gifError(message = 'GIF 解码失败'): never {
  throw new ImageDecodeError(message);
}

function readGifU16(bytes: Uint8Array, p: number): number {
  if (p + 2 > bytes.length) gifError('GIF 数据不完整');
  return bytes[p] | (bytes[p + 1] << 8);
}

interface GifFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  paletteOffset: number;
  /** Entries in the colour table actually used. 0 means the frame has none. */
  paletteLength: number;
  transparent: number | null;
  interlaced: boolean;
  minCodeSize: number;
  lzwOffset: number;
  lzwEnd: number;
}

function skipGifSubBlocks(bytes: Uint8Array, p: number, steps: { n: number }): number {
  while (true) {
    if (++steps.n > MAX_GIF_STEPS) gifError('GIF 块数量超出上限');
    if (p >= bytes.length) gifError('GIF 数据不完整');
    const size = bytes[p++];
    if (size === 0) return p;
    p += size;
    if (p > bytes.length) gifError('GIF 数据不完整');
  }
}

/**
 * Parse the first frame the way Go's gif.Decode does, then stop.
 * Bytes after that frame's image data are not read, so a later frame, a
 * truncated trailer, or an unknown block there does not fail the file.
 * Extensions before the image are read: unknown labels and a graphic-control
 * block whose size is not 4 or whose terminator is not 0 are errors.
 * A later graphic-control block replaces the transparent index only when its
 * own flag is set; a clear flag leaves the previous index in place. Plain text consumes a fixed 13-byte header
 * and an application extension consumes its length byte before sub-blocks,
 * matching image/gif. A length of 0 is not the end of an application block.
 */
function parseGif(bytes: Uint8Array): GifFrame {
  if (bytes.length < 13 || sniffImage(bytes) !== 'image/gif') gifError();
  const width = readGifU16(bytes, 6);
  const height = readGifU16(bytes, 8);
  rejectPixels(width, height);
  const packed = bytes[10];
  let p = 13;
  const globalPaletteOffset = p;
  let globalPaletteLength = 0;
  if (packed >> 7) {
    globalPaletteLength = 1 << ((packed & 7) + 1);
    p += globalPaletteLength * 3;
    if (p > bytes.length) gifError('GIF 数据不完整');
  }
  const steps = { n: 0 };
  let transparent: number | null = null;
  while (p < bytes.length) {
    if (++steps.n > MAX_GIF_STEPS) gifError('GIF 块数量超出上限');
    const block = bytes[p++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      if (p >= bytes.length) gifError('GIF 数据不完整');
      const label = bytes[p++];
      if (label === 0xf9) {
        if (p + 6 > bytes.length || bytes[p] !== 4 || bytes[p + 5] !== 0) gifError('GIF 图形控制块无效');
        const flags = bytes[p + 1];
        // image/gif keeps the previous index when this block's flag is clear.
        if (flags & 1) transparent = bytes[p + 4];
        p += 6;
      } else if (label === 0xfe) {
        p = skipGifSubBlocks(bytes, p, steps);
      } else if (label === 0x01) {
        if (p + 13 > bytes.length) gifError('GIF 数据不完整');
        p += 13;
        p = skipGifSubBlocks(bytes, p, steps);
      } else if (label === 0xff) {
        if (p >= bytes.length) gifError('GIF 数据不完整');
        const size = bytes[p++];
        if (size > 0) {
          if (p + size > bytes.length) gifError('GIF 数据不完整');
          p += size;
        }
        p = skipGifSubBlocks(bytes, p, steps);
      } else gifError('GIF 扩展无法识别');
      continue;
    }
    if (block !== 0x2c) gifError('GIF 块无法识别');
    const x = readGifU16(bytes, p);
    const y = readGifU16(bytes, p + 2);
    const w = readGifU16(bytes, p + 4);
    const h = readGifU16(bytes, p + 6);
    p += 8;
    if (p >= bytes.length) gifError('GIF 数据不完整');
    const pf = bytes[p++];
    let pal = globalPaletteOffset;
    let palLen = globalPaletteLength;
    if (pf >> 7) {
      palLen = 1 << ((pf & 7) + 1);
      pal = p;
      p += palLen * 3;
      if (p > bytes.length) gifError('GIF 数据不完整');
    }
    if (palLen === 0) gifError('GIF 没有调色板');
    if (p >= bytes.length) gifError('GIF 数据不完整');
    const minCodeSize = bytes[p++];
    const lzwOffset = p;
    p = skipGifSubBlocks(bytes, p, steps);
    rejectPixels(w, h);
    if (w === 0 || h === 0 || x + w > width || y + h > height) gifError('GIF 帧超出画布');
    return { x, y, width: w, height: h, paletteOffset: pal, paletteLength: palLen, transparent, interlaced: ((pf >> 6) & 1) === 1, minCodeSize, lzwOffset, lzwEnd: p };
  }
  gifError('GIF 没有图像帧');
}

/** LZW with a hard cap on codes read and on dictionary chase length, so a cyclic code table cannot spin. */
function gifLzw(bytes: Uint8Array, offset: number, end: number, minCodeSize: number, outputLength: number): Uint8Array {
  if (minCodeSize < 2 || minCodeSize > 8) gifError('GIF 码长无效');
  const output = new Uint8Array(outputLength);
  if (outputLength === 0) return output;
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let nextCode = eoiCode + 1;
  let codeSize = minCodeSize + 1;
  let codeMask = (1 << codeSize) - 1;
  let cur = 0;
  let curShift = 0;
  let p = offset;
  if (p >= end) gifError('GIF 数据不完整');
  let subSize = bytes[p++];
  const table = new Int32Array(4096);
  let prev: number | null = null;
  let op = 0;
  const maxCodes = Math.max(8, (end - offset) * 8);
  for (let iter = 0; iter < maxCodes; iter++) {
    while (curShift < codeSize) {
      if (subSize === 0 || p >= end) {
        if (op !== outputLength) gifError('GIF 图像数据不完整');
        return output;
      }
      cur |= bytes[p++] << curShift;
      curShift += 8;
      if (subSize === 1) {
        if (p >= end) gifError('GIF 数据不完整');
        subSize = bytes[p++];
      } else subSize--;
    }
    const code = cur & codeMask;
    cur >>= codeSize;
    curShift -= codeSize;
    if (code === clearCode) {
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
      codeMask = (1 << codeSize) - 1;
      prev = null;
      continue;
    }
    if (code === eoiCode) {
      if (op !== outputLength) gifError('GIF 图像数据不完整');
      return output;
    }
    // compress/lzw accepts code == hi (the KwKwK case) and rejects code > hi.
    if (code > nextCode) gifError('GIF 码表无效');
    const chaseCode = code < nextCode ? code : prev;
    if (chaseCode === null) gifError('GIF 码表无效');
    let chaseLen = 0;
    let chase = chaseCode;
    while (chase > clearCode) {
      if (++chaseLen > 4096) gifError('GIF 码表无效');
      const prefix = table[chase] >> 8;
      if (prefix === chase) gifError('GIF 码表无效');
      chase = prefix;
    }
    const k = chase & 0xff;
    const extra = chaseCode !== code ? 1 : 0;
    if (op + chaseLen + 1 + extra > outputLength) gifError('GIF 图像数据过长');
    output[op++] = k;
    op += chaseLen;
    let b = op;
    if (extra) output[op++] = k;
    chase = chaseCode;
    let left = chaseLen;
    while (left--) {
      chase = table[chase];
      output[--b] = chase & 0xff;
      chase >>= 8;
    }
    if (prev !== null && nextCode < 4096) {
      table[nextCode++] = (prev << 8) | k;
      if (nextCode >= codeMask + 1 && codeSize < 12) {
        codeSize++;
        codeMask = (codeMask << 1) | 1;
      }
    }
    prev = code;
  }
  gifError('GIF 解码超出迭代上限');
}

/** Row order of one GIF frame. Interlaced passes match image/gif uninterlace. */
function gifPassRows(height: number, interlaced: boolean): number[] {
  if (!interlaced) {
    const rows = new Array<number>(height);
    for (let y = 0; y < height; y++) rows[y] = y;
    return rows;
  }
  const rows: number[] = [];
  for (const [start, step] of [
    [0, 8],
    [4, 8],
    [2, 4],
    [1, 2],
  ] as const) {
    for (let y = start; y < height; y += step) rows.push(y);
  }
  return rows;
}

function decodeGifBytes(bytes: Uint8Array): GrayImage {
  const frame = parseGif(bytes);
  // Go's Decode returns the frame rectangle, not the logical screen. The
  // origin offset is not padding around the pixels.
  const width = frame.width;
  const height = frame.height;
  const indices = gifLzw(bytes, frame.lzwOffset, frame.lzwEnd, frame.minCodeSize, width * height);
  const rgba = new Uint8Array(width * height * 4);
  const base = frame.paletteLength;
  const trans = frame.transparent;
  // image/gif grows the palette with transparent entries through an
  // out-of-range transparent index (golang.org/issue/15059). Anything past
  // that, or past the real table when there is no such index, is an error.
  // Colours are never read from bytes after the table.
  let limit = base;
  if (trans !== null && trans >= base) limit = trans + 1;
  let i = 0;
  for (const y of gifPassRows(height, frame.interlaced)) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const index = indices[i++];
      if (index >= limit) gifError('GIF 像素越界');
      if (trans !== null && (index === trans || index >= base)) continue;
      const pal = frame.paletteOffset + index * 3;
      if (pal + 2 >= bytes.length) gifError('GIF 调色板无效');
      const o = row + x * 4;
      rgba[o] = bytes[pal];
      rgba[o + 1] = bytes[pal + 1];
      rgba[o + 2] = bytes[pal + 2];
      rgba[o + 3] = 255;
    }
  }
  return rgbaToGray(rgba, width, height);
}

/**
 * Decode a JPEG and store it as an 8-bit grayscale PNG with no colour-management
 * chunks. The samples are the §9 gray values (JPEG has no alpha, so Y is
 * unchanged when the PNG is decoded again). A one-channel photo is small enough
 * that images inside the pixel cap stay under the data URL limit.
 */
export function transcodeJpegToPng(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } {
  const raw = decodeJpegRgba(bytes);
  const gray = rgbaToGray(raw.data, raw.width, raw.height).gray;
  const png = encodePng({ width: raw.width, height: raw.height, data: gray, channels: 1, depth: 8 });
  return { bytes: png, width: raw.width, height: raw.height };
}

/** Shown when the source image is over about 4 million pixels. Checked from the JPEG SOF before jpeg-js runs. */
export function jpegStoredTooLargeMessage(): string {
  return `图片太大，请缩小到约 ${MAX_IMAGE_PIXELS / 10_000} 万像素以内`;
}

export function assertStoredImageDataUrl(data: string): void {
  if (data.length > MAX_DATA_URL_CHARS) throw new ImageDecodeError(jpegStoredTooLargeMessage(), 'image-too-large');
}

export const JPEG_PREVIEW_NOTE = '此模板含有 JPEG 图片。预览按设计器的 JPEG 解码显示，只是近似，可能与打印有少量像素差异。重新上传这些图片后会转成灰度 PNG 存入模板，预览与打印就会一致。';

export function embeddedImageIsJpeg(asset: { mime?: string; data?: string }): boolean {
  if (asset.mime === 'image/jpeg') return true;
  return /^data:image\/jpe?g\b/i.test(asset.data ?? '');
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
    rejectPixels(image.width, image.height);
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
  if (dataUrl.length > MAX_DATA_URL_CHARS) throw new ImageDecodeError(`图片 data URL 超过 ${MAX_DATA_URL_CHARS} 个字符`, 'image-too-large');
  const bytes = dataUrlToBytes(dataUrl);
  assertByteLength(bytes);
  const mime = sniffImage(bytes);
  if (!mime) throw new ImageDecodeError('只支持 PNG、JPEG、GIF、WebP 图片');
  if (mime !== 'image/webp') decodeImageBytes(bytes);
  return { mime, bytes };
}
