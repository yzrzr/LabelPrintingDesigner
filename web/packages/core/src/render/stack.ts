// Vertical stack container, spec/docs/layout-rules.md §8A. Port of go/internal/layout/stack.go: same
// steps in the same order (design boxes, bands, measure in array order, place in band order, output in
// array order), same integer arithmetic.
import { evalVisibleIf, ExprError, renderTemplate, type Warning } from '../expr';
import { textGrowHeight } from '../layout/text';
import type { LabelElement, StackElement } from '../model/types';
import { mmToDots, mmToDotsMin1 } from '../units';
import { checkFingerprint, elementBox, renderElement, textLayoutInput, type Box, type ElementResult, type RenderContext } from './elements';
import type { IrOp } from './ir';
import { RenderLimitError } from './limits';
import type { PageState } from './page';

/** One child of a stack container during layout (§8A). */
interface StackChild {
  el: LabelElement;
  /** Design box (unrotated), the op box before the shift. */
  b: Box;
  /**
   * Vertical design extent F = [top, top + h) used for banding; rotated for 90/270, the drawn coverage
   * for lines (§8A.2).
   */
  top: number;
  h: number;
  /**
   * A rotation-0 text. It grows (§8A.6) and is cut to h' at the bottom edge, h' being its op box height
   * (§8A.7). Other children keep F and are removed whole when they cross.
   */
  flow: boolean;
  /** §8A.4: no ops, no space. */
  collapsed: boolean;
  /**
   * Actual height (§8A.6), then the height counted for the band bottom (§8A.7): h' for flow text,
   * max(0, min(h, avail)) when removed.
   */
  height: number;
  /** Shift of the child's band (§8A.5). */
  dy: number;
  /** §8A.7: reaches past the bottom edge. */
  crossed: boolean;
  /** §8A.7: crosses and emits no ops. */
  removed: boolean;
}

/** A run of children whose design extents overlap (§8A.3). */
interface StackBand {
  /** Child indices in F.top order. */
  members: number[];
  /** Design range [bt, bb]. */
  top: number;
  bottom: number;
  /** Gap above the band: bt − previous bb (first: bt − S.y0). */
  lead: number;
}

/**
 * Lay out a vertical stack container for one page (layout-rules §8A). The container itself emits nothing;
 * its children are rendered at their designed position and moved down (or up) by their band's shift, in
 * array order. Each result carries the child id in `elementId`.
 */
export function renderStack(el: StackElement, origin: { x: number; y: number }, ctx: RenderContext, st: PageState): ElementResult[] {
  if (el.rotation) ctx.warn({ code: 'feature-unsupported', elementId: el.id, message: '纵向排列不支持旋转' });
  const at = { x: origin.x + el.x, y: origin.y + el.y };
  const s = elementBox(el, origin, ctx.dpi);
  const children = el.props.elements ?? [];
  const kids = children.map((c) => stackDesign(c, at, ctx.dpi));
  const bands = stackBands(kids, s.y0);
  const local = children.map((c) => childContext(ctx, c.id));

  // Collapse and actual heights, in array order (§8A.4, §8A.6).
  kids.forEach((k, i) => stackMeasure(k, local[i], st));

  // Placement (§8A.5) with the bottom edge (§8A.7). A band whose children all collapsed is removed
  // together with its lead.
  const edge = s.y0 + s.h; // S.y1
  let cursor = s.y0;
  for (const bd of bands) {
    if (!bd.members.some((i) => !kids[i].collapsed)) continue;
    const dy = cursor + bd.lead - bd.top;
    let bottom = -Infinity;
    for (const i of bd.members) {
      const k = kids[i];
      if (k.collapsed) continue;
      k.dy = dy;
      const childTop = k.top + dy;
      const avail = edge - childTop;
      if (k.flow && avail >= 1) {
        const h = Math.min(k.height, avail); // h'
        k.crossed = h < k.height;
        k.height = h;
      } else if (k.flow || childTop + k.h > edge) {
        k.crossed = true;
        k.removed = true;
        k.height = Math.max(0, Math.min(k.height, avail));
      }
      bottom = Math.max(bottom, childTop + k.height);
    }
    cursor = bottom;
  }

  // Output in array order (§8A.8). printable = false children keep their space; the designer draws them.
  const out: ElementResult[] = [];
  kids.forEach((k, i) => {
    const printable = k.el.printable !== false;
    if (k.collapsed || (!printable && !st.design)) return;
    const c = local[i];
    if (k.removed) {
      // Not printed, but a binding that fails to evaluate is recorded as the child's error, as it would be
      // at the top level (§8A.7). renderElement is not run: it would warn about an element that is not
      // printed. printable = false children never report binding errors.
      const src = boundContent(k.el);
      if (printable && src !== undefined) {
        const error = bindingError(src, c);
        if (error !== undefined) out.push({ mask: null, ops: [], error, elementId: k.el.id });
      }
      return;
    }
    const box = k.flow ? { ...k.b, h: k.height } : undefined; // h'
    const r = renderElement(k.el, at, withTextShift(c, k.dy), box);
    out.push({ ...shiftResult(r, k.dy), elementId: k.el.id });
  });

  // One stack-overflow per container and page, listing the crossing children in array order (§8A.8).
  const crossed = kids.filter((k) => k.crossed).map((k) => k.el.id);
  if (crossed.length) ctx.warn({ code: 'stack-overflow', elementId: el.id, message: `纵向排列超出底线：${crossed.join('、')}` });
  return out;
}

