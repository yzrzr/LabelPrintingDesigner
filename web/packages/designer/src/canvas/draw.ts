import { frameMatrix, mmToUnit, type DisplayUnit, type LabelElement, type ListElement, type StackElement } from '@labelkit/core';
import type { Editor } from '../editor/editor';
import { BOX_HANDLES, boundsOf, handlePoint, unionRects, type HandleId, type Point, type Rect } from '../editor/geometry';
import type { SnapGuide } from '../editor/snap';
import { isStackScope, type SectionName } from '../editor/scope';
import type { CachedElement, RenderCache } from './cache';

export const COLORS = {
  bg: '#e4e7ec',
  page: '#ffffff',
  grid: '#eef0f3',
  gridMajor: '#dde1e7',
  margin: '#8fb8ff',
  select: '#1f6feb',
  hover: '#6ea8fe',
  locked: '#8c959f',
  snap: '#ff2d95',
  guide: '#00a3d9',
  list: '#2da44e',
  error: '#d1242f',
  fontWarn: '#bc4c00',
};

export interface Overlay {
  hoverId: string | null;
  snapGuides: SnapGuide[];
  marquee: Rect | null;
  tag: { text: string; at: Point } | null;
  activeGuide: { axis: 'x' | 'y'; idx: number; remove: boolean } | null;
  dragging: boolean;
}

export interface HandleLayout {
  id: HandleId;
  /** Screen position (CSS px) of the visual handle. */
  x: number;
  y: number;
}

/** Screen positions of the handles of a single selected element. Small elements get handles moved outward (TC-06). */
export function handleLayout(editor: Editor, el: LabelElement, origin: Point, touch: boolean): HandleLayout[] {
  if (el.type === 'line') {
    const a = editor.pageToScreen(origin.x + el.x, origin.y + el.y);
    const b = editor.pageToScreen(origin.x + el.x + el.props.x2, origin.y + el.y + el.props.y2);
    return [
      { id: 'p1', ...a },
      { id: 'p2', ...b },
    ];
  }
  const b = boundsOf(el, origin);
  const tl = editor.pageToScreen(b.x, b.y);
  const sr = { x: tl.x, y: tl.y, w: b.w * editor.scale, h: b.h * editor.scale };
  const out = touch ? 18 : 0;
  const small = touch && (sr.w < 88 || sr.h < 88);
  const handles = BOX_HANDLES.filter((h) => !(touch && (sr.w < 44 || sr.h < 44) && h.length === 1));
  return handles.map((h) => {
    const p = handlePoint(sr, h);
    if (small) {
      if (h.includes('w')) p.x -= out;
      if (h.includes('e')) p.x += out;
      if (h.includes('n')) p.y -= out;
      if (h.includes('s')) p.y += out;
    }
    return { id: h, x: p.x, y: p.y };
  });
}

function screenRect(editor: Editor, r: Rect): Rect {
  const p = editor.pageToScreen(r.x, r.y);
  return { x: p.x, y: p.y, w: r.w * editor.scale, h: r.h * editor.scale };
}

function niceStep(minPx: number, pxPerUnit: number): number {
  const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  for (const s of steps) if (s * pxPerUnit >= minPx) return s;
  return steps[steps.length - 1];
}

function listBands(list: ListElement): Array<{ section: SectionName | 'rows'; y: number; h: number }> {
  const p = list.props;
  const hh = p.header?.height ?? 0;
  const fh = p.footer?.height ?? 0;
  const bands: Array<{ section: SectionName | 'rows'; y: number; h: number }> = [];
  if (p.header) bands.push({ section: 'header', y: list.y, h: hh });
  const rows = Math.max(0, Math.floor((list.height - hh - fh) / p.rowHeight + 1e-9));
  for (let i = 0; i < rows; i++) bands.push({ section: i === 0 ? 'row' : 'rows', y: list.y + hh + i * p.rowHeight, h: p.rowHeight });
  if (p.footer) bands.push({ section: 'footer', y: list.y + list.height - fh, h: fh });
  return bands;
}

