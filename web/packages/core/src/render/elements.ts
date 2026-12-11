// Per-element rasterization, spec/docs/layout-rules.md §2–§9.
import { BarcodeError, elementDots, encodeLinear } from '../barcode/linear';
import { encodeQr } from '../barcode/qr';
import { ExprError, renderTemplate, type EvalScope, type Warning } from '../expr';
import type { FontRegistry, GlyphCommand, ResolvedFace } from '../font/registry';
import { layoutText, Measurer, type TextLayout, type TextLayoutInput } from '../layout/text';
import type {
  Rotation,
  BarcodeElement,
  FontSpec,
  ImageElement,
  LabelElement,
  LabelTemplate,
  LineElement,
  LineStyle,
  QrcodeElement,
  RectElement,
  TextElement,
} from '../model/types';
import { mmToDots, mmToDotsMin1, ptToDots, roundHalfAway } from '../units';
import { binarize, scaleBilinear, type ImageProvider } from './image';
import { exceedsPixels, ImageDecodeError, RenderLimitError, scaledDimTooLarge } from './limits';
import { LocalMask, placeMask, type PageMask } from './mask';
import { CoverageRasterizer, fillPolygon } from './rasterizer';
import type { IrOp } from './ir';
import { packBits } from './ir';

export interface RenderContext {
  template: LabelTemplate;
  dpi: number;
  fonts: FontRegistry;
  images?: ImageProvider;
  scope: EvalScope;
  warn: (w: Warning) => void;
  /** Include IR raster/bitmap payloads (base64). Default true. */
  irPayloads?: boolean;
  /** List row cap (layout-rules §11). Default 200. */
  maxRows?: number;
  /** Face fingerprints already compared with `template.fonts` in this render (warn once per face, like Go). */
  fontChecked?: Set<string>;
  /**
   * Designer smooth display: receive laid-out text as glyph outlines instead of rasterizing glyphs
   * into the mask (decorations and reverse backgrounds stay in the mask). Layout is unchanged.
   */
  textSink?: (run: TextRun) => void;
}

/** One glyph outline positioned in text-box dots (same transform the rasterizer uses). */
export interface GlyphPlacement {
  cmds: GlyphCommand[];
  penX: number;
  baseline: number;
  scale: number;
  /** Synthetic italic: x += 0.2 · (baseline − y). */
  shear: boolean;
}

/**
 * Laid-out text for vector display. Glyphs are in `box`-local dots; `box` is relative to `frame`,
 * the element box (page dots) that `rotation` turns around (layout-rules §3, see `frameMatrix`).
 */
export interface TextRun {
  elementId?: string;
  frame: { x0: number; y0: number; w: number; h: number };
  rotation: Rotation;
  box: { x: number; y: number; w: number; h: number };
  reverse: boolean;
  lines: number;
  glyphs: GlyphPlacement[];
}

/**
 * Affine map [a, b, c, d, e, f] from frame-local dots (u, v) to page dots, equal to the pixel
 * mapping of `placeMask` (pixel (u, v) lands on the page pixel whose area the mapped square covers).
 */
export function frameMatrix(frame: TextRun['frame'], rotation: Rotation = 0): [number, number, number, number, number, number] {
  const { x0, y0, w: bw, h: bh } = frame;
  const tlx = x0 + Math.floor((bw - bh) / 2);
  const tly = y0 + Math.floor((bh - bw) / 2);
  switch (rotation) {
    case 90:
      return [0, 1, -1, 0, tlx + bh, tly];
    case 180:
      return [-1, 0, 0, -1, x0 + bw, y0 + bh];
    case 270:
      return [0, -1, 1, 0, tlx, tly + bw];
    default:
      return [1, 0, 0, 1, x0, y0];
  }
}

export interface ElementResult {
  mask: PageMask | null;
  ops: IrOp[];
  /** Content error (invalid barcode data, expression syntax, image failure). */
  error?: string;
  /** Image still loading (designer re-renders when it arrives). */
  pending?: boolean;
  /** Element `error` / `pending` belong to when it is not the rendered top-level element (stack children). */
  elementId?: string;
}

