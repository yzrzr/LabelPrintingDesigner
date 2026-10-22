// 1D barcodes, spec/docs/layout-rules.md §5.
import type { Symbology } from '../model/types';

export class BarcodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BarcodeError';
  }
}

export interface LinearEncoding {
  /** Encoded data (with computed check digits for EAN/UPC). */
  data: string;
  /** Human readable text. */
  hri: string;
  /**
   * Bar/space elements left→right starting with a bar. For code39 the values are
   * 'narrow'/'wide' markers (1 / 2); for the others they are module counts.
   */
  elements: number[];
  wideNarrow: boolean;
}

// Code 128 patterns, values 0–105 plus stop (106).
const C128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
export const CODE128_PATTERNS = C128;

type Subset = 'A' | 'B' | 'C';
const ORDER: Subset[] = ['C', 'B', 'A'];
const START: Record<Subset, number> = { A: 103, B: 104, C: 105 };
const SWITCH: Record<Subset, Record<Subset, number>> = {
  A: { A: -1, B: 100, C: 99 },
  B: { A: 101, B: -1, C: 99 },
  C: { A: 101, B: 100, C: -1 },
};

function isDigit(c: number) {
  return c >= 48 && c <= 57;
}

/** Characters consumed / code value when encoding at i in subset s, or null. */
function consume(codes: number[], i: number, s: Subset): { n: number; value: number } | null {
  const c = codes[i];
  if (s === 'C') {
    if (i + 1 < codes.length && isDigit(c) && isDigit(codes[i + 1])) return { n: 2, value: (c - 48) * 10 + (codes[i + 1] - 48) };
    return null;
  }
  if (s === 'A') return c <= 95 ? { n: 1, value: c < 32 ? c + 64 : c - 32 } : null;
  return c >= 32 && c <= 127 ? { n: 1, value: c - 32 } : null;
}

/** Symbol values (start … data/switch codes, without check and stop) per the §5.1 shortest encoding. */
export function code128Values(content: string): number[] {
  const codes = Array.from(content, (ch) => ch.codePointAt(0)!);
  if (!codes.length) throw new BarcodeError('Code128 内容为空');
  for (const c of codes) if (c > 127) throw new BarcodeError('Code128 只支持 ASCII 字符');
  const n = codes.length;
  const INF = 1e9;
  // cost[i][s]: minimal symbols to encode codes[i..] when currently in subset s.
  const cost: Record<Subset, number>[] = Array.from({ length: n + 1 }, () => ({ A: INF, B: INF, C: INF }));
  cost[n] = { A: 0, B: 0, C: 0 };
  for (let i = n - 1; i >= 0; i--) {
    for (const s of ORDER) {
      let best = INF;
      const here = consume(codes, i, s);
      if (here) best = 1 + cost[i + here.n][s];
      for (const t of ORDER) {
        if (t === s) continue;
        const there = consume(codes, i, t);
        if (there) best = Math.min(best, 2 + cost[i + there.n][t]);
      }
      cost[i][s] = best;
    }
  }
  const minStart = Math.min(...ORDER.map((x) => cost[0][x]));
  let s: Subset = ORDER.find((x) => cost[0][x] === minStart)!;
  const values = [START[s]];
  let i = 0;
  while (i < n) {
    const here = consume(codes, i, s);
    if (here && 1 + cost[i + here.n][s] === cost[i][s]) {
      values.push(here.value);
      i += here.n;
      continue;
    }
    const t = ORDER.find((t) => {
      if (t === s) return false;
      const there = consume(codes, i, t);
      return !!there && 2 + cost[i + there.n][t] === cost[i][s];
    });
    if (!t) throw new BarcodeError('Code128 编码失败');
    values.push(SWITCH[s][t]);
    s = t;
  }
  return values;
}

export function code128(content: string): LinearEncoding {
  const values = code128Values(content);
  let sum = values[0];
  for (let k = 1; k < values.length; k++) sum += k * values[k];
  const all = [...values, sum % 103, 106];
  const elements: number[] = [];
  for (const v of all) for (const ch of C128[v]) elements.push(Number(ch));
  return { data: content, hri: content, elements, wideNarrow: false };
}

