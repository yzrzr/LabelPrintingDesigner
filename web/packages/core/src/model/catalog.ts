// Template library catalogs (spec/schema/template-catalog-1.0.json, requirements 3.10).
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { bytesToBase64 } from '../render/ir';
import validateCatalogGenerated from '../schema/validate-catalog.generated.js';
import { schemaErrors, type SchemaError } from '../schema';
import { deepClone, type PrinterPreset } from './factory';
import { variablePaths } from './io';
import type { LabelTemplate, VariableField } from './types';

export interface CatalogCategory {
  id: string;
  name: string;
  children?: CatalogCategory[];
}

export interface CatalogEntry {
  id: string;
  name: string;
  description?: string;
  categoryId?: string;
  tags?: string[];
  size: { width: number; height: number };
  /** Minimum printable width in mm the template needs (TL-07). */
  minPrintWidth?: number;
  /** Printer profile ids the template is made for. */
  printers?: string[];
  version?: string;
  changelog?: string;
  /** Static thumbnail URL (relative to the catalog base URL) or data URL. */
  thumbnail?: string;
  requiredVariables?: string[];
  variantGroup?: string;
  templateUrl?: string;
  template?: LabelTemplate;
}

export interface TemplateCatalog {
  $schema?: string;
  catalogVersion?: string;
  libraryId: string;
  name: string;
  version?: string;
  readonly?: boolean;
  categories?: CatalogCategory[];
  templates: CatalogEntry[];
  /** Not part of the schema: base URL for relative `templateUrl` / `thumbnail`. */
  baseUrl?: string;
}

/** What the host's `loadTemplate` receives. */
export interface TemplateRef {
  libraryId: string;
  templateId: string;
  version?: string;
  templateUrl?: string;
  /** `templateUrl` resolved against the catalog base URL. */
  url?: string;
}

const validateCatalogFn = validateCatalogGenerated as ((data: unknown) => boolean) & { errors?: unknown[] | null };

/** Validate against spec/schema/template-catalog-1.0.json plus id uniqueness and category references. */
export function validateCatalog(data: unknown): SchemaError[] {
  if (!validateCatalogFn(data)) return schemaErrors(validateCatalogFn.errors ?? []);
  const c = data as TemplateCatalog;
  const out: SchemaError[] = [];
  const cats = new Set(flattenCategories(c.categories ?? []).map((x) => x.id));
  const ids = new Set<string>();
  c.templates.forEach((t, i) => {
    if (ids.has(t.id)) out.push({ path: `/templates/${i}/id`, message: `模板 ID 重复：${t.id}` });
    ids.add(t.id);
    if (t.categoryId && !cats.has(t.categoryId)) out.push({ path: `/templates/${i}/categoryId`, message: `分类不存在：${t.categoryId}` });
  });
  return out;
}

export interface FlatCategory extends CatalogCategory {
  depth: number;
  /** Ancestor ids, root first. */
  path: string[];
}

export function flattenCategories(cats: CatalogCategory[], depth = 0, path: string[] = []): FlatCategory[] {
  const out: FlatCategory[] = [];
  for (const c of cats) {
    out.push({ ...c, depth, path });
    if (c.children?.length) out.push(...flattenCategories(c.children, depth + 1, [...path, c.id]));
  }
  return out;
}

/** The category and all its descendants. */
export function categoryScope(cats: CatalogCategory[], id: string): Set<string> {
  const flat = flattenCategories(cats);
  return new Set(flat.filter((c) => c.id === id || c.path.includes(id)).map((c) => c.id));
}

// ---------------------------------------------------------------------------
// Printer fit (TL-07)

export interface PrinterFit {
  ok: boolean;
  reasons: string[];
}

