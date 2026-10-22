import { beforeAll, describe, expect, it } from 'vitest';
import { breakParagraph, layoutText, Measurer, mmToDots, ptToDots, roundHalfAway, segment, type FontRegistry } from '../src';
import { fonts } from './helpers';

let reg: FontRegistry;
beforeAll(async () => {
  reg = await fonts();
});

const measurer = (sizePt = 8, ls = 0) => {
  const primary = reg.resolve('SourceHanSansSC', 400, false)!;
  return new Measurer(reg, primary, ptToDots(sizePt, 203), 400, false, ls);
};

describe('units (§1)', () => {
  it('mm → dots with half-away rounding', () => {
    expect(mmToDots(60, 203)).toBe(480);
    expect(mmToDots(40, 203)).toBe(320);
    expect(mmToDots(70, 203)).toBe(559);
    expect(mmToDots(100, 203)).toBe(799);
    expect(roundHalfAway(-2.5)).toBe(-3);
    expect(roundHalfAway(2.5)).toBe(3);
  });
});

describe('segmentation (§4.3)', () => {
  it('splits CJK chars, spaces and words', () => {
    expect(segment('订单 SO2026，A-12 ok')).toEqual(['订', '单', ' ', 'SO2026', '，', 'A-12', ' ', 'ok']);
  });
});

describe('line breaking', () => {
  it('fills lines greedily and respects innerW', () => {
    const m = measurer();
    const w = m.advance('中'.codePointAt(0)!) * 5;
    const lines = breakParagraph('一二三四五六七八九十', w, m);
    expect(lines.map((l) => l.text)).toEqual(['一二三四五', '六七八九十']);
  });

  it('line-start prohibited punctuation hangs at the end', () => {
    const m = measurer();
    const w = m.advance('中'.codePointAt(0)!) * 5;
    const lines = breakParagraph('一二三四五，六七', w, m);
    expect(lines[0].text).toBe('一二三四五，');
    expect(lines[1].text).toBe('六七');
  });

  it('line-end prohibited opening bracket moves to the next line', () => {
    const m = measurer();
    const w = m.advance('中'.codePointAt(0)!) * 5;
    const lines = breakParagraph('一二三四（五六）', w, m);
    expect(lines.map((l) => l.text)).toEqual(['一二三四', '（五六）']);
  });

  it('words break at spaces; drops leading space; splits over-wide words', () => {
    const m = measurer();
    const w = m.width('hello world') - 1;
    expect(breakParagraph('hello world', w, m).map((l) => l.text)).toEqual(['hello ', 'world']);
    const narrow = m.width('abcd');
    const parts = breakParagraph('abcdefghij', narrow, m).map((l) => l.text);
    expect(parts.join('')).toBe('abcdefghij');
    expect(parts[0]).toBe('abcd');
  });
});

describe('layoutText', () => {
  const base = { family: 'SourceHanSansSC', sizePt: 8, dpi: 203 } as const;

  it('baseline and alignment rules (§4.6)', () => {
    const L = layoutText({ ...base, text: '订单', w: 200, h: 40, vAlign: 'middle', align: 'right' }, reg)!;
    const s = ptToDots(8, 203);
    const lh = 1.2 * s;
    const asc = (1160 * s) / 1000;
    const desc = (288 * s) / 1000;
    const offY = (40 - lh) / 2;
    expect(L.lines[0].baseline).toBe(roundHalfAway(offY + (lh - (asc + desc)) / 2 + asc));
    expect(L.lines[0].x).toBe(roundHalfAway(200 - L.lines[0].width));
    expect(L.lines[0].width).toBeCloseTo(2 * s, 6);
  });

  it('ellipsis mode', () => {
    const L = layoutText({ ...base, text: '这是一段会被截断并显示省略号的很长很长的文本', w: 120, h: 30, overflow: 'ellipsis' }, reg)!;
    expect(L.lines).toHaveLength(1);
    expect(L.lines[0].text.endsWith('…')).toBe(true);
    expect(L.lines[0].width).toBeLessThanOrEqual(120);
  });

  it('shrink steps down by 0.5pt until it fits', () => {
    const L = layoutText({ ...base, sizePt: 12, text: '自动缩小字号以适应文本框的标题', w: 224, h: 32, overflow: 'shrink', minFontSize: 6 }, reg)!;
    expect(L.sizePt).toBeLessThan(12);
    expect((L.sizePt * 2) % 1).toBe(0);
    expect(L.lines.length * L.lineHeightDots).toBeLessThanOrEqual(32.01);
  });

  it('wrap drops lines that do not fit and maxLines adds an ellipsis', () => {
    const ws: string[] = [];
    const L = layoutText({ ...base, text: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十', w: 120, h: 30, overflow: 'wrap' }, reg, (w) => ws.push(w.code))!;
    expect(L.lines).toHaveLength(1);
    expect(ws).toContain('text-overflow');
    const M = layoutText({ ...base, text: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十', w: 120, h: 200, maxLines: 2 }, reg)!;
    expect(M.lines).toHaveLength(2);
    expect(M.lines[1].text.endsWith('…')).toBe(true);
  });

  it('justify adds extraSpacing except on the paragraph last line', () => {
    const L = layoutText({ ...base, text: 'LabelKit renders 203 DPI bitmaps，中英文混排', w: 224, h: 200, align: 'justify' }, reg)!;
    expect(L.lines.length).toBeGreaterThan(1);
    expect(L.lines[0].extraSpacing).toBeGreaterThan(0);
    expect(L.lines[L.lines.length - 1].extraSpacing).toBeUndefined();
  });

  it('letter spacing is added between characters only', () => {
    const m0 = measurer(8, 0);
    const m1 = measurer(8, 4);
    expect(m1.width('ABC') - m0.width('ABC')).toBeCloseTo(8, 6);
    expect(m1.width('ABC  ')).toBeCloseTo(m1.width('ABC'), 6);
  });

  it('explicit newlines create paragraphs', () => {
    const L = layoutText({ ...base, text: '第一行\r\n第二行\n\n第四行', w: 300, h: 300 }, reg)!;
    expect(L.lines.map((l) => l.text)).toEqual(['第一行', '第二行', '', '第四行']);
  });
});