export interface Box {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

export function elementBox(el: Pick<LabelElement, 'x' | 'y' | 'width' | 'height'>, origin: { x: number; y: number }, dpi: number): Box {
  const ax = origin.x + el.x;
  const ay = origin.y + el.y;
  const x0 = mmToDots(ax, dpi);
  const y0 = mmToDots(ay, dpi);
  const x1 = mmToDots(ax + el.width, dpi);
  const y1 = mmToDots(ay + el.height, dpi);
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
}

function bind(src: string | undefined, ctx: RenderContext): string {
  return renderTemplate(src ?? '', ctx.scope);
}

/**
 * Render one leaf element (not list / stack: those return nothing here). `box` replaces the element box
 * of a text element (a stack child cut or grown to its laid-out height, layout-rules §8A.7); other types
 * ignore it.
 */
export function renderElement(el: LabelElement, origin: { x: number; y: number }, ctx: RenderContext, box?: Box): ElementResult {
  const warn = (w: Warning) => ctx.warn({ ...w, elementId: w.elementId ?? el.id });
  const local: RenderContext = { ...ctx, warn, scope: { ...ctx.scope, warn } };
  try {
    switch (el.type) {
      case 'text':
        return renderText(el, origin, local, box);
      case 'barcode':
        return renderBarcode(el, origin, local);
      case 'qrcode':
        return renderQrcode(el, origin, local);
      case 'line':
        return renderLine(el, origin, local);
      case 'rect':
        return renderRect(el, origin, local);
      case 'image':
        return renderImage(el, origin, local);
      default:
        return { mask: null, ops: [] };
    }
  } catch (e) {
    if (e instanceof RenderLimitError) throw e;
    if (e instanceof ExprError || e instanceof BarcodeError) {
      warn({ code: e instanceof ExprError ? 'expression-error' : 'barcode-invalid', message: e.message });
      return { mask: null, ops: [], error: e.message };
    }
    const message = e instanceof Error ? e.message : String(e);
    warn({ code: 'render-error', message });
    return { mask: null, ops: [], error: message };
  }
}

function withRotation(op: IrOp, el: LabelElement, box: Box): IrOp {
  if (!el.rotation) return op;
  return { ...op, rotation: el.rotation, frame: { x: box.x0, y: box.y0, w: box.w, h: box.h } };
}

// ---------------------------------------------------------------------------
// Text

export interface TextBoxSpec {
  text: string;
  font: FontSpec;
  w: number;
  h: number;
  padding?: number;
  letterSpacing?: number;
  lineHeight?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  vAlign?: 'top' | 'middle' | 'bottom';
  overflow?: 'wrap' | 'ellipsis' | 'shrink' | 'clip';
  minFontSize?: number;
  maxLines?: number;
  underline?: boolean;
  strikethrough?: boolean;
}

/**
 * Warn when the face used differs from the fingerprint recorded in `template.fonts` (FT-05, Go
 * `font-fingerprint-mismatch`). Once per face per render (`ctx.fontChecked`), on the element being laid out
 * or measured (stack, `textGrowHeight`) when the face is first resolved.
 */
export function checkFingerprint(r: ResolvedFace, ctx: RenderContext) {
  const sha = r.face.sha256;
  if (!sha) return;
  if (ctx.fontChecked) {
    if (ctx.fontChecked.has(sha)) return;
    ctx.fontChecked.add(sha);
  }
  for (const fr of ctx.template.fonts ?? []) {
    if (fr.family !== r.family) continue;
    for (const fc of fr.faces ?? [])
      if (fc.weight === r.face.weight && fc.sha256 && fc.sha256 !== sha)
        ctx.warn({ code: 'font-fingerprint-mismatch', message: `字体 ${r.family} ${fc.weight} 与模板记录的指纹不一致（模板 ${fc.sha256.slice(0, 12)}…，本机 ${sha.slice(0, 12)}…）` });
  }
}

/** The `layoutText` input for a text box spec (also what a stack measures, `textGrowHeight`). */
export function textLayoutInput(spec: TextBoxSpec, ctx: RenderContext): TextLayoutInput {
  return {
    text: spec.text,
    family: spec.font.family || ctx.fonts.defaultFamily,
    sizePt: spec.font.size,
    weight: spec.font.weight,
    italic: spec.font.italic,
    w: spec.w,
    h: spec.h,
    dpi: ctx.dpi,
    paddingDots: mmToDots(spec.padding ?? 0, ctx.dpi),
    letterSpacingMm: spec.letterSpacing,
    lineHeight: spec.lineHeight,
    align: spec.align,
    vAlign: spec.vAlign,
    overflow: spec.overflow,
    minFontSize: spec.minFontSize,
    maxLines: spec.maxLines,
  };
}

export function layoutTextBox(spec: TextBoxSpec, ctx: RenderContext): TextLayout | null {
  const layout = layoutText(textLayoutInput(spec, ctx), ctx.fonts, ctx.warn);
  if (layout) checkFingerprint(layout.primary, ctx);
  return layout;
}

/** Glyph outlines of a layout in text-box dots, in drawing order (spaces skipped). */
export function textGlyphs(layout: TextLayout, fonts: FontRegistry): GlyphPlacement[] {
  const out: GlyphPlacement[] = [];
  const m = new Measurer(fonts, layout.primary, layout.sizeDots, layout.weight, layout.italic, layout.letterSpacingDots);
  const s = layout.sizeDots;
  const shear = layout.italic && !layout.primary.face.italic;
  for (const line of layout.lines) {
    let pen = line.x;
    for (const ch of line.text) {
      const cp = ch.codePointAt(0)!;
      const face = m.faceFor(cp);
      if (cp !== 0x20) out.push({ cmds: face.outline(cp), penX: pen, baseline: line.baseline, scale: s / face.unitsPerEm, shear });
      pen += m.advance(cp) + m.ls + (line.extraSpacing ?? 0);
    }
  }
  return out;
}

/**
 * Rasterize laid-out lines (glyphs + decorations) into a w × h 0/1 buffer. With `glyphs: false`
 * only decorations are drawn (smooth display draws the glyphs as vectors).
 */
export function drawTextLayout(
  layout: TextLayout,
  w: number,
  h: number,
  fonts: FontRegistry,
  deco: { underline?: boolean; strikethrough?: boolean; glyphs?: boolean } = {},
): Uint8Array {
  const out = new Uint8Array(Math.max(0, w * h));
  const s = layout.sizeDots;
  if (deco.glyphs !== false) for (const g of textGlyphs(layout, fonts)) drawGlyph(out, w, h, g.cmds, g.penX, g.baseline, g.scale, g.shear);
  for (const line of layout.lines) {
    const baseline = line.baseline;
    const t = Math.max(1, roundHalfAway(s * 0.06));
    const x0 = line.x;
    const x1 = line.x + roundHalfAway(line.width);
    const fill = (y: number) => {
      for (let yy = y; yy < y + t; yy++) {
        if (yy < 0 || yy >= h) continue;
        for (let xx = Math.max(0, x0); xx < Math.min(w, x1); xx++) out[yy * w + xx] = 1;
      }
    };
    if (deco.underline) fill(baseline + Math.max(1, roundHalfAway(s * 0.1)));
    if (deco.strikethrough) {
      const face = layout.primary.face;
      fill(baseline - roundHalfAway(((face.ascender * s) / face.unitsPerEm) * 0.3));
    }
  }
  return out;
}

/** Rasterize glyph placements into a w × h 0/1 buffer (exactly what `drawTextLayout` does for glyphs). */
export function rasterizeGlyphs(glyphs: GlyphPlacement[], w: number, h: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, w * h));
  for (const g of glyphs) drawGlyph(out, w, h, g.cmds, g.penX, g.baseline, g.scale, g.shear);
  return out;
}