/** Smooth display: anti-aliased glyph outlines placed exactly where the 1-bit rasterizer puts them. */
function drawTextRuns(ctx: CanvasRenderingContext2D, editor: Editor, runs: NonNullable<CachedElement['runs']>, dotMm: number, dx: number, dy: number) {
  const k = dotMm * editor.scale;
  const o = editor.pageToScreen(dx, dy);
  for (const { run, path } of runs) {
    const [a, b, c, d, e, f] = frameMatrix(run.frame, run.rotation);
    ctx.save();
    ctx.transform(k * a, k * b, k * c, k * d, o.x + k * e, o.y + k * f);
    ctx.translate(run.box.x, run.box.y);
    ctx.beginPath();
    ctx.rect(0, 0, run.box.w, run.box.h);
    ctx.clip();
    ctx.fillStyle = run.reverse ? '#fff' : '#000';
    ctx.fill(path, 'nonzero');
    ctx.restore();
  }
}

export function drawScene(ctx: CanvasRenderingContext2D, editor: Editor, cache: RenderCache, ov: Overlay, dpr: number) {
  const { width, height } = editor.view;
  const t = editor.template.value;
  const s = editor.scale;
  const dpi = t.printProfile?.dpi ?? 203;
  const dotMm = 25.4 / dpi;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  const page = screenRect(editor, { x: 0, y: 0, w: t.page.width, h: t.page.height });
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = COLORS.page;
  ctx.fillRect(page.x, page.y, page.w, page.h);
  ctx.restore();

  // Grid
  if (editor.ui.showGrid) {
    let step = editor.ui.gridSize || 1;
    while (step * s < 6) step *= 5;
    ctx.save();
    ctx.beginPath();
    ctx.rect(page.x, page.y, page.w, page.h);
    ctx.clip();
    ctx.lineWidth = 1;
    const nx = Math.floor(t.page.width / step);
    const ny = Math.floor(t.page.height / step);
    for (let i = 1; i <= nx; i++) {
      const v = i * step;
      const major = Math.abs(v / 10 - Math.round(v / 10)) < 1e-6;
      ctx.strokeStyle = major ? COLORS.gridMajor : COLORS.grid;
      const x = Math.round(page.x + v * s) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, page.y);
      ctx.lineTo(x, page.y + page.h);
      ctx.stroke();
    }
    for (let j = 1; j <= ny; j++) {
      const v = j * step;
      const major = Math.abs(v / 10 - Math.round(v / 10)) < 1e-6;
      ctx.strokeStyle = major ? COLORS.gridMajor : COLORS.grid;
      const y = Math.round(page.y + v * s) + 0.5;
      ctx.beginPath();
      ctx.moveTo(page.x, y);
      ctx.lineTo(page.x + page.w, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Margins
  const m = t.page.margin ?? {};
  if (m.top || m.left || m.right || m.bottom) {
    const mr = screenRect(editor, { x: m.left ?? 0, y: m.top ?? 0, w: t.page.width - (m.left ?? 0) - (m.right ?? 0), h: t.page.height - (m.top ?? 0) - (m.bottom ?? 0) });
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = COLORS.margin;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(mr.x) + 0.5, Math.round(mr.y) + 0.5, Math.round(mr.w), Math.round(mr.h));
    ctx.restore();
  }

  // Elements. Text is always the smooth (anti-aliased) display.
  const devicePxPerDot = dotMm * s * dpr;
  ctx.imageSmoothingQuality = 'high';
  const seen = new Set<string>();
  const activeScope = editor.scope.value;
  const listScopeId = activeScope && !isStackScope(activeScope) ? activeScope.listId : undefined;
  const fontsLoading = editor.fontState.status === 'loading' && editor.fonts.isEmpty();
  const stacks: StackElement[] = [];
  const drawEl = (el: LabelElement, origin: Point | undefined) => {
    seen.add(el.id);
    if (el.hidden) return;
    const b = boundsOf(el, origin);
    const br = screenRect(editor, b);
    if (fontsLoading && (el.type === 'text' || el.type === 'barcode' || el.type === 'list' || el.type === 'stack')) {
      ctx.save();
      ctx.fillStyle = 'rgba(31,111,235,0.06)';
      ctx.fillRect(br.x, br.y, br.w, br.h);
      ctx.restore();
    }
    const { entry, dx, dy } = cache.get(el, ov.dragging, origin);
    ctx.globalAlpha = el.printable === false ? 0.4 : 1;
    if (entry.canvas && entry.mask) {
      const mk = entry.mask;
      const p = editor.pageToScreen(mk.x * dotMm + dx, mk.y * dotMm + dy);
      ctx.imageSmoothingEnabled = devicePxPerDot < 1 || el.type === 'image';
      ctx.drawImage(entry.canvas, p.x, p.y, mk.w * dotMm * s, mk.h * dotMm * s);
    }
    if (entry.runs) drawTextRuns(ctx, editor, entry.runs, dotMm, dx, dy);
    ctx.globalAlpha = 1;
    if (entry.error) {
      ctx.save();
      ctx.strokeStyle = COLORS.error;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(br.x + 0.5, br.y + 0.5, Math.max(4, br.w - 1), Math.max(4, br.h - 1));
      ctx.fillStyle = 'rgba(209,36,47,0.08)';
      ctx.fillRect(br.x, br.y, br.w, br.h);
      ctx.fillStyle = COLORS.error;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText('⚠ ' + entry.error.slice(0, 40), br.x + 3, br.y + 3, Math.max(40, br.w - 6));
      ctx.restore();
    } else if (entry.fontLoading) {
      ctx.save();
      ctx.strokeStyle = COLORS.select;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(br.x + 0.5, br.y + 0.5, Math.max(4, br.w - 1), Math.max(4, br.h - 1));
      ctx.fillStyle = 'rgba(31,111,235,0.08)';
      ctx.fillRect(br.x, br.y, br.w, br.h);
      ctx.fillStyle = COLORS.select;
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('字体加载中', br.x + br.w / 2, br.y + br.h / 2, Math.max(40, br.w - 6));
      ctx.restore();
    } else if (entry.pending) {
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.05)';
      ctx.fillRect(br.x, br.y, br.w, br.h);
      ctx.restore();
    } else if (el.type === 'image' && !entry.mask) {
      ctx.save();
      ctx.strokeStyle = COLORS.locked;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(br.x + 0.5, br.y + 0.5, br.w - 1, br.h - 1);
      ctx.fillStyle = COLORS.locked;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('图片', br.x + br.w / 2, br.y + br.h / 2, br.w);
      ctx.restore();
    }
    if (entry.fontWarn && !entry.error) {
      ctx.save();
      ctx.strokeStyle = COLORS.fontWarn;
      ctx.setLineDash([4, 2]);
      ctx.lineWidth = 1;
      ctx.strokeRect(br.x + 0.5, br.y + 0.5, Math.max(4, br.w - 1), Math.max(4, br.h - 1));
      ctx.font = '600 10px system-ui, sans-serif';
      const label = '⚠ ' + entry.fontWarn;
      const tw = ctx.measureText(label).width + 6;
      ctx.fillStyle = COLORS.fontWarn;
      ctx.fillRect(br.x + br.w - tw, br.y - 14, tw, 14);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, br.x + br.w - tw + 3, br.y - 7);
      ctx.restore();
    }
    if (el.type === 'list') drawListBands(ctx, editor, el, listScopeId === el.id);
  };
  for (const el of t.elements) {
    if (el.type === 'stack') {
      if (el.hidden) {
        seen.add(el.id);
        continue;
      }
      stacks.push(el);
      // Inside the stack's scope its children are drawn at their design boxes (not laid out), so what is
      // drawn is what a drag edits. Elsewhere the stack is drawn as one laid-out block.
      if (isStackScope(activeScope) && activeScope.stackId === el.id) {
        seen.add(el.id);
        for (const child of el.props.elements) drawEl(child, { x: el.x, y: el.y });
        continue;
      }
    }
    drawEl(el, undefined);
  }
  cache.prune(seen);

  const scope = editor.scope.value;
  const container = editor.container.value;
  if (scope && (container.list || container.stack)) {
    const sr = screenRect(editor, { x: container.origin.x, y: container.origin.y, w: container.size.w, h: container.size.h });
    ctx.save();
    ctx.fillStyle = 'rgba(228,231,236,0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(sr.x, sr.y, sr.w, sr.h);
    ctx.fill('evenodd');
    ctx.strokeStyle = COLORS.list;
    ctx.lineWidth = 2;
    ctx.strokeRect(sr.x, sr.y, sr.w, sr.h);
    const label = isStackScope(scope) ? '纵向排列' : { header: '表头', row: '行模板', footer: '表尾' }[scope.section] + ` · ${container.list!.props.source}`;
    ctx.font = '600 11px system-ui, sans-serif';
    const tw = ctx.measureText(label).width + 10;
    ctx.fillStyle = COLORS.list;
    ctx.fillRect(sr.x, sr.y - 18, tw, 16);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, sr.x + 5, sr.y - 10);
    ctx.restore();
  }

  for (const st of stacks) drawStackFrame(ctx, editor, st);

  // Hover
  const origin = container.origin;
  const els = container.elements;
  if (ov.hoverId && !editor.selection.value.includes(ov.hoverId)) {
    const el = els.find((e) => e.id === ov.hoverId);
    if (el) outline(ctx, editor, el, origin, COLORS.hover, 1);
  }

  // Selection
  const sel = editor.selectedElements.value;
  for (const el of sel) outline(ctx, editor, el, origin, el.locked ? COLORS.locked : COLORS.select, 1.5);
  if (sel.length > 1) {
    const u = unionRects(sel.map((e) => boundsOf(e, origin)))!;
    const ur = screenRect(editor, u);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = COLORS.select;
    ctx.strokeRect(ur.x - 3.5, ur.y - 3.5, ur.w + 7, ur.h + 7);
    ctx.restore();
  } else if (sel.length === 1 && !sel[0].locked && !editor.readonly && editor.editingId.value !== sel[0].id) {
    const touch = editor.usesTouchVisuals();
    for (const h of handleLayout(editor, sel[0], origin, touch)) {
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = COLORS.select;
      ctx.lineWidth = 1.5;
      if (touch) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
        ctx.strokeRect(h.x - 4, h.y - 4, 8, 8);
      }
      ctx.restore();
    }
  }

  // Ruler guides
  const guides = editor.guides.value;
  ctx.save();
  ctx.lineWidth = 1;
  for (const axis of ['x', 'y'] as const)
    guides[axis].forEach((g, idx) => {
      const active = ov.activeGuide && ov.activeGuide.axis === axis && ov.activeGuide.idx === idx;
      ctx.strokeStyle = active && ov.activeGuide!.remove ? COLORS.error : COLORS.guide;
      ctx.lineWidth = active ? 1.5 : 1;
      ctx.beginPath();
      if (axis === 'x') {
        const x = Math.round(editor.pageToScreen(g, 0).x) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      } else {
        const y = Math.round(editor.pageToScreen(0, g).y) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    });
  ctx.restore();

  // Snap guides
  ctx.save();
  ctx.strokeStyle = COLORS.snap;
  ctx.lineWidth = 1;
  for (const g of ov.snapGuides) {
    ctx.beginPath();
    if (g.axis === 'x') {
      const a = editor.pageToScreen(g.pos, g.from);
      const b = editor.pageToScreen(g.pos, g.to);
      ctx.moveTo(Math.round(a.x) + 0.5, a.y);
      ctx.lineTo(Math.round(b.x) + 0.5, b.y);
    } else {
      const a = editor.pageToScreen(g.from, g.pos);
      const b = editor.pageToScreen(g.to, g.pos);
      ctx.moveTo(a.x, Math.round(a.y) + 0.5);
      ctx.lineTo(b.x, Math.round(b.y) + 0.5);
    }
    ctx.stroke();
  }
  ctx.restore();

  if (ov.marquee) {
    const r = screenRect(editor, ov.marquee);
    ctx.save();
    ctx.fillStyle = 'rgba(31,111,235,0.08)';
    ctx.strokeStyle = COLORS.select;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
    ctx.restore();
  }

  if (ov.tag) {
    ctx.save();
    ctx.font = '11px system-ui, sans-serif';
    const w = ctx.measureText(ov.tag.text).width + 10;
    const x = Math.min(width - w - 2, Math.max(2, ov.tag.at.x - w / 2));
    const y = Math.max(2, ov.tag.at.y);
    ctx.fillStyle = 'rgba(36,41,47,0.9)';
    ctx.fillRect(x, y, w, 18);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    ctx.fillText(ov.tag.text, x + 5, y + 9);
    ctx.restore();
  }
}

