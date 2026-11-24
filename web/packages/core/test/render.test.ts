import { beforeAll, describe, expect, it } from 'vitest';
import {
  createElement,
  createTemplate,
  renderLabel,
  renderLabelSync,
  validateSchema,
  type FontRegistry,
  type LabelTemplate,
  type LayoutLine,
} from '../src';
import { countBlack, fixture, fixtureData, fixtureNames, fonts, images } from './helpers';

let reg: FontRegistry;
beforeAll(async () => {
  reg = await fonts();
});

const NOW = '2026-10-21T10:00:00+08:00';
const render = (t: LabelTemplate, data: unknown) => renderLabel(t, data, { fonts: reg, images: images(), now: NOW });
const px = (bits: Uint8Array, w: number, x: number, y: number) => bits[y * w + x];

describe('fixtures', () => {
  it('all fixture templates pass the schema', () => {
    for (const n of fixtureNames()) expect(validateSchema(fixture(n)), n).toEqual([]);
  });

  it('all fixtures render without element errors', async () => {
    for (const n of fixtureNames()) {
      const out = await render(fixture(n), fixtureData(n));
      expect(out.errors, n).toEqual([]);
      expect(out.pages.length, n).toBeGreaterThan(0);
      // 70 mm → round(559.45) = 559 dots (layout-rules §1 formula; its prose example says 560).
      // image-decode is a 30 mm strip of raw samples, not a 60 mm label.
      expect(out.widthDots).toBe(n === 'order-70x100' ? 559 : n === 'image-decode' ? 240 : 480);
      if (n !== 'image-decode') expect(countBlack(out.pages[0].bitmap), n).toBeGreaterThan(500);
    }
  });

  it('order-70x100 paginates 2 / 7 / 20 items into 1 / 1 / 3 labels, total only on last page', async () => {
    const t = fixture('order-70x100');
    expect((await render(t, fixtureData('order-70x100', 'data.json'))).pages).toHaveLength(1);
    expect((await render(t, fixtureData('order-70x100', 'data-7.json'))).pages).toHaveLength(1);
    const out = await render(t, fixtureData('order-70x100', 'data-20.json'));
    expect(out.pages).toHaveLength(3);
    const lastOnly = t.elements.filter((e) => e.showOn === 'lastPage').map((e) => e.id);
    expect(lastOnly.length).toBeGreaterThan(0);
    for (const id of lastOnly) {
      expect(out.pages[0].ops.some((o) => o.elementId === id)).toBe(false);
      expect(out.pages[2].ops.some((o) => o.elementId === id)).toBe(true);
    }
  });

  it('order-60x40: truncate indicator with 3 items, hidden urgent badge when not urgent', async () => {
    const t = fixture('order-60x40');
    const one = await render(t, fixtureData('order-60x40'));
    expect(one.pages[0].ops.some((o) => o.elementId === 'urgent')).toBe(true);
    const multi = await render(t, fixtureData('order-60x40', 'data-multi.json'));
    const ind = multi.pages[0].ops.find((o) => o.role === 'truncate-indicator');
    expect(ind?.text).toBe('机械键盘 等 3 件');
    expect(multi.pages[0].ops.some((o) => o.elementId === 'urgent')).toBe(false);
    const recv = multi.pages[0].ops.find((o) => o.elementId === 'receiver');
    expect(recv?.text).toBe('收件人：李四  139****1111');
  });

  it('elements-60x40: printable=false and false visibleIf are not drawn', async () => {
    const out = await render(fixture('elements-60x40'), fixtureData('elements-60x40'));
    const ids = new Set(out.pages[0].ops.map((o) => o.elementId));
    expect(ids.has('designOnly')).toBe(false);
    expect(ids.has('hiddenCond')).toBe(false);
    expect(ids.has('cond')).toBe(true);
    expect(ids.has('imgFs')).toBe(true);
  });

  it('IR barcode bars are integer multiples of the module width', async () => {
    const out = await render(fixture('order-60x40'), fixtureData('order-60x40'));
    const bc = out.pages[0].ops.find((o) => o.op === 'barcode')!;
    expect(bc.moduleDots).toBe(2);
    for (const b of bc.bars as number[]) expect(b % 2).toBe(0);
    expect(bc.data).toBe('SO202610210001');
    const qr = out.pages[0].ops.find((o) => o.op === 'qrcode')!;
    expect(qr.moduleDots).toBe(4);
    expect(qr.version).toBe(3);
    const text = out.pages[0].ops.find((o) => o.elementId === 'orderNo')!;
    const lines = text.lines as LayoutLine[];
    expect(lines[0].text).toBe('订单号：SO202610210001');
  });
});

