import { renderAny, type GlyphPlacement, type LabelElement, type PageMask, type RenderContext, type TextRun, type Warning } from '@labelkit/core';
import { maskToCanvas } from '../editor/browser';
import type { Editor } from '../editor/editor';

export interface CachedElement {
  el: LabelElement;
  version: number;
  /** Container origin (page mm) the render was made for. */
  originX: number;
  originY: number;
  mask: PageMask | null;
  canvas: HTMLCanvasElement | null;
  error?: string;
  pending?: boolean;
  /** The element needs a face that is still downloading. Do not draw a fallback weight. */
  fontLoading?: boolean;
  warnings: Warning[];
  /** Rendered with a fallback font or a face whose fingerprint differs from the template (FT-05). */
  fontWarn?: string;
  /** Smooth display: text drawn as vector outlines on top of `canvas` (which then has no glyph ink). */
  runs?: Array<{ run: TextRun; path: Path2D }>;
}

/** Glyph outlines → one Path2D in text-box dots, same transform as the 1-bit rasterizer. */
export function glyphPath(glyphs: GlyphPlacement[]): Path2D {
  const path = new Path2D();
  for (const g of glyphs) {
    const tx = (x: number, y: number): [number, number] => {
      const X = g.penX + x * g.scale;
      const Y = g.baseline - y * g.scale;
      return [g.shear ? X + 0.2 * (g.baseline - Y) : X, Y];
    };
    for (const c of g.cmds) {
      if (c.type === 'Z') {
        path.closePath();
        continue;
      }
      const [x, y] = tx(c.x, c.y);
      if (c.type === 'M') path.moveTo(x, y);
      else if (c.type === 'L') path.lineTo(x, y);
      else if (c.type === 'Q') {
        const [x1, y1] = tx(c.x1, c.y1);
        path.quadraticCurveTo(x1, y1, x, y);
      } else if (c.type === 'C') {
        const [x1, y1] = tx(c.x1, c.y1);
        const [x2, y2] = tx(c.x2, c.y2);
        path.bezierCurveTo(x1, y1, x2, y2, x, y);
      }
    }
    path.closePath();
  }
  return path;
}

const FONT_WARNINGS = new Set(['font-fallback', 'font-fingerprint-mismatch']);

function fontWarning(ws: Warning[]): string | undefined {
  const w = ws.find((x) => FONT_WARNINGS.has(x.code));
  return w ? (w.code === 'font-fallback' ? '字体回退' : '字体指纹不符') : undefined;
}

function sameExceptPosition(a: LabelElement, b: LabelElement): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (k !== 'x' && k !== 'y' && a[k] !== b[k]) return false;
  return true;
}

/**
 * Per-element 1-bit renders at the template DPI (the same bitmaps the printer gets).
 * Keyed by element id; Immer structural sharing makes `entry.el === el` a cheap validity check.
 */
export class RenderCache {
  private entries = new Map<string, CachedElement>();

  constructor(private editor: Editor) {}

  clear() {
    this.entries.clear();
  }

  /**
   * Return the render for `el`. While `allowShift` (a drag is in progress) a render that differs
   * only in position is reused and drawn shifted; it is refreshed when the drag ends.
   */
  get(el: LabelElement, allowShift: boolean, origin?: { x: number; y: number }): { entry: CachedElement; dx: number; dy: number } {
    const version = this.editor.renderVersion.value;
    const ox = origin?.x ?? 0;
    const oy = origin?.y ?? 0;
    const cur = this.entries.get(el.id);
    if (cur && cur.version === version && cur.originX === ox && cur.originY === oy) {
      if (cur.el === el) return { entry: cur, dx: 0, dy: 0 };
      if (allowShift && sameExceptPosition(cur.el, el)) return { entry: cur, dx: el.x - cur.el.x, dy: el.y - cur.el.y };
    }
    const entry = this.render(el, version, origin);
    this.entries.set(el.id, entry);
    return { entry, dx: 0, dy: 0 };
  }

  private render(el: LabelElement, version: number, origin?: { x: number; y: number }): CachedElement {
    const ox = origin?.x ?? 0;
    const oy = origin?.y ?? 0;
    const t = this.editor.template.value;
    const warnings: Warning[] = [];
    const warn = (w: Warning) => warnings.push({ ...w, elementId: w.elementId ?? el.id });
    const ctx: RenderContext = {
      template: t,
      dpi: t.printProfile?.dpi ?? 203,
      fonts: this.editor.fonts,
      images: this.editor.images,
      scope: this.editor.designScope(warn),
      warn,
      irPayloads: false,
    };
    if (this.editor.elementFontLoading(el)) {
      return { el, version, originX: ox, originY: oy, mask: null, canvas: null, pending: true, fontLoading: true, warnings };
    }
    const runs: TextRun[] = [];
    ctx.textSink = (r) => runs.push(r);
    try {
      const r = renderAny(el, ctx, { page: 1, pages: 1, design: true }, origin);
      const fontWarn = this.editor.fontState.status === 'ready' ? fontWarning(warnings) : undefined;
      const vec = runs.length && typeof Path2D !== 'undefined' ? runs.map((run) => ({ run, path: glyphPath(run.glyphs) })) : undefined;
      return { el, version, originX: ox, originY: oy, mask: r.mask, canvas: r.mask ? maskToCanvas(r.mask) : null, error: r.error, pending: r.pending, warnings, fontWarn, runs: vec };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { el, version, originX: ox, originY: oy, mask: null, canvas: null, error: message, warnings: [...warnings, { code: 'render-error', message, elementId: el.id }] };
    }
  }

  /** Drop entries for elements no longer present. */
  prune(ids: Set<string>) {
    for (const k of this.entries.keys()) if (!ids.has(k)) this.entries.delete(k);
  }

  warnings(): Warning[] {
    return [...this.entries.values()].flatMap((e) => e.warnings);
  }
}
