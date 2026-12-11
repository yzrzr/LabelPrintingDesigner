import type { LabelElement } from '@labelkit/core';
import type { ContextMenuItem, Editor } from '../editor/editor';
import {
  boundsOf,
  geometryForBounds,
  handleEdges,
  hitElement,
  normRect,
  r2,
  rectContains,
  rectsIntersect,
  resizeRect,
  unionRects,
  type HandleId,
  type Point,
  type Rect,
} from '../editor/geometry';
import { buildTargets, snapMove, snapPoint, type SnapTargets } from '../editor/snap';
import { draftElements, findList, isStackScope, sectionGeometry, type SectionName } from '../editor/scope';
import { handleLayout, type Overlay } from './draw';
import { buildContextMenu } from './menu';

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
const DOUBLE_TAP_MS = 350;

type Target =
  | { kind: 'empty' }
  | { kind: 'element'; id: string }
  | { kind: 'outside'; id: string | null }
  | { kind: 'handle'; id: HandleId }
  | { kind: 'guide'; axis: 'x' | 'y'; idx: number };

interface Pending {
  kind: 'pending';
  pointerId: number;
  pointerType: string;
  start: Point;
  target: Target;
  shift: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

type Gesture =
  | { kind: 'none' }
  | Pending
  | { kind: 'move'; pointerId: number; startPage: Point; starts: Map<string, Point>; bounds: Rect; targets: SnapTargets }
  | { kind: 'resize'; pointerId: number; handle: HandleId; el: LabelElement; startBounds: Rect; targets: SnapTargets }
  | { kind: 'marquee'; pointerId: number; start: Point; additive: boolean }
  | { kind: 'pan'; pointerId: number; start: Point; pan: Point }
  | { kind: 'pinch'; ids: [number, number]; dist: number; zoom: number; mid: Point; pan: Point }
  | { kind: 'guide'; pointerId: number; axis: 'x' | 'y'; idx: number };

export interface ControllerHooks {
  requestDraw(): void;
  setCursor(c: string): void;
  /** Viewport-relative coordinates of a client point. */
  toLocal(clientX: number, clientY: number): Point;
}

export class CanvasController {
  gesture: Gesture = { kind: 'none' };
  readonly pointers = new Map<number, Point & { type: string }>();
  readonly overlay: Overlay = { hoverId: null, snapGuides: [], marquee: null, tag: null, activeGuide: null, dragging: false };
  spaceDown = false;
  private lastTap: { time: number; at: Point; key: string } | null = null;
  private suppressMenuUntil = 0;
  private lastPointerType = 'mouse';

  constructor(
    private editor: Editor,
    private hooks: ControllerHooks,
  ) {}

  private get touchish() {
    return this.lastPointerType !== 'mouse' || this.editor.ui.coarse;
  }

  /** Pointer tolerance in mm. */
  private tolMm(pointerType = this.lastPointerType) {
    return (pointerType === 'mouse' ? 4 : 12) / this.editor.scale;
  }

  // -------------------------------------------------------------------------
  // Hit testing