/** Warnings of a child (measuring, visibility, binding) carry the child id, like the child's own render. */
function childContext(ctx: RenderContext, id: string): RenderContext {
  const warn = (w: Warning) => ctx.warn({ ...w, elementId: w.elementId ?? id });
  return { ...ctx, warn, scope: { ...ctx.scope, warn } };
}

/** Designer vector text: runs of a shifted child move with its ops. */
function withTextShift(ctx: RenderContext, dy: number): RenderContext {
  const sink = ctx.textSink;
  if (!sink || dy === 0) return ctx;
  return { ...ctx, textSink: (run) => sink({ ...run, frame: { ...run.frame, y0: run.frame.y0 + dy } }) };
}

/** A child's design box and vertical extent (§8A.2). `at` is the container's absolute position (mm). */
function stackDesign(el: LabelElement, at: { x: number; y: number }, dpi: number): StackChild {
  const b = elementBox(el, at, dpi);
  const { top, h } = designExtent(el, at, dpi, b);
  return { el, b, top, h, flow: el.type === 'text' && !el.rotation, collapsed: false, height: 0, dy: 0, crossed: false, removed: false };
}

/**
 * Vertical design extent F = [top, top + h) in dots of a stack child (layout-rules §8A.2), the range the
 * layout bands and checks against the bottom edge: the element box, the rotated frame for 90/270, the drawn
 * coverage for lines. `at` is the container's absolute position (mm). The designer sizes a new stack with it.
 */
export function stackChildExtent(el: LabelElement, at: { x: number; y: number }, dpi: number): { top: number; h: number } {
  return designExtent(el, at, dpi, elementBox(el, at, dpi));
}

/** §8A.2 for a child whose element box is `b`. */
function designExtent(el: LabelElement, at: { x: number; y: number }, dpi: number, b: Box): { top: number; h: number } {
  let top = b.y0;
  let h = b.h;
  if (el.type === 'line') {
    // The drawn coverage of §7.1 (same end points and thickness as renderLine), not the selection box.
    const p = el.props;
    const ax = at.x + el.x;
    const ay = at.y + el.y;
    const x1 = mmToDots(ax, dpi);
    const y1 = mmToDots(ay, dpi);
    const x2 = mmToDots(ax + p.x2, dpi);
    const y2 = mmToDots(ay + p.y2, dpi);
    const t = mmToDotsMin1(p.thickness ?? 0.25, dpi);
    if (y1 === y2) {
      // Horizontal, or a t×t dot.
      top = y1;
      h = t;
    } else if (x1 === x2) {
      // Vertical.
      top = Math.min(y1, y2);
      h = Math.max(y1, y2) - Math.min(y1, y2);
    } else {
      // Slanted: the rasterization grid rows.
      const half = t / 2 + 1;
      const by = Math.floor(Math.min(y1, y2) - half);
      top = by;
      h = Math.ceil(Math.max(y1, y2) + half) - by;
    }
  } else if (el.rotation === 90 || el.rotation === 270) {
    // The rotated frame of §3.
    top = b.y0 + Math.floor((b.h - b.w) / 2);
    h = b.w;
  }
  return { top, h };
}

