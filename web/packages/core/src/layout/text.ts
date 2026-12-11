// Text layout, spec/docs/layout-rules.md §4.
import type { Warning } from '../expr';
import type { FontRegistry, LoadedFace, ResolvedFace } from '../font/registry';
import { ptToDots, roundHalfAway } from '../units';

export interface TextLayoutInput {
  text: string;
  family: string;
  sizePt: number;
  weight?: number;
  italic?: boolean;
  /** Box size in dots. */
  w: number;
  h: number;
  dpi: number;
  paddingDots?: number;
  letterSpacingMm?: number;
  lineHeight?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  vAlign?: 'top' | 'middle' | 'bottom';
  overflow?: 'wrap' | 'ellipsis' | 'shrink' | 'clip';
  minFontSize?: number;
  maxLines?: number;
}

export interface LayoutLine {
  text: string;
  x: number;
  baseline: number;
  width: number;
  extraSpacing?: number;
}

export interface TextLayout {
  lines: LayoutLine[];
  sizePt: number;
  sizeDots: number;
  lineHeightDots: number;
  letterSpacingDots: number;
  primary: ResolvedFace;
  weight: number;
  italic: boolean;
  /** Text after normalisation (newlines / tabs). */
  text: string;
}

const LINE_START_FORBIDDEN = new Set(Array.from('!),.:;?]}%·、。，．：；？！）］｝」』】〉》〕〗”’…‥～—–'));
const LINE_END_FORBIDDEN = new Set(Array.from('([{（［｛「『【〈《〔〖“‘'));
const ELLIPSIS = 0x2026;

export function isCjk(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2e80 && cp <= 0x2fdf) ||
    (cp >= 0x2ff0 && cp <= 0x303f) ||
    (cp >= 0x3040 && cp <= 0x31ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe1f) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x3ffff) ||
    cp === 0x2014 ||
    cp === 0x2018 ||
    cp === 0x2019 ||
    cp === 0x201c ||
    cp === 0x201d ||
    cp === 0x2026
  );
}

/** Split a paragraph into units: CJK chars, single spaces, words (§4.3.2). */
export function segment(paragraph: string): string[] {
  const units: string[] = [];
  let word = '';
  for (const ch of paragraph) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x20 || isCjk(cp)) {
      if (word) units.push(word);
      word = '';
      units.push(ch);
    } else word += ch;
  }
  if (word) units.push(word);
  return units;
}

export function normalizeText(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
}

/** Measures with per-codepoint glyph fallback. */
export class Measurer {
  private cache = new Map<number, number>();
  readonly s: number;
  readonly ls: number;

  constructor(
    readonly registry: FontRegistry,
    readonly primary: ResolvedFace,
    readonly sizeDots: number,
    readonly weight: number,
    readonly italic: boolean,
    letterSpacingDots: number,
    readonly warn?: (w: Warning) => void,
  ) {
    this.s = sizeDots;
    this.ls = letterSpacingDots;
  }

  faceFor(cp: number): LoadedFace {
    return this.registry.glyphFace(this.primary, cp, this.weight, this.italic).face;
  }

  advance(cp: number): number {
    let a = this.cache.get(cp);
    if (a === undefined) {
      const g = this.registry.glyphFace(this.primary, cp, this.weight, this.italic);
      if (g.missing && cp !== 0x20)
        this.warn?.({ code: 'font-missing-glyph', message: `字体缺少字符 “${String.fromCodePoint(cp)}”` });
      a = (g.face.advance(cp) * this.s) / g.face.unitsPerEm;
      this.cache.set(cp, a);
    }
    return a;
  }

  /** Line width: advances + ls × (n − 1), trailing spaces excluded. */
  width(text: string): number {
    const cps = Array.from(trimEndSpaces(text), (c) => c.codePointAt(0)!);
    if (!cps.length) return 0;
    let w = 0;
    for (const cp of cps) w += this.advance(cp);
    return w + this.ls * (cps.length - 1);
  }
}

export function trimEndSpaces(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0x20) end--;
  return s.slice(0, end);
}

interface RawLine {
  text: string;
  paragraphEnd: boolean;
}