  hitTest(sp: Point, pointerType: string): Target {
    const ed = this.editor;
    const sel = ed.selectedElements.value;
    const c = ed.container.value;
    if (sel.length === 1 && !sel[0].locked && !ed.readonly) {
      // Visual handle positions follow the touch chrome. Hit radius stays large for a real finger or pen
      // even when the user has forced desktop visuals (square handles, no floating toolbar).
      // Several handles can sit inside that square on a small element. Take the nearest, so a corner
      // tap does not become the edge handle that appears earlier in BOX_HANDLES.
      const r = pointerType === 'mouse' && !ed.ui.coarse ? 7 : 22;
      let handle: { id: HandleId; d2: number } | null = null;
      for (const h of handleLayout(ed, sel[0], c.origin, ed.usesTouchVisuals())) {
        const dx = sp.x - h.x;
        const dy = sp.y - h.y;
        if (Math.abs(dx) > r || Math.abs(dy) > r) continue;
        const d2 = dx * dx + dy * dy;
        if (!handle || d2 < handle.d2) handle = { id: h.id, d2 };
      }
      if (handle) return { kind: 'handle', id: handle.id };
    }
    const p = ed.screenToPage(sp.x, sp.y);
    const local = { x: p.x - c.origin.x, y: p.y - c.origin.y };
    const tol = this.tolMm(pointerType);
    for (let i = c.elements.length - 1; i >= 0; i--) {
      const el = c.elements[i];
      if (el.hidden || el.locked) continue;
      if (hitElement(el, local, tol)) return { kind: 'element', id: el.id };
    }
    const gTol = (pointerType === 'mouse' ? 4 : 10) / ed.scale;
    const g = ed.guides.value;
    for (const axis of ['x', 'y'] as const) {
      const v = axis === 'x' ? p.x : p.y;
      const idx = g[axis].findIndex((x) => Math.abs(x - v) <= gTol);
      if (idx >= 0 && !ed.readonly) return { kind: 'guide', axis, idx };
    }
    if (c.list || c.stack) {
      if (rectContains({ x: c.origin.x, y: c.origin.y, w: c.size.w, h: c.size.h }, p)) return { kind: 'empty' };
      const t = ed.template.value;
      for (let i = t.elements.length - 1; i >= 0; i--) {
        const el = t.elements[i];
        if (!el.hidden && !el.locked && hitElement(el, p, tol)) return { kind: 'outside', id: el.id };
      }
      return { kind: 'outside', id: null };
    }
    return { kind: 'empty' };
  }

  private snapTargets(exclude: Set<string>): SnapTargets {
    const ed = this.editor;
    const t = ed.template.value;
    const c = ed.container.value;
    const others = c.elements.filter((e) => !exclude.has(e.id) && !e.hidden).map((e) => boundsOf(e, c.origin));
    return buildTargets({
      page: { w: t.page.width, h: t.page.height },
      margin: c.list ? undefined : t.page.margin,
      others,
      guides: ed.guides.value,
      container: c.list ? { x: c.origin.x, y: c.origin.y, w: c.size.w, h: c.size.h } : undefined,
    });
  }

  private snapOpts(alt: boolean) {
    const ed = this.editor;
    const on = ed.ui.snap && !alt;
    const c = ed.container.value;
    return {
      on,
      threshold: (this.touchish ? 10 : 6) / ed.scale,
      grid: on && ed.ui.snapToGrid ? ed.ui.gridSize : 0,
      gridOrigin: c.origin,
    };
  }

  // -------------------------------------------------------------------------
  // Pointer events

  onPointerDown(e: PointerEvent) {
    const ed = this.editor;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    this.pointers.set(e.pointerId, { ...sp, type: e.pointerType });
    this.lastPointerType = e.pointerType;
    ed.ui.touch = e.pointerType !== 'mouse' && !ed.forcesDesktopVisuals();
    ed.ui.menu = null;
    (e.target as Element).setPointerCapture?.(e.pointerId);

    if (this.pointers.size === 2 && e.pointerType === 'touch') {
      this.startPinch();
      return;
    }
    if (this.pointers.size > 1) return;
    if (ed.editingId.value) ed.exitTextEdit();

    if (e.button === 1 || (e.pointerType === 'mouse' && this.spaceDown)) {
      e.preventDefault();
      this.gesture = { kind: 'pan', pointerId: e.pointerId, start: sp, pan: { x: ed.view.panX, y: ed.view.panY } };
      this.hooks.setCursor('grabbing');
      return;
    }
    const target = this.hitTest(sp, e.pointerType);
    if (e.button === 2) {
      if (target.kind === 'element' && !ed.selection.value.includes(target.id)) ed.setSelection([target.id]);
      return;
    }
    const pending: Pending = {
      kind: 'pending',
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      start: sp,
      target,
      shift: e.shiftKey || e.ctrlKey || e.metaKey,
      timer: null,
    };
    if (e.pointerType !== 'mouse') pending.timer = setTimeout(() => this.onLongPress(pending), LONG_PRESS_MS);
    this.gesture = pending;
    if (target.kind === 'handle' || target.kind === 'guide') this.promote(pending, sp, e);
  }

