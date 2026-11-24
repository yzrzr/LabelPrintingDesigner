// Builds PNG files the unit tests and the image-decode fixture share.
// Interlaced scanlines use the Adam7 pass order and the PNG filter predictors,
// so a decoder that only accepts filter 0, or that mis-sizes a sub-8-bit pass,
// cannot round-trip these bytes.
import { zlibSync } from 'fflate';

export interface BuiltPng {
  bytes: Uint8Array;
  width: number;
  height: number;
  /** Row-major samples before scaling (gray sample or palette index). */
  samples: number[];
}

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + data.length);
  body.set(new TextEncoder().encode(type), 0);
  body.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  out.set(u32(data.length), 0);
  out.set(body, 4);
  out.set(u32(crc32(body)), 8 + data.length);
  return out;
}

const ADAM7: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function filterRow(filter: number, raw: Uint8Array, prev: Uint8Array): Uint8Array {
  const out = new Uint8Array(raw.length);
  const left = (i: number) => (i > 0 ? raw[i - 1] : 0);
  const up = (i: number) => prev[i] ?? 0;
  const upLeft = (i: number) => (i > 0 ? (prev[i - 1] ?? 0) : 0);
  for (let i = 0; i < raw.length; i++) {
    let pred = 0;
    if (filter === 1) pred = left(i);
    else if (filter === 2) pred = up(i);
    else if (filter === 3) pred = Math.floor((left(i) + up(i)) / 2);
    else if (filter === 4) pred = paeth(left(i), up(i), upLeft(i));
    out[i] = (raw[i] - pred) & 0xff;
  }
  return out;
}

function packRow(samples: number[], depth: number): Uint8Array {
  const row = new Uint8Array(Math.ceil((samples.length * depth) / 8));
  const mask = (1 << depth) - 1;
  for (let x = 0; x < samples.length; x++) {
    const bit = x * depth;
    row[bit >> 3] |= (samples[x] & mask) << (8 - depth - (bit & 7));
  }
  return row;
}

function scanlines(width: number, height: number, depth: number, samples: number[], interlace: boolean, filters: number[]): Uint8Array {
  const rows: Uint8Array[] = [];
  const push = (packed: number[], prev: Uint8Array, filter: number) => {
    const raw = packRow(packed, depth);
    rows.push(Uint8Array.from([filter]), filterRow(filter, raw, prev));
    prev.set(raw);
  };
  if (!interlace) {
    const prev = new Uint8Array(Math.ceil((width * depth) / 8));
    for (let y = 0; y < height; y++) {
      push(samples.slice(y * width, (y + 1) * width), prev, filters[y % filters.length] ?? 0);
    }
  } else {
    let n = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = Math.floor((width - x0 + dx - 1) / dx);
      const ph = Math.floor((height - y0 + dy - 1) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const prev = new Uint8Array(Math.ceil((pw * depth) / 8));
      for (let y = 0; y < ph; y++) {
        const packed: number[] = [];
        const sy = y0 + y * dy;
        for (let x = 0; x < pw; x++) packed.push(samples[sy * width + (x0 + x * dx)]);
        push(packed, prev, filters[n % filters.length] ?? 0);
        n++;
      }
    }
  }
  const out = new Uint8Array(rows.reduce((n, r) => n + r.length, 0));
  let p = 0;
  for (const row of rows) {
    out.set(row, p);
    p += row.length;
  }
  return out;
}

export function buildLowBitPng(opts: {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  samples: number[];
  palette?: number[][];
  trns?: Uint8Array;
  interlace?: boolean;
  filters?: number[];
}): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, opts.width);
  view.setUint32(4, opts.height);
  ihdr[8] = opts.depth;
  ihdr[9] = opts.colorType;
  ihdr[12] = opts.interlace ? 1 : 0;
  const parts: Uint8Array[] = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (opts.palette) {
    const plte = new Uint8Array(opts.palette.length * 3);
    opts.palette.forEach((rgb, i) => plte.set(rgb.slice(0, 3), i * 3));
    parts.push(chunk('PLTE', plte));
  }
  if (opts.trns) parts.push(chunk('tRNS', opts.trns));
  parts.push(chunk('IDAT', zlibSync(scanlines(opts.width, opts.height, opts.depth, opts.samples, opts.interlace === true, opts.filters ?? [0]))));
  parts.push(chunk('IEND', new Uint8Array()));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function channelsFor(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`unsupported color type ${colorType}`);
  }
}

