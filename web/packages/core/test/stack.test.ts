import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assignUniqueIds,
  collectIds,
  collectImageSrcs,
  createElement,
  createTemplate,
  ensureSchemaVersion,
  importTemplate,
  mmToDots,
  referencedVariables,
  renderAny,
  renderLabel,
  renderLabelSync,
  shiftResult,
  textGrowHeight,
  validateTemplate,
  validateSchema,
  FontRegistry,
  type IrOp,
  type LabelElement,
  type LabelTemplate,
  type RenderContext,
  type RenderOutput,
  type TextRun,
} from '../src';
import { fonts, images } from './helpers';

const text = (id: string, y: number) => ({
  id,
  type: 'text',
  x: 0,
  y,
  width: 20,
  height: 5,
  props: { content: 'abc', font: { family: 'SourceHanSansSC', size: 9 } },
});
const barcode = (id: string, y: number) => ({
  id,
  type: 'barcode',
  x: 0,
  y,
  width: 30,
  height: 8,
  props: { symbology: 'code128', content: '12345' },
});
const line = (id: string, y: number) => ({
  id,
  type: 'line',
  x: 0,
  y,
  width: 30,
  height: 0.5,
  props: { x2: 30, y2: 0, thickness: 0.25 },
});

const make = (elements: unknown[]): LabelTemplate =>
  ({
    schemaVersion: '1.1',
    page: { width: 60, height: 40 },
    elements,
  }) as unknown as LabelTemplate;

const stack = (children: unknown[]) => ({
  id: 's1',
  type: 'stack',
  x: 2,
  y: 2,
  width: 40,
  height: 30,
  props: { elements: children },
});

const list = (rowChildren: unknown[]) => ({
  id: 'l1',
  type: 'list',
  x: 0,
  y: 0,
  width: 50,
  height: 30,
  props: { source: 'items', rowHeight: 5, row: { elements: rowChildren } },
});

describe('schema', () => {
  it('accepts a stack with text, barcode and line children', () => {
    const t = make([stack([text('a', 0), barcode('b', 6), line('c', 15)])]);
    expect(validateSchema(t)).toEqual([]);
  });

  it('rejects list or stack inside a stack', () => {
    const inner = { id: 'x', type: 'stack', x: 0, y: 0, width: 10, height: 10, props: { elements: [] } };
    expect(validateSchema(make([stack([inner])])).length).toBeGreaterThan(0);
    const innerList = { id: 'y', type: 'list', x: 0, y: 0, width: 10, height: 10, props: { source: 'items', rowHeight: 5, row: { elements: [] } } };
    expect(validateSchema(make([stack([innerList])])).length).toBeGreaterThan(0);
  });

  it('rejects a stack inside a list row', () => {
    const inner = { id: 'x', type: 'stack', x: 0, y: 0, width: 10, height: 10, props: { elements: [] } };
    expect(validateSchema(make([list([inner])])).length).toBeGreaterThan(0);
  });
});

describe('model', () => {
  it('collects and repairs ids inside stacks', () => {
    const t = make([text('dup', 0), stack([text('dup', 0), text('k', 6)])]);
    const { template, notes } = importTemplate(t);
    const s = template.elements[1];
    if (s.type !== 'stack') throw new Error('expected stack');
    expect(s.props.elements[0].id).not.toBe('dup');
    expect(notes.some((n) => n.includes('dup'))).toBe(true);
    const ids = collectIds(template.elements);
    expect(ids.has(s.props.elements[0].id)).toBe(true);
    expect(ids.has('k')).toBe(true);
  });

  it('assignUniqueIds renames stack children', () => {
    const el = stack([text('a', 0)]) as unknown as LabelElement;
    const taken = new Set(['s1', 'a']);
    assignUniqueIds(el, taken);
    if (el.type !== 'stack') throw new Error('expected stack');
    expect(el.id).not.toBe('s1');
    expect(el.props.elements[0].id).not.toBe('a');
    expect(taken.has(el.props.elements[0].id)).toBe(true);
  });

  it('referenced variables include stack children', () => {
    const child = { ...text('a', 0), props: { content: '{{order.dish}}', font: { family: 'SourceHanSansSC', size: 9 } } };
    const t = make([stack([child])]);
    expect(referencedVariables(t)).toContain('order.dish');
    const top = make([{ ...child, id: 'top' }]);
    const variables = [{ key: 'other', type: 'string' }] as never;
    const a = validateTemplate(t, { variables }).filter((i) => i.code === 'variable-missing');
    const b = validateTemplate(top, { variables }).filter((i) => i.code === 'variable-missing');
    expect(a.length).toBe(1);
    expect(a.map((i) => i.message)).toEqual(b.map((i) => i.message));
    expect(a[0].elementId).toBe('a');
  });

  it('collectImageSrcs visits stack children', () => {
    const img = { id: 'im', type: 'image', x: 0, y: 0, width: 5, height: 5, props: { src: 'data:image/png;base64,AAAA' } };
    expect(collectImageSrcs(make([stack([img])]), {})).toContain('data:image/png;base64,AAAA');
  });

  it('ensureSchemaVersion bumps only templates with a stack', () => {
    const a = make([stack([])]);
    a.schemaVersion = '1.0';
    ensureSchemaVersion(a);
    expect(a.schemaVersion).toBe('1.1');
    const b = make([text('a', 0)]);
    b.schemaVersion = '1.0';
    ensureSchemaVersion(b);
    expect(b.schemaVersion).toBe('1.0');
    const c = make([stack([])]);
    c.schemaVersion = '1.3';
    ensureSchemaVersion(c);
    expect(c.schemaVersion).toBe('1.3');
  });

  it('createTemplate uses schemaVersion 1.1 and createElement builds a stack', () => {
    expect(createTemplate().schemaVersion).toBe('1.1');
    const el = createElement('stack', { x: 1, y: 2 }, new Set());
    expect(el).toMatchObject({ type: 'stack', width: 30, height: 20, props: { elements: [] } });
    expect(el.id.startsWith('stack')).toBe(true);
  });
});

