// Data binding, list expansion and pagination (layout-rules §2, §8), whole-label rendering.
import { evalVisibleIf, parsePathString, renderTemplate, resolvePath, toRfc3339, type EvalScope, type Warning } from '../expr';
import type { FontRegistry } from '../font/registry';
import type { LabelElement, LabelTemplate, ListElement } from '../model/types';
import { mmToDots, mmToDotsMin1 } from '../units';
import { dashPattern, drawTextLayout, emitTextRun, layoutTextBox, rasterLine, renderElement, type ElementResult, type RenderContext } from './elements';
import type { ImageProvider } from './image';
import type { IrDocument, IrOp, IrPage } from './ir';
import { MAX_BITMAP_PIXELS, MAX_LABELS, MAX_LIST_ROWS, RenderLimitError } from './limits';
import { composite, LocalMask, mergeMasks, placeMask, type PageMask } from './mask';
import { renderStack } from './stack';

export interface RenderOptions {
  fonts: FontRegistry;
  images?: ImageProvider;
  /** `$now`; default current time. */
  now?: Date | string;
  tzOffsetMinutes?: number;
  /** Include base64 payloads in IR bitmap ops. Default true. */
  irPayloads?: boolean;
  /**
   * Safety cap on generated labels, including copies (layout-rules §11).
   * Omitted, below 1, or not a safe integer (0, negative, NaN, Infinity, a fraction) uses 100.
   * The cap cannot be turned off. A safe integer ≥ 1 may be above or below 100.
   */
  maxLabels?: number;
  /** Overrides `printProfile.copies` when > 0. */
  copies?: number;
  /** List row cap. Default 200. */
  maxRows?: number;
  /** Stop after this many pages without raising `limit-labels` (image preload only). */
  scanLabels?: number;
}

export interface RenderError {
  elementId: string;
  message: string;
  code?: string;
}

/** int64 max. A pure digit string above this cannot be a copy count (expression.md §6). */
const INT64_MAX = 9223372036854775807n;

/** §11. ≤ 0 and anything that is not a safe integer fall back to the default, so NaN cannot disable the cap. */
function resolveMaxLabels(value: number | undefined): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
  return MAX_LABELS;
}

/**
 * `dataBinding.copies` after interpolation (expression.md §6).
 * Empty is 1. Anything other than a decimal integer ≥ 1 is invalid (caller warns `copies-invalid` and uses 1).
 * A pure digit string above `maxLabels`, or above int64, sets `overLimit`: the caller reports `limit-labels`
 * and renders nothing. The value is never clamped. A missing or unusable `maxLabels` is the default 100.
 */
export function parseCopies(input: string, maxLabels = MAX_LABELS): { copies: number; invalid: boolean; overLimit: boolean } {
  const s = input.trim();
  if (s === '') return { copies: 1, invalid: false, overLimit: false };
  if (!/^[0-9]+$/.test(s)) return { copies: 1, invalid: true, overLimit: false };
  let n: bigint;
  try {
    n = BigInt(s);
  } catch {
    return { copies: 1, invalid: true, overLimit: false };
  }
  if (n < 1n) return { copies: 1, invalid: true, overLimit: false };
  const cap = BigInt(resolveMaxLabels(maxLabels));
  if (n > INT64_MAX || n > cap) return { copies: 1, invalid: false, overLimit: true };
  return { copies: Number(n), invalid: false, overLimit: false };
}

export interface RenderedPage {
  index: number;
  record: number;
  page: number;
  pages: number;
  copies: number;
  bitmap: Uint8Array;
  ops: IrOp[];
}

export interface RenderOutput {
  dpi: number;
  widthDots: number;
  heightDots: number;
  pages: RenderedPage[];
  warnings: Warning[];
  errors: RenderError[];
  ir: IrDocument;
  pendingImages: string[];
}

export function templateDpi(t: LabelTemplate): number {
  return t.printProfile?.dpi ?? 203;
}