/** Dashed frame of a stack; its lower edge is the bottom line, which is labelled. */
function drawStackFrame(ctx: CanvasRenderingContext2D, editor: Editor, stack: StackElement) {
  const r = screenRect(editor, { x: stack.x, y: stack.y, w: stack.width, h: stack.height });
  ctx.save();
  ctx.strokeStyle = COLORS.list;
  ctx.globalAlpha = 0.8;
  ctx.setLineDash([5, 3]);
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w), Math.round(r.h));
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.9;
  ctx.font = '10px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.list;
  const tw = ctx.measureText('底线').width + 8;
  ctx.fillRect(r.x + r.w - tw, r.y + r.h, tw, 13);
  ctx.fillStyle = '#fff';
  ctx.fillText('底线', r.x + r.w - tw + 4, r.y + r.h + 1.5);
  ctx.restore();
}

function drawListBands(ctx: CanvasRenderingContext2D, editor: Editor, list: ListElement, active: boolean) {
  ctx.save();
  ctx.strokeStyle = COLORS.list;
  ctx.globalAlpha = active ? 0.9 : 0.45;
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  for (const b of listBands(list)) {
    const r = screenRect(editor, { x: list.x, y: b.y, w: list.width, h: b.h });
    ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w), Math.round(r.h));
  }
  const all = screenRect(editor, { x: list.x, y: list.y, w: list.width, h: list.height });
  ctx.setLineDash([]);
  ctx.strokeRect(Math.round(all.x) + 0.5, Math.round(all.y) + 0.5, Math.round(all.w), Math.round(all.h));
  if (!active) {
    ctx.globalAlpha = 0.85;
    ctx.font = '10px system-ui, sans-serif';
    const label = `⟳ ${list.props.source}`;
    const tw = ctx.measureText(label).width + 8;
    ctx.fillStyle = COLORS.list;
    ctx.fillRect(all.x + all.w - tw, all.y - 14, tw, 13);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, all.x + all.w - tw + 4, all.y - 7.5);
  }
  ctx.restore();
}

