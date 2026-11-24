import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { zlibSync } from 'fflate';
import { encode as encodeJpeg } from 'jpeg-js';
import { GifWriter } from 'omggif';
import { encode as encodePng } from 'fast-png';
import {
  assertStoredImageDataUrl,
  createElement,
  createTemplate,
  decodeImageBytes,
  ImageDecodeError,
  jpegStoredTooLargeMessage,
  MAX_DATA_URL_CHARS,
  renderLabelSync,
  rgbaToGray,
  scaleBilinear,
  jpegDimensions,
  sniffImage,
  stripPngColorChunks,
  transcodeJpegToPng,
  type ImageProvider,
  type LabelTemplate,
} from '../src';
import { FontRegistry } from '../src/font/registry';
import { FIXTURES } from './helpers';
import { buildChannelPng, crossEndPngs, grayBaselinePngs } from './lowbit-png';

function pngBytes(width: number, height: number, paint: (data: Buffer) => void, gamma?: number): Uint8Array {
  const png = new PNG({ width, height });
  paint(png.data);
  const raw = PNG.sync.write(png);
  if (gamma === undefined) return raw;
  return insertChunk(raw, 'gAMA', uint32(Math.round(gamma * 100000)));
}

function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function crc32(buf: Buffer): number {
  // PNG CRC matches zlib.crc32.
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function insertChunk(png: Buffer, type: string, data: Buffer): Uint8Array {
  const body = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.concat([uint32(data.length), body, uint32(crc32(body))]);
  const idat = png.indexOf(Buffer.from('IDAT'));
  if (idat < 4) throw new Error('no IDAT');
  return Buffer.concat([png.subarray(0, idat - 4), chunk, png.subarray(idat - 4)]);
}

function memImages(src: string, width: number, height: number, gray: Uint8Array): ImageProvider {
  const img = { width, height, gray };
  return {
    get(s) {
      return s === src ? img : null;
    },
    load: async (s) => (s === src ? img : null),
  };
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = Buffer.concat([Buffer.from(type), Buffer.from(data)]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function packBits(width: number, height: number, depth: number, samples: number[]): Uint8Array {
  const rowBytes = Math.ceil((width * depth) / 8);
  const raw = new Uint8Array(height * (1 + rowBytes));
  const mask = (1 << depth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      raw[y * (1 + rowBytes) + 1 + (bit >> 3)] |= (samples[y * width + x] & mask) << (8 - depth - (bit & 7));
    }
  }
  return raw;
}

function buildPng(opts: { width: number; height: number; depth: number; colorType: number; samples: number[]; palette?: number[][]; trns?: Uint8Array }): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, opts.width);
  view.setUint32(4, opts.height);
  ihdr[8] = opts.depth;
  ihdr[9] = opts.colorType;
  const parts: Uint8Array[] = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr)];
  if (opts.palette) {
    const plte = new Uint8Array(opts.palette.length * 3);
    opts.palette.forEach((rgb, i) => plte.set(rgb.slice(0, 3), i * 3));
    parts.push(pngChunk('PLTE', plte));
  }
  if (opts.trns) parts.push(pngChunk('tRNS', opts.trns));
  parts.push(pngChunk('IDAT', zlibSync(packBits(opts.width, opts.height, opts.depth, opts.samples))));
  parts.push(pngChunk('IEND', new Uint8Array()));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe('image decode', () => {
  it('composites a semi-transparent PNG onto white and ignores gAMA', () => {
    const paint = (data: Buffer) => {
      data[0] = 255;
      data[1] = 0;
      data[2] = 0;
      data[3] = 128;
    };
    const plain = pngBytes(1, 1, paint);
    const gama = pngBytes(1, 1, paint, 0.45455);
    expect(stripPngColorChunks(gama).includes).toBeTypeOf('function');
    expect(Buffer.from(stripPngColorChunks(gama)).includes(Buffer.from('gAMA'))).toBe(false);
    const expected = rgbaToGray(Uint8Array.from([255, 0, 0, 128]), 1, 1);
    expect(decodeImageBytes(plain)).toEqual(expected);
    expect(decodeImageBytes(gama)).toEqual(expected);
  });

  it('rejects a non-image and a PNG whose header exceeds the pixel cap', () => {
    expect(() => decodeImageBytes(Uint8Array.from([0x42, 0x4d, 0, 0, 0, 0]))).toThrow(/只支持 PNG/);
    const hdr = new Uint8Array(24);
    hdr.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
    hdr.set([0x49, 0x48, 0x44, 0x52], 12);
    hdr[16] = 0x05;
    hdr[17] = 0xf5;
    hdr[18] = 0xe1;
    hdr[19] = 0x00;
    hdr[23] = 1;
    expect(sniffImage(hdr)).toBe('image/png');
    expect(() => decodeImageBytes(hdr)).toThrow(/像素数超出/);
  });

  it('decodes JPEG and GIF without canvas', () => {
    const rgba = Buffer.alloc(16 * 16 * 4, 255);
    const jpg = encodeJpeg({ data: rgba, width: 16, height: 16 }, 95);
    const jpegGray = decodeImageBytes(jpg.data);
    expect(jpegGray).toMatchObject({ width: 16, height: 16 });
    expect(jpegGray.gray[0]).toBeGreaterThan(250);
    expect(jpegGray.gray[16 * 16 - 1]).toBeGreaterThan(250);

    const gif = new Uint8Array(256);
    const writer = new GifWriter(gif, 2, 1, { palette: [0xff0000, 0x000000] });
    writer.addFrame(0, 0, 2, 1, [0, 1]);
    const gifGray = decodeImageBytes(gif.subarray(0, writer.end()));
    expect(gifGray.width).toBe(2);
    expect(gifGray.gray[0]).toBe(rgbaToGray(Uint8Array.from([255, 0, 0, 255]), 1, 1).gray[0]);
    expect(gifGray.gray[1]).toBe(0);
  });

  it('expands 1/2/4-bit grayscale and palette PNGs the way Go does', () => {
    const gray = (depth: number, samples: number[], trns?: number) =>
      decodeImageBytes(buildPng({ width: samples.length, height: 1, depth, colorType: 0, samples, trns: trns === undefined ? undefined : Uint8Array.from([0, trns]) })).gray;
    expect([...gray(1, [0, 1, 1, 0])]).toEqual([0, 255, 255, 0]);
    expect([...gray(2, [0, 1, 2, 3])]).toEqual([0, 85, 170, 255]);
    expect([...gray(4, [0, 15])]).toEqual([0, 255]);
    expect([...gray(2, [0, 1, 2, 3], 1)]).toEqual([0, 255, 170, 255]);

    const redBlack = decodeImageBytes(buildPng({ width: 2, height: 1, depth: 1, colorType: 3, samples: [0, 1], palette: [[255, 0, 0], [0, 0, 0]] }));
    expect([...redBlack.gray]).toEqual([rgbaToGray(Uint8Array.from([255, 0, 0, 255]), 1, 1).gray[0], 0]);
    const keyed = decodeImageBytes(buildPng({ width: 2, height: 1, depth: 4, colorType: 3, samples: [0, 1], palette: [[255, 0, 0], [0, 0, 255]], trns: Uint8Array.from([0]) }));
    expect(keyed.gray[0]).toBe(255);
    expect(keyed.gray[1]).toBe(rgbaToGray(Uint8Array.from([0, 0, 255, 255]), 1, 1).gray[0]);
  });

  it('matches the Go gray baseline for low-bit, palette and 8-bit PNGs', () => {
    const dir = path.join(FIXTURES, 'image-decode/gray');
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'image-decode/gray.json'), 'utf8')) as Record<string, string>;
    const names = Object.keys(expected).sort();
    const dirNames = fs.readdirSync(dir).filter((name) => name.endsWith('.png')).sort();
    const built = grayBaselinePngs();
    expect(built.map((sample) => sample.name).sort()).toEqual(dirNames);
    expect(names).toEqual(dirNames);
    for (const sample of built) {
      expect(Buffer.from(sample.bytes), sample.name).toEqual(fs.readFileSync(path.join(dir, sample.name)));
    }
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const bytes = fs.readFileSync(path.join(dir, name));
      expect(Buffer.from(decodeImageBytes(bytes).gray).toString('hex'), name).toBe(expected[name]);
    }

    const [bit1, bit2, bit4, pal, gray8] = crossEndPngs();
    const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'image-decode/template.json'), 'utf8')) as { assets: Record<string, { data: string }> };
    ['adam7g1', 'adam7g2', 'adam7g4', 'adam7pal', 'gray8'].forEach((name, i) => {
      const b64 = fixture.assets[name]?.data.split(',')[1] ?? '';
      expect(Buffer.from(b64, 'base64'), name).toEqual(Buffer.from([bit1, bit2, bit4, pal, gray8][i]!.bytes));
    });
  });

  it('matches the Go GIF baseline, including files that must fail', () => {
    const dir = path.join(FIXTURES, 'image-decode/gif');
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'image-decode/gif.json'), 'utf8')) as Record<string, { width?: number; height?: number; gray?: string; error?: boolean }>;
    const names = fs.readdirSync(dir).filter((name) => name.endsWith('.gif')).sort();
    expect(Object.keys(expected).sort()).toEqual(names);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const bytes = fs.readFileSync(path.join(dir, name));
      const want = expected[name];
      if (want?.error) {
        expect(() => decodeImageBytes(bytes), name).toThrow(ImageDecodeError);
        continue;
      }
      const got = decodeImageBytes(bytes);
      expect(got.width, name).toBe(want?.width);
      expect(got.height, name).toBe(want?.height);
      expect(Buffer.from(got.gray).toString('hex'), name).toBe(want?.gray);
    }
  });

  it('rejects the same illegal truecolor PLTE files Go rejects', () => {
    const dir = path.join(FIXTURES, 'image-decode/png-bad');
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'image-decode/png-bad.json'), 'utf8')) as Record<string, { error?: boolean }>;
    const names = fs.readdirSync(dir).filter((name) => name.endsWith('.png')).sort();
    expect(Object.keys(expected).sort()).toEqual(names);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(expected[name]?.error, name).toBe(true);
      expect(() => decodeImageBytes(fs.readFileSync(path.join(dir, name))), name).toThrow(/PNG 调色板/);
    }
  });

  function envelope(width: number, height: number, depth: number, colorType: number, interlace: boolean, idat: Uint8Array, chunks?: Uint8Array[]): Uint8Array {
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    ihdr[8] = depth;
    ihdr[9] = colorType;
    ihdr[12] = interlace ? 1 : 0;
    const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...(chunks ?? []), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array())];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  it('stops a zlib bomb before the inflated bytes are kept', () => {
    const bomb = zlibSync(new Uint8Array(64 * 1024 * 1024));
    const files = [
      envelope(1, 1, 1, 0, true, bomb),
      envelope(1, 1, 8, 0, false, bomb),
    ];
    for (const file of files) {
      const started = performance.now();
      let caught: unknown;
      try {
        decodeImageBytes(file);
      } catch (e) {
        caught = e;
      }
      expect(performance.now() - started).toBeLessThan(100);
      expect(caught).toBeInstanceOf(ImageDecodeError);
      expect((caught as ImageDecodeError).message).toMatch(/PNG 像素数据过长/);
    }
  });

  it('rejects short and extra pixel data', () => {
    const short = envelope(1, 1, 8, 0, false, zlibSync(Uint8Array.from([0])));
    const extra = envelope(1, 1, 8, 0, false, zlibSync(Uint8Array.from([0, 128, 0])));
    const interlacedExtra = envelope(1, 1, 1, 0, true, zlibSync(Uint8Array.from([0, 0, 0])));
    expect(() => decodeImageBytes(short)).toThrow(/PNG 像素数据不完整/);
    expect(() => decodeImageBytes(extra)).toThrow(/PNG 像素数据过长/);
    expect(() => decodeImageBytes(interlacedExtra)).toThrow(/PNG 像素数据过长/);
    const missingEnd = envelope(1, 1, 1, 0, false, zlibSync(Uint8Array.from([0, 0]))).subarray(0, -12);
    expect(() => decodeImageBytes(missingEnd)).toThrow(/PNG 数据不完整/);
    const trnsFirst = envelope(1, 1, 1, 3, false, zlibSync(Uint8Array.from([0, 0])), [pngChunk('tRNS', Uint8Array.from([0])), pngChunk('PLTE', Uint8Array.from([0, 0, 0]))]);
    expect(() => decodeImageBytes(trnsFirst)).toThrow(/PNG 块顺序不正确/);
    const second = new Uint8Array(13);
    const view = new DataView(second.buffer);
    view.setUint32(0, 2);
    view.setUint32(4, 2);
    second[8] = 8;
    const dup = envelope(1, 1, 8, 0, false, zlibSync(Uint8Array.from([0, 10])), [pngChunk('IHDR', second)]);
    expect(() => decodeImageBytes(dup)).toThrow(/PNG 块顺序不正确/);
  });

  function sofJpeg(width: number, height: number): Uint8Array {
    return Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
  }

  function concatBytes(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  function spliceBeforeIend(png: Uint8Array, extra: Uint8Array): Uint8Array {
    return concatBytes([png.subarray(0, png.length - 12), extra, png.subarray(png.length - 12)]);
  }

  it('ignores a suggested palette and a truecolor PLTE that arrives after IDAT', () => {
    const samples = [0, 255, 0, 0, 0, 255, 255, 255, 0, 1, 2, 3];
    const plain = buildChannelPng({ width: 2, height: 2, depth: 8, colorType: 2, samples });
    const hinted = buildChannelPng({
      width: 2,
      height: 2,
      depth: 8,
      colorType: 2,
      samples,
      palette: [
        [255, 0, 0],
        [0, 0, 0],
      ],
    });
    expect(Buffer.from(hinted).includes(Buffer.from('PLTE'))).toBe(true);
    expect(decodeImageBytes(hinted)).toEqual(decodeImageBytes(plain));
    const deep = buildChannelPng({ width: 1, height: 1, depth: 16, colorType: 2, samples: [0x7fff, 0x2aaa, 0x8000] });
    const deepHinted = buildChannelPng({
      width: 1,
      height: 1,
      depth: 16,
      colorType: 2,
      samples: [0x7fff, 0x2aaa, 0x8000],
      palette: [[255, 0, 0]],
    });
    expect(decodeImageBytes(deepHinted)).toEqual(decodeImageBytes(deep));
    const rgba = [255, 0, 0, 128, 0, 0, 255, 255];
    const rgbaPlain = buildChannelPng({ width: 2, height: 1, depth: 8, colorType: 6, samples: rgba });
    const rgbaHinted = buildChannelPng({
      width: 2,
      height: 1,
      depth: 8,
      colorType: 6,
      samples: rgba,
      palette: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });
    expect(Buffer.from(rgbaHinted).includes(Buffer.from('PLTE'))).toBe(true);
    expect(decodeImageBytes(rgbaHinted)).toEqual(decodeImageBytes(rgbaPlain));
    expect(() => decodeImageBytes(spliceBeforeIend(plain, pngChunk('PLTE', Uint8Array.from([255, 0, 0]))))).toThrow(/PNG 块顺序不正确/);
  });

  it('does not append an IDAT that follows another chunk', () => {
    const base = buildChannelPng({ width: 1, height: 1, depth: 8, colorType: 0, samples: [128] });
    const text = pngChunk('tEXt', Uint8Array.from(Buffer.from('Comment\0x')));
    const extra = pngChunk('IDAT', zlibSync(Uint8Array.from([0, 0])));
    expect(decodeImageBytes(spliceBeforeIend(base, concatBytes([text, extra])))).toEqual(decodeImageBytes(base));

    const view = Buffer.from(base);
    const idatAt = view.indexOf(Buffer.from('IDAT')) - 4;
    const idatLen = view.readUInt32BE(idatAt);
    const payload = base.subarray(idatAt + 8, idatAt + 8 + idatLen);
    const mid = Math.max(1, Math.floor(payload.length / 2));
    const ihdrEnd = 8 + 12 + 13;
    const split = concatBytes([
      base.subarray(0, ihdrEnd),
      pngChunk('IDAT', payload.subarray(0, mid)),
      text,
      pngChunk('IDAT', payload.subarray(mid)),
      pngChunk('IEND', new Uint8Array()),
    ]);
    expect(() => decodeImageBytes(split)).toThrow(/PNG (数据|像素数据)不完整/);
  });

  it('rejects a JPEG over 4 million pixels before decoding it', () => {
    expect(() => decodeImageBytes(sofJpeg(100, 100))).toThrow(/JPEG 解码失败/);
    let caught: unknown;
    try {
      decodeImageBytes(sofJpeg(2100, 2000));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImageDecodeError);
    expect((caught as ImageDecodeError).message).toBe('图片太大，请缩小到约 400 万像素以内');
    expect((caught as ImageDecodeError).code).toBe('image-too-large');
    for (const [width, height] of [
      [16385, 1],
      [1, 16385],
    ] as const) {
      let edge: unknown;
      try {
        decodeImageBytes(sofJpeg(width, height));
      } catch (e) {
        edge = e;
      }
      expect(edge, `${width}x${height}`).toBeInstanceOf(ImageDecodeError);
      expect((edge as ImageDecodeError).code).toBe('image-too-large');
    }
    // 16384 is the largest edge that is still allowed. A fake SOF of that size
    // fails in the JPEG decoder, not as image-too-large.
    for (const [width, height] of [
      [16384, 1],
      [1, 16384],
    ] as const) {
      let edge: unknown;
      try {
        decodeImageBytes(sofJpeg(width, height));
      } catch (e) {
        edge = e;
      }
      expect(edge, `${width}x${height}`).toBeInstanceOf(ImageDecodeError);
      expect((edge as ImageDecodeError).code, `${width}x${height}`).not.toBe('image-too-large');
      expect((edge as ImageDecodeError).message, `${width}x${height}`).toMatch(/JPEG 解码失败/);
    }
    expect(jpegDimensions(sofJpeg(2, 1))).toEqual({ width: 2, height: 1 });
    expect(jpegDimensions(sofJpeg(1, 2))).toEqual({ width: 1, height: 2 });

    const jpg = encodeJpeg({ data: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]), width: 2, height: 1 }, 90);
    const decoded = decodeImageBytes(jpg.data);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    // A DHT placed before SOF whose payload looks like a 16385×2 frame. Treating
    // DHT as SOF would report that size; the real frame is the 2×1 image above.
    const dhtPayload = Uint8Array.from([0x08, 0x40, 0x01, 0x00, 0x02, 0x01, 0x11]);
    const dhtLen = dhtPayload.length + 2;
    const dht = Uint8Array.from([0xff, 0xc4, dhtLen >> 8, dhtLen & 0xff, ...dhtPayload]);
    const hidden = concatBytes([jpg.data.subarray(0, 2), dht, jpg.data.subarray(2)]);
    expect(jpegDimensions(hidden)).toEqual({ width: 2, height: 1 });
  });

  it('rejects a cyclic GIF code table and stops after the first frame', () => {
    const cyclic = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x86, 0x01, 0, 0x3b,
    ]);
    const started = Date.now();
    expect(() => decodeImageBytes(cyclic)).toThrow(/GIF/);
    expect(Date.now() - started).toBeLessThan(1000);

    const buf = new Uint8Array(64);
    const writer = new GifWriter(buf, 1, 1, { palette: [0, 0xffffff] });
    writer.addFrame(0, 0, 1, 1, [0]);
    const once = buf.subarray(0, writer.end());
    const imgAt = once.indexOf(0x2c);
    const frame = once.subarray(imgAt, once.length - 1);
    const many = new Uint8Array(imgAt + frame.length * 300 + 1);
    many.set(once.subarray(0, imgAt));
    for (let i = 0; i < 300; i++) many.set(frame, imgAt + i * frame.length);
    many[many.length - 1] = 0x3b;
    const first = decodeImageBytes(many);
    expect(first).toEqual({ width: 1, height: 1, gray: Uint8Array.from([0]) });
    expect(decodeImageBytes(once.subarray(0, once.length - 1))).toEqual(first);
    const junk = Uint8Array.from(once);
    junk[junk.length - 1] = 0x99;
    expect(decodeImageBytes(junk)).toEqual(first);
  });

  it('stores an uploaded JPEG as an 8-bit gray PNG with the same pixels', () => {
    const rgba = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = (i / 4) % 251;
      rgba[i + 1] = (i / 2) % 241;
      rgba[i + 2] = i % 229;
      rgba[i + 3] = 255;
    }
    const jpg = encodeJpeg({ data: rgba, width: 32, height: 32 }, 90);
    const png = transcodeJpegToPng(jpg.data);
    expect(sniffImage(png.bytes)).toBe('image/png');
    expect(png.bytes[24]).toBe(8);
    expect(png.bytes[25]).toBe(0);
    expect(Buffer.from(png.bytes).includes(Buffer.from('gAMA'))).toBe(false);
    const stored = decodeImageBytes(png.bytes);
    expect(stored).toEqual(decodeImageBytes(jpg.data));
    const expanded = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < stored.gray.length; i++) {
      expanded[i * 4] = expanded[i * 4 + 1] = expanded[i * 4 + 2] = stored.gray[i];
      expanded[i * 4 + 3] = 255;
    }
    const rgbaPng = encodePng({ width: 32, height: 32, data: expanded, channels: 4, depth: 8 });
    expect(png.bytes.length).toBeLessThan(rgbaPng.length);
    expect(jpegStoredTooLargeMessage()).toBe('图片太大，请缩小到约 400 万像素以内');
    expect(() => assertStoredImageDataUrl('x'.repeat(MAX_DATA_URL_CHARS + 1))).toThrow(/约 400 万像素以内/);
  });

  it('scales only the requested region and matches a full-buffer crop', () => {
    const gray = Uint8Array.from({ length: 16 }, (_, i) => i * 15);
    const img = { width: 4, height: 4, gray };
    const full = scaleBilinear(img, 8, 8);
    const region = scaleBilinear(img, 8, 8, { x: 2, y: 3, w: 4, h: 2 });
    expect(region).toHaveLength(8);
    expect(full).toHaveLength(64);
    for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) expect(region[j * 4 + i]).toBe(full[(3 + j) * 8 + 2 + i]);
  });

  it('cover of a thin image allocates only the visible box', () => {
    const t = createTemplate({ width: 60, height: 40 });
    const el = createElement('image', { x: 0, y: 0 }, new Set());
    el.width = 60;
    el.height = 40;
    el.props = { src: 'mem:thin', fit: 'cover', dither: 'none' };
    t.elements = [el];
    const gray = new Uint8Array(5000);
    const out = renderLabelSync(t, {}, { fonts: new FontRegistry(), images: memImages('mem:thin', 1, 5000, gray), irPayloads: false });
    expect(out.errors).toEqual([]);
    const op = out.pages[0]?.ops.find((o) => o.op === 'bitmap');
    expect(Number(op?.w) * Number(op?.h)).toBe(480 * 320);
  });

  it('rejects a source image past the edge cap as image-too-large', () => {
    const t = createTemplate({ width: 60, height: 40 });
    const el = createElement('image', { x: 0, y: 0 }, new Set());
    el.props = { src: 'mem:wide', fit: 'contain', dither: 'none' };
    t.elements = [el];
    const out = renderLabelSync(t, {}, { fonts: new FontRegistry(), images: memImages('mem:wide', 16385, 1, new Uint8Array(16385)), irPayloads: false });
    expect(out.pages).toEqual([]);
    expect(out.errors[0]?.code).toBe('image-too-large');
  });

  it('treats an unknown fit as contain and crops cover to the element box', () => {
    const t = (fit: string): LabelTemplate => {
      const template = createTemplate({ width: 20, height: 10 });
      const el = createElement('image', { x: 0, y: 0 }, new Set());
      el.width = 20;
      el.height = 10;
      el.props = { src: 'mem:wide', fit: fit as 'contain', dither: 'none', threshold: 128 };
      template.elements = [el];
      return template;
    };
    const gray = Uint8Array.from({ length: 8 }, (_, i) => (i < 4 ? 0 : 255));
    const provider = memImages('mem:wide', 8, 1, gray);
    const opts = { fonts: new FontRegistry(), images: provider, irPayloads: true };
    const contain = renderLabelSync(t('contain'), {}, opts);
    const unknown = renderLabelSync(t('nope'), {}, opts);
    const cover = renderLabelSync(t('cover'), {}, opts);
    const bitmap = (template: ReturnType<typeof renderLabelSync>) => template.pages[0]?.ops.find((op) => op.op === 'bitmap');
    expect(bitmap(unknown)).toEqual(bitmap(contain));
    const coverOp = bitmap(cover);
    const cw = Number(coverOp?.w);
    const ch = Number(coverOp?.h);
    expect(cw * ch).toBe(160 * 80);
  });
});