/** Hand a layout to `ctx.textSink` (smooth display); returns whether glyph rasterization should be skipped. */
export function emitTextRun(ctx: RenderContext, layout: TextLayout, run: Omit<TextRun, 'glyphs' | 'lines'>): boolean {
  if (!ctx.textSink) return false;
  ctx.textSink({ ...run, lines: layout.lines.length, glyphs: textGlyphs(layout, ctx.fonts) });
  return true;
}

function drawGlyph(
  out: Uint8Array,
  w: number,
  h: number,
  cmds: GlyphCommand[],
  penX: number,
  baseline: number,
  scale: number,
  shear: boolean,
) {
  if (!cmds.length) return;
  const tx = (x: number, y: number): [number, number] => {
    const X = penX + x * scale;
    const Y = baseline - y * scale;
    return [shear ? X + 0.2 * (baseline - Y) : X, Y];
  };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const pts: number[] = [];
  for (const c of cmds) {
    if (c.type === 'Z') continue;
    const add = (x: number, y: number) => {
      const [X, Y] = tx(x, y);
      pts.push(X, Y);
      if (X < minX) minX = X;
      if (X > maxX) maxX = X;
      if (Y < minY) minY = Y;
      if (Y > maxY) maxY = Y;
    };
    add(c.x, c.y);
    if (c.type === 'Q') add(c.x1, c.y1);
    if (c.type === 'C') {
      add(c.x1, c.y1);
      add(c.x2, c.y2);
    }
  }
  if (!Number.isFinite(minX)) return;
  const gx0 = Math.floor(minX);
  const gy0 = Math.floor(minY);
  const gw = Math.ceil(maxX) - gx0 + 1;
  const gh = Math.ceil(maxY) - gy0 + 1;
  if (gx0 >= w || gy0 >= h || gx0 + gw <= 0 || gy0 + gh <= 0) return;
  const r = new CoverageRasterizer(gw, gh);
  for (const c of cmds) {
    if (c.type === 'Z') {
      r.closePath();
      continue;
    }
    const [x, y] = tx(c.x, c.y);
    if (c.type === 'M') r.moveTo(x - gx0, y - gy0);
    else if (c.type === 'L') r.lineTo(x - gx0, y - gy0);
    else if (c.type === 'Q') {
      const [x1, y1] = tx(c.x1, c.y1);
      r.quadTo(x1 - gx0, y1 - gy0, x - gx0, y - gy0);
    } else if (c.type === 'C') {
      const [x1, y1] = tx(c.x1, c.y1);
      const [x2, y2] = tx(c.x2, c.y2);
      r.cubeTo(x1 - gx0, y1 - gy0, x2 - gx0, y2 - gy0, x - gx0, y - gy0);
    }
  }
  r.closePath();
  const g = new Uint8Array(gw * gh);
  r.accumulateInto(g);
  for (let j = 0; j < gh; j++) {
    const yy = gy0 + j;
    if (yy < 0 || yy >= h) continue;
    for (let i = 0; i < gw; i++) {
      if (!g[j * gw + i]) continue;
      const xx = gx0 + i;
      if (xx >= 0 && xx < w) out[yy * w + xx] = 1;
    }
  }
}