export function printerFit(entry: Pick<CatalogEntry, 'size' | 'minPrintWidth' | 'printers'>, printer?: PrinterPreset): PrinterFit {
  if (!printer) return { ok: true, reasons: [] };
  const reasons: string[] = [];
  const maxPrint = printer.maxPrintWidthDots ? (printer.maxPrintWidthDots * 25.4) / printer.dpi : undefined;
  const need = entry.minPrintWidth ?? entry.size.width;
  if (maxPrint !== undefined && need > maxPrint + 0.05) reasons.push(`需要打印宽度 ${need}mm，${printer.name} 最大 ${maxPrint.toFixed(1)}mm`);
  const media = printer.media ?? {};
  if (media.maxWidthMm !== undefined && entry.size.width > media.maxWidthMm) reasons.push(`标签宽 ${entry.size.width}mm 超出 ${printer.name} 纸宽上限 ${media.maxWidthMm}mm`);
  if (media.minWidthMm !== undefined && entry.size.width < media.minWidthMm) reasons.push(`标签宽 ${entry.size.width}mm 小于 ${printer.name} 纸宽下限 ${media.minWidthMm}mm`);
  if (entry.printers?.length && !entry.printers.includes(printer.id)) reasons.push(`模板未标注适用于 ${printer.name}`);
  return { ok: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// Search and filters (TL-02)

export interface CatalogFilter {
  categoryId?: string;
  query?: string;
  tag?: string;
  /** "60x40" */
  size?: string;
  printer?: PrinterPreset;
  /** Drop entries that do not fit `printer` (otherwise they stay, flagged by printerFit). */
  hideUnfit?: boolean;
}

export function sizeKey(s: { width: number; height: number }): string {
  return `${s.width}x${s.height}`;
}

export function filterCatalogEntries(catalog: TemplateCatalog, f: CatalogFilter): CatalogEntry[] {
  const scope = f.categoryId ? categoryScope(catalog.categories ?? [], f.categoryId) : null;
  const q = f.query?.trim().toLowerCase();
  return catalog.templates.filter((e) => {
    if (scope && (!e.categoryId || !scope.has(e.categoryId))) return false;
    if (f.tag && !e.tags?.includes(f.tag)) return false;
    if (f.size && sizeKey(e.size) !== f.size) return false;
    if (f.hideUnfit && !printerFit(e, f.printer).ok) return false;
    if (q) {
      const hay = [e.name, e.id, e.description ?? '', ...(e.tags ?? []), sizeKey(e.size).replace('x', '×')].join(' ').toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Variable contract (TL-06)

/** `items[0].name` / `items[].name` → `items[].name`; drops system variables. */
export function normalizeVariablePath(p: string): string {
  return p.replace(/\[\s*\d*\s*\]/g, '[]').replace(/\s+/g, '');
}

export interface ContractResult {
  required: string[];
  missing: string[];
}

/**
 * Check required template paths against the host's variable groups. A path is satisfied when
 * the host defines it or one of its ancestors as a leaf of a non-object type (a host may expose
 * `order.receiver` as a string).
 */
export function checkVariableContract(required: string[] | undefined, variables: VariableField[]): ContractResult {
  const req = [...new Set((required ?? []).map(normalizeVariablePath).filter((p) => p && !p.startsWith('$')))];
  const known = variablePaths(variables);
  const leaves = new Set<string>();
  const walk = (fields: VariableField[], prefix: string) => {
    for (const f of fields) {
      const p = prefix ? `${prefix}.${f.key}` : f.key;
      if (f.type === 'object') walk(f.fields ?? [], p);
      else if (f.type === 'list') walk(f.fields ?? [], `${p}[]`);
      else leaves.add(p);
    }
  };
  walk(variables, '');
  const missing = req.filter((p) => {
    if (known.has(p)) return false;
    const parts = p.split('.');
    for (let i = parts.length - 1; i > 0; i--) if (leaves.has(parts.slice(0, i).join('.'))) return false;
    return true;
  });
  return { required: req, missing };
}

// ---------------------------------------------------------------------------
// New from preset (TL-05)

export interface FromPresetOptions {
  id?: string;
  name?: string;
  now?: Date;
}

/** Copy a library template as a new user template and record where it came from. */
export function templateFromPreset(src: LabelTemplate, catalog: Pick<TemplateCatalog, 'libraryId'>, entry: Pick<CatalogEntry, 'id' | 'name' | 'version' | 'requiredVariables' | 'minPrintWidth'>, opts: FromPresetOptions = {}): LabelTemplate {
  const t = deepClone(src);
  const now = (opts.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const version = entry.version ?? src.meta?.version;
  t.meta = {
    ...(t.meta ?? {}),
    id: opts.id ?? `tpl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: opts.name ?? entry.name,
    createdAt: now,
    updatedAt: now,
    origin: { libraryId: catalog.libraryId, templateId: entry.id, ...(version ? { version } : {}) },
  };
  if (entry.requiredVariables?.length && !t.meta.requiredVariables?.length) t.meta.requiredVariables = [...entry.requiredVariables];
  if (entry.minPrintWidth !== undefined && t.meta.minPrintWidth === undefined) t.meta.minPrintWidth = entry.minPrintWidth;
  delete t.meta.version;
  return t;
}

// ---------------------------------------------------------------------------
// Library packs (TL-11/TL-12): catalog.json + templates + thumbnails, zipped or as one JSON.

export class CatalogError extends Error {
  constructor(
    message: string,
    readonly errors: SchemaError[] = [],
  ) {
    super(message);
    this.name = 'CatalogError';
  }
}

function extMime(name: string): string {
  const ext = name.toLowerCase().split('.').pop();
  return ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : 'application/octet-stream';
}

function joinPath(base: string, rel: string): string {
  const parts = (base ? base.split('/') : []).concat(rel.split('/'));
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

/**
 * Read a library pack into a self-contained catalog: every entry gets an inline `template`
 * (validated against the template schema) and thumbnails become data URLs.
 */
const MAX_PACK_BYTES = 16 * 1024 * 1024;
const MAX_PACK_FILES = 500;
const MAX_PACK_UNCOMPRESSED = 32 * 1024 * 1024;

/**
 * Inflate a zip in small pieces and stop as soon as the real output passes the cap.
 * The local-header size is only a hint: a small or zero value is not trusted.
 */
function unzipBounded(input: Uint8Array): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  let uncompressed = 0;
  let count = 0;
  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.register(UnzipPassThrough);
  uz.onfile = (file) => {
    count++;
    if (count > MAX_PACK_FILES) throw new CatalogError('模板库包文件过多');
    const declared = file.originalSize;
    if (typeof declared === 'number' && declared > MAX_PACK_UNCOMPRESSED - uncompressed) {
      throw new CatalogError('模板库包解压后超过 32 MB');
    }
    const chunks: Uint8Array[] = [];
    file.ondata = (err, data, final) => {
      if (err) {
        if (err instanceof CatalogError) throw err;
        throw new CatalogError(err instanceof Error ? err.message : String(err));
      }
      if (data?.byteLength) {
        if (uncompressed + data.byteLength > MAX_PACK_UNCOMPRESSED) throw new CatalogError('模板库包解压后超过 32 MB');
        uncompressed += data.byteLength;
        chunks.push(data);
      }
      if (final) {
        let n = 0;
        for (const c of chunks) n += c.byteLength;
        const out = new Uint8Array(n);
        let o = 0;
        for (const c of chunks) {
          out.set(c, o);
          o += c.byteLength;
        }
        files[file.name] = out;
      }
    };
    file.start();
  };
  const step = 8192;
  for (let i = 0; i < input.length; i += step) {
    const end = Math.min(input.length, i + step);
    uz.push(input.subarray(i, end), end === input.length);
  }
  return files;
}

export function readLibraryPack(input: Uint8Array | string, parseTemplate: (raw: unknown) => LabelTemplate): TemplateCatalog {
  let files: Record<string, Uint8Array> | null = null;
  let catalogPath = '';
  let raw: unknown;
  const dec = new TextDecoder();
  if (typeof input !== 'string' && input[0] === 0x50 && input[1] === 0x4b) {
    if (input.byteLength > MAX_PACK_BYTES) throw new CatalogError('模板库包超过 16 MB');
    files = unzipBounded(input);
    catalogPath = Object.keys(files)
      .filter((n) => /(^|\/)catalog\.json$/.test(n))
      .sort((a, b) => a.length - b.length)[0];
    if (!catalogPath) throw new CatalogError('模板库包中没有 catalog.json');
    raw = JSON.parse(dec.decode(files[catalogPath]));
  } else raw = JSON.parse(typeof input === 'string' ? input : dec.decode(input));
  const errs = validateCatalog(raw);
  if (errs.length) throw new CatalogError('catalog.json 不符合模板库目录 Schema', errs);
  const c = deepClone(raw as TemplateCatalog);
  const dir = catalogPath.includes('/') ? catalogPath.slice(0, catalogPath.lastIndexOf('/')) : '';
  for (const e of c.templates) {
    let src: unknown = e.template;
    if (!src) {
      const p = e.templateUrl && files ? joinPath(dir, e.templateUrl) : '';
      if (!p || !files?.[p]) throw new CatalogError(`模板「${e.name}」缺少内容：${e.templateUrl ?? '(无 templateUrl)'}`);
      src = files[p];
    }
    try {
      e.template = parseTemplate(src instanceof Uint8Array ? JSON.parse(dec.decode(src)) : src);
    } catch (err) {
      const errors = (err as { errors?: SchemaError[] }).errors ?? [];
      throw new CatalogError(`模板「${e.name}」无效：${err instanceof Error ? err.message : String(err)}`, errors);
    }
    delete e.templateUrl;
    if (e.thumbnail && /^https?:/i.test(e.thumbnail)) delete e.thumbnail;
    else if (e.thumbnail && files && !/^data:/.test(e.thumbnail)) {
      const p = joinPath(dir, e.thumbnail);
      if (files[p]) e.thumbnail = `data:${extMime(p)};base64,${bytesToBase64(files[p])}`;
      else delete e.thumbnail;
    }
  }
  c.readonly = true;
  return c;
}
