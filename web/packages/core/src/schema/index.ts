import validateGenerated from './validate-template.generated.js';

export interface SchemaError {
  path: string;
  message: string;
}

interface AjvError {
  instancePath: string;
  keyword: string;
  message?: string;
  params?: Record<string, unknown>;
}

const validateFn = validateGenerated as ((data: unknown) => boolean) & { errors?: AjvError[] | null };

/** Validate against spec/schema/label-template-1.0.json. */
export function validateSchema(data: unknown): SchemaError[] {
  if (validateFn(data)) return [];
  return schemaErrors(validateFn.errors ?? []);
}

/** Ajv errors → deduplicated, localized messages. */
export function schemaErrors(raw: unknown[]): SchemaError[] {
  // `if` errors only repeat the failing `then` branch.
  const errors = (raw as AjvError[]).filter((e) => e.keyword !== 'if');
  const seen = new Set<string>();
  const out: SchemaError[] = [];
  for (const e of errors) {
    const msg = describe(e);
    const key = e.instancePath + msg;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: e.instancePath || '/', message: msg });
  }
  return out;
}

function describe(e: AjvError): string {
  const p = e.params ?? {};
  switch (e.keyword) {
    case 'required':
      return `缺少必填字段 ${String(p.missingProperty)}`;
    case 'enum':
      return `取值必须是 ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(' / ')} 之一`;
    case 'const':
      return `取值必须是 ${JSON.stringify(p.allowedValue)}`;
    case 'type':
      return `类型应为 ${String(p.type)}`;
    case 'minimum':
    case 'maximum':
    case 'exclusiveMinimum':
    case 'exclusiveMaximum':
      return `数值超出范围（${e.keyword} ${String(p.limit)}）`;
    case 'pattern':
      return `格式不正确（${String(p.pattern)}）`;
    case 'maxLength':
      return `长度不能超过 ${String(p.limit)}`;
    case 'minLength':
      return `长度不能少于 ${String(p.limit)}`;
    case 'format':
      return `格式应为 ${String(p.format)}`;
    default:
      return e.message ?? e.keyword;
  }
}