function warnFingerprint(layout: TextLayout, ctx: RenderContext) {
  if (!layout.primary.face.fingerprintMismatch) return;
  ctx.warn({ code: 'font-fingerprint-mismatch', message: `字体 ${layout.primary.family} 的文件指纹与清单不一致` });
}

function textOp(
  layout: TextLayout,
  box: { x: number; y: number; w: number; h: number },
  extra: Record<string, unknown>,
  requested: FontSpec,
): IrOp {
  return {
    op: 'text',
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    text: layout.text,
    font: {
      family: requested.family,
      resolvedFamily: layout.primary.family,
      ...(layout.primary.face.sha256 ? { sha256: layout.primary.face.sha256 } : {}),
      sizePt: layout.sizePt,
      sizeDots: layout.sizeDots,
      weight: requested.weight ?? 400,
      italic: !!requested.italic,
    },
    letterSpacingDots: layout.letterSpacingDots,
    lineHeightDots: layout.lineHeightDots,
    lines: layout.lines.map((l) => ({ ...l })),
    ...extra,
  };
}

function renderText(el: TextElement, origin: { x: number; y: number }, ctx: RenderContext, laidOut?: Box): ElementResult {
  const p = el.props;
  const box = laidOut ?? elementBox(el, origin, ctx.dpi);
  const text = bind(p.content, ctx);
  const layout = layoutTextBox({ ...p, text, w: box.w, h: box.h }, ctx);
  if (!layout) return { mask: null, ops: [], error: '没有可用字体' };
  warnFingerprint(layout, ctx);
  const vector = emitTextRun(ctx, layout, { elementId: el.id, frame: { x0: box.x0, y0: box.y0, w: box.w, h: box.h }, rotation: el.rotation ?? 0, box: { x: 0, y: 0, w: box.w, h: box.h }, reverse: !!p.reverse });
  const glyphs = drawTextLayout(layout, box.w, box.h, ctx.fonts, { underline: p.underline, strikethrough: p.strikethrough, glyphs: !vector });
  const local = new LocalMask(box.w, box.h, 0, 0, !!p.reverse);
  if (p.reverse) {
    for (let i = 0; i < glyphs.length; i++) local.ink[i] = glyphs[i] ? 0 : 1;
    local.cover!.fill(1);
  } else local.ink = glyphs;
  const op = textOp(
    layout,
    { x: box.x0, y: box.y0, w: box.w, h: box.h },
    {
      elementId: el.id,
      ...(p.reverse ? { reverse: true } : {}),
      ...(p.underline ? { underline: true } : {}),
      ...(p.strikethrough ? { strikethrough: true } : {}),
    },
    p.font,
  );
  return { mask: placeMask(local, box.x0, box.y0, box.w, box.h, el.rotation), ops: [withRotation(op, el, box)] };
}