export function pageSizeDots(t: LabelTemplate): { w: number; h: number } {
  const dpi = templateDpi(t);
  return { w: mmToDots(t.page.width, dpi), h: mmToDots(t.page.height, dpi) };
}

export interface ListPlan {
  items: unknown[];
  rows: number;
  alias: string;
}

export function listPlan(el: ListElement, scope: EvalScope, warn: (w: Warning) => void, maxRows = MAX_LIST_ROWS): ListPlan | null {
  const p = el.props;
  const hh = p.header?.height ?? 0;
  const fh = p.footer?.height ?? 0;
  const rows = Math.floor((el.height - hh - fh) / p.rowHeight + 1e-9);
  if (!(rows > 0)) {
    warn({ code: 'list-invalid', message: '列表区域放不下一行', elementId: el.id });
    return null;
  }
  let items: unknown[] = [];
  try {
    const r = resolvePath(parsePathString(p.source).segments, scope);
    if (Array.isArray(r)) items = r;
    else if (r === null || r === undefined || typeof r === 'symbol') warn({ code: 'variable-missing', message: `列表数据不存在：${p.source}`, elementId: el.id });
    else throw new RenderLimitError('list-source', `列表数据不是数组：${p.source}`, el.id);
  } catch (e) {
    if (e instanceof RenderLimitError) throw e;
    warn({ code: 'expression-error', message: `列表数据路径无效：${p.source}`, elementId: el.id });
  }
  if (items.length > maxRows) throw new RenderLimitError('limit-rows', `列表 ${el.id} 有 ${items.length} 行，上限 ${maxRows}`, el.id);
  return { items, rows, alias: p.itemAlias ?? 'item' };
}

function isOutput(el: LabelElement, scope: EvalScope, page: number, pages: number, design: boolean): boolean {
  if (el.hidden) return false;
  if (!design && el.printable === false) return false;
  if (!evalVisibleIf(el.visibleIf, scope)) return false;
  if (el.showOn === 'firstPage' && page !== 1) return false;
  if (el.showOn === 'lastPage' && page !== pages) return false;
  return true;
}

export interface PageState {
  page: number;
  pages: number;
  /** Designer mode: render printable=false elements too. */
  design?: boolean;
}

