import type { ElementType, LabelElement, LabelTemplate, ListElement } from './types';

export const SCHEMA_VERSION = '1.1';
export const SCHEMA_URL = 'https://labelkit.internal/schemas/label-template/1.0.json';
export const GENERATOR = 'label-designer@0.1.0';
export const DEFAULT_FAMILY = 'SourceHanSansSC';

export interface SizePreset {
  id: string;
  name: string;
  width: number;
  height: number;
}

/** requirements PG-01. */
export const DEFAULT_SIZE_PRESETS: SizePreset[] = [
  [30, 20], [40, 30], [50, 30], [50, 40], [60, 40], [60, 30], [70, 50], [70, 100], [80, 50], [80, 60],
].map(([w, h]) => ({ id: `${w}x${h}`, name: `${w}×${h} mm`, width: w, height: h }));

export interface PrinterPreset {
  id: string;
  name: string;
  dpi: number;
  maxPrintWidthDots?: number;
  media?: { minWidthMm?: number; maxWidthMm?: number };
}

/** Matches printers/4barcode-3b-t362u.json. */
export const DEFAULT_PRINTERS: PrinterPreset[] = [
  { id: '4barcode-3b-t362u', name: '4BARCODE 3B-T362U', dpi: 203, maxPrintWidthDots: 576, media: { minWidthMm: 20, maxWidthMm: 80 } },
];

export function filterPresets(presets: SizePreset[], printer?: PrinterPreset): SizePreset[] {
  const max = printer?.media?.maxWidthMm;
  const min = printer?.media?.minWidthMm;
  return presets.filter((p) => (max === undefined || p.width <= max) && (min === undefined || p.width >= min));
}

export function createTemplate(opts: { width?: number; height?: number; name?: string; family?: string } = {}): LabelTemplate {
  const width = opts.width ?? 60;
  const height = opts.height ?? 40;
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    $schema: SCHEMA_URL,
    schemaVersion: SCHEMA_VERSION,
    meta: {
      id: newId('tpl'),
      name: opts.name ?? `新建标签 ${width}×${height}`,
      version: '1.0.0',
      createdAt: now,
      updatedAt: now,
      generator: GENERATOR,
    },
    unit: 'mm',
    page: {
      width,
      height,
      orientation: width >= height ? 'landscape' : 'portrait',
      printDirection: 0,
      margin: { top: 1, right: 1, bottom: 1, left: 1 },
      media: { type: 'gap', gap: 2, offset: 0 },
      columns: { count: 1, gap: 0 },
      background: null,
    },
    printProfile: { dpi: 203, language: 'tspl', renderMode: 'bitmap', density: 8, speed: 4, copies: 1, threshold: 128 },
    dataBinding: { mode: 'single', copies: '1' },
    variableSchema: [],
    fonts: [],
    assets: {},
    elements: [],
    extensions: {},
  };
}