// ---------------------------------------------------------------------------
// Barcode

function renderBarcode(el: BarcodeElement, origin: { x: number; y: number }, ctx: RenderContext): ElementResult {
  const p = el.props;
  const box = elementBox(el, origin, ctx.dpi);
  const content = bind(p.content, ctx);
  const enc = encodeLinear(p.symbology, content, { checksum: p.checksum });
  const m = mmToDotsMin1(p.moduleWidth ?? 0.25, ctx.dpi);
  const quiet = p.quietZone ? 10 * m : 0;
  const bars = elementDots(enc, m, p.ratio ?? 2.5);
  const barsW = bars.reduce((a, b) => a + b, 0);
  const W = 2 * quiet + barsW;

  const hr = p.humanReadable ?? {};
  const show = hr.show ?? true;
  const hriFont: FontSpec = hr.font ?? { family: ctx.fonts.defaultFamily, size: 8 };
  const hriH = show ? roundHalfAway(1.2 * ptToDots(hriFont.size, ctx.dpi)) : 0;
  const g = show ? mmToDots(hr.gap ?? 0.5, ctx.dpi) : 0;
  const barH =
    p.barHeight !== undefined ? mmToDotsMin1(p.barHeight, ctx.dpi) : Math.max(1, box.h - (show ? hriH + g : 0));
  const align = p.align ?? 'left';
  const offX = align === 'center' ? Math.floor((box.w - W) / 2) : align === 'right' ? box.w - W : 0;
  if (W > box.w) ctx.warn({ code: 'barcode-overflow', message: `条码宽 ${W} 点超出元素框 ${box.w} 点` });
  const top = show && hr.position === 'top';
  const barsY = top ? hriH + g : 0;
  const textY = top ? 0 : barH + g;

  const minX = Math.min(0, offX);
  const maxX = Math.max(box.w, offX + W);
  const maxY = Math.max(box.h, barsY + barH, show ? textY + hriH : 0);
  const local = new LocalMask(maxX - minX, maxY, minX, 0);
  let x = offX + quiet;
  bars.forEach((bw, i) => {
    if (i % 2 === 0) local.fillRect(x, barsY, bw, barH);
    x += bw;
  });
  const ops: IrOp[] = [
    {
      op: 'barcode',
      elementId: el.id,
      x: box.x0 + offX,
      y: box.y0 + barsY,
      w: W,
      h: barH,
      symbology: p.symbology,
      data: enc.data,
      moduleDots: m,
      bars,
      quietDots: quiet,
      hri: show ? (top ? 'top' : 'bottom') : 'none',
    },
  ];
  if (show && W > 0 && hriH > 0) {
    const layout = layoutTextBox(
      { text: enc.hri, font: hriFont, w: W, h: hriH, align: 'center', vAlign: 'middle', overflow: 'clip' },
      ctx,
    );
    if (layout) {
      warnFingerprint(layout, ctx);
      const vector = emitTextRun(ctx, layout, { elementId: el.id, frame: { x0: box.x0, y0: box.y0, w: box.w, h: box.h }, rotation: el.rotation ?? 0, box: { x: offX, y: textY, w: W, h: hriH }, reverse: false });
      const glyphs = drawTextLayout(layout, W, hriH, ctx.fonts, { glyphs: !vector });
      for (let j = 0; j < hriH; j++)
        for (let i = 0; i < W; i++) if (glyphs[j * W + i]) local.set(offX + i, textY + j);
      ops.push(textOp(layout, { x: box.x0 + offX, y: box.y0 + textY, w: W, h: hriH }, { elementId: el.id, role: 'hri' }, hriFont));
    }
  }
  return {
    mask: placeMask(local, box.x0, box.y0, box.w, box.h, el.rotation),
    ops: ops.map((o) => withRotation(o, el, box)),
  };
}