/** Render a list element (header, rows, separators, truncate indicator, footer) for one page. */
export function renderList(el: ListElement, origin: { x: number; y: number }, ctx: RenderContext, st: PageState): ElementResult[] {
  if (el.rotation) ctx.warn({ code: 'feature-unsupported', elementId: el.id, message: '列表不支持旋转', });
  const p = el.props;
  const plan = listPlan(el, ctx.scope, ctx.warn, ctx.maxRows);
  if (!plan) return [];
  const { items, rows, alias } = plan;
  const n = items.length;
  const hh = p.header?.height ?? 0;
  const fh = p.footer?.height ?? 0;
  const ox = origin.x + el.x;
  const oy = origin.y + el.y;
  const results: ElementResult[] = [];
  const sysBase = { ...(ctx.scope.system ?? {}), $count: n };
  const sectionCtx = (locals: Record<string, unknown>, system: Record<string, unknown>): RenderContext => ({
    ...ctx,
    scope: { ...ctx.scope, locals: { ...(ctx.scope.locals ?? {}), ...locals }, system },
  });
  const renderSection = (els: LabelElement[], at: { x: number; y: number }, c: RenderContext) => {
    for (const child of els) {
      if (child.type === 'list') continue;
      if (!isOutput(child, c.scope, st.page, st.pages, !!st.design)) continue;
      results.push(renderElement(child, at, c));
    }
  };

  if (p.header) renderSection(p.header.elements, { x: ox, y: oy }, sectionCtx({}, sysBase));

  let start = 0;
  let count = Math.min(n, rows);
  if ((p.overflow ?? 'truncate') === 'paginate') {
    start = (st.page - 1) * rows;
    count = Math.max(0, Math.min(rows, n - start));
  }
  const indicator = (p.overflow ?? 'truncate') === 'truncate' && n > rows && p.truncateIndicator;
  if (indicator) count = rows - 1;

  const dpi = ctx.dpi;
  const sep = p.rowSeparator;
  const sepT = sep ? mmToDotsMin1(sep.thickness ?? 0.125, dpi) : 0;
  for (let k = 0; k < count; k++) {
    const idx = start + k;
    const rowY = oy + hh + k * p.rowHeight;
    const rc = sectionCtx({ [alias]: items[idx] }, { ...sysBase, $index: idx + 1 });
    renderSection(p.row.elements, { x: ox, y: rowY }, rc);
    const lastOnPage = k === count - 1 && !indicator;
    if (sep && !lastOnPage) {
      const y = mmToDots(rowY + p.rowHeight, dpi) - sepT;
      const pattern = dashPattern(sep.style, sepT, undefined, dpi);
      const mask = rasterLine(mmToDots(ox, dpi), y, mmToDots(ox + el.width, dpi), y, sepT, pattern);
      results.push({
        mask,
        ops: [{ op: 'line', elementId: el.id, x1: mask.x, y1: y, x2: mask.x + mask.w, y2: y, thicknessDots: sepT, style: sep.style ?? 'solid', ...(pattern ? { dashDots: pattern } : {}) }],
      });
    }
  }

  if (indicator && p.truncateIndicator) {
    const ti = p.truncateIndicator;
    const rowY = oy + hh + (rows - 1) * p.rowHeight;
    const x0 = mmToDots(ox, dpi);
    const y0 = mmToDots(rowY, dpi);
    const w = mmToDots(ox + el.width, dpi) - x0;
    const h = mmToDots(rowY + p.rowHeight, dpi) - y0;
    const ic = sectionCtx({}, sysBase);
    try {
      const text = renderTemplate(ti.content, ic.scope);
      const layout = layoutTextBox({ text, font: ti.font, w, h, align: ti.align ?? 'left', vAlign: 'middle', overflow: 'ellipsis' }, ic);
      if (layout) {
        if (layout.primary.face.fingerprintMismatch) {
          ic.warn({ code: 'font-fingerprint-mismatch', message: `字体 ${layout.primary.family} 的文件指纹与清单不一致`, elementId: el.id });
        }
        const local = new LocalMask(w, h);
        const vector = emitTextRun(ic, layout, { elementId: el.id, frame: { x0, y0, w, h }, rotation: 0, box: { x: 0, y: 0, w, h }, reverse: false });
        local.ink = drawTextLayout(layout, w, h, ctx.fonts, { glyphs: !vector });
        results.push({
          mask: placeMask(local, x0, y0, w, h),
          ops: [
            {
              op: 'text',
              elementId: el.id,
              role: 'truncate-indicator',
              x: x0,
              y: y0,
              w,
              h,
              text: layout.text,
              font: { family: ti.font.family, resolvedFamily: layout.primary.family, ...(layout.primary.face.sha256 ? { sha256: layout.primary.face.sha256 } : {}), sizePt: layout.sizePt, sizeDots: layout.sizeDots, weight: ti.font.weight ?? 400 },
              lineHeightDots: layout.lineHeightDots,
              letterSpacingDots: 0,
              lines: layout.lines,
            },
          ],
        });
      }
    } catch (e) {
      ctx.warn({ code: 'expression-error', message: e instanceof Error ? e.message : String(e), elementId: el.id });
    }
  }

  if (p.footer && st.page === st.pages) {
    renderSection(p.footer.elements, { x: ox, y: oy + el.height - fh }, sectionCtx({}, sysBase));
  }
  return results;
}