/** Group children into bands by design extent (§8A.3). */
function stackBands(kids: StackChild[], sy: number): StackBand[] {
  // Array.prototype.sort is stable: equal tops keep array order.
  const order = kids.map((_, i) => i).sort((a, b) => kids[a].top - kids[b].top);
  const bands: StackBand[] = [];
  for (const i of order) {
    const k = kids[i];
    const last = bands[bands.length - 1];
    if (last && k.top < last.bottom) {
      last.members.push(i);
      last.bottom = Math.max(last.bottom, k.top + k.h);
      continue;
    }
    const prev = last ? last.bottom : sy;
    bands.push({ members: [i], top: k.top, bottom: k.top + k.h, lead: k.top - prev });
  }
  return bands;
}

/** Shown on this page: not hidden, showOn matches and visibleIf holds (printable is not considered). */
function visible(el: LabelElement, ctx: RenderContext, st: PageState): boolean {
  if (el.hidden) return false;
  if (el.showOn === 'firstPage' && st.page !== 1) return false;
  if (el.showOn === 'lastPage' && st.page !== st.pages) return false;
  return evalVisibleIf(el.visibleIf, ctx.scope);
}

/**
 * Decide whether a child collapses on this page (§8A.4) and compute its actual height (§8A.6).
 * printable = false children are not collapsed: they keep their space but emit no ops.
 */
function stackMeasure(k: StackChild, ctx: RenderContext, st: PageState) {
  const el = k.el;
  if (!visible(el, ctx, st)) {
    k.collapsed = true;
    return;
  }
  k.height = k.h;
  const src = boundContent(el);
  if (src === undefined) return; // line, rect
  let v: string;
  try {
    v = renderTemplate(src, ctx.scope);
  } catch {
    // Not empty and not grown. The output step reports the error for printable children, printed or not.
    return;
  }
  if (el.type !== 'text') {
    k.collapsed = v === '';
    return;
  }
  if (/^[ \t\n\r]*$/.test(v)) {
    k.collapsed = true;
    return;
  }
  if (k.flow) {
    // Like Go's resolveFont, the template fingerprint check runs at the first resolution of a face, here
    // under the measured child; the once-per-face state (ctx.fontChecked) is shared with the output path.
    const input = textLayoutInput({ ...el.props, text: v, w: k.b.w, h: k.b.h }, ctx);
    k.height = textGrowHeight(input, ctx.fonts, ctx.warn, (face) => checkFingerprint(face, ctx));
  }
}

/** The bindable content of a child: text content, image src or barcode / qrcode content. Lines and rects have none. */
function boundContent(el: LabelElement): string | undefined {
  switch (el.type) {
    case 'text':
    case 'barcode':
    case 'qrcode':
      return el.props.content ?? '';
    case 'image':
      return el.props.src ?? '';
    default:
      return undefined;
  }
}

/** Evaluate a binding only for its error, recorded the way renderElement records it. */
function bindingError(src: string, ctx: RenderContext): string | undefined {
  try {
    renderTemplate(src, ctx.scope);
    return undefined;
  } catch (e) {
    if (e instanceof RenderLimitError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    ctx.warn({ code: e instanceof ExprError ? 'expression-error' : 'render-error', message });
    return message;
  }
}

/**
 * Move a rendered element vertically by dy dots (§8A.8): the mask and every op's y, y1, y2, frame and clip
 * (when present). Ops, frames and clips are copied, never changed in place.
 */
export function shiftResult(r: ElementResult, dy: number): ElementResult {
  if (dy === 0) return r;
  return { ...r, mask: r.mask && { ...r.mask, y: r.mask.y + dy }, ops: r.ops.map((op) => shiftOp(op, dy)) };
}

function shiftOp(op: IrOp, dy: number): IrOp {
  const o: IrOp = { ...op };
  for (const key of ['y', 'y1', 'y2'] as const) if (typeof o[key] === 'number') o[key] = (o[key] as number) + dy;
  for (const key of ['frame', 'clip'] as const) {
    const r = o[key] as { y: number } | undefined;
    if (r) o[key] = { ...r, y: r.y + dy };
  }
  return o;
}