  onPointerMove(e: PointerEvent) {
    const ed = this.editor;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    const ptr = this.pointers.get(e.pointerId);
    if (ptr) {
      ptr.x = sp.x;
      ptr.y = sp.y;
    }
    const g = this.gesture;
    switch (g.kind) {
      case 'none':
        if (e.pointerType === 'mouse' && !ptr) this.updateHover(sp);
        return;
      case 'pinch':
        this.updatePinch();
        return;
      case 'pending': {
        if (g.pointerId !== e.pointerId) return;
        const d = Math.hypot(sp.x - g.start.x, sp.y - g.start.y);
        const slop = g.pointerType === 'mouse' ? 3 : 8;
        if (d < slop) return;
        if (g.timer) clearTimeout(g.timer);
        if (d < LONG_PRESS_SLOP && g.pointerType !== 'mouse') return;
        this.promote(g, sp, e);
        this.onPointerMove(e);
        return;
      }
      case 'pan':
        if (g.pointerId !== e.pointerId) return;
        ed.view.panX = g.pan.x + sp.x - g.start.x;
        ed.view.panY = g.pan.y + sp.y - g.start.y;
        return;
      case 'move':
        if (g.pointerId === e.pointerId) this.updateMove(g, sp, e.altKey);
        return;
      case 'resize':
        if (g.pointerId === e.pointerId) this.updateResize(g, sp, e.altKey, e.shiftKey);
        return;
      case 'marquee': {
        if (g.pointerId !== e.pointerId) return;
        const p = ed.screenToPage(sp.x, sp.y);
        this.overlay.marquee = normRect(g.start, p);
        this.hooks.requestDraw();
        return;
      }
      case 'guide': {
        if (g.pointerId !== e.pointerId) return;
        const p = ed.screenToPage(sp.x, sp.y);
        const remove = g.axis === 'x' ? sp.y < 0 || sp.x < 0 : sp.x < 0 || sp.y < 0;
        ed.moveGuide(g.axis, g.idx, g.axis === 'x' ? p.x : p.y);
        this.overlay.activeGuide = { axis: g.axis, idx: g.idx, remove };
        this.overlay.tag = remove ? { text: '松开删除参考线', at: { x: sp.x, y: sp.y + 16 } } : { text: this.fmt(g.axis === 'x' ? p.x : p.y), at: { x: sp.x, y: sp.y + 16 } };
        this.hooks.requestDraw();
        return;
      }
    }
  }

  onPointerUp(e: PointerEvent) {
    const ed = this.editor;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    switch (g.kind) {
      case 'pinch':
        if (this.pointers.size < 2) this.gesture = { kind: 'none' };
        return;
      case 'pending':
        if (g.pointerId !== e.pointerId) return;
        if (g.timer) clearTimeout(g.timer);
        this.gesture = { kind: 'none' };
        this.onTap(g, sp);
        return;
      case 'move':
      case 'resize':
        if (g.pointerId !== e.pointerId) return;
        ed.commitTransaction();
        this.endDrag();
        return;
      case 'marquee': {
        if (g.pointerId !== e.pointerId) return;
        const r = this.overlay.marquee;
        if (r) {
          const c = ed.container.value;
          const hit = c.elements.filter((el) => !el.hidden && !el.locked && rectsIntersect(boundsOf(el, c.origin), r)).map((el) => el.id);
          ed.setSelection(g.additive ? [...new Set([...ed.selection.value, ...hit])] : hit);
        }
        this.overlay.marquee = null;
        this.gesture = { kind: 'none' };
        this.hooks.requestDraw();
        return;
      }
      case 'pan':
        if (g.pointerId !== e.pointerId) return;
        this.gesture = { kind: 'none' };
        this.hooks.setCursor(this.spaceDown ? 'grab' : 'default');
        return;
      case 'guide': {
        if (g.pointerId !== e.pointerId) return;
        if (this.overlay.activeGuide?.remove) ed.removeGuide(g.axis, g.idx);
        ed.commitTransaction();
        this.overlay.activeGuide = null;
        this.overlay.tag = null;
        this.gesture = { kind: 'none' };
        this.hooks.requestDraw();
        return;
      }
    }
  }

