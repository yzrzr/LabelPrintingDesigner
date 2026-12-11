// Import (schema check + migration + id conflict repair), sample data, design-time validation.
import { collectConditionPaths, collectPaths, parsePathString } from '../expr';
import { validateSchema, type SchemaError } from '../schema';
import { mmToDots } from '../units';
import { childElementLists, deepClone, elementBounds, uniqueId } from './factory';
import type { LabelElement, LabelTemplate, VariableField } from './types';

export class TemplateImportError extends Error {
  constructor(message: string, public readonly errors: SchemaError[] = []) {
    super(message);
    this.name = 'TemplateImportError';
  }
}

export interface ImportResult {
  template: LabelTemplate;
  /** Non-fatal notes: renamed duplicate ids, migrated fields. */
  notes: string[];
}

/** Supported major version is 1; any 1.y is accepted (unknown fields preserved). */
export function migrate(raw: Record<string, unknown>): { template: LabelTemplate; notes: string[] } {
  const notes: string[] = [];
  const v = String(raw.schemaVersion ?? '');
  const m = /^(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new TemplateImportError(`缺少或无法识别 schemaVersion：“${v}”`);
  if (Number(m[1]) > 1) throw new TemplateImportError(`模板版本 ${v} 高于设计器支持的 1.x，请升级设计器`);
  if (Number(m[1]) < 1) throw new TemplateImportError(`不支持的模板版本 ${v}`);
  return { template: raw as unknown as LabelTemplate, notes };
}

export function importTemplate(input: string | unknown): ImportResult {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch (e) {
      throw new TemplateImportError(`不是有效的 JSON：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TemplateImportError('模板必须是 JSON 对象');
  const { template, notes } = migrate(deepClone(raw) as Record<string, unknown>);
  const errors = validateSchema(template);
  if (errors.length) throw new TemplateImportError(`模板未通过 Schema 校验（${errors.length} 处）`, errors);
  notes.push(...repairIds(template.elements));
  return { template, notes };
}

/** Rename duplicate ids so every id in the tree, including list children, is globally unique. */
export function repairIds(elements: LabelElement[]): string[] {
  const notes: string[] = [];
  const taken = new Set<string>();
  const walk = (els: LabelElement[], listId?: string, parentType?: string) => {
    for (const el of els) {
      if (taken.has(el.id)) {
        const old = el.id;
        el.id = uniqueId(old, taken);
        notes.push(listId ? `${parentType === 'stack' ? '纵向排列' : '列表'} ${listId} 内元素 ID 重复：${old} 已重命名为 ${el.id}` : `元素 ID 重复：${old} 已重命名为 ${el.id}`);
      }
      taken.add(el.id);
      for (const list of childElementLists(el)) walk(list, el.id, el.type);
    }
  };
  walk(elements);
  return notes;
}

// ---------------------------------------------------------------------------
// Sample data from variable definitions (PV-02)

export function sampleValue(f: VariableField): unknown {
  if (f.type === 'object') return sampleObject(f.fields ?? []);
  if (f.type === 'list') {
    const row = sampleObject(f.fields ?? []);
    if (Array.isArray(f.sample)) return f.sample;
    return [row];
  }
  if (f.sample !== undefined) return f.sample;
  switch (f.type) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'date':
      return '2026-10-21';
    case 'datetime':
      return '2026-10-21T09:30:00+08:00';
    default:
      return f.label ?? f.key;
  }
}

export function sampleObject(fields: VariableField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.key] = sampleValue(f);
  return out;
}

export function sampleDataFromVariables(groups: VariableField[]): Record<string, unknown> {
  return sampleObject(groups);
}

/** Flatten variable groups into dotted paths (lists contribute `group` and `group[].field`). */
export function variablePaths(groups: VariableField[]): Set<string> {
  const out = new Set<string>();
  const walk = (fields: VariableField[], prefix: string) => {
    for (const f of fields) {
      const p = prefix ? `${prefix}.${f.key}` : f.key;
      out.add(p);
      if (f.type === 'object') walk(f.fields ?? [], p);
      if (f.type === 'list') walk(f.fields ?? [], `${p}[]`);
    }
  };
  walk(groups, '');
  return out;
}

// ---------------------------------------------------------------------------
// Design-time validation (ED-14 subset, `validate()` API)

export interface Issue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  elementId?: string;
}

export interface ValidateOptions {
  variables?: VariableField[];
  maxPrintWidthDots?: number;
}

function normalizePath(path: string, listAliases: Map<string, string>): string | null {
  try {
    const segs = parsePathString(path).segments;
    const head = String(segs[0]);
    if (head.startsWith('$')) return null;
    const listSource = listAliases.get(head);
    const parts = [listSource ? `${listSource}[]` : head];
    for (const s of segs.slice(1)) {
      if (typeof s === 'number') parts[parts.length - 1] += '[]';
      else parts.push(s);
    }
    return parts.join('.');
  } catch {
    return null;
  }
}

export function templateStrings(el: LabelElement): string[] {
  switch (el.type) {
    case 'text':
      return [el.props.content];
    case 'barcode':
    case 'qrcode':
      return [el.props.content];
    case 'image':
      return [el.props.src];
    case 'list':
      return [el.props.truncateIndicator?.content ?? ''];
    default:
      return [];
  }
}

export function validateTemplate(t: LabelTemplate, opts: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  for (const e of validateSchema(t)) issues.push({ level: 'error', code: 'schema', message: `${e.path}：${e.message}` });
  const dpi = t.printProfile?.dpi ?? 203;
  const known = opts.variables ? variablePaths(opts.variables) : t.variableSchema?.length ? variablePaths(t.variableSchema) : null;
  if (opts.maxPrintWidthDots && mmToDots(t.page.width, dpi) > opts.maxPrintWidthDots)
    issues.push({ level: 'warning', code: 'print-width', message: `标签宽 ${t.page.width}mm 超出打印机最大打印宽度 ${((opts.maxPrintWidthDots * 25.4) / dpi).toFixed(1)}mm` });
  const m = t.page.margin ?? {};
  const check = (el: LabelElement, aliases: Map<string, string>, inList: boolean) => {
    if (!inList) {
      const b = elementBounds(el);
      if (b.x < -0.01 || b.y < -0.01 || b.x + b.w > t.page.width + 0.01 || b.y + b.h > t.page.height + 0.01)
        issues.push({ level: 'warning', code: 'out-of-bounds', message: '元素超出标签边界', elementId: el.id });
      else if (b.x < (m.left ?? 0) - 0.01 || b.y < (m.top ?? 0) - 0.01 || b.x + b.w > t.page.width - (m.right ?? 0) + 0.01 || b.y + b.h > t.page.height - (m.bottom ?? 0) + 0.01)
        issues.push({ level: 'warning', code: 'margin', message: '元素进入页边距', elementId: el.id });
    }
    if (el.type === 'text' && el.props.font.size < 8 && /[\u3400-\u9fff]/.test(el.props.content))
      issues.push({ level: 'warning', code: 'small-font', message: `字号 ${el.props.font.size}pt 偏小，203 DPI 下中文笔画可能粘连`, elementId: el.id });
    if (known) {
      for (const p of collectConditionPaths(el.visibleIf)) {
        const n = normalizePath(p, aliases);
        if (n && !known.has(n)) issues.push({ level: 'warning', code: 'variable-missing', message: `显示条件里的失效变量：${p}`, elementId: el.id });
      }
      for (const s of templateStrings(el))
        for (const p of collectPaths(s)) {
          const n = normalizePath(p, aliases);
          if (n && !known.has(n)) issues.push({ level: 'warning', code: 'variable-missing', message: `失效变量：${p}`, elementId: el.id });
        }
    }
  };
  for (const el of t.elements) {
    check(el, new Map(), false);
    if (el.type === 'list') {
      const aliases = new Map([[el.props.itemAlias ?? 'item', el.props.source]]);
      if (known && !known.has(el.props.source)) issues.push({ level: 'warning', code: 'variable-missing', message: `失效变量：${el.props.source}`, elementId: el.id });
      for (const sec of [el.props.header, el.props.row, el.props.footer]) for (const c of sec?.elements ?? []) check(c, aliases, true);
    } else if (el.type === 'stack') {
      // Stack children share the parent's scope (no item alias); bounds are relative to the stack.
      for (const c of el.props.elements ?? []) check(c, new Map(), true);
    }
  }
  return issues;
}

/** Template paths referenced anywhere (meta.requiredVariables). */
export function referencedVariables(t: LabelTemplate): string[] {
  const out = new Set<string>();
  const add = (el: LabelElement, alias?: string) => {
    for (const s of templateStrings(el))
      for (const p of collectPaths(s)) if (!p.startsWith('$') && (!alias || !p.startsWith(alias + '.'))) out.add(p);
    for (const p of collectConditionPaths(el.visibleIf)) if (!p.startsWith('$') && (!alias || !p.startsWith(alias + '.'))) out.add(p);
  };
  for (const el of t.elements) {
    add(el);
    if (el.type === 'list') {
      out.add(el.props.source);
      const alias = el.props.itemAlias ?? 'item';
      for (const sec of [el.props.header, el.props.row, el.props.footer]) for (const c of sec?.elements ?? []) add(c, alias);
    } else if (el.type === 'stack') {
      for (const c of el.props.elements ?? []) add(c);
    }
  }
  return [...out];
}