/** Number of pages for one record (max over visible paginate lists). */
export function recordPages(t: LabelTemplate, scope: EvalScope, maxRows = MAX_LIST_ROWS): number {
  let pages = 1;
  for (const el of t.elements) {
    if (el.type !== 'list' || (el.props.overflow ?? 'truncate') !== 'paginate') continue;
    if (el.hidden || el.printable === false || !evalVisibleIf(el.visibleIf, { ...scope, warn: undefined })) continue;
    const plan = listPlan(el, scope, () => {}, maxRows);
    if (plan) pages = Math.max(pages, Math.ceil(plan.items.length / plan.rows));
  }
  return Math.max(1, pages);
}

/** Render one element (list, stack → merged mask) for the designer or a page. */
export function renderAny(el: LabelElement, ctx: RenderContext, st: PageState, origin = { x: 0, y: 0 }): ElementResult {
  if (el.type !== 'list' && el.type !== 'stack') return renderElement(el, origin, ctx);
  const parts = el.type === 'list' ? renderList(el, origin, ctx, st) : renderStack(el, origin, ctx, st);
  const masks = parts.map((r) => r.mask).filter((m): m is PageMask => !!m);
  return {
    mask: mergeMasks(masks),
    ops: parts.flatMap((r) => r.ops),
    error: parts.find((r) => r.error)?.error,
    pending: parts.some((r) => r.pending),
  };
}

