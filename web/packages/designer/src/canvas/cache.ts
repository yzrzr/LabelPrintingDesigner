import { renderAny, type LabelElement, type PageMask, type RenderContext, type Warning } from '@labelkit/core';
import { maskToCanvas } from '../editor/browser';
import type { Editor } from '../editor/editor';

export interface CachedElement {
  el: LabelElement;
  version: number;
  mask: PageMask | null;
  canvas: HTMLCanvasElement | null;
  error?: string;
  pending?: boolean;
  warnings: Warning[];
  /** Rendered with a fallback font or a face whose fingerprint differs from the template (FT-05). */
  fontWarn?: string;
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
  get(el: LabelElement, allowShift: boolean): { entry: CachedElement; dx: number; dy: number } {
    const version = this.editor.renderVersion.value;
    const cur = this.entries.get(el.id);
    if (cur && cur.version === version) {
      if (cur.el === el) return { entry: cur, dx: 0, dy: 0 };
      if (allowShift && sameExceptPosition(cur.el, el)) return { entry: cur, dx: el.x - cur.el.x, dy: el.y - cur.el.y };
    }
    const entry = this.render(el, version);
    this.entries.set(el.id, entry);
    return { entry, dx: 0, dy: 0 };
  }

  private render(el: LabelElement, version: number): CachedElement {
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
    try {
      const r = renderAny(el, ctx, { page: 1, pages: 1, design: true });
      const fontWarn = this.editor.fontState.status === 'ready' ? fontWarning(warnings) : undefined;
      return { el, version, mask: r.mask, canvas: r.mask ? maskToCanvas(r.mask) : null, error: r.error, pending: r.pending, warnings, fontWarn };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { el, version, mask: null, canvas: null, error: message, warnings: [...warnings, { code: 'render-error', message, elementId: el.id }] };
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