/** Greedy line breaking of one paragraph (§4.3.3). */
export function breakParagraph(paragraph: string, innerW: number, m: Measurer): RawLine[] {
  const units = segment(paragraph);
  const lines: string[][] = [];
  let cur: string[] = [];
  const fits = (parts: string[]) => m.width(parts.join('')) <= innerW + 0.01;
  const firstCp = (u: string) => Array.from(u)[0];

  const placeOnFreshLine = (prefix: string[], unit: string) => {
    // Start a new line with `prefix` (moved opening bracket) + unit; split over-wide words by chars.
    const isWord = unit !== ' ' && !isCjk(unit.codePointAt(0)!);
    if (isWord && !fits([...prefix, unit])) {
      let line = prefix.join('');
      for (const ch of unit) {
        if (line !== '' && m.width(line + ch) > innerW + 0.01) {
          lines.push([line]);
          line = ch;
        } else line += ch;
      }
      cur = [line];
    } else {
      cur = [...prefix, unit];
    }
  };

  for (const unit of units) {
    if (cur.length === 0) {
      if (unit === ' ' && lines.length > 0) continue;
      placeOnFreshLine([], unit);
      continue;
    }
    if (fits([...cur, unit])) {
      cur.push(unit);
      continue;
    }
    if (LINE_START_FORBIDDEN.has(firstCp(unit))) {
      cur.push(unit);
      continue;
    }
    let moved: string[] = [];
    const last = cur[cur.length - 1];
    if (cur.length > 1 && LINE_END_FORBIDDEN.has(last)) {
      moved = [last];
      cur = cur.slice(0, -1);
    }
    lines.push(cur);
    cur = [];
    if (unit === ' ' && moved.length === 0) continue;
    placeOnFreshLine(moved, unit);
  }
  if (cur.length || lines.length === 0) lines.push(cur);
  return lines.map((parts, i) => ({ text: parts.join(''), paragraphEnd: i === lines.length - 1 }));
}

function wrapAll(text: string, innerW: number, m: Measurer): RawLine[] {
  const out: RawLine[] = [];
  for (const para of text.split('\n')) out.push(...breakParagraph(para, innerW, m));
  return out;
}

/** §4.5: append an ellipsis, deleting trailing code points until it fits. */
export function withEllipsis(line: string, innerW: number, m: Measurer): string {
  let cps = Array.from(line);
  for (;;) {
    const candidate = trimEndSpaces(cps.join('')) + '…';
    if (m.width(candidate) <= innerW || cps.length === 0) return candidate;
    cps = cps.slice(0, -1);
  }
}

/** §4.4 ellipsis mode: single line, longest prefix k with prefix + … ≤ innerW. */
export function ellipsisLine(text: string, innerW: number, m: Measurer): string {
  const single = text.replace(/\n/g, ' ');
  if (m.width(single) <= innerW) return single;
  const cps = Array.from(single);
  let best = '…';
  // width grows monotonically with k, so binary search the longest prefix.
  let lo = 0;
  let hi = cps.length;
  while (lo <= hi) {
    const k = (lo + hi) >> 1;
    const cand = trimEndSpaces(cps.slice(0, k).join('')) + '…';
    if (m.width(cand) <= innerW) {
      best = cand;
      lo = k + 1;
    } else hi = k - 1;
  }
  return best;
}