/** 8- or 16-bit gray, gray+alpha, RGB or RGBA. Filter None. Optional PLTE is a suggested palette on truecolor. */
export function buildChannelPng(opts: {
  width: number;
  height: number;
  depth: 8 | 16;
  colorType: 0 | 2 | 4 | 6;
  /** Row-major channel samples. 16-bit values are 0..65535. */
  samples: number[];
  palette?: number[][];
}): Uint8Array {
  const channels = channelsFor(opts.colorType);
  if (opts.samples.length !== opts.width * opts.height * channels) throw new Error('sample count does not match the image');
  const bps = opts.depth === 16 ? 2 : 1;
  const rowBytes = opts.width * channels * bps;
  const raw = new Uint8Array(opts.height * (1 + rowBytes));
  for (let y = 0; y < opts.height; y++) {
    const row = y * (1 + rowBytes);
    for (let i = 0; i < opts.width * channels; i++) {
      const v = opts.samples[y * opts.width * channels + i] ?? 0;
      const o = row + 1 + i * bps;
      if (bps === 2) {
        raw[o] = (v >> 8) & 0xff;
        raw[o + 1] = v & 0xff;
      } else raw[o] = v & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, opts.width);
  view.setUint32(4, opts.height);
  ihdr[8] = opts.depth;
  ihdr[9] = opts.colorType;
  const parts: Uint8Array[] = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (opts.palette) {
    const plte = new Uint8Array(opts.palette.length * 3);
    opts.palette.forEach((rgb, i) => plte.set(rgb.slice(0, 3), i * 3));
    parts.push(chunk('PLTE', plte));
  }
  parts.push(chunk('IDAT', zlibSync(raw)));
  parts.push(chunk('IEND', new Uint8Array()));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function seq(width: number, height: number, mod: number, at: (x: number, y: number) => number): number[] {
  const samples: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) samples.push(at(x, y) % mod);
  return samples;
}

/**
 * PNG samples whose gray pixels are locked by Go `toGray` in
 * `spec/fixtures/image-decode/gray.json`, not by this file.
 * Covers Adam7 and plain layout, every filter, odd widths, a tRNS low byte
 * with a non-zero high byte, an out-of-range gray key, palette indexes
 * past the palette (with and without a longer tRNS), 16-bit gray+alpha and
 * RGBA (including R16=0x7fff, A16=0x03fc), and a suggested PLTE on truecolor
 * (colour types 2 and 6).
 */
export function grayBaselinePngs(): { name: string; bytes: Uint8Array }[] {
  const filters = [0, 1, 2, 3, 4];
  const palette = [
    [255, 0, 0],
    [0, 0, 255],
  ];
  const trns = Uint8Array.from([0, 255, 0, 128, 64]);
  const indexed = [0, 1, 2, 6, 4, 3, 2, 0, 6, 1, 4, 2, 3, 6, 0, 1, 2, 4, 6, 3];
  const ramp = [0, 1, 64, 127, 128, 200, 254, 255];
  return [
    { name: 'g1-w1.png', bytes: buildLowBitPng({ width: 1, height: 1, depth: 1, colorType: 0, samples: [1], interlace: true }) },
    { name: 'g1-w9.png', bytes: buildLowBitPng({ width: 9, height: 7, depth: 1, colorType: 0, samples: seq(9, 7, 2, (x, y) => x + y + 1), interlace: true, filters }) },
    { name: 'g1-w17.png', bytes: buildLowBitPng({ width: 17, height: 2, depth: 1, colorType: 0, samples: seq(17, 2, 2, (x, y) => x + y), filters }) },
    {
      name: 'g2-trns.png',
      bytes: buildLowBitPng({ width: 7, height: 5, depth: 2, colorType: 0, samples: seq(7, 5, 4, (x, y) => x * 3 + y), trns: Uint8Array.from([0, 1]), interlace: true, filters }),
    },
    {
      name: 'g2-hibyte.png',
      bytes: buildLowBitPng({
        width: 17,
        height: 3,
        depth: 2,
        colorType: 0,
        samples: seq(17, 3, 4, (x, y) => x + y),
        trns: Uint8Array.from([0xab, 0x01]),
        interlace: true,
        filters,
      }),
    },
    {
      name: 'g2-oob.png',
      bytes: buildLowBitPng({ width: 8, height: 1, depth: 2, colorType: 0, samples: [0, 1, 2, 3, 0, 1, 2, 3], trns: Uint8Array.from([0x00, 0x04]), filters }),
    },
    { name: 'g4-w7.png', bytes: buildLowBitPng({ width: 7, height: 1, depth: 4, colorType: 0, samples: seq(7, 1, 16, (x) => x * 2 + 1), interlace: true, filters }) },
    { name: 'pal-oob.png', bytes: buildLowBitPng({ width: 5, height: 4, depth: 4, colorType: 3, samples: indexed, palette, trns, interlace: true, filters }) },
    { name: 'pal-oob-plain.png', bytes: buildLowBitPng({ width: 5, height: 4, depth: 4, colorType: 3, samples: indexed, palette, trns, filters }) },
    { name: 'g8.png', bytes: buildLowBitPng({ width: 8, height: 8, depth: 8, colorType: 0, samples: seq(8, 8, 256, (x, y) => ramp[(x + y) % ramp.length] ?? 0), filters }) },
    {
      name: 'g8-adam7.png',
      bytes: buildLowBitPng({ width: 9, height: 7, depth: 8, colorType: 0, samples: seq(9, 7, 256, (x, y) => x * 17 + y * 13), interlace: true, filters }),
    },
    {
      name: 'ga16.png',
      bytes: buildChannelPng({
        width: 4,
        height: 1,
        depth: 16,
        colorType: 4,
        // 0x807f/0x0100 is a gray+alpha pixel whose high byte and Go's old
        // premultiply round-trip disagree. 0x7fff/0x03fc is the same magnitude
        // as the RGBA sample below.
        samples: [0x807f, 0x0100, 0x7fff, 0x03fc, 0xffff, 0xffff, 0x1234, 0x0000],
      }),
    },
    {
      name: 'rgba16.png',
      bytes: buildChannelPng({
        width: 3,
        height: 1,
        depth: 16,
        colorType: 6,
        samples: [0x7fff, 0x2aaa, 0x8000, 0x03fc, 0x80ff, 0x01ff, 0xfe10, 0xffff, 0x1234, 0x5678, 0x9abc, 0x0000],
      }),
    },
    {
      name: 'rgb-plte.png',
      bytes: buildChannelPng({
        width: 2,
        height: 2,
        depth: 8,
        colorType: 2,
        samples: [0, 255, 0, 0, 0, 255, 255, 255, 0, 1, 2, 3],
        palette: [
          [255, 0, 0],
          [0, 0, 0],
        ],
      }),
    },
    {
      name: 'rgb16-plte.png',
      bytes: buildChannelPng({
        width: 1,
        height: 1,
        depth: 16,
        colorType: 2,
        samples: [0x7fff, 0x2aaa, 0x8000],
        palette: [[255, 0, 0]],
      }),
    },
    {
      name: 'rgba-plte.png',
      bytes: buildChannelPng({
        width: 2,
        height: 1,
        depth: 8,
        colorType: 6,
        // Partial alpha on the first pixel, opaque blue on the second.
        // The suggested palette is not those colours; decoding must ignore it.
        samples: [255, 0, 0, 128, 0, 0, 255, 255],
        palette: [
          [1, 2, 3],
          [4, 5, 6],
        ],
      }),
    },
  ];
}

/** Images that must survive both the pure-JS decoder and Go image/png. */
export function crossEndPngs(): BuiltPng[] {
  const filters = [1, 2, 3, 4, 0];
  const g1 = seq(9, 7, 2, (x, y) => x + y);
  const g2 = seq(7, 5, 4, (x, y) => x * 3 + y);
  const g4 = seq(6, 3, 16, (x, y) => x + y * 5);
  const indexed = seq(5, 4, 4, (x, y) => x + 2 * y);
  const ramp = [0, 64, 127, 128, 200, 255, 1, 254];
  const gray = seq(8, 8, 256, (x) => ramp[x] ?? 0);
  return [
    { width: 9, height: 7, samples: g1, bytes: buildLowBitPng({ width: 9, height: 7, depth: 1, colorType: 0, samples: g1, interlace: true, filters }) },
    { width: 7, height: 5, samples: g2, bytes: buildLowBitPng({ width: 7, height: 5, depth: 2, colorType: 0, samples: g2, trns: Uint8Array.from([0, 1]), interlace: true, filters }) },
    { width: 6, height: 3, samples: g4, bytes: buildLowBitPng({ width: 6, height: 3, depth: 4, colorType: 0, samples: g4, interlace: true, filters }) },
    {
      width: 5,
      height: 4,
      samples: indexed,
      bytes: buildLowBitPng({
        width: 5,
        height: 4,
        depth: 4,
        colorType: 3,
        samples: indexed,
        palette: [
          [255, 0, 0],
          [0, 255, 0],
          [0, 0, 255],
          [255, 255, 0],
        ],
        trns: Uint8Array.from([0]),
        interlace: true,
        filters,
      }),
    },
    { width: 8, height: 8, samples: gray, bytes: buildLowBitPng({ width: 8, height: 8, depth: 8, colorType: 0, samples: gray }) },
  ];
}