  onPointerCancel(e: PointerEvent) {
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (g.kind === 'pending' && g.timer) clearTimeout(g.timer);
    if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'guide') this.editor.rollbackTransaction();
    this.endDrag();
  }

  onPointerLeave() {
    if (this.overlay.hoverId) {
      this.overlay.hoverId = null;
      this.hooks.requestDraw();
    }
  }

  /** Browser context menu (right click, or Windows touch long-press): always replaced by ours (TC-05). */
  onContextMenu(e: MouseEvent) {
    e.preventDefault();
    if (Date.now() < this.suppressMenuUntil || this.editor.ui.menu) return;
    if (this.gesture.kind !== 'none' && this.gesture.kind !== 'pending') return;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    const target = this.hitTest(sp, this.lastPointerType);
    this.openMenu(target, sp);
  }

  onWheel(e: WheelEvent) {
    e.preventDefault();
    const ed = this.editor;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey || e.metaKey) {
      ed.zoomAt(ed.view.zoom * Math.exp(-e.deltaY * unit * 0.0015), sp.x, sp.y);
    } else {
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      ed.view.panX -= dx * unit;
      ed.view.panY -= dy * unit;
    }
  }

  /** Drag a new guide out of a ruler. */
  startGuideFromRuler(e: PointerEvent, axis: 'x' | 'y', target: Element) {
    const ed = this.editor;
    if (ed.readonly) return;
    const sp = this.hooks.toLocal(e.clientX, e.clientY);
    const p = ed.screenToPage(sp.x, sp.y);
    ed.beginTransaction('添加参考线');
    const idx = ed.addGuide(axis, axis === 'x' ? p.x : p.y);
    this.pointers.set(e.pointerId, { ...sp, type: e.pointerType });
    target.setPointerCapture?.(e.pointerId);
    this.gesture = { kind: 'guide', pointerId: e.pointerId, axis, idx };
  }

  // -------------------------------------------------------------------------

  private fmt(mm: number): string {
    const ed = this.editor;
    const unit = ed.ui.unit;
    const dpi = ed.template.value.printProfile?.dpi ?? 203;
    if (unit === 'dot') return `${Math.round((mm * dpi) / 25.4)} dot`;
    if (unit === 'inch') return `${(mm / 25.4).toFixed(3)} in`;
    return `${r2(mm)} mm`;
  }

  private updateHover(sp: Point) {
    const t = this.hitTest(sp, 'mouse');
    const id = t.kind === 'element' ? t.id : null;
    if (id !== this.overlay.hoverId) {
      this.overlay.hoverId = id;
      this.hooks.requestDraw();
    }
    const cursors: Record<string, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', p1: 'crosshair', p2: 'crosshair' };
    let cursor = this.spaceDown ? 'grab' : 'default';
    if (!this.spaceDown) {
      if (t.kind === 'handle') cursor = cursors[t.id];
      else if (t.kind === 'element' && !this.editor.readonly) cursor = 'move';
      else if (t.kind === 'guide') cursor = t.axis === 'x' ? 'col-resize' : 'row-resize';
    }
    this.hooks.setCursor(cursor);
  }

  private promote(g: Pending, sp: Point, e: PointerEvent) {
    const ed = this.editor;
    const t = g.target;
    const touch = g.pointerType !== 'mouse';
    if (t.kind === 'handle') {
      const el = ed.selectedElements.value[0];
      if (!el) return;
      ed.beginTransaction(el.type === 'line' ? '调整线条' : '调整大小');
      this.gesture = { kind: 'resize', pointerId: g.pointerId, handle: t.id, el, startBounds: boundsOf(el, ed.container.value.origin), targets: this.snapTargets(new Set([el.id])) };
      this.overlay.dragging = true;
      return;
    }
    if (t.kind === 'guide') {
      ed.beginTransaction('移动参考线');
      this.gesture = { kind: 'guide', pointerId: g.pointerId, axis: t.axis, idx: t.idx };
      return;
    }
    if (t.kind === 'element' && !ed.readonly) {
      if (!ed.selection.value.includes(t.id)) ed.setSelection(g.shift ? [...ed.selection.value, t.id] : [t.id]);
      const c = ed.container.value;
      const moving = ed.selectedElements.value.filter((el) => !el.locked);
      if (!moving.length) {
        this.gesture = { kind: 'none' };
        return;
      }
      ed.beginTransaction('移动');
      const ids = new Set(moving.map((m) => m.id));
      this.gesture = {
        kind: 'move',
        pointerId: g.pointerId,
        startPage: ed.screenToPage(g.start.x, g.start.y),
        starts: new Map(moving.map((m) => [m.id, { x: m.x, y: m.y }])),
        bounds: unionRects(moving.map((m) => boundsOf(m, c.origin)))!,
        targets: this.snapTargets(ids),
      };
      this.overlay.dragging = true;
      this.hooks.setCursor('move');
      return;
    }
    if (touch || (t.kind === 'element' && ed.readonly)) {
      this.gesture = { kind: 'pan', pointerId: g.pointerId, start: g.start, pan: { x: ed.view.panX, y: ed.view.panY } };
      ed.view.panX += 0;
      return;
    }
    const start = ed.screenToPage(g.start.x, g.start.y);
    this.gesture = { kind: 'marquee', pointerId: g.pointerId, start, additive: g.shift || e.shiftKey };
  }

  private updateMove(g: Extract<Gesture, { kind: 'move' }>, sp: Point, alt: boolean) {
    const ed = this.editor;
    const p = ed.screenToPage(sp.x, sp.y);
    let dx = p.x - g.startPage.x;
    let dy = p.y - g.startPage.y;
    const so = this.snapOpts(alt);
    const moved = { ...g.bounds, x: g.bounds.x + dx, y: g.bounds.y + dy };
    if (so.on) {
      const res = snapMove(moved, g.targets, so);
      dx += res.dx;
      dy += res.dy;
      this.overlay.snapGuides = res.guides;
    } else this.overlay.snapGuides = [];
    ed.edit((d) => {
      const els = draftElements(d, ed.scope.value);
      for (const el of els ?? []) {
        const s = g.starts.get(el.id);
        if (!s) continue;
        el.x = r2(s.x + dx);
        el.y = r2(s.y + dy);
      }
    });
    const c = ed.container.value;
    const bx = g.bounds.x + dx - c.origin.x;
    const by = g.bounds.y + dy - c.origin.y;
    const tl = ed.pageToScreen(g.bounds.x + dx + g.bounds.w / 2, g.bounds.y + dy + g.bounds.h);
    this.overlay.tag = { text: `X ${this.fmt(bx)}  Y ${this.fmt(by)}`, at: { x: tl.x, y: tl.y + 10 } };
    this.hooks.requestDraw();
  }

  private updateResize(g: Extract<Gesture, { kind: 'resize' }>, sp: Point, alt: boolean, shift: boolean) {
    const ed = this.editor;
    const c = ed.container.value;
    let p = ed.screenToPage(sp.x, sp.y);
    const so = this.snapOpts(alt);
    const el = g.el;
    if (el.type === 'line') {
      const a = { x: c.origin.x + el.x, y: c.origin.y + el.y };
      const b = { x: a.x + el.props.x2, y: a.y + el.props.y2 };
      const fixed = g.handle === 'p1' ? b : a;
      if (shift) {
        const dx = p.x - fixed.x;
        const dy = p.y - fixed.y;
        p = Math.abs(dx) >= Math.abs(dy) ? { x: p.x, y: fixed.y } : { x: fixed.x, y: p.y };
      }
      if (so.on) {
        const res = snapPoint(p, { x: !shift || p.y === fixed.y, y: !shift || p.x === fixed.x }, g.targets, so);
        p = { x: p.x + res.dx, y: p.y + res.dy };
        this.overlay.snapGuides = res.guides;
      } else this.overlay.snapGuides = [];
      const start = g.handle === 'p1' ? p : fixed;
      const end = g.handle === 'p1' ? fixed : p;
      ed.editElements([el.id], (d) => {
        if (d.type !== 'line') return;
        d.x = r2(start.x - c.origin.x);
        d.y = r2(start.y - c.origin.y);
        d.props.x2 = r2(end.x - start.x);
        d.props.y2 = r2(end.y - start.y);
        d.width = Math.abs(d.props.x2);
        d.height = Math.abs(d.props.y2);
      });
      const len = Math.hypot(end.x - start.x, end.y - start.y);
      this.overlay.tag = { text: `长 ${this.fmt(len)}`, at: { x: sp.x, y: sp.y + 18 } };
      this.hooks.requestDraw();
      return;
    }
    const edges = handleEdges(g.handle);
    if (so.on) {
      const res = snapPoint(p, { x: edges.left || edges.right, y: edges.top || edges.bottom }, g.targets, so);
      p = { x: p.x + res.dx, y: p.y + res.dy };
      this.overlay.snapGuides = res.guides;
    } else this.overlay.snapGuides = [];
    const keep = shift || el.type === 'qrcode';
    const nb = resizeRect(g.startBounds, g.handle, p, keep);
    const local = { x: nb.x - c.origin.x, y: nb.y - c.origin.y, w: nb.w, h: nb.h };
    const geo = geometryForBounds(el, local);
    ed.editElements([el.id], (d) => {
      d.x = r2(geo.x);
      d.y = r2(geo.y);
      d.width = r2(geo.width);
      d.height = r2(geo.height);
    });
    const br = ed.pageToScreen(nb.x + nb.w / 2, nb.y + nb.h);
    this.overlay.tag = { text: `${this.fmt(nb.w)} × ${this.fmt(nb.h)}`, at: { x: br.x, y: br.y + 10 } };
    this.hooks.requestDraw();
  }

  private endDrag() {
    this.gesture = { kind: 'none' };
    this.overlay.snapGuides = [];
    this.overlay.tag = null;
    this.overlay.marquee = null;
    this.overlay.activeGuide = null;
    this.overlay.dragging = false;
    this.hooks.requestDraw();
  }

  private startPinch() {
    const ed = this.editor;
    const g = this.gesture;
    if (g.kind === 'pending' && g.timer) clearTimeout(g.timer);
    if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'guide') {
      ed.rollbackTransaction();
      this.endDrag();
    }
    const [a, b] = [...this.pointers.entries()];
    this.gesture = {
      kind: 'pinch',
      ids: [a[0], b[0]],
      dist: Math.max(1, Math.hypot(a[1].x - b[1].x, a[1].y - b[1].y)),
      zoom: ed.view.zoom,
      mid: { x: (a[1].x + b[1].x) / 2, y: (a[1].y + b[1].y) / 2 },
      pan: { x: ed.view.panX, y: ed.view.panY },
    };
  }

  /** Two-finger pinch zooms around the midpoint and pans with it; elements are never touched (TC-04). */
  private updatePinch() {
    const g = this.gesture;
    if (g.kind !== 'pinch') return;
    const a = this.pointers.get(g.ids[0]);
    const b = this.pointers.get(g.ids[1]);
    if (!a || !b) return;
    const ed = this.editor;
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const startScale = ed.scale / ed.view.zoom;
    const pageMid = { x: (g.mid.x - g.pan.x) / (g.zoom * startScale), y: (g.mid.y - g.pan.y) / (g.zoom * startScale) };
    ed.view.zoom = Math.max(0.1, Math.min(8, (g.zoom * dist) / g.dist));
    ed.view.panX = mid.x - pageMid.x * ed.scale;
    ed.view.panY = mid.y - pageMid.y * ed.scale;
  }

  private onLongPress(g: Pending) {
    if (this.gesture !== g) return;
    this.gesture = { kind: 'none' };
    this.suppressMenuUntil = Date.now() + 1500;
    const t = g.target;
    if (t.kind === 'element' && !this.editor.selection.value.includes(t.id)) this.editor.setSelection([t.id]);
    this.openMenu(t, g.start);
    navigator.vibrate?.(10);
  }

  private openMenu(target: Target, sp: Point) {
    const ed = this.editor;
    if (target.kind === 'element' && !ed.selection.value.includes(target.id)) ed.setSelection([target.id]);
    if (target.kind === 'empty' && ed.selection.value.length && !ed.selectedElements.value.some((el) => hitElement(el, this.localPoint(sp), this.tolMm())))
      ed.setSelection([]);
    const items: ContextMenuItem[] = buildContextMenu(ed, ed.screenToPage(sp.x, sp.y));
    ed.ui.menu = { x: sp.x, y: sp.y, items };
  }

  private localPoint(sp: Point): Point {
    const ed = this.editor;
    const p = ed.screenToPage(sp.x, sp.y);
    const c = ed.container.value;
    return { x: p.x - c.origin.x, y: p.y - c.origin.y };
  }

  private onTap(g: Pending, sp: Point) {
    const ed = this.editor;
    const t = g.target;
    const key = t.kind === 'element' ? t.id : t.kind;
    const now = Date.now();
    const dbl = this.lastTap && now - this.lastTap.time < DOUBLE_TAP_MS && Math.hypot(sp.x - this.lastTap.at.x, sp.y - this.lastTap.at.y) < 12 && this.lastTap.key === key;
    this.lastTap = dbl ? null : { time: now, at: sp, key };
    const additive = g.shift || ed.ui.multiSelect;
    switch (t.kind) {
      case 'element':
        if (dbl) {
          this.onDoubleTap(t.id, sp);
          return;
        }
        if (additive) ed.toggleSelection(t.id);
        else ed.setSelection([t.id]);
        return;
      case 'outside':
        ed.exitScope();
        if (t.id) ed.setSelection([t.id]);
        else ed.setSelection([]);
        return;
      case 'empty':
        if (dbl && ed.scope.value) {
          const sc = ed.scope.value;
          if (isStackScope(sc)) return;
          const sec = this.sectionAt(sc.listId, sp);
          if (sec && sec !== sc.section) ed.enterList(sc.listId, sec);
          return;
        }
        if (!additive) ed.setSelection([]);
        return;
    }
  }

  private sectionAt(listId: string, sp: Point): SectionName | null {
    const ed = this.editor;
    const list = findList(ed.template.value, listId);
    if (!list) return null;
    const p = ed.screenToPage(sp.x, sp.y);
    for (const s of ['header', 'footer', 'row'] as const) {
      if (!list.props[s]) continue;
      const g = sectionGeometry(list, s);
      if (rectContains({ x: g.origin.x, y: g.origin.y, w: g.size.w, h: g.size.h }, p)) return s;
    }
    if (rectContains({ x: list.x, y: list.y, w: list.width, h: list.height }, p)) return 'row';
    return null;
  }

  private onDoubleTap(id: string, sp: Point) {
    const ed = this.editor;
    const el = ed.container.value.elements.find((e) => e.id === id);
    if (!el) return;
    if (el.type === 'text') ed.startTextEdit(id);
    else if (el.type === 'list') ed.enterList(id, this.sectionAt(id, sp) ?? 'row');
    else if (el.type === 'stack') ed.enterStack(id);
    else ed.setSelection([id]);
  }
}