let counter = 0;
export function newId(prefix = 'el'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}${counter.toString(36)}`;
}

/** Unique, schema-valid id within `taken`. */
export function uniqueId(base: string, taken: Set<string>): string {
  let b = base.replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!/^[A-Za-z_]/.test(b)) b = 'el_' + b;
  b = b.slice(0, 56);
  if (!taken.has(b)) return b;
  for (let i = 2; ; i++) {
    const c = `${b}_${i}`;
    if (!taken.has(c)) return c;
  }
}

export function collectIds(elements: LabelElement[], out = new Set<string>()): Set<string> {
  for (const el of elements) {
    out.add(el.id);
    for (const list of childElementLists(el)) collectIds(list, out);
  }
  return out;
}

/** Child element lists of a container (list header/row/footer, stack elements); [] for leaf elements. */
export function childElementLists(el: LabelElement): LabelElement[][] {
  if (el.type === 'list') {
    return [el.props.header, el.props.row, el.props.footer].filter((s) => !!s).map((s) => s!.elements ?? []);
  }
  if (el.type === 'stack') return [el.props.elements ?? []];
  return [];
}

function hasStack(elements: LabelElement[]): boolean {
  return elements.some((el) => el.type === 'stack' || childElementLists(el).some(hasStack));
}

/** Templates containing a stack need schemaVersion >= 1.1. */
export function ensureSchemaVersion(t: LabelTemplate): void {
  const m = /^(\d+)\.(\d+)$/.exec(t.schemaVersion ?? '');
  if (m && Number(m[2]) >= 1) return;
  if (hasStack(t.elements ?? [])) t.schemaVersion = '1.1';
}

/** Rewrite `el.id` and every nested list-child id so the whole tree is unique in `taken`. */
export function assignUniqueIds(el: LabelElement, taken: Set<string>): void {
  el.id = uniqueId(el.id, taken);
  taken.add(el.id);
  for (const list of childElementLists(el)) for (const child of list) assignUniqueIds(child, taken);
}

const TYPE_PREFIX: Record<ElementType, string> = {
  text: 'text',
  image: 'image',
  barcode: 'barcode',
  qrcode: 'qr',
  line: 'line',
  rect: 'rect',
  list: 'list',
  stack: 'stack',
};

export const ELEMENT_LABELS: Record<ElementType, string> = {
  text: '文字',
  image: '图片',
  barcode: '条码',
  qrcode: '二维码',
  line: '线条',
  rect: '矩形',
  list: '列表',
  stack: '纵向排列',
};

export function createElement(type: ElementType, at: { x: number; y: number }, taken: Set<string>, family = DEFAULT_FAMILY): LabelElement {
  const id = uniqueId(`${TYPE_PREFIX[type]}${taken.size + 1}`, taken);
  const base = { id, x: at.x, y: at.y };
  switch (type) {
    case 'text':
      return { ...base, type, width: 30, height: 5, props: { content: '文本', font: { family, size: 9 }, vAlign: 'middle', overflow: 'wrap' } };
    case 'image':
      return { ...base, type, width: 12, height: 12, props: { src: '', fit: 'contain', dither: 'floyd-steinberg' } };
    case 'barcode':
      return {
        ...base,
        type,
        width: 40,
        height: 11,
        props: { symbology: 'code128', content: '123456789012', moduleWidth: 0.25, humanReadable: { show: true, position: 'bottom', font: { family, size: 7 }, gap: 0.3 } },
      };
    case 'qrcode':
      return { ...base, type, width: 12, height: 12, props: { content: 'https://example.com', ecLevel: 'M' } };
    case 'line':
      return { ...base, type, width: 30, height: 0, props: { x2: 30, y2: 0, thickness: 0.25, style: 'solid' } };
    case 'rect':
      return { ...base, type, width: 20, height: 10, props: { borderWidth: 0.25, fill: 'none', radius: 0 } };
    case 'stack':
      return { ...base, type, width: 30, height: 20, props: { elements: [] } };
    case 'list': {
      const el: ListElement = {
        ...base,
        type,
        width: 50,
        height: 12,
        props: {
          source: 'items',
          itemAlias: 'item',
          direction: 'vertical',
          rowHeight: 4,
          overflow: 'truncate',
          row: {
            elements: [
              { id: 'cell1', type: 'text', x: 0, y: 0, width: 50, height: 4, props: { content: '{{item.name}}', font: { family, size: 8 }, vAlign: 'middle', overflow: 'ellipsis' } },
            ],
          },
        },
      };
      return el;
    }
  }
}

/** Bounding box in mm (lines: from endpoints). */
export function elementBounds(el: LabelElement): { x: number; y: number; w: number; h: number } {
  if (el.type === 'line') {
    const x1 = el.x + el.props.x2;
    const y1 = el.y + el.props.y2;
    return { x: Math.min(el.x, x1), y: Math.min(el.y, y1), w: Math.abs(el.props.x2), h: Math.abs(el.props.y2) };
  }
  if (el.rotation === 90 || el.rotation === 270) {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    return { x: cx - el.height / 2, y: cy - el.width / 2, w: el.height, h: el.width };
  }
  return { x: el.x, y: el.y, w: el.width, h: el.height };
}

export function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