// Ports of go/internal/layout/stack_test.go (TestStack*): same templates, same expected numbers.
describe('stack render', () => {
  let reg: FontRegistry;
  beforeAll(async () => {
    reg = await fonts();
  });

  const NOW = '2026-10-21T10:00:00+08:00';
  // Line height of 9pt text at 203 dpi (layout-rules §4.2): 30.45 dots.
  const LH = (1.2 * 9 * 203) / 72;
  const GROW = Math.ceil(LH);
  const sd = (mm: number) => mmToDots(mm, 203);
  // Two lines in a 20mm box at 9pt (six CJK characters fit per line).
  const TWO = '一二三四五六七八九十';
  // Three lines in a 20mm box at 9pt (6 + 6 + 3 characters).
  const THREE = '一二三四五六七八九十一二三四五';

  interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
  }
  interface Op {
    op: string;
    elementId?: string;
    x: number;
    y: number;
    w: number;
    h: number;
    y1: number;
    y2: number;
    rotation?: number;
    frame?: Rect;
    clip?: Rect;
    font?: { sizePt: number };
    lines: { baseline: number }[];
    data?: string;
  }

  /** A 9pt text element; `extra` is merged into the element, `props` into its props. */
  const stx = (id: string, x: number, y: number, w: number, h: number, content: string, extra: object = {}, props: object = {}) => ({
    id,
    type: 'text',
    x,
    y,
    width: w,
    height: h,
    ...extra,
    props: { content, font: { family: 'SourceHanSansSC', size: 9 }, ...props },
  });
  const stackEl = (id: string, x: number, y: number, w: number, h: number, extra: object, ...children: object[]) => ({
    id,
    type: 'stack',
    x,
    y,
    width: w,
    height: h,
    ...extra,
    props: { elements: children },
  });
  const run = (elements: unknown[], data?: unknown) => renderLabelSync(make(elements), data, { fonts: reg, now: NOW });
  const pageOps = (out: RenderOutput, page: number, id: string) => out.ir.pages[page].ops.filter((o) => o.elementId === id) as unknown as Op[];
  const oneOp = (out: RenderOutput, page: number, id: string): Op => {
    const ops = pageOps(out, page, id);
    expect(ops, `element ${id} on page ${page + 1}`).toHaveLength(1);
    return ops[0];
  };
  const hasWarning = (out: RenderOutput, code: string, id: string) => out.warnings.some((w) => w.code === code && w.elementId === id);
  const stackOverflows = (out: RenderOutput) => out.warnings.filter((w) => w.code === 'stack-overflow');
  /** Exactly one stack-overflow for container `id`, listing `ids` in array order. */
  const wantStackOverflow = (out: RenderOutput, id: string, ids: string[]) => {
    const got = stackOverflows(out).filter((w) => w.elementId === id);
    expect(got.map((w) => w.message), `stack-overflow for ${id}`).toEqual([`纵向排列超出底线：${ids.join('、')}`]);
  };
  const wantNoStackOverflow = (out: RenderOutput) => expect(stackOverflows(out)).toEqual([]);

  /** §8A.6 for n lines in a box of design height h0 with padding pad (dots), at 9pt. */
  const grownHeight = (h0: number, pad: number, n: number) => {
    const rows = (h: number) => Math.max(1, Math.floor((h - 2 * pad + 0.01) / LH));
    const r0 = rows(h0);
    if (n <= r0) return h0;
    const h1 = h0 + Math.ceil((n - r0) * LH);
    let need = Math.ceil(n * LH - 0.01 + 2 * pad);
    if (rows(need) < n) need++;
    return Math.max(h1, need);
  };

  it('grows text by whole lines', () => {
    const build = (content: string) =>
      run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, content, {}, { vAlign: 'middle' }), stx('b', 0, 6, 20, 4, 'B'))]);
    const doc = build(TWO);
    const a = oneOp(doc, 0, 'a');
    expect(a.lines).toHaveLength(2);
    expect([a.y, a.h]).toEqual([0, sd(5) + GROW]); // 40 + 31 = 71
    expect(a.h).toBe(71);
    expect(oneOp(doc, 0, 'b').y).toBe(sd(6) + GROW); // 48 + 31 = 79
    expect(hasWarning(doc, 'text-overflow', 'a')).toBe(false);

    const one = build('一二三');
    const a1 = oneOp(one, 0, 'a');
    expect([a1.h, a1.lines.length]).toEqual([sd(5), 1]);
    expect(Math.abs(a.lines[0].baseline - a1.lines[0].baseline)).toBeLessThanOrEqual(1);
    expect(oneOp(one, 0, 'b').y).toBe(sd(6));
  });

  it('short box needs full lines', () => {
    const doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 2, TWO))]);
    // r0 = rows(16) = 1, h1 = 16 + ceil(lh) = 47, need = ceil(2·lh − 0.01) = 61.
    const want = Math.max(sd(2) + GROW, Math.ceil(2 * LH - 0.01));
    expect(want).toBe(61);
    const a = oneOp(doc, 0, 'a');
    expect([a.h, a.lines.length]).toEqual([want, 2]);
    expect(hasWarning(doc, 'text-overflow', 'a')).toBe(false);
  });

  // A (0,0,20,5), the middle child B (0,7,20,4) and C (0,13,20,4).
  const threeRows = (bExtra: object, bContent: string) =>
    stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, 'A'), stx('b', 0, 7, 20, 4, bContent, bExtra), stx('c', 0, 13, 20, 4, 'C'));
  // C moves up to A's bottom plus its own design gap (B's lead is removed with B): 40 + (104 − 88) = 56.
  const COLLAPSED_C = sd(5) + (sd(13) - sd(11));

  it('collapse', () => {
    expect(COLLAPSED_C).toBe(56);
    for (const [name, content, data] of [
      ['empty', '', undefined],
      ['blank binding', '{{x}}', { x: '  \n' }],
    ] as const) {
      const doc = run([threeRows({}, content)], data);
      expect(pageOps(doc, 0, 'b'), name).toEqual([]);
      expect(oneOp(doc, 0, 'c').y, name).toBe(COLLAPSED_C);
      const a = oneOp(doc, 0, 'a');
      expect([a.y, a.h], name).toEqual([0, sd(5)]);
    }
    // Not blank: stays in place.
    const doc = run([threeRows({}, '{{x}}')], { x: ' b ' });
    expect(oneOp(doc, 0, 'b').y).toBe(sd(7));
    expect(oneOp(doc, 0, 'c').y).toBe(sd(13));
  });

  it('hidden visibleIf showOn', () => {
    const cases: [string, object, string, number][] = [
      ['hidden', { hidden: true }, 'B', COLLAPSED_C],
      ['visibleIf false', { visibleIf: 'false' }, 'B', COLLAPSED_C],
      ['printable false', { printable: false }, 'B', sd(13)],
      // Not printed, but still laid out: it grows and pushes C down.
      ['printable false grows', { printable: false }, TWO, sd(13) + GROW],
    ];
    for (const [name, extra, content, cY] of cases) {
      const doc = run([threeRows(extra, content)]);
      expect(pageOps(doc, 0, 'b'), name).toEqual([]);
      expect(oneOp(doc, 0, 'c').y, name).toBe(cY);
    }
  });

  it('showOn pages', () => {
    const list = {
      id: 'l',
      type: 'list',
      x: 0,
      y: 30,
      width: 60,
      height: 10,
      props: { source: 'items', rowHeight: 5, overflow: 'paginate', row: { elements: [{ id: 'r', type: 'rect', x: 0, y: 0, width: 10, height: 4 }] } },
    };
    const doc = run(
      [stackEl('s', 0, 0, 40, 28, {}, stx('a', 0, 0, 20, 5, 'A'), stx('b', 0, 7, 20, 4, 'B', { showOn: 'lastPage' }), stx('c', 0, 13, 20, 4, 'C')), list],
      { items: [{}, {}, {}] },
    );
    expect(doc.pages).toHaveLength(2);
    expect(pageOps(doc, 0, 'b')).toEqual([]);
    expect(oneOp(doc, 0, 'c').y).toBe(COLLAPSED_C);
    expect(oneOp(doc, 1, 'b').y).toBe(sd(7));
    expect(oneOp(doc, 1, 'c').y).toBe(sd(13));
  });

  it('bands', () => {
    const doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('p', 0, 0, 20, 5, TWO), stx('q', 22, 0, 15, 5, 'Q'), stx('r', 0, 7, 20, 4, 'R'))]);
    expect(oneOp(doc, 0, 'p').h).toBe(sd(5) + GROW);
    const q = oneOp(doc, 0, 'q');
    expect([q.x, q.y, q.h]).toEqual([sd(22), 0, sd(5)]);
    expect(oneOp(doc, 0, 'r').y).toBe(sd(7) + GROW); // 56 + 31 = 87
  });

  it('child above top', () => {
    const doc = run([stackEl('s', 0, 5, 40, 30, {}, stx('a', 0, -2, 20, 5, 'A'), stx('b', 0, 6, 20, 4, 'B'))]);
    const a = oneOp(doc, 0, 'a');
    expect([a.y, a.h]).toEqual([sd(5 - 2), sd(5 - 2 + 5) - sd(5 - 2)]);
    expect(oneOp(doc, 0, 'b').y).toBe(sd(5 + 6));
  });

  it('empty', () => {
    const doc = run([stackEl('s', 0, 0, 40, 30, {})]);
    expect(doc.ir.pages[0].ops).toEqual([]);
    expect(doc.warnings).toEqual([]);
    expect(doc.errors).toEqual([]);
  });

  it('ops use child id and outside unaffected', () => {
    const before = stx('o1', 42, 0, 15, 5, TWO);
    const after = { id: 'o2', type: 'rect', x: 0, y: 35, width: 50, height: 3 };
    const children = [
      stx('a', 0, 0, 20, 5, TWO),
      { id: 'bc', type: 'barcode', x: 0, y: 7, width: 30, height: 8, props: { symbology: 'code128', content: 'A12' } },
      { id: 'ln', type: 'line', x: 0, y: 16, width: 30, height: 0, props: { x2: 30, y2: 0 } },
      { id: 'rc', type: 'rect', x: 0, y: 18, width: 10, height: 3 },
    ];
    const build = (extra: object) => run([before, stackEl('s', 1, 1, 40, 30, extra, ...children), after]);
    const doc = build({});
    expect(doc.ir.pages[0].ops.filter((o) => o.elementId === 's')).toEqual([]);
    for (const id of ['a', 'bc', 'ln', 'rc']) expect(pageOps(doc, 0, id).length, id).toBeGreaterThan(0);
    expect(pageOps(doc, 0, 'bc')).toHaveLength(2); // bars + HRI
    // Ops in container array order, between the outside elements.
    const order: string[] = [];
    for (const op of doc.ir.pages[0].ops) if (order[order.length - 1] !== op.elementId) order.push(op.elementId ?? '');
    expect(order.join(' ')).toBe('o1 a bc ln rc o2');

    const plain = run([before, after]);
    for (const id of ['o1', 'o2']) expect(JSON.stringify(pageOps(doc, 0, id)), id).toBe(JSON.stringify(pageOps(plain, 0, id)));

    const rot = build({ rotation: 90 });
    expect(hasWarning(rot, 'feature-unsupported', 's')).toBe(true);
    expect(JSON.stringify(rot.ir.pages[0].ops)).toBe(JSON.stringify(doc.ir.pages[0].ops));
  });

  it('shifts frames and lines', () => {
    // A grows by one line; every later band moves down by ceil(lh). The rotated barcode's band uses its
    // rotated extent [D(12) − 48, …) = [48, 208), so it starts below A's design bottom (40) and forms its own band.
    const doc = run([
      stackEl(
        's',
        0,
        0,
        50,
        38,
        {},
        stx('a', 0, 0, 20, 5, TWO),
        { id: 'bc', type: 'barcode', x: 0, y: 12, width: 20, height: 8, rotation: 90, props: { symbology: 'code128', content: 'A12' } },
        { id: 'ln', type: 'line', x: 0, y: 27, width: 30, height: 0, props: { x2: 30, y2: 0 } },
        { id: 'dg', type: 'line', x: 0, y: 30, width: 10, height: 2, props: { x2: 10, y2: -2 } },
      ),
    ]);
    const bc = pageOps(doc, 0, 'bc');
    expect(bc).toHaveLength(2);
    // The frame is the unrotated box, moved once.
    const box = { x: 0, y: sd(12) + GROW, w: sd(20), h: sd(20) - sd(12) };
    expect(box).toEqual({ x: 0, y: 127, w: 160, h: 64 });
    for (const op of bc) {
      expect(op.rotation, op.op).toBe(90);
      expect(op.frame, op.op).toEqual(box);
    }
    expect(bc[0].y).toBe(sd(12) + GROW);
    const ln = oneOp(doc, 0, 'ln');
    expect([ln.y1, ln.y2]).toEqual([sd(27) + GROW, sd(27) + GROW]);
    const dg = oneOp(doc, 0, 'dg');
    expect([dg.y1, dg.y2]).toEqual([sd(30) + GROW, sd(28) + GROW]);
  });

  it('rotated and line extents', () => {
    // rr's rotated extent is [D(6) + floor((32 − 128) / 2), +128) = [0, 128): it overlaps A's design range
    // [0, 40), so it joins A's band and does not move when A grows. The band's design bottom is 128, so z
    // (top 136) keeps its place too.
    let doc = run([
      stackEl('s', 0, 0, 50, 38, {}, stx('a', 0, 0, 20, 5, TWO), { id: 'rr', type: 'rect', x: 22, y: 6, width: 16, height: 4, rotation: 90 }, stx('z', 0, 17, 20, 4, 'Z')),
    ]);
    expect(oneOp(doc, 0, 'a').h).toBe(sd(5) + GROW);
    const rr = oneOp(doc, 0, 'rr');
    expect([rr.y, rr.frame?.y]).toEqual([sd(6), sd(6)]);
    expect(oneOp(doc, 0, 'z').y).toBe(sd(17));

    // A line drawn upward covers [D(3), D(6)) = [24, 48), not its box [D(6), D(9)): it joins A's band and stays put.
    doc = run([stackEl('s', 0, 0, 50, 38, {}, stx('a', 0, 0, 20, 5, TWO), { id: 'ln', type: 'line', x: 45, y: 6, width: 0, height: 3, props: { x2: 0, y2: -3 } })]);
    const ln = oneOp(doc, 0, 'ln');
    expect([ln.y1, ln.y2]).toEqual([sd(6), sd(3)]);

    // A slanted line from D(5.1) = 41 covers its raster grid [floor(41 − (t/2 + 1)), …) = [39, 47): it joins
    // A's band and stays put.
    doc = run([stackEl('s', 0, 0, 50, 38, {}, stx('a', 0, 0, 20, 5, TWO), { id: 'dg', type: 'line', x: 30, y: 5.1, width: 5, height: 0.5, props: { x2: 5, y2: 0.5 } })]);
    const dg = oneOp(doc, 0, 'dg');
    expect([dg.y1, dg.y2]).toEqual([sd(5.1), sd(5.6)]);
  });

  it('band shrinks when tallest collapses', () => {
    // The line covers [D(5.9), D(5.9) + t) = [47, 49) and b starts at D(6) = 48, so they share a band. When b
    // collapses the band ends at the line's real bottom and c keeps its own design gap below b.
    const tk = Math.max(1, sd(0.25));
    const build = (b: string) =>
      run([
        stackEl(
          's',
          0,
          0,
          50,
          38,
          {},
          { id: 'ln', type: 'line', x: 0, y: 5.9, width: 30, height: 0, props: { x2: 30, y2: 0 } },
          stx('b', 0, 6, 20, 4, b),
          stx('c', 0, 11, 20, 4, 'C'),
        ),
      ]);
    const doc = build('');
    expect(oneOp(doc, 0, 'ln').y1).toBe(sd(5.9));
    expect(oneOp(doc, 0, 'c').y).toBe(sd(5.9) + tk + (sd(11) - sd(10))); // 47 + 2 + 8 = 57
    expect(oneOp(build('B'), 0, 'c').y).toBe(sd(11));
  });

  it('child warnings use child id', () => {
    const doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('w', 0, 0, 20, 5, '{{nope}} x'), stx('v', 0, 6, 20, 4, 'V', { visibleIf: 'a +' }))]);
    expect(hasWarning(doc, 'variable-missing', 'w')).toBe(true);
    expect(hasWarning(doc, 'feature-unsupported', 'v')).toBe(true);
    expect(doc.warnings.filter((w) => w.elementId === 's')).toEqual([]);
  });

  // P (0,0,20,4) and A (0,5,20,5, two lines) in a 12mm stack: A starts at childTop = D(5) = 40 and grows to
  // 40 + ceil(lh) = 71, but S.y1 = D(12) = 96 leaves only 56.
  const bottomPair = (props: object) => stackEl('s', 0, 0, 40, 12, {}, stx('p', 0, 0, 20, 4, 'P'), stx('a', 0, 5, 20, 5, TWO, {}, props));

  it('bottom wrap drops lines', () => {
    const doc = run([bottomPair({})]);
    expect(grownHeight(sd(5), 0, 2)).toBe(71);
    const childTop = sd(5);
    const avail = sd(12) - childTop; // 56 < 71: h' = 56, rows(56) = 1
    const a = oneOp(doc, 0, 'a');
    expect([a.y, a.h, a.lines.length]).toEqual([childTop, avail, 1]);
    expect(hasWarning(doc, 'text-overflow', 'a')).toBe(true);
    wantStackOverflow(doc, 's', ['a']);
  });

  it('bottom shrink', () => {
    const doc = run([bottomPair({ overflow: 'shrink' })]);
    const a = oneOp(doc, 0, 'a');
    expect([a.y, a.h]).toEqual([sd(5), sd(12) - sd(5)]); // 40, 56
    // Two lines at 8.5pt need 2 × 1.2 × 8.5 × 203/72 = 57.5 > 56 dots; at 8pt (seven characters per line) 54.1 fits.
    expect(a.font?.sizePt).toBe(8);
    expect(a.lines).toHaveLength(2);
    expect(hasWarning(doc, 'text-overflow', 'a')).toBe(false);
    wantStackOverflow(doc, 's', ['a']);
  });

  it('bottom removes non-text', () => {
    const build = (a: string) =>
      run([
        stackEl('s', 0, 0, 40, 12, {}, stx('a', 0, 0, 20, 5, a), { id: 'bc', type: 'barcode', x: 0, y: 6, width: 30, height: 5, props: { symbology: 'code128', content: 'A12' } }),
      ]);
    // One line: the barcode stays at [48, 88), inside S.y1 = D(12) = 96.
    const one = build('A');
    const bc1 = pageOps(one, 0, 'bc');
    expect(bc1.length).toBeGreaterThan(0);
    expect(bc1[0].y).toBe(sd(6));
    wantNoStackOverflow(one);
    // Two lines: childTop = 48 + 31 = 79 and 79 + 40 > 96, so no barcode at all.
    const two = build(TWO);
    expect(pageOps(two, 0, 'bc')).toEqual([]);
    expect(oneOp(two, 0, 'a').h).toBe(sd(5) + GROW);
    wantStackOverflow(two, 's', ['bc']);
  });

  it('later bands removed', () => {
    // Bands: [a], [b, q], [c], [d]; S.y1 = D(13) = 104 and everything fits as designed (d ends at 104).
    const build = (a: string) =>
      run([
        stackEl(
          's',
          0,
          0,
          40,
          13,
          {},
          stx('a', 0, 0, 20, 5, a),
          stx('b', 0, 6, 20, 4, 'B'),
          { id: 'q', type: 'rect', x: 22, y: 6, width: 10, height: 2 },
          { id: 'c', type: 'rect', x: 0, y: 11, width: 10, height: 1 },
          stx('d', 0, 12, 20, 1, 'D'),
        ),
      ]);
    const one = build('A');
    expect(oneOp(one, 0, 'd').y).toBe(sd(12));
    wantNoStackOverflow(one);

    const doc = build(TWO);
    // b's band moves to 48 + 31 = 79: b is cut to 104 − 79 = 25 and the band ends at the bottom edge; q
    // (79 + 16 ≤ 104) is printed as usual.
    const childTop = sd(6) + GROW;
    const b = oneOp(doc, 0, 'b');
    expect([b.y, b.h]).toEqual([childTop, sd(13) - childTop]);
    expect(oneOp(doc, 0, 'q').y).toBe(childTop);
    // c starts at 104 + 8 = 112, d at 112 + 0: both past the bottom.
    for (const id of ['c', 'd']) expect(pageOps(doc, 0, id), id).toEqual([]);
    wantStackOverflow(doc, 's', ['b', 'c', 'd']);
  });

  it('rotated text no grow and removed', () => {
    // r is wrap text rotated 90: box (0, 56, 64, 32), rotated extent [56 + floor((32 − 64) / 2), +64) = [40, 104).
    // Its five lines would grow it if it were not rotated. S.y1 = D(16) = 128; z is [112, 128).
    const build = (a: string) =>
      run([stackEl('s', 0, 0, 40, 16, {}, stx('a', 0, 0, 20, 5, a), stx('r', 0, 7, 8, 4, TWO, { rotation: 90 }), stx('z', 0, 14, 20, 2, 'Z'))]);
    const one = build('A');
    const box = { x: 0, y: sd(7), w: sd(8), h: sd(11) - sd(7) };
    const r = oneOp(one, 0, 'r');
    expect([r.y, r.h]).toEqual([box.y, box.h]);
    expect(r.frame).toEqual(box);
    expect(oneOp(one, 0, 'z').y).toBe(sd(14)); // r must not grow
    wantNoStackOverflow(one);

    // A grows by 31: r's extent starts at 71 and 71 + 64 > 128. Only 57 dots are left, but a rotated text is
    // not cut: it is removed. Its band ends at the bottom edge, so z (136) goes too.
    const two = build(TWO);
    for (const id of ['r', 'z']) expect(pageOps(two, 0, id), id).toEqual([]);
    wantStackOverflow(two, 's', ['r', 'z']);
  });

  it('line at bottom', () => {
    // A grows by 31, so the horizontal line moves to Y = D(6) + 31 = 79 and covers [Y, Y + t).
    const build = (h: number) =>
      run([stackEl('s', 0, 0, 40, h, {}, stx('a', 0, 0, 20, 5, TWO), { id: 'ln', type: 'line', x: 0, y: 6, width: 30, height: 0, props: { x2: 30, y2: 0 } })]);
    const tk = Math.max(1, sd(0.25));
    const y = sd(6) + GROW;
    expect([tk, y, sd(10), sd(10.13)]).toEqual([2, 79, y + tk - 1, y + tk]);
    // S.y1 = 80 = Y + t − 1: the last row is past the bottom edge.
    let doc = build(10);
    expect(pageOps(doc, 0, 'ln')).toEqual([]);
    wantStackOverflow(doc, 's', ['ln']);
    // S.y1 = 81 = Y + t: it just fits.
    doc = build(10.13);
    const ln = oneOp(doc, 0, 'ln');
    expect([ln.y1, ln.y2]).toEqual([y, y]);
    wantNoStackOverflow(doc);
  });

  it('designed past bottom', () => {
    // S.y1 = D(10) = 80; a and r are designed at [56, 96), e at [80, 104).
    const doc = run([
      stackEl('s', 0, 0, 40, 10, {}, stx('a', 0, 7, 20, 5, 'A'), { id: 'r', type: 'rect', x: 22, y: 7, width: 10, height: 5 }, stx('e', 0, 10, 20, 3, 'E')),
    ]);
    // a: avail = 80 − 56 = 24, so h' = 24.
    const a = oneOp(doc, 0, 'a');
    expect([a.y, a.h]).toEqual([sd(7), sd(10) - sd(7)]);
    // r: 56 + 40 > 80. e: avail = 0 < 1, not output (not a zero-height box).
    for (const id of ['r', 'e']) expect(pageOps(doc, 0, id), id).toEqual([]);
    wantStackOverflow(doc, 's', ['a', 'r', 'e']);
  });

  it('overflow warns once per stack', () => {
    // Both children of s1 and the child of s2 are designed past S.y1 = 80.
    const doc = run([
      stackEl('s1', 0, 0, 28, 10, {}, stx('a', 0, 7, 12, 5, 'A'), stx('b', 14, 7, 12, 5, 'B')),
      stackEl('s2', 30, 0, 28, 10, {}, stx('c', 0, 7, 12, 5, 'C')),
    ]);
    expect(stackOverflows(doc)).toHaveLength(2);
    wantStackOverflow(doc, 's1', ['a', 'b']);
    wantStackOverflow(doc, 's2', ['c']);
  });

  it('removed child still reports expression error', () => {
    // S.y1 = D(9) = 72. b is designed at [48, 72); A's growth moves it to 79, past the bottom, so it is not
    // printed, but its broken binding is still recorded as b's error, as it would be at the top level.
    const bChild = (content: string): Record<string, object> => ({
      text: stx('b', 0, 6, 20, 3, content),
      image: { id: 'b', type: 'image', x: 0, y: 6, width: 10, height: 3, props: { src: content } },
      barcode: { id: 'b', type: 'barcode', x: 0, y: 6, width: 20, height: 3, props: { symbology: 'code128', content } },
      qrcode: { id: 'b', type: 'qrcode', x: 0, y: 6, width: 3, height: 3, props: { content } },
    });
    const data = { x: '1' };
    const bad = bChild('{{x | nosuch}}');
    for (const name of Object.keys(bad)) {
      const doc = run([stackEl('s', 0, 0, 40, 9, {}, stx('a', 0, 0, 20, 5, TWO), bad[name])], data);
      expect(pageOps(doc, 0, 'b'), name).toEqual([]);
      expect(doc.errors.map((e) => e.elementId), name).toEqual(['b']);
      expect(doc.errors[0].message, name).toMatch(/nosuch/);
      // Recorded exactly like the same element at the top level.
      const top = run([bad[name]], data);
      expect(doc.errors, name).toEqual(top.errors);
      expect(hasWarning(doc, 'expression-error', 'b'), name).toBe(true);
    }
    // Control: with a valid binding the same child is removed silently (no op, listed as crossing).
    const good = bChild('{{x}}');
    for (const name of Object.keys(good)) {
      const doc = run([stackEl('s', 0, 0, 40, 9, {}, stx('a', 0, 0, 20, 5, TWO), good[name])], data);
      expect(doc.errors, name).toEqual([]);
      expect(pageOps(doc, 0, 'b'), name).toEqual([]);
      wantStackOverflow(doc, 's', ['b']);
    }
  });

  it('printable false ignores expression error', () => {
    const bad = stx('b', 0, 6, 20, 3, '{{x | nosuch}}', { printable: false });
    const data = { x: '1' };
    // In place: b keeps its design height [48, 72), so c stays at D(10) = 80.
    let doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, 'A'), bad, stx('c', 0, 10, 20, 3, 'C'))], data);
    expect(doc.errors).toEqual([]);
    expect(pageOps(doc, 0, 'b')).toEqual([]);
    expect(oneOp(doc, 0, 'c').y).toBe(sd(10));
    // Pushed past S.y1 = D(9) = 72 (to 79): still no error; the crossing is reported like any other child's.
    doc = run([stackEl('s', 0, 0, 40, 9, {}, stx('a', 0, 0, 20, 5, TWO), bad)], data);
    expect(doc.errors).toEqual([]);
    expect(pageOps(doc, 0, 'b')).toEqual([]);
    wantStackOverflow(doc, 's', ['b']);
  });

  it('grow padded short box', () => {
    // Padding 1mm = 8 dots leaves 144 dots: five characters per line, two lines. Design height D(3) = 24 is less
    // than one line: r0 = 1, h1 = 24 + ceil(lh) = 55, need = ceil((2·lh − 0.01) + 16) = 77, rows(77) = 2 → 77.
    const pad = sd(1);
    const h0 = sd(3);
    const want = grownHeight(h0, pad, 2);
    expect([pad, h0 + GROW, want]).toEqual([8, 55, 77]);
    const doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 3, TWO, {}, { padding: 1 }), stx('b', 0, 4, 20, 3, 'B'))]);
    const a = oneOp(doc, 0, 'a');
    expect([a.h, a.lines.length]).toEqual([want, 2]);
    expect(hasWarning(doc, 'text-overflow', 'a')).toBe(false);
    // b keeps its 8-dot gap below a: 77 + (32 − 24) = 85.
    expect(oneOp(doc, 0, 'b').y).toBe(want + (sd(4) - h0));
  });

  it('grow max lines', () => {
    const build = (props: object) => run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, THREE, {}, props), stx('b', 0, 6, 20, 4, 'B'))]);
    // n = 3: h1 = 40 + ceil(2·lh) = 101, need = ceil(3·lh − 0.01) = 92 → 101.
    // maxLines 2 caps n = 2: h1 = 40 + ceil(lh) = 71, need = 61 → 71.
    const h3 = grownHeight(sd(5), 0, 3);
    const h2 = grownHeight(sd(5), 0, 2);
    expect([h3, h2]).toEqual([101, 71]);
    let doc = build({});
    let a = oneOp(doc, 0, 'a');
    expect([a.h, a.lines.length]).toEqual([h3, 3]);
    expect(oneOp(doc, 0, 'b').y).toBe(sd(6) + (h3 - sd(5))); // 48 + 61 = 109
    doc = build({ maxLines: 2 });
    a = oneOp(doc, 0, 'a');
    expect([a.h, a.lines.length]).toEqual([h2, 2]);
    expect(oneOp(doc, 0, 'b').y).toBe(sd(6) + (h2 - sd(5))); // 48 + 31 = 79
  });

  it('ellipsis does not grow', () => {
    for (const overflow of ['ellipsis', 'clip']) {
      const doc = run([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, TWO, {}, { overflow }), stx('b', 0, 6, 20, 4, 'B'))]);
      const a = oneOp(doc, 0, 'a');
      expect([a.h, a.lines.length], overflow).toEqual([sd(5), 1]);
      expect(oneOp(doc, 0, 'b').y, overflow).toBe(sd(6));
    }
  });

  /** A 2×1 data URL (black, white). */
  const grayPNG = () => {
    const png = new PNG({ width: 2, height: 1 });
    png.data.set([0, 0, 0, 255, 255, 255, 255, 255]);
    return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
  };

  it('shifts image clip', async () => {
    // The 2×1 image covers the (0, 48, 80, 32) box at 80×40: it is cropped and carries clip = the box.
    const src = grayPNG();
    const build = async (a: string) => {
      const t = make([
        stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, a), { id: 'im', type: 'image', x: 0, y: 6, width: 10, height: 4, props: { src, fit: 'cover', dither: 'none' } }),
      ]);
      const out = await renderLabel(t, {}, { fonts: reg, images: images(), now: NOW });
      return oneOp(out, 0, 'im');
    };
    const box = { x: 0, y: sd(6), w: sd(10), h: sd(10) - sd(6) };
    const still = await build('A');
    expect(still.clip).toEqual(box);
    expect(still.y).toBe(box.y);
    const moved = await build(TWO);
    expect(moved.clip).toEqual({ ...box, y: box.y + GROW }); // 79
    expect(moved.y).toBe(still.y + GROW);
    expect([moved.x, moved.w, moved.h, moved.data]).toEqual([still.x, still.w, still.h, still.data]);
  });

  it('child expression error is reported like top level', () => {
    const doc = run(
      [stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, 'A'), stx('b', 0, 6, 20, 4, '{{x | nosuchfilter}}'), stx('c', 0, 11, 20, 4, 'C'))],
      { x: '1' },
    );
    expect(doc.errors.map((e) => e.elementId)).toEqual(['b']);
    expect(doc.errors).toEqual(run([stx('b', 0, 6, 20, 4, '{{x | nosuchfilter}}')], { x: '1' }).errors);
    expect(pageOps(doc, 0, 'b')).toEqual([]);
    // b keeps its design height: the others are laid out as designed.
    expect(oneOp(doc, 0, 'a').y).toBe(0);
    expect(oneOp(doc, 0, 'c').y).toBe(sd(11));
  });

  it('designer render shifts text runs', () => {
    const t = make([stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, TWO), stx('b', 0, 6, 20, 4, 'B'), stx('h', 0, 11, 20, 4, 'H', { printable: false }))]);
    const el = t.elements[0];
    const runs: TextRun[] = [];
    const ctx: RenderContext = {
      template: t,
      dpi: 203,
      fonts: reg,
      scope: { data: {}, system: { $now: NOW, $page: 1, $pages: 1 } },
      warn: () => {},
      irPayloads: false,
      textSink: (r) => runs.push(r),
    };
    const r = renderAny(el, ctx, { page: 1, pages: 1, design: true });
    const ops = r.ops as unknown as Op[];
    const b = ops.find((o) => o.elementId === 'b')!;
    expect(b.y).toBe(sd(6) + GROW);
    expect(runs.find((x) => x.elementId === 'b')?.frame.y0).toBe(b.y);
    // printable = false children are drawn in the designer (and still shifted).
    const h = ops.find((o) => o.elementId === 'h')!;
    expect(h.y).toBe(sd(11) + GROW);
    expect(runs.find((x) => x.elementId === 'h')?.frame.y0).toBe(h.y);
    expect(r.mask).not.toBeNull();
    expect(r.mask!.y + r.mask!.h).toBeGreaterThanOrEqual(h.y + h.h);
  });

  it('designer render: a removed printable = false child reports no binding error', () => {
    // Same layout as "printable false ignores expression error" (b pushed to 79, past S.y1 = 72), in design mode.
    const bad = (extra: object) => stx('b', 0, 6, 20, 3, '{{x | nosuch}}', extra);
    const render = (extra: object) => {
      const t = make([stackEl('s', 0, 0, 40, 9, {}, stx('a', 0, 0, 20, 5, TWO), bad(extra))]);
      const ctx: RenderContext = { template: t, dpi: 203, fonts: reg, scope: { data: { x: '1' }, system: { $now: NOW, $page: 1, $pages: 1 } }, warn: () => {}, irPayloads: false };
      return renderAny(t.elements[0], ctx, { page: 1, pages: 1, design: true });
    };
    const hidden = render({ printable: false });
    expect(hidden.error).toBeUndefined();
    expect(hidden.ops.some((o) => o.elementId === 'b')).toBe(false);
    // A printable child in the same place still reports it.
    expect(render({}).error).toMatch(/nosuch/);
  });

  it('font fingerprint is checked while measuring, under the measured child (Go resolveFont)', () => {
    // template.fonts records another sha for SourceHanSansSC 400: the first resolution of that face warns
    // once, on the element being laid out or measured at that moment.
    const fp = (elements: unknown[]) => {
      const t = make(elements);
      t.fonts = [{ family: 'SourceHanSansSC', faces: [{ weight: 400, sha256: 'f'.repeat(64) }] }];
      const out = renderLabelSync(t, undefined, { fonts: reg, now: NOW });
      expect(out.errors).toEqual([]);
      return out.warnings.filter((w) => w.code === 'font-fingerprint-mismatch').map((w) => w.elementId);
    };
    // (a) A rotated text (not measured) before a flow text: the flow text is measured before any output.
    expect(fp([stackEl('s', 0, 0, 40, 30, {}, stx('r', 0, 0, 8, 4, 'R', { rotation: 90 }), stx('a', 0, 6, 20, 5, 'A'))])).toEqual(['a']);
    // (a) Likewise a barcode whose HRI text uses the face.
    const bc = { id: 'bc', type: 'barcode', x: 0, y: 0, width: 30, height: 8, props: { symbology: 'code128', content: 'A12' } };
    expect(fp([stackEl('s', 0, 0, 40, 30, {}, bc, stx('a', 0, 9, 20, 5, 'A'))])).toEqual(['a']);
    // (b) A face used only by a printable = false flow text child.
    expect(fp([stackEl('s', 0, 0, 40, 30, {}, stx('p', 0, 0, 20, 5, 'P', { printable: false }))])).toEqual(['p']);
    // (b) A face used only by a flow text child removed at the bottom edge (S.y1 = 80, e at [80, 104)).
    expect(fp([stackEl('s', 0, 0, 40, 10, {}, stx('e', 0, 10, 20, 3, 'E'))])).toEqual(['e']);
    // ellipsis / clip are not measured (Go returns before resolveFont): nothing for an unprinted child.
    for (const overflow of ['ellipsis', 'clip'])
      expect(fp([stackEl('s', 0, 0, 40, 30, {}, stx('p', 0, 0, 20, 5, TWO, { printable: false }, { overflow }))]), overflow).toEqual([]);
    // Once per face, shared with the output path: an earlier top-level text keeps it.
    expect(fp([stx('t', 42, 0, 15, 5, 'T'), stackEl('s', 0, 0, 40, 30, {}, stx('a', 0, 0, 20, 5, 'A'), stx('b', 0, 6, 20, 5, 'B'))])).toEqual(['t']);
  });

  it('textGrowHeight keeps the design height unless wrap / shrink needs more lines', () => {
    const input = { text: TWO, family: 'SourceHanSansSC', sizePt: 9, w: 160, h: 40, dpi: 203 };
    expect(textGrowHeight(input, reg)).toBe(71);
    expect(textGrowHeight({ ...input, overflow: 'shrink' }, reg)).toBe(71);
    expect(textGrowHeight({ ...input, overflow: 'ellipsis' }, reg)).toBe(40);
    expect(textGrowHeight({ ...input, text: '一二三' }, reg)).toBe(40);
    expect(textGrowHeight({ ...input, text: THREE, maxLines: 2 }, reg)).toBe(71);
    // No usable font: the design height.
    expect(textGrowHeight(input, new FontRegistry())).toBe(40);
  });

  it('shiftResult moves every vertical coordinate without touching the input', () => {
    const frame = { x: 1, y: 2, w: 3, h: 4 };
    const ops: IrOp[] = [
      { op: 'text', y: 10, frame },
      { op: 'barcode', y: 20, frame },
      { op: 'line', y1: 5, y2: 6 },
      { op: 'bitmap', y: 7, clip: { x: 0, y: 7, w: 1, h: 1 } },
    ];
    const r = { mask: { x: 0, y: 3, w: 1, h: 1, ink: new Uint8Array(1), cover: null }, ops };
    const s = shiftResult(r, 5);
    expect(s.mask?.y).toBe(8);
    expect(s.ops).toEqual([
      { op: 'text', y: 15, frame: { ...frame, y: 7 } },
      { op: 'barcode', y: 25, frame: { ...frame, y: 7 } },
      { op: 'line', y1: 10, y2: 11 },
      { op: 'bitmap', y: 12, clip: { x: 0, y: 12, w: 1, h: 1 } },
    ]);
    expect(frame.y).toBe(2);
    expect(r.mask.y).toBe(3);
    expect(ops[0].y).toBe(10);
    expect(shiftResult(r, 0)).toBe(r);
  });
});
