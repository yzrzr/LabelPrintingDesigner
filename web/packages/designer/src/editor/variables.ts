import type { VariableField } from '@labelkit/core';

export interface FlatVariable {
  /** Data path; list fields use `group[].field`. */
  path: string;
  label: string;
  type: VariableField['type'];
  depth: number;
  field: VariableField;
  /** Inside a list group. */
  inList: boolean;
}

export function flattenVariables(groups: VariableField[]): FlatVariable[] {
  const out: FlatVariable[] = [];
  const walk = (fields: VariableField[], prefix: string, depth: number, inList: boolean) => {
    for (const f of fields) {
      const path = prefix ? `${prefix}.${f.key}` : f.key;
      out.push({ path, label: f.label ?? f.key, type: f.type, depth, field: f, inList });
      if (f.type === 'object') walk(f.fields ?? [], path, depth + 1, inList);
      if (f.type === 'list') walk(f.fields ?? [], `${path}[]`, depth + 1, true);
    }
  };
  walk(groups, '', 0, false);
  return out;
}

export const SYSTEM_VARIABLES: Array<{ path: string; label: string; listOnly?: boolean }> = [
  { path: '$now', label: '当前时间' },
  { path: '$page', label: '当前页' },
  { path: '$pages', label: '总页数' },
  { path: '$copy', label: '当前份数' },
  { path: '$index', label: '行号（列表内）', listOnly: true },
  { path: '$count', label: '行数（列表内）', listOnly: true },
];

export const TYPE_LABELS: Record<VariableField['type'], string> = {
  string: '文本',
  number: '数字',
  boolean: '是/否',
  date: '日期',
  datetime: '时间',
  image: '图片',
  list: '列表',
  object: '分组',
};

/** Suggested filter suffix when binding a typed variable. */
export function suggestedExpression(path: string, type: VariableField['type']): string {
  if (type === 'datetime') return `{{${path} | date('YYYY-MM-DD HH:mm')}}`;
  if (type === 'date') return `{{${path} | date('YYYY-MM-DD')}}`;
  return `{{${path}}}`;
}