// ---------------------------------------------------------------------------
// QR code

function renderQrcode(el: QrcodeElement, origin: { x: number; y: number }, ctx: RenderContext): ElementResult {
  const p = el.props;
  const box = elementBox(el, origin, ctx.dpi);
  const content = bind(p.content, ctx);
  const qr = encodeQr(content, p.ecLevel ?? 'M');
  if (p.version && p.version > qr.version)
    ctx.warn({ code: 'feature-unsupported', message: `指定版本 ${p.version} 未实现，使用自动版本 ${qr.version}` });
  if (p.encoding === 'gbk') ctx.warn({ code: 'feature-unsupported', message: 'GBK 编码为 P1，按 UTF-8 编码' });
  const qz = p.quietZone ?? 0;
  const n = qr.size + 2 * qz;
  const md = p.moduleSize !== undefined ? mmToDotsMin1(p.moduleSize, ctx.dpi) : Math.max(1, Math.floor(Math.min(box.w, box.h) / n));
  const T = n * md;
  let offX = Math.floor((box.w - T) / 2);
  let offY = Math.floor((box.h - T) / 2);
  if (T > box.w || T > box.h) {
    offX = 0;
    offY = 0;
    ctx.warn({ code: 'barcode-overflow', message: `二维码边长 ${T} 点超出元素框` });
  }
  const local = new LocalMask(Math.max(box.w, offX + T), Math.max(box.h, offY + T));
  for (let r = 0; r < qr.size; r++)
    for (let c = 0; c < qr.size; c++)
      if (qr.modules[r * qr.size + c]) local.fillRect(offX + (qz + c) * md, offY + (qz + r) * md, md, md);
  const matrix: string[] = [];
  for (let r = 0; r < qr.size; r++) {
    let row = '';
    for (let c = 0; c < qr.size; c++) row += qr.modules[r * qr.size + c] ? '1' : '0';
    matrix.push(row);
  }
  const op: IrOp = {
    op: 'qrcode',
    elementId: el.id,
    x: box.x0 + offX,
    y: box.y0 + offY,
    w: T,
    h: T,
    data: content,
    ecLevel: qr.ecLevel,
    version: qr.version,
    mask: qr.mask,
    size: qr.size,
    quietZone: qz,
    moduleDots: md,
    matrix,
  };
  return { mask: placeMask(local, box.x0, box.y0, box.w, box.h, el.rotation), ops: [withRotation(op, el, box)] };
}

// ---------------------------------------------------------------------------
// Lines

export function dashPattern(style: LineStyle | undefined, t: number, dash: [number, number] | undefined, dpi: number): [number, number] | null {
  if (style !== 'dashed' && style !== 'dotted') return null;
  if (dash) return [mmToDotsMin1(dash[0], dpi), mmToDotsMin1(dash[1], dpi)];
  if (style === 'dashed') return [Math.max(2, 3 * t), Math.max(2, 2 * t)];
  if (style === 'dotted') return [t, t];
  return null;
}