function outline(ctx: CanvasRenderingContext2D, editor: Editor, el: LabelElement, origin: Point, color: string, width: number) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (el.type === 'line') {
    const a = editor.pageToScreen(origin.x + el.x, origin.y + el.y);
    const b = editor.pageToScreen(origin.x + el.x + el.props.x2, origin.y + el.y + el.props.y2);
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = Math.max(width, 6);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  } else {
    const r = screenRect(editor, boundsOf(el, origin));
    ctx.strokeRect(r.x, r.y, Math.max(1, r.w), Math.max(1, r.h));
  }
  ctx.restore();
}

/** Ruler along one axis. `selection` is highlighted (page mm). */
export function drawRuler(
  ctx: CanvasRenderingContext2D,
  editor: Editor,
  axis: 'x' | 'y',
  length: number,
  thickness: number,
  dpr: number,
  unit: DisplayUnit,
  selection: Rect | null,
) {
  const t = editor.template.value;
  const dpi = t.printProfile?.dpi ?? 203;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = axis === 'x' ? length : thickness;
  const H = axis === 'x' ? thickness : length;
  ctx.fillStyle = '#f6f7f9';
  ctx.fillRect(0, 0, W, H);
  const s = editor.scale;
  const pan = axis === 'x' ? editor.view.panX : editor.view.panY;
  const pageLen = axis === 'x' ? t.page.width : t.page.height;
  ctx.fillStyle = '#ffffff';
  if (axis === 'x') ctx.fillRect(pan, 0, pageLen * s, H);
  else ctx.fillRect(0, pan, W, pageLen * s);
  if (selection) {
    ctx.fillStyle = 'rgba(31,111,235,0.15)';
    if (axis === 'x') ctx.fillRect(pan + selection.x * s, 0, selection.w * s, H);
    else ctx.fillRect(0, pan + selection.y * s, W, selection.h * s);
  }
  const mmPerUnit = 1 / mmToUnit(1, unit, dpi);
  const pxPerUnit = s * mmPerUnit;
  const major = niceStep(60, pxPerUnit);
  const minorDiv = major * pxPerUnit >= 100 ? 10 : 5;
  const minor = major / minorDiv;
  const startU = Math.floor(-pan / pxPerUnit / minor) * minor;
  const endU = (length - pan) / pxPerUnit;
  ctx.strokeStyle = '#8c959f';
  ctx.fillStyle = '#57606a';
  ctx.font = '10px system-ui, sans-serif';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0, u = startU; u <= endU && i < 5000; i++, u = startU + i * minor) {
    const px = Math.round(pan + u * pxPerUnit) + 0.5;
    const isMajor = Math.abs(u / major - Math.round(u / major)) < 1e-6;
    const half = Math.abs((u / major) * 2 - Math.round((u / major) * 2)) < 1e-6;
    const len = isMajor ? thickness * 0.6 : half ? thickness * 0.35 : thickness * 0.2;
    if (axis === 'x') {
      ctx.moveTo(px, thickness);
      ctx.lineTo(px, thickness - len);
    } else {
      ctx.moveTo(thickness, px);
      ctx.lineTo(thickness - len, px);
    }
    if (isMajor) {
      const label = String(Math.round(u * 100) / 100);
      if (axis === 'x') {
        ctx.textBaseline = 'top';
        ctx.fillText(label, px + 2, 1);
      } else {
        ctx.save();
        ctx.translate(2, px + 2);
        ctx.rotate(Math.PI / 2);
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.stroke();
  ctx.strokeStyle = '#d0d7de';
  ctx.beginPath();
  if (axis === 'x') {
    ctx.moveTo(0, thickness - 0.5);
    ctx.lineTo(W, thickness - 0.5);
  } else {
    ctx.moveTo(thickness - 0.5, 0);
    ctx.lineTo(thickness - 0.5, H);
  }
  ctx.stroke();
  // Guides on the ruler
  ctx.fillStyle = COLORS.guide;
  for (const g of editor.guides.value[axis]) {
    const px = pan + g * s;
    ctx.beginPath();
    if (axis === 'x') {
      ctx.moveTo(px - 4, 0);
      ctx.lineTo(px + 4, 0);
      ctx.lineTo(px, 6);
    } else {
      ctx.moveTo(0, px - 4);
      ctx.lineTo(0, px + 4);
      ctx.lineTo(6, px);
    }
    ctx.fill();
  }
}
