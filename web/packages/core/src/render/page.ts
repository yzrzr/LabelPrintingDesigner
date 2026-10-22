// Data binding, list expansion and pagination (layout-rules §2, §8), whole-label rendering.
import { evalVisibleIf, parsePathString, renderTemplate, resolvePath, toRfc3339, type EvalScope, type Warning } from '../expr';
import type { FontRegistry } from '../font/registry';
import type { LabelElement, LabelTemplate, ListElement } from '../model/types';
import { mmToDots, mmToDotsMin1 } from '../units';
import { dashPattern, drawTextLayout, layoutTextBox, rasterLine, renderElement, type ElementResult, type RenderContext } from './elements';
import type { ImageProvider } from './image';
import type { IrDocument, IrOp, IrPage } from './ir';
import { composite, LocalMask, mergeMasks, placeMask, type PageMask } from './mask';

export interface RenderOptions {
  fonts: FontRegistry;
  images?: ImageProvider;
  /** `$now`; default current time. */
  now?: Date | string;
  tzOffsetMinutes?: number;
  /** Include base64 payloads in IR bitmap ops. Default true. */
  irPayloads?: boolean;
  /** Safety cap on generated labels (requirements 3.5.3). */
  maxLabels?: number;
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
  errors: Array<{ elementId: string; message: string }>;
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

export function listPlan(el: ListElement, scope: EvalScope, warn: (w: Warning) => void): ListPlan | null {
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
    else warn({ code: 'variable-missing', message: `列表数据不存在或不是数组：${p.source}`, elementId: el.id });
  } catch {
    warn({ code: 'expression-error', message: `列表数据路径无效：${p.source}`, elementId: el.id });
  }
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
  const plan = listPlan(el, ctx.scope, ctx.warn);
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
        local.ink = drawTextLayout(layout, w, h, ctx.fonts);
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
export function recordPages(t: LabelTemplate, scope: EvalScope): number {
  let pages = 1;
  for (const el of t.elements) {
    if (el.type !== 'list' || (el.props.overflow ?? 'truncate') !== 'paginate') continue;
    if (el.hidden || el.printable === false || !evalVisibleIf(el.visibleIf, { ...scope, warn: undefined })) continue;
    const plan = listPlan(el, scope, () => {});
    if (plan) pages = Math.max(pages, Math.ceil(plan.items.length / plan.rows));
  }
  return Math.max(1, pages);
}

/** Render one element (list → merged mask) for the designer or a page. */
export function renderAny(el: LabelElement, ctx: RenderContext, st: PageState, origin = { x: 0, y: 0 }): ElementResult {
  if (el.type !== 'list') return renderElement(el, origin, ctx);
  const parts = renderList(el, origin, ctx, st);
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
}

function expandRecords(t: LabelTemplate, data: unknown, warn: (w: Warning) => void): RecordScope[] {
  const roots = Array.isArray(data) ? data : [data ?? {}];
  const db = t.dataBinding;
  if (db?.mode !== 'perItem' || !db.source) return roots.map((d, i) => ({ record: i, data: d }));
  const alias = db.itemAlias ?? 'item';
  const out: RecordScope[] = [];
  roots.forEach((d, i) => {
    const r = resolvePath(parsePathString(db.source!).segments, { data: d });
    if (!Array.isArray(r)) {
      warn({ code: 'variable-missing', message: `perItem 数据源不是数组：${db.source}` });
      return;
    }
    for (const item of r) out.push({ record: i, data: d, locals: { [alias]: item } });
  });
  return out;
}

function nowString(opts: RenderOptions): string {
  if (typeof opts.now === 'string') return opts.now;
  return toRfc3339(opts.now ?? new Date(), opts.tzOffsetMinutes);
}

export function renderLabelSync(t: LabelTemplate, data: unknown, opts: RenderOptions): RenderOutput {
  const dpi = templateDpi(t);
  const { w: W, h: H } = pageSizeDots(t);
  const warnings: Warning[] = [];
  const errors: RenderOutput['errors'] = [];
  const pendingImages = new Set<string>();
  const warn = (w: Warning) => warnings.push(w);
  const pages: RenderedPage[] = [];
  const now = nowString(opts);
  const maxLabels = opts.maxLabels ?? 500;
  let index = 0;
  for (const rec of expandRecords(t, data, warn)) {
    const baseScope: EvalScope = {
      data: rec.data,
      locals: rec.locals,
      system: { $now: now, $copy: 1, $page: 1, $pages: 1 },
      tzOffsetMinutes: opts.tzOffsetMinutes,
      warn,
    };
    const total = recordPages(t, baseScope);
    let copies = 1;
    try {
      const c = parseInt(renderTemplate(t.dataBinding?.copies ?? '1', baseScope), 10);
      copies = Number.isFinite(c) && c >= 1 ? c : 1;
    } catch {
      copies = 1;
    }
    copies *= t.printProfile?.copies ?? 1;
    for (let pg = 1; pg <= total; pg++) {
      if (index >= maxLabels) {
        warn({ code: 'limit-exceeded', message: `超过 ${maxLabels} 张标签上限，其余未渲染` });
        break;
      }
      const scope: EvalScope = { ...baseScope, system: { ...baseScope.system, $page: pg, $pages: total } };
      const ctx: RenderContext = { template: t, dpi, fonts: opts.fonts, images: opts.images, scope, warn, irPayloads: opts.irPayloads };
      const bitmap = new Uint8Array(W * H);
      const ops: IrOp[] = [];
      for (const el of t.elements) {
        if (!isOutput(el, scope, pg, total, false)) continue;
        const parts = el.type === 'list' ? renderList(el, { x: 0, y: 0 }, ctx, { page: pg, pages: total }) : [renderElement(el, { x: 0, y: 0 }, ctx)];
        for (const r of parts) {
          if (r.mask) composite(bitmap, W, H, r.mask);
          ops.push(...r.ops);
          if (r.error) errors.push({ elementId: el.id, message: r.error });
          if (r.pending) pendingImages.add(el.id);
        }
      }
      index++;
      pages.push({ index, record: rec.record, page: pg, pages: total, copies, bitmap, ops });
    }
  }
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
  return { dpi, widthDots: W, heightDots: H, pages, warnings: ws, errors, ir, pendingImages: [...pendingImages] };
}

/** Collect every image src the template could reference, load them, then render. */
export async function renderLabel(t: LabelTemplate, data: unknown, opts: RenderOptions): Promise<RenderOutput> {
  if (opts.images) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const first = renderLabelSync(t, data, { ...opts, irPayloads: false, maxLabels: 50 });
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