/** Draw a line in page dots into a positioned mask. */
export function rasterLine(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  t: number,
  pattern: [number, number] | null,
): PageMask {
  const on = (k: number) => !pattern || k % (pattern[0] + pattern[1]) < pattern[0];
  if (sy === ey || sx === ex) {
    const horizontal = sy === ey && sx !== ex;
    if (sx === ex && sy === ey) {
      const ink = new Uint8Array(t * t).fill(1);
      return { x: sx, y: sy, w: t, h: t, ink, cover: null };
    }
    if (horizontal) {
      const x0 = Math.min(sx, ex);
      const len = Math.abs(ex - sx);
      const ink = new Uint8Array(len * t);
      for (let k = 0; k < len; k++) {
        if (!on(k)) continue;
        const col = ex > sx ? k : len - 1 - k;
        for (let j = 0; j < t; j++) ink[j * len + col] = 1;
      }
      return { x: x0, y: sy, w: len, h: t, ink, cover: null };
    }
    const y0 = Math.min(sy, ey);
    const len = Math.abs(ey - sy);
    const ink = new Uint8Array(len * t);
    for (let k = 0; k < len; k++) {
      if (!on(k)) continue;
      const row = ey > sy ? k : len - 1 - k;
      ink.fill(1, row * t, row * t + t);
    }
    return { x: sx, y: y0, w: t, h: len, ink, cover: null };
  }
  const half = t / 2 + 1;
  const bx = Math.floor(Math.min(sx, ex) - half);
  const by = Math.floor(Math.min(sy, ey) - half);
  const bw = Math.ceil(Math.max(sx, ex) + half) - bx;
  const bh = Math.ceil(Math.max(sy, ey) + half) - by;
  const ink = new Uint8Array(bw * bh);
  const L = Math.sqrt((ex - sx) * (ex - sx) + (ey - sy) * (ey - sy));
  const ux = (ex - sx) / L;
  const uy = (ey - sy) / L;
  const nx = (-uy * t) / 2;
  const ny = (ux * t) / 2;
  const seg = (a: number, b: number) => {
    const ax = sx + ux * a - bx;
    const ay = sy + uy * a - by;
    const cx = sx + ux * b - bx;
    const cy = sy + uy * b - by;
    fillPolygon(ink, bw, bh, [
      [ax + nx, ay + ny],
      [cx + nx, cy + ny],
      [cx - nx, cy - ny],
      [ax - nx, ay - ny],
    ]);
  };
  if (!pattern) seg(0, L);
  else for (let a = 0; a < L; a += pattern[0] + pattern[1]) seg(a, Math.min(L, a + pattern[0]));
  return { x: bx, y: by, w: bw, h: bh, ink, cover: null };
}

function renderLine(el: LineElement, origin: { x: number; y: number }, ctx: RenderContext): ElementResult {
  const p = el.props;
  const ax = origin.x + el.x;
  const ay = origin.y + el.y;
  const sx = mmToDots(ax, ctx.dpi);
  const sy = mmToDots(ay, ctx.dpi);
  const ex = mmToDots(ax + p.x2, ctx.dpi);
  const ey = mmToDots(ay + p.y2, ctx.dpi);
  const t = mmToDotsMin1(p.thickness ?? 0.25, ctx.dpi);
  const pattern = dashPattern(p.style, t, p.dash, ctx.dpi);
  const mask = rasterLine(sx, sy, ex, ey, t, pattern);
  const op: IrOp = {
    op: 'line',
    elementId: el.id,
    x1: sx,
    y1: sy,
    x2: ex,
    y2: ey,
    thicknessDots: t,
    style: p.style ?? 'solid',
    ...(pattern ? { dashDots: pattern } : {}),
  };
  return { mask, ops: [op] };
}

// ---------------------------------------------------------------------------
// Rectangles