// Code 39: 9 elements (b s b s b s b s b), n = narrow, w = wide.
const C39: Record<string, string> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn',
  F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn',
  P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', $: 'nwnwnwnnn',
  '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
};
export const CODE39_PATTERNS = C39;
const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';

export function code39(content: string, checksum = false): LinearEncoding {
  const up = content.toUpperCase();
  if (!up.length) throw new BarcodeError('Code39 内容为空');
  for (const ch of up) if (!C39_CHARS.includes(ch)) throw new BarcodeError(`Code39 不支持字符 “${ch}”`);
  let data = up;
  if (checksum) {
    let sum = 0;
    for (const ch of up) sum += C39_CHARS.indexOf(ch);
    data += C39_CHARS[sum % 43];
  }
  const full = '*' + data + '*';
  const elements: number[] = [];
  Array.from(full).forEach((ch, idx) => {
    if (idx > 0) elements.push(1); // inter-character narrow space
    for (const e of C39[ch]) elements.push(e === 'w' ? 2 : 1);
  });
  return { data, hri: content, elements, wideNarrow: true };
}

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function eanCheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const fromRight = digits.length - i; // 1-based, excluding check digit
    sum += Number(digits[i]) * (fromRight % 2 === 1 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function completeDigits(content: string, base: number, label: string): string {
  if (!/^\d+$/.test(content)) throw new BarcodeError(`${label} 只允许数字`);
  if (content.length === base) return content + eanCheckDigit(content);
  if (content.length === base + 1) {
    const expect = eanCheckDigit(content.slice(0, base));
    if (Number(content[base]) !== expect) throw new BarcodeError(`${label} 校验位错误，应为 ${expect}`);
    return content;
  }
  throw new BarcodeError(`${label} 需要 ${base} 或 ${base + 1} 位数字`);
}

function modulesToElements(bits: string): number[] {
  const out: number[] = [];
  let run = 1;
  for (let i = 1; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === bits[i - 1]) run++;
    else {
      out.push(run);
      run = 1;
    }
  }
  return out;
}

function ean13Bits(d13: string): string {
  const parity = EAN_PARITY[Number(d13[0])];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[Number(d13[i])];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += EAN_R[Number(d13[i])];
  return bits + '101';
}

export function ean13(content: string): LinearEncoding {
  const d = completeDigits(content, 12, 'EAN-13');
  return { data: d, hri: d, elements: modulesToElements(ean13Bits(d)), wideNarrow: false };
}

export function ean8(content: string): LinearEncoding {
  const d = completeDigits(content, 7, 'EAN-8');
  let bits = '101';
  for (let i = 0; i < 4; i++) bits += EAN_L[Number(d[i])];
  bits += '01010';
  for (let i = 4; i < 8; i++) bits += EAN_R[Number(d[i])];
  bits += '101';
  return { data: d, hri: d, elements: modulesToElements(bits), wideNarrow: false };
}

export function upca(content: string): LinearEncoding {
  const d = completeDigits(content, 11, 'UPC-A');
  return { data: d, hri: d, elements: modulesToElements(ean13Bits('0' + d)), wideNarrow: false };
}

export function encodeLinear(symbology: Symbology, content: string, opts: { checksum?: boolean } = {}): LinearEncoding {
  switch (symbology) {
    case 'code128':
      return code128(content);
    case 'code39':
      return code39(content, opts.checksum);
    case 'ean13':
      return ean13(content);
    case 'ean8':
      return ean8(content);
    case 'upca':
      return upca(content);
    default:
      throw new BarcodeError(`不支持的码制：${symbology as string}`);
  }
}

/** Element widths in dots: module m; Code39 wide = max(m + 1, round(ratio × m)). */
export function elementDots(enc: LinearEncoding, m: number, ratio = 2.5): number[] {
  if (!enc.wideNarrow) return enc.elements.map((e) => e * m);
  const wide = Math.max(m + 1, Math.round(ratio * m));
  return enc.elements.map((e) => (e === 2 ? wide : m));
}