function dedupe(ws: Warning[]): Warning[] {
  const seen = new Set<string>();
  return ws.filter((w) => {
    const k = `${w.code}|${w.elementId ?? ''}|${w.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

interface RecordScope {
  record: number;
  data: unknown;
  locals?: Record<string, unknown>;
  /** perItem `$index` (1-based) and `$count`. */
  index?: { $index: number; $count: number };
}

/**
 * One scope per label `renderLabel` draws for `data`: each array record, the
 * perItem `item`, and `$now`. The designer's font wait uses this so a missing
 * glyph is judged against the same text the page will draw.
 */
export function recordEvalScopes(t: LabelTemplate, data: unknown, opts: { now?: string; tzOffsetMinutes?: number; warn?: (w: Warning) => void } = {}): { record: number; scope: EvalScope }[] {
  const warn = opts.warn ?? (() => {});
  const now = opts.now ?? toRfc3339(new Date(), opts.tzOffsetMinutes);
  return expandRecords(t, data, warn).map((rec) => ({
    record: rec.record,
    scope: {
      data: rec.data,
      locals: rec.locals,
      system: { $now: now, $copy: 1, $page: 1, $pages: 1, ...(rec.index ?? {}) },
      tzOffsetMinutes: opts.tzOffsetMinutes,
      warn,
    },
  }));
}

function expandRecords(t: LabelTemplate, data: unknown, warn: (w: Warning) => void): RecordScope[] {
  const roots = Array.isArray(data) ? data : [data ?? {}];
  const db = t.dataBinding;
  if (db?.mode !== 'perItem' || !db.source) return roots.map((d, i) => ({ record: i, data: d }));
  const alias = db.itemAlias ?? 'item';
  const out: RecordScope[] = [];
  roots.forEach((d, i) => {
    let r: unknown;
    try {
      r = resolvePath(parsePathString(db.source!).segments, { data: d });
    } catch (e) {
      warn({ code: 'expression-error', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (!Array.isArray(r)) {
      warn({ code: 'list-source', message: `perItem 数据源不是数组：${db.source}` });
      return;
    }
    const items = r;
    items.forEach((item, idx) => out.push({ record: i, data: d, locals: { [alias]: item }, index: { $index: idx + 1, $count: items.length } }));
  });
  return out;
}

function nowString(opts: RenderOptions): string {
  if (typeof opts.now === 'string') return opts.now;
  return toRfc3339(opts.now ?? new Date(), opts.tzOffsetMinutes);
}

function finish(t: LabelTemplate, dpi: number, W: number, H: number, pages: RenderedPage[], warnings: Warning[], errors: RenderError[], pendingImages: string[]): RenderOutput {
  const ws = dedupe(warnings);
  const ir: IrDocument = {
    irVersion: '1.0',
    ...(t.meta?.id ? { templateId: t.meta.id } : {}),
    dpi,
    widthDots: W,
    heightDots: H,
    printDirection: t.page.printDirection ?? 0,
    media: {
      type: t.page.media?.type ?? 'gap',
      gapMm: t.page.media?.gap ?? 2,
      offsetMm: t.page.media?.offset ?? 0,
      gapDots: mmToDots(t.page.media?.gap ?? 2, dpi),
      offsetDots: mmToDots(t.page.media?.offset ?? 0, dpi),
    },
    warnings: ws,
    pages: pages.map<IrPage>((p) => ({ index: p.index, record: p.record, page: p.page, pages: p.pages, copies: p.copies, ops: p.ops })),
  };
  return { dpi, widthDots: W, heightDots: H, pages, warnings: ws, errors, ir, pendingImages };
}

export function renderLabelSync(t: LabelTemplate, data: unknown, opts: RenderOptions): RenderOutput {
  const dpi = templateDpi(t);
  const { w: W, h: H } = pageSizeDots(t);
  const warnings: Warning[] = [];
  const errors: RenderError[] = [];
  const fail = (e: RenderLimitError): RenderOutput => {
    errors.push({ elementId: e.elementId, message: e.message, code: e.code });
    return finish(t, dpi, W, H, [], warnings, errors, []);
  };
  if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1 || exceedsBitmap(W, H)) {
    return fail(new RenderLimitError('limit-bitmap', `页面 ${W}×${H} 点超过位图上限 ${MAX_BITMAP_PIXELS}`));
  }
  try {
    return renderLabelBody(t, data, opts, dpi, W, H, warnings, errors);
  } catch (e) {
    if (e instanceof RenderLimitError) return fail(e);
    throw e;
  }
}

function exceedsBitmap(w: number, h: number): boolean {
  return w > MAX_BITMAP_PIXELS || h > Math.floor(MAX_BITMAP_PIXELS / w);
}

function renderLabelBody(t: LabelTemplate, data: unknown, opts: RenderOptions, dpi: number, W: number, H: number, warnings: Warning[], errors: RenderError[]): RenderOutput {
  const pendingImages = new Set<string>();
  const warn = (w: Warning) => warnings.push(w);
  const pages: RenderedPage[] = [];
  const now = nowString(opts);
  const maxLabels = resolveMaxLabels(opts.maxLabels);
  const maxRows = opts.maxRows ?? MAX_LIST_ROWS;
  const fontChecked = new Set<string>();
  let jobCopies = opts.copies && opts.copies > 0 ? opts.copies : (t.printProfile?.copies ?? 1);
  if (jobCopies <= 0) jobCopies = 1;
  let totalCopies = 0;
  let stop = false;
  for (const rec of recordEvalScopes(t, data, { now, tzOffsetMinutes: opts.tzOffsetMinutes, warn })) {
    if (stop) break;
    const baseScope = rec.scope;
    const total = recordPages(t, baseScope, maxRows);
    let copies = jobCopies;
    const cs = t.dataBinding?.copies;
    if (cs) {
      let s = '1';
      try {
        s = renderTemplate(cs, baseScope);
      } catch (e) {
        warn({ code: 'expression-error', message: e instanceof Error ? e.message : String(e) });
        s = '1';
      }
      const parsed = parseCopies(s, maxLabels);
      if (parsed.overLimit) {
        throw new RenderLimitError('limit-labels', `份数超过 ${maxLabels} 张上限`);
      }
      if (parsed.invalid) warn({ code: 'copies-invalid', message: `份数「${s.trim()}」不是整数，已按 1` });
      if (jobCopies > 0 && parsed.copies > Math.floor(maxLabels / jobCopies)) {
        throw new RenderLimitError('limit-labels', `份数 ${parsed.copies} × ${jobCopies} 超过 ${maxLabels} 张上限`);
      }
      copies = parsed.copies * jobCopies;
    }
    for (let pg = 1; pg <= total; pg++) {
      if (opts.scanLabels && pages.length >= opts.scanLabels) {
        stop = true;
        break;
      }
      if (copies > maxLabels || totalCopies > maxLabels - copies) {
        throw new RenderLimitError('limit-labels', `标签张数超过 ${maxLabels}（含份数）`);
      }
      totalCopies += copies;
      const scope: EvalScope = { ...baseScope, system: { ...baseScope.system, $page: pg, $pages: total } };
      const ctx: RenderContext = { template: t, dpi, fonts: opts.fonts, images: opts.images, scope, warn, irPayloads: opts.irPayloads, maxRows, fontChecked };
      const bitmap = new Uint8Array(W * H);
      const ops: IrOp[] = [];
      for (const el of t.elements) {
        if (!isOutput(el, scope, pg, total, false)) continue;
        const st: PageState = { page: pg, pages: total };
        const parts =
          el.type === 'list' ? renderList(el, { x: 0, y: 0 }, ctx, st) : el.type === 'stack' ? renderStack(el, { x: 0, y: 0 }, ctx, st) : [renderElement(el, { x: 0, y: 0 }, ctx)];
        for (const r of parts) {
          if (r.mask) composite(bitmap, W, H, r.mask);
          ops.push(...r.ops);
          if (r.error) errors.push({ elementId: r.elementId ?? el.id, message: r.error });
          if (r.pending) pendingImages.add(r.elementId ?? el.id);
        }
      }
      pages.push({ index: pages.length + 1, record: rec.record, page: pg, pages: total, copies, bitmap, ops });
    }
  }
  return finish(t, dpi, W, H, pages, warnings, errors, [...pendingImages]);
}

/** Collect every image src the template could reference, load them, then render. */
export async function renderLabel(t: LabelTemplate, data: unknown, opts: RenderOptions): Promise<RenderOutput> {
  if (opts.images) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const first = renderLabelSync(t, data, { ...opts, irPayloads: false, scanLabels: 50 });
      if (!first.pendingImages.length) break;
      await Promise.all(collectImageSrcs(t, data).map((s) => opts.images!.load(s)));
    }
  }
  return renderLabelSync(t, data, opts);
}

/** Best-effort list of image sources (static and bound) for preloading. */
export function collectImageSrcs(t: LabelTemplate, data: unknown): string[] {
  const out = new Set<string>();
  const roots = Array.isArray(data) ? data : [data ?? {}];
  const visit = (els: LabelElement[], locals: Record<string, unknown>[], root: unknown) => {
    for (const el of els) {
      if (el.type === 'image') {
        for (const l of locals.length ? locals : [{}]) {
          try {
            const s = renderTemplate(el.props.src, { data: root, locals: l, system: { $page: 1, $pages: 1, $index: 1, $count: 0 } }).trim();
            const resolved = s.startsWith('asset:') ? t.assets?.[s.slice(6)]?.data ?? t.assets?.[s.slice(6)]?.url : s;
            if (resolved) out.add(resolved);
          } catch {
            /* ignore */
          }
        }
      } else if (el.type === 'stack') {
        visit(el.props.elements ?? [], locals, root);
      } else if (el.type === 'list') {
        let items: unknown[] = [];
        try {
          const r = resolvePath(parsePathString(el.props.source).segments, { data: root });
          if (Array.isArray(r)) items = r;
        } catch {
          /* ignore */
        }
        const alias = el.props.itemAlias ?? 'item';
        const rowLocals = items.map((it) => ({ [alias]: it }));
        visit(el.props.row.elements, rowLocals, root);
        visit([...(el.props.header?.elements ?? []), ...(el.props.footer?.elements ?? [])], [], root);
      }
    }
  };
  for (const r of roots) visit(t.elements, [], r);
  return [...out];
}