function inRoundRect(px: number, py: number, x: number, y: number, w: number, h: number, r: number): boolean {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  if (r <= 0) return true;
  const cx = px < x + r ? x + r : px > x + w - r ? x + w - r : px;
  const cy = py < y + r ? y + r : py > y + h - r ? y + h - r : py;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

function renderRect(el: RectElement, origin: { x: number; y: number }, ctx: RenderContext): ElementResult {
  const p = el.props ?? {};
  const box = elementBox(el, origin, ctx.dpi);
  const bwMm = p.borderWidth ?? 0.25;
  const b = bwMm > 0 ? mmToDotsMin1(bwMm, ctx.dpi) : 0;
  const r = Math.min(mmToDots(p.radius ?? 0, ctx.dpi), Math.floor(Math.min(box.w, box.h) / 2));
  const fill = p.fill ?? 'none';
  const local = new LocalMask(box.w, box.h, 0, 0, fill === 'white');
  for (let j = 0; j < box.h; j++) {
    for (let i = 0; i < box.w; i++) {
      const px = i + 0.5;
      const py = j + 0.5;
      const outer = inRoundRect(px, py, 0, 0, box.w, box.h, r);
      if (!outer) continue;
      const inner = b > 0 ? inRoundRect(px, py, b, b, box.w - 2 * b, box.h - 2 * b, Math.max(0, r - b)) : true;
      const border = b > 0 && !inner;
      const k = j * box.w + i;
      if (fill === 'black') local.ink[k] = 1;
      else {
        if (border) local.ink[k] = 1;
        if (fill === 'white') local.cover![k] = 1;
      }
    }
  }
  const op: IrOp = { op: 'rect', elementId: el.id, x: box.x0, y: box.y0, w: box.w, h: box.h, borderDots: b, fill, radiusDots: r };
  return { mask: placeMask(local, box.x0, box.y0, box.w, box.h, el.rotation), ops: [withRotation(op, el, box)] };
}

// ---------------------------------------------------------------------------
// Images

export function resolveImageSrc(src: string, template: LabelTemplate): string {
  if (src.startsWith('asset:')) {
    const a = template.assets?.[src.slice(6)];
    return a?.data ?? a?.url ?? '';
  }
  return src;
}

function renderImage(el: ImageElement, origin: { x: number; y: number }, ctx: RenderContext): ElementResult {
  const p = el.props;
  const box = elementBox(el, origin, ctx.dpi);
  const bound = bind(p.src, ctx).trim();
  const src = resolveImageSrc(bound, ctx.template);
  if (!src) {
    ctx.warn({ code: 'image-load-failed', message: bound ? `找不到图片资源 ${bound}` : '图片地址为空' });
    return { mask: null, ops: [], error: '图片地址为空或资源不存在' };
  }
  const img = ctx.images?.get(src);
  if (img === undefined) return { mask: null, ops: [], pending: true };
  if (img === null) {
    const fail = ctx.images?.failure?.(src);
    if (fail instanceof ImageDecodeError && fail.code === 'image-too-large') {
      throw new RenderLimitError('image-too-large', fail.message, el.id);
    }
    ctx.warn({ code: 'image-load-failed', message: '图片加载失败' });
    return { mask: null, ops: [], error: '图片加载失败' };
  }
  let gray = img.gray;
  if (p.invert) gray = gray.map((v) => 255 - v);
  const iw = img.width;
  const ih = img.height;
  const fit = p.fit ?? 'contain';
  let dw: number;
  let dh: number;
  if (fit === 'fill') {
    dw = box.w;
    dh = box.h;
  } else if (fit === 'none') {
    dw = iw;
    dh = ih;
  } else if (fit === 'cover') {
    const k = Math.max(box.w / iw, box.h / ih);
    dw = Math.max(1, roundHalfAway(iw * k));
    dh = Math.max(1, roundHalfAway(ih * k));
  } else {
    const k = Math.min(box.w / iw, box.h / ih);
    dw = Math.max(1, roundHalfAway(iw * k));
    dh = Math.max(1, roundHalfAway(ih * k));
  }
  const offX = Math.floor((box.w - dw) / 2);
  const offY = Math.floor((box.h - dh) / 2);
  const vx0 = Math.max(0, offX);
  const vy0 = Math.max(0, offY);
  const vx1 = Math.min(box.w, offX + dw);
  const vy1 = Math.min(box.h, offY + dh);
  const vw = Math.max(0, vx1 - vx0);
  const vh = Math.max(0, vy1 - vy0);
  if (exceedsPixels(iw, ih)) throw new RenderLimitError('image-too-large', `图片尺寸超出上限（${iw}×${ih}）`, el.id);
  if (!vw || !vh) return { mask: null, ops: [] };
  if (scaledDimTooLarge(dw) || scaledDimTooLarge(dh)) {
    throw new RenderLimitError('image-too-large', `图片缩放尺寸超出上限（${dw}×${dh}）`, el.id);
  }
  const scaled = scaleBilinear({ width: iw, height: ih, gray }, dw, dh, { x: vx0 - offX, y: vy0 - offY, w: vw, h: vh });
  const threshold = p.threshold ?? ctx.template.printProfile?.threshold ?? 128;
  const bits = binarize(scaled, vw, vh, p.dither ?? 'floyd-steinberg', threshold);
  const local = new LocalMask(vw, vh, vx0, vy0, true);
  local.ink = bits;
  local.cover!.fill(1);
  const op: IrOp = {
    op: 'bitmap',
    elementId: el.id,
    x: box.x0 + vx0,
    y: box.y0 + vy0,
    w: vw,
    h: vh,
    ...(fit === 'cover' ? { clip: { x: box.x0, y: box.y0, w: box.w, h: box.h } } : {}),
    data: ctx.irPayloads === false ? '' : packBits(bits, vw, vh),
  };
  return { mask: placeMask(local, box.x0, box.y0, box.w, box.h, el.rotation), ops: [withRotation(op, el, box)] };
}