export function layoutText(input: TextLayoutInput, registry: FontRegistry, warn?: (w: Warning) => void): TextLayout | null {
  const weight = input.weight ?? 400;
  const italic = !!input.italic;
  const primary = registry.resolve(input.family, weight, italic, warn);
  if (!primary) {
    warn?.({ code: 'font-fallback', message: `没有可用字体：${input.family}` });
    return null;
  }
  const text = normalizeText(input.text);
  const p = input.paddingDots ?? 0;
  const innerW = input.w - 2 * p;
  const innerH = input.h - 2 * p;
  const lineHeight = input.lineHeight ?? 1.2;
  const ls = ((input.letterSpacingMm ?? 0) * input.dpi) / 25.4;
  const overflow = input.overflow ?? 'wrap';
  const maxLines = input.maxLines;

  const make = (sizePt: number) =>
    new Measurer(registry, primary, ptToDots(sizePt, input.dpi), weight, italic, ls, warn);

  let sizePt = input.sizePt;
  let m = make(sizePt);
  let raw: RawLine[];

  let overflowWarned = false;
  const truncateRows = (lines: RawLine[], lh: number, mm: Measurer): RawLine[] => {
    let out = lines;
    if (maxLines !== undefined && out.length > maxLines) {
      out = out.slice(0, maxLines);
      const last = out[out.length - 1];
      out[out.length - 1] = { text: withEllipsis(last.text, innerW, mm), paragraphEnd: last.paragraphEnd };
    }
    const rows = Math.max(1, Math.floor((innerH + 0.01) / lh));
    if (out.length > rows) {
      warn?.({ code: 'text-overflow', message: `文本超出文本框，${out.length - rows} 行未显示` });
      overflowWarned = true;
      out = out.slice(0, rows);
    }
    return out;
  };

  if (overflow === 'ellipsis') {
    raw = [{ text: ellipsisLine(text, innerW, m), paragraphEnd: true }];
  } else if (overflow === 'clip') {
    raw = [{ text: text.replace(/\n/g, ' '), paragraphEnd: true }];
  } else if (overflow === 'shrink') {
    const min = input.minFontSize ?? 6;
    let chosen: { size: number; m: Measurer; lines: RawLine[] } | null = null;
    for (let k = 0; ; k++) {
      const size = input.sizePt - 0.5 * k;
      if (k > 0 && size < min - 1e-9) break;
      const mm = make(size);
      const lines = wrapAll(text, innerW, mm);
      const lh = lineHeight * mm.s;
      const ok =
        lines.length * lh <= innerH + 0.01 &&
        lines.every((l) => mm.width(l.text) <= innerW + 0.01) &&
        (maxLines === undefined || lines.length <= maxLines);
      if (ok) {
        chosen = { size, m: mm, lines };
        break;
      }
      if (min > input.sizePt) break;
    }
    if (chosen) {
      sizePt = chosen.size;
      m = chosen.m;
      raw = chosen.lines;
    } else {
      sizePt = Math.min(input.sizePt, min);
      m = make(sizePt);
      raw = truncateRows(wrapAll(text, innerW, m), lineHeight * m.s, m);
      if (!overflowWarned) warn?.({ code: 'text-overflow', message: '缩小到最小字号仍放不下' });
    }
  } else {
    raw = truncateRows(wrapAll(text, innerW, m), lineHeight * m.s, m);
  }

  const s = m.s;
  const lh = lineHeight * s;
  const face = primary.face;
  const asc = (face.ascender * s) / face.unitsPerEm;
  const desc = (face.descender * s) / face.unitsPerEm;
  const n = raw.length;
  const blockH = n * lh;
  const vAlign = input.vAlign ?? 'top';
  const offY = vAlign === 'middle' ? p + (innerH - blockH) / 2 : vAlign === 'bottom' ? p + innerH - blockH : p;
  const align = input.align ?? 'left';

  const lines: LayoutLine[] = raw.map((rl, i) => {
    const t = trimEndSpaces(rl.text);
    const width = m.width(t);
    const baseline = roundHalfAway(offY + i * lh + (lh - (asc + desc)) / 2 + asc);
    let x = p;
    if (align === 'center') x = roundHalfAway(p + (innerW - width) / 2);
    else if (align === 'right') x = roundHalfAway(p + innerW - width);
    const line: LayoutLine = { text: t, x, baseline, width };
    if (align === 'justify' && !rl.paragraphEnd) {
      const c = Array.from(t).length;
      if (c > 1) line.extraSpacing = (innerW - width) / (c - 1);
    }
    return line;
  });

  return { lines, sizePt, sizeDots: s, lineHeightDots: lh, letterSpacingDots: ls, primary, weight, italic, text };
}

/**
 * Height in dots of a wrap / shrink text box inside a stack (layout-rules §8A.6): the declared-size line
 * count n beyond the design capacity rows(input.h) grows the box by whole lines, and the box is at least
 * tall enough to hold n lines. `input.h` is the design height; other overflow modes, and no usable font,
 * keep it. Port of Go `textGrowHeight` (same expressions, same order). `onFace` receives the resolved face
 * before measuring, where Go's `resolveFont` runs the template fingerprint check; it is not called for
 * ellipsis / clip, which return before resolving.
 */
export function textGrowHeight(
  input: TextLayoutInput,
  registry: FontRegistry,
  warn?: (w: Warning) => void,
  onFace?: (face: ResolvedFace) => void,
): number {
  const overflow = input.overflow ?? 'wrap';
  if (overflow !== 'wrap' && overflow !== 'shrink') return input.h;
  const weight = input.weight ?? 400;
  const italic = !!input.italic;
  const primary = registry.resolve(input.family, weight, italic, warn);
  if (!primary) {
    warn?.({ code: 'font-fallback', message: `没有可用字体：${input.family}` });
    return input.h;
  }
  onFace?.(primary);
  const p = input.paddingDots ?? 0;
  const innerW = input.w - 2 * p;
  const lineHeight = input.lineHeight ?? 1.2;
  const ls = ((input.letterSpacingMm ?? 0) * input.dpi) / 25.4;
  const m = new Measurer(registry, primary, ptToDots(input.sizePt, input.dpi), weight, italic, ls, warn);
  let n = wrapAll(normalizeText(input.text), innerW, m).length;
  if (input.maxLines !== undefined && input.maxLines > 0 && n > input.maxLines) n = input.maxLines;
  const lh = lineHeight * m.s;
  const rows = (h: number) => Math.max(1, Math.floor((h - 2 * p + 0.01) / lh));
  const r0 = rows(input.h);
  if (n <= r0) return input.h;
  const h1 = input.h + Math.ceil((n - r0) * lh);
  let need = Math.ceil(n * lh - 0.01 + 2 * p);
  if (rows(need) < n) need++;
  return Math.max(h1, need);
}

export { ELLIPSIS };