describe('primitives', () => {
  const single = (el: ReturnType<typeof createElement>, width = 60, height = 40) => {
    const t = createTemplate({ width, height });
    t.elements = [el];
    return renderLabelSync(t, {}, { fonts: reg, now: NOW });
  };

  it('horizontal line covers [x0, x1) × [y0, y0 + t)', () => {
    const el = createElement('line', { x: 1, y: 2 }, new Set());
    if (el.type !== 'line') throw new Error();
    el.props = { x2: 10, y2: 0, thickness: 0.25 };
    const out = single(el);
    const bits = out.pages[0].bitmap;
    expect(countBlack(bits)).toBe((88 - 8) * 2);
    expect(px(bits, 480, 8, 16)).toBe(1);
    expect(px(bits, 480, 87, 17)).toBe(1);
    expect(px(bits, 480, 88, 16)).toBe(0);
    expect(px(bits, 480, 8, 18)).toBe(0);
  });

  it('dashed line uses [3t, 2t]', () => {
    const el = createElement('line', { x: 0, y: 0 }, new Set());
    if (el.type !== 'line') throw new Error();
    el.props = { x2: 10, y2: 0, thickness: 0.125, style: 'dashed' };
    const bits = single(el).pages[0].bitmap;
    // t = 1 dot → dashed = [max(2, 3t), max(2, 2t)] = [3, 2]
    expect([0, 1, 2, 3, 4, 5].map((x) => px(bits, 480, x, 0))).toEqual([1, 1, 1, 0, 0, 1]);
  });

  it('rect border is drawn inside the box; fill white erases', () => {
    const t = createTemplate();
    const black = createElement('rect', { x: 0, y: 0 }, new Set());
    const white = createElement('rect', { x: 0, y: 0 }, new Set(['rect1']));
    if (black.type !== 'rect' || white.type !== 'rect') throw new Error();
    black.width = 10;
    black.height = 10;
    black.props = { fill: 'black', borderWidth: 0 };
    white.x = 2;
    white.y = 2;
    white.width = 5;
    white.height = 5;
    white.props = { fill: 'white', borderWidth: 0.25 };
    t.elements = [black, white];
    const bits = renderLabelSync(t, {}, { fonts: reg }).pages[0].bitmap;
    expect(px(bits, 480, 0, 0)).toBe(1);
    expect(px(bits, 480, 16, 16)).toBe(1); // white rect border
    expect(px(bits, 480, 20, 20)).toBe(0); // white interior
    expect(px(bits, 480, 79, 79)).toBe(1);
  });

  it('rotation 90 swaps the footprint around the centre', () => {
    const el = createElement('rect', { x: 10, y: 10 }, new Set());
    if (el.type !== 'rect') throw new Error();
    el.width = 20;
    el.height = 10;
    el.rotation = 90;
    el.props = { fill: 'black', borderWidth: 0 };
    const bits = single(el).pages[0].bitmap;
    // box 160×80 at (80,80) → rotated 80×160 at (120, 40)
    expect(px(bits, 480, 120, 40)).toBe(1);
    expect(px(bits, 480, 199, 199)).toBe(1);
    expect(px(bits, 480, 119, 100)).toBe(0);
    expect(px(bits, 480, 200, 100)).toBe(0);
    expect(countBlack(bits)).toBe(160 * 80);
  });

  it('a broken text element becomes a render error instead of failing the page', () => {
    const el = createElement('text', { x: 1, y: 1 }, new Set());
    if (el.type !== 'text') throw new Error();
    el.props.maxLines = 0;
    el.props.content = '会换行的文字';
    const out = single(el);
    expect(out.pages).toHaveLength(1);
    expect(out.warnings.some((w) => w.code === 'render-error')).toBe(true);
    expect(out.errors.length).toBeGreaterThan(0);
  });

  it('a rotated list warns that rotation is unsupported', () => {
    const el = createElement('list', { x: 1, y: 1 }, new Set());
    if (el.type !== 'list') throw new Error();
    el.rotation = 90;
    const out = single(el, 60, 40);
    expect(out.warnings.some((w) => w.code === 'feature-unsupported')).toBe(true);
  });

  it('invalid barcode content is reported, not thrown', () => {
    const el = createElement('barcode', { x: 1, y: 1 }, new Set());
    if (el.type !== 'barcode') throw new Error();
    el.props.symbology = 'ean13';
    el.props.content = 'ABC';
    const out = single(el);
    expect(out.errors[0].message).toMatch(/EAN-13/);
  });

  it('new template defaults to 60×40 and passes the schema', () => {
    const t = createTemplate();
    expect([t.page.width, t.page.height]).toEqual([60, 40]);
    const taken = new Set<string>();
    for (const type of ['text', 'image', 'barcode', 'qrcode', 'line', 'rect', 'list'] as const) {
      const el = createElement(type, { x: 1, y: 1 }, taken);
      taken.add(el.id);
      t.elements.push(el);
    }
    (t.elements[1] as { props: { src: string } }).props.src = 'https://example.com/a.png';
    expect(validateSchema(t)).toEqual([]);
  });

  it('a list source that is not an array fails the job', () => {
    const el = createElement('list', { x: 1, y: 1 }, new Set());
    const t = createTemplate();
    t.elements = [el];
    const out = renderLabelSync(t, { items: { a: 1 } }, { fonts: reg, now: NOW });
    expect(out.pages).toEqual([]);
    expect(out.errors[0]?.code).toBe('list-source');
  });

  it('perItem of a non-array warns list-source and prints nothing', () => {
    const t = createTemplate();
    t.dataBinding = { mode: 'perItem', source: 'items', itemAlias: 'item' };
    const out = renderLabelSync(t, { items: { not: 'array' } }, { fonts: reg, now: NOW });
    expect(out.pages).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toContain('list-source');
    expect(out.errors).toEqual([]);
  });

  it('copies times printProfile.copies above MaxLabels is an error, not a truncated job', () => {
    const t = createTemplate();
    t.printProfile = { ...t.printProfile, copies: 200 };
    t.dataBinding = { copies: '3' };
    const out = renderLabelSync(t, {}, { fonts: reg, now: NOW });
    expect(out.pages).toEqual([]);
    expect(out.errors[0]?.code).toBe('limit-labels');
  });

  it('a digit string above MaxLabels is limit-labels, and a literal 1e300 stays one copy', () => {
    const over = createTemplate();
    over.dataBinding = { copies: '101' };
    const overOut = renderLabelSync(over, {}, { fonts: reg, now: NOW });
    expect(overOut.pages).toEqual([]);
    expect(overOut.errors[0]?.code).toBe('limit-labels');
    expect(overOut.warnings).toEqual([]);

    const literal = createTemplate();
    literal.dataBinding = { copies: '1e300' };
    const litOut = renderLabelSync(literal, {}, { fonts: reg, now: NOW });
    expect(litOut.errors).toEqual([]);
    expect(litOut.pages).toHaveLength(1);
    expect(litOut.pages[0].copies).toBe(1);
    expect(litOut.warnings.map((w) => w.code)).toEqual(['copies-invalid']);
  });

  it('a host can raise maxLabels above 100, and 0, negative or NaN stay at the default', () => {
    const raised = createTemplate();
    raised.dataBinding = { copies: '101' };
    const ok = renderLabelSync(raised, {}, { fonts: reg, now: NOW, maxLabels: 150 });
    expect(ok.errors).toEqual([]);
    expect(ok.pages).toHaveLength(1);
    expect(ok.pages[0]?.copies).toBe(101);

    const over = createTemplate();
    over.dataBinding = { copies: '151' };
    const bad = renderLabelSync(over, {}, { fonts: reg, now: NOW, maxLabels: 150 });
    expect(bad.pages).toEqual([]);
    expect(bad.errors[0]?.code).toBe('limit-labels');

    for (const maxLabels of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      const at = createTemplate();
      at.dataBinding = { copies: '100' };
      const allowed = renderLabelSync(at, {}, { fonts: reg, now: NOW, maxLabels });
      expect(allowed.errors, String(maxLabels)).toEqual([]);
      expect(allowed.pages, String(maxLabels)).toHaveLength(1);
      expect(allowed.pages[0]?.copies, String(maxLabels)).toBe(100);

      const tooMany = createTemplate();
      tooMany.dataBinding = { copies: '101' };
      const rejected = renderLabelSync(tooMany, {}, { fonts: reg, now: NOW, maxLabels });
      expect(rejected.pages, String(maxLabels)).toEqual([]);
      expect(rejected.errors[0]?.code, String(maxLabels)).toBe('limit-labels');
    }
  });

  it('a list with more than 200 rows fails the job', () => {
    const el = createElement('list', { x: 1, y: 1 }, new Set());
    const t = createTemplate();
    t.elements = [el];
    const out = renderLabelSync(t, { items: Array.from({ length: 201 }, () => ({})) }, { fonts: reg, now: NOW });
    expect(out.pages).toEqual([]);
    expect(out.errors[0]?.code).toBe('limit-rows');
  });
});
