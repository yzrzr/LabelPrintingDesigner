// Template strings and P0 filters, spec/docs/expression.md.
// Hand-written restricted parser: no eval / new Function (CSP-safe).

export class ExprError extends Error {
  constructor(message: string, public readonly source?: string) {
    super(message);
    this.name = 'ExprError';
  }
}

export interface Warning {
  code: string;
  message: string;
  elementId?: string;
}

export type Literal = string | number | boolean | null;

export interface PathNode {
  kind: 'path';
  segments: Array<string | number>;
  raw: string;
}
export interface LiteralNode {
  kind: 'literal';
  value: Literal;
}
export interface FilterCall {
  name: string;
  args: Literal[];
}
export interface Pipeline {
  operand: PathNode | LiteralNode;
  filters: FilterCall[];
}
export type TemplatePart = { kind: 'text'; text: string } | { kind: 'expr'; pipeline: Pipeline; raw: string };

export interface EvalScope {
  data: unknown;
  /** Local names (list itemAlias → row item). */
  locals?: Record<string, unknown>;
  /** System variables, keys include the leading `$`. */
  system?: Record<string, unknown>;
  /** Time zone for values without an explicit offset; minutes east of UTC. Default: runtime local. */
  tzOffsetMinutes?: number;
  warn?: (w: Warning) => void;
}

// ---------------------------------------------------------------------------
// Parsing

const cache = new Map<string, TemplatePart[]>();

export function parseTemplate(src: string): TemplatePart[] {
  const hit = cache.get(src);
  if (hit) return hit;
  const parts: TemplatePart[] = [];
  let text = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '\\' && src.startsWith('{{', i + 1)) {
      text += '{{';
      i += 3;
      continue;
    }
    if (src.startsWith('{{', i)) {
      const { pipeline, end } = parsePipeline(src, i + 2);
      if (text) parts.push({ kind: 'text', text });
      text = '';
      parts.push({ kind: 'expr', pipeline, raw: src.slice(i, end) });
      i = end;
      continue;
    }
    text += src[i];
    i++;
  }
  if (text) parts.push({ kind: 'text', text });
  if (cache.size > 5000) cache.clear();
  cache.set(src, parts);
  return parts;
}

export function hasInterpolation(src: string): boolean {
  return parseTemplate(src).some((p) => p.kind === 'expr');
}

class Lexer {
  constructor(public src: string, public pos: number) {}
  skipWs() {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++;
  }
  peek(): string {
    this.skipWs();
    return this.src[this.pos] ?? '';
  }
  startsWith(s: string): boolean {
    this.skipWs();
    return this.src.startsWith(s, this.pos);
  }
  fail(msg: string): never {
    throw new ExprError(`${msg}（位置 ${this.pos}）`, this.src);
  }
  name(): string {
    this.skipWs();
    const m = /^[$A-Za-z_][A-Za-z0-9_]*/.exec(this.src.slice(this.pos));
    if (!m) this.fail('缺少名称');
    this.pos += m[0].length;
    return m[0];
  }
  literal(): Literal {
    this.skipWs();
    const c = this.src[this.pos];
    if (c === "'" || c === '"') {
      let out = '';
      let j = this.pos + 1;
      for (;;) {
        if (j >= this.src.length) this.fail('字符串未结束');
        const ch = this.src[j];
        if (ch === '\\' && (this.src[j + 1] === c || this.src[j + 1] === '\\' || this.src[j + 1] === "'" || this.src[j + 1] === '"')) {
          out += this.src[j + 1];
          j += 2;
          continue;
        }
        if (ch === c) break;
        out += ch;
        j++;
      }
      this.pos = j + 1;
      return out;
    }
    const rest = this.src.slice(this.pos);
    const num = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) {
      this.pos += num[0].length;
      return Number(num[0]);
    }
    for (const [word, value] of [['true', true], ['false', false], ['null', null]] as const) {
      if (rest.startsWith(word) && !/[A-Za-z0-9_]/.test(rest[word.length] ?? '')) {
        this.pos += word.length;
        return value;
      }
    }
    this.fail('无效的字面量');
  }
}

function parsePipeline(src: string, start: number): { pipeline: Pipeline; end: number } {
  const lx = new Lexer(src, start);
  const c = lx.peek();
  if (c === '') throw new ExprError('“{{” 缺少配对的 “}}”', src);
  let operand: PathNode | LiteralNode;
  if (/[$A-Za-z_]/.test(c)) {
    const word = /^[$A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(lx.pos))![0];
    const next = src[lx.pos + word.length] ?? '';
    if ((word === 'true' || word === 'false' || word === 'null') && next !== '.' && next !== '[') {
      operand = { kind: 'literal', value: lx.literal() };
    } else operand = parsePath(lx);
  } else {
    operand = { kind: 'literal', value: lx.literal() };
  }
  const filters: FilterCall[] = [];
  for (;;) {
    if (lx.startsWith('}}')) {
      lx.pos += 2;
      return { pipeline: { operand, filters }, end: lx.pos };
    }
    const ch = lx.peek();
    if (ch === '') throw new ExprError('“{{” 缺少配对的 “}}”', src);
    if (ch !== '|') lx.fail(`意外的字符 “${ch}”`);
    lx.pos++;
    const name = lx.name();
    if (!(name in FILTERS)) throw new ExprError(`未知过滤器 “${name}”`, src);
    const args: Literal[] = [];
    if (lx.peek() === '(') {
      lx.pos++;
      if (lx.peek() !== ')') {
        for (;;) {
          args.push(lx.literal());
          const n = lx.peek();
          if (n === ',') {
            lx.pos++;
            continue;
          }
          if (n === ')') break;
          lx.fail('过滤器参数缺少 “)”');
        }
      }
      lx.pos++;
    }
    filters.push({ name, args });
  }
}

function parsePath(lx: Lexer): PathNode {
  lx.skipWs();
  const begin = lx.pos;
  const segments: Array<string | number> = [lx.name()];
  for (;;) {
    const c = lx.src[lx.pos];
    if (c === '.') {
      lx.pos++;
      const rest = lx.src.slice(lx.pos);
      const digits = /^\d+/.exec(rest);
      if (digits) {
        segments.push(Number(digits[0]));
        lx.pos += digits[0].length;
      } else {
        const m = /^[$A-Za-z_][A-Za-z0-9_]*/.exec(rest);
        if (!m) lx.fail('路径语法错误');
        segments.push(m[0]);
        lx.pos += m[0].length;
      }
    } else if (c === '[') {
      const m = /^\[(\d+)\]/.exec(lx.src.slice(lx.pos));
      if (!m) lx.fail('下标语法错误');
      segments.push(Number(m[1]));
      lx.pos += m[0].length;
    } else break;
  }
  return { kind: 'path', segments, raw: lx.src.slice(begin, lx.pos) };
}

/** Parse a bare path such as `order.receiver.name` or `items[0].name`. */
export function parsePathString(s: string): PathNode {
  const lx = new Lexer(s, 0);
  const p = parsePath(lx);
  lx.skipWs();
  if (lx.pos !== s.length) lx.fail('路径语法错误');
  return p;
}

// ---------------------------------------------------------------------------
// Evaluation

const MISSING = Symbol('missing');

export function resolvePath(segments: Array<string | number>, scope: EvalScope): unknown | typeof MISSING {
  const [head, ...rest] = segments;
  let cur: unknown;
  if (typeof head === 'string' && scope.locals && Object.prototype.hasOwnProperty.call(scope.locals, head)) {
    cur = scope.locals[head];
  } else if (typeof head === 'string' && head.startsWith('$')) {
    if (!scope.system || !(head in scope.system)) return MISSING;
    cur = scope.system[head];
  } else {
    const root = scope.data;
    if (root === null || typeof root !== 'object' || !Object.prototype.hasOwnProperty.call(root, head)) return MISSING;
    cur = (root as Record<string, unknown>)[head as string];
  }
  for (const seg of rest) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return MISSING;
    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? seg : /^\d+$/.test(seg) ? Number(seg) : NaN;
      if (!(idx >= 0 && idx < cur.length)) return MISSING;
      cur = cur[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return MISSING;
      cur = (cur as Record<string, unknown>)[String(seg)];
    }
  }
  return cur === undefined ? MISSING : cur;
}

export function evalPipeline(p: Pipeline, scope: EvalScope, raw = ''): unknown {
  let v: unknown;
  if (p.operand.kind === 'literal') v = p.operand.value;
  else {
    const r = resolvePath(p.operand.segments, scope);
    if (r === MISSING) {
      scope.warn?.({ code: 'variable-missing', message: `变量不存在：${p.operand.raw}` });
      v = null;
    } else v = r;
  }
  for (const f of p.filters) {
    v = FILTERS[f.name](v, f.args, scope, raw);
  }
  return v;
}

export function renderTemplate(src: string | undefined, scope: EvalScope): string {
  if (!src) return '';
  const parts = parseTemplate(src);
  let out = '';
  for (const part of parts) {
    if (part.kind === 'text') out += part.text;
    else out += valueToString(evalPipeline(part.pipeline, scope, part.raw), scope);
  }
  return out;
}

export function valueToString(v: unknown, scope?: EvalScope): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return numberToString(v);
  if (typeof v === 'string') return v;
  scope?.warn?.({ code: 'variable-type', message: '对象或数组不能直接输出为文本' });
  return '';
}

/** Shortest round-trip decimal without exponent notation. */
export function numberToString(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const s = String(n);
  if (!/e/i.test(s)) return s;
  const neg = n < 0;
  const [mant, expStr] = (neg ? s.slice(1) : s).split(/e/i);
  const exp = Number(expStr);
  const [ip, fp = ''] = mant.split('.');
  const digits = ip + fp;
  const point = ip.length + exp;
  let out: string;
  if (point <= 0) out = '0.' + '0'.repeat(-point) + digits;
  else if (point >= digits.length) out = digits + '0'.repeat(point - digits.length);
  else out = digits.slice(0, point) + '.' + digits.slice(point);
  return (neg ? '-' : '') + out;
}

export function isTruthy(v: unknown): boolean {
  if (v === false || v === 0 || v === '' || v === null || v === undefined) return false;
  if (Array.isArray(v) && v.length === 0) return false;
  if (typeof v === 'number' && Number.isNaN(v)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// visibleIf conditions (expression.md §5). go/internal/expr/condition.go is the same.

type CompareOp = '==' | '!=' | '>' | '>=' | '<' | '<=';

export type ConditionNode =
  | { kind: 'literal'; value: Literal }
  | { kind: 'path'; path: PathNode }
  | { kind: 'pipeline'; pipeline: Pipeline; raw: string }
  | { kind: 'not'; operand: ConditionNode }
  | { kind: 'and' | 'or'; left: ConditionNode; right: ConditionNode }
  | { kind: 'compare'; op: CompareOp; left: ConditionNode; right: ConditionNode };

type CondToken =
  | { kind: 'op'; text: string; at: number }
  | { kind: 'literal'; value: Literal; at: number }
  | { kind: 'path'; path: PathNode; at: number }
  | { kind: 'pipeline'; pipeline: Pipeline; raw: string; at: number }
  | { kind: 'end'; at: number };

const COND_OPERATORS = ['&&', '||', '==', '!=', '>=', '<=', '>', '<', '!', '(', ')'];
const COMPARE_OPS = new Set(['==', '!=', '>', '>=', '<', '<=']);
const COND_NUMBER = /-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const NUMERIC_TEXT = /^[ \t\n\r]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\r]*$/;
const condCache = new Map<string, ConditionNode | ExprError>();

/** Parse a visibleIf expression. Throws ExprError on bad syntax. Empty input is not allowed. */
export function parseCondition(src: string): ConditionNode {
  const hit = condCache.get(src);
  if (hit instanceof ExprError) throw hit;
  if (hit) return hit;
  let result: ConditionNode | ExprError;
  try {
    result = parseConditionUncached(src);
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    result = e;
  }
  if (condCache.size > 2000) condCache.clear();
  condCache.set(src, result);
  if (result instanceof ExprError) throw result;
  return result;
}

/** Message for the designer when visibleIf cannot be parsed; null when it is fine or empty. */
export function conditionProblem(src: string | undefined): string | null {
  if (src === undefined || src.trim() === '') return null;
  try {
    parseCondition(src);
    return null;
  } catch (e) {
    return e instanceof ExprError ? e.message : String(e);
  }
}

/**
 * visibleIf. Empty is true. Bad syntax shows the element and warns `feature-unsupported`.
 * Variable lookups inside the condition never warn: a missing path is null.
 */
export function evalVisibleIf(expr: string | undefined, scope: EvalScope): boolean {
  if (expr === undefined || expr.trim() === '') return true;
  let node: ConditionNode;
  try {
    node = parseCondition(expr);
  } catch (e) {
    scope.warn?.({ code: 'feature-unsupported', message: `visibleIf 写法不对，按显示处理：${e instanceof Error ? e.message : String(e)}` });
    return true;
  }
  return isTruthy(evalCondition(node, { ...scope, warn: undefined }));
}

/** Variable paths a visibleIf reads, including those inside `{{ }}` operands. Bad syntax gives []. */
export function collectConditionPaths(src: string | undefined): string[] {
  if (!src || !src.trim()) return [];
  let node: ConditionNode;
  try {
    node = parseCondition(src);
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (n: ConditionNode) => {
    if (n.kind === 'path') out.push(n.path.raw);
    else if (n.kind === 'pipeline' && n.pipeline.operand.kind === 'path') out.push(n.pipeline.operand.raw);
    else if (n.kind === 'not') walk(n.operand);
    else if (n.kind === 'and' || n.kind === 'or' || n.kind === 'compare') {
      walk(n.left);
      walk(n.right);
    }
  };
  walk(node);
  return out;
}

function parseConditionUncached(src: string): ConditionNode {
  const tokens = tokenizeCondition(src);
  let i = 0;
  const peek = () => tokens[i];
  const isOp = (text: string) => {
    const t = peek();
    return t.kind === 'op' && t.text === text;
  };
  const fail = (msg: string): never => {
    throw new ExprError(`${msg}（位置 ${peek().at}）`, src);
  };
  const or = (): ConditionNode => {
    let left = and();
    while (isOp('||')) {
      i++;
      left = { kind: 'or', left, right: and() };
    }
    return left;
  };
  const and = (): ConditionNode => {
    let left = compare();
    while (isOp('&&')) {
      i++;
      left = { kind: 'and', left, right: compare() };
    }
    return left;
  };
  const compare = (): ConditionNode => {
    const left = unary();
    const t = peek();
    if (t.kind !== 'op' || !COMPARE_OPS.has(t.text)) return left;
    i++;
    const right = unary();
    const n = peek();
    if (n.kind === 'op' && COMPARE_OPS.has(n.text)) fail('比较不能连着写，请用 && 连接');
    return { kind: 'compare', op: t.text as CompareOp, left, right };
  };
  const unary = (): ConditionNode => {
    if (isOp('!')) {
      i++;
      return { kind: 'not', operand: unary() };
    }
    return primary();
  };
  const primary = (): ConditionNode => {
    const t = peek();
    switch (t.kind) {
      case 'literal':
        i++;
        return { kind: 'literal', value: t.value };
      case 'path':
        i++;
        return { kind: 'path', path: t.path };
      case 'pipeline':
        i++;
        return { kind: 'pipeline', pipeline: t.pipeline, raw: t.raw };
      case 'end':
        return fail('表达式不完整');
      case 'op':
        if (t.text !== '(') return fail(`这里不能是 “${t.text}”`);
        i++;
        {
          const inner = or();
          if (!isOp(')')) fail('缺少 “)”');
          i++;
          return inner;
        }
    }
  };
  const node = or();
  if (peek().kind !== 'end') fail('多出了内容，条件之间请用 && 或 || 连接');
  return node;
}

function tokenizeCondition(src: string): CondToken[] {
  const out: CondToken[] = [];
  let i = 0;
  const fail = (msg: string, at: number): never => {
    throw new ExprError(`${msg}（位置 ${at}）`, src);
  };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    const at = i;
    if (src.startsWith('{{', i)) {
      const { pipeline, end } = parsePipeline(src, i + 2);
      out.push({ kind: 'pipeline', pipeline, raw: src.slice(i, end), at });
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let text = '';
      let j = i + 1;
      for (;;) {
        if (j >= src.length) fail('字符串未结束', at);
        const ch = src[j];
        if (ch === '\\' && (src[j + 1] === "'" || src[j + 1] === '"' || src[j + 1] === '\\')) {
          text += src[j + 1];
          j += 2;
          continue;
        }
        if (ch === c) break;
        text += ch;
        j++;
      }
      out.push({ kind: 'literal', value: text, at });
      i = j + 1;
      continue;
    }
    const op = COND_OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      out.push({ kind: 'op', text: op, at });
      i += op.length;
      continue;
    }
    COND_NUMBER.lastIndex = i;
    const num = COND_NUMBER.exec(src);
    if (num) {
      const next = src[i + num[0].length] ?? '';
      if (/[A-Za-z0-9_$.]/.test(next)) fail(`无效的数字 “${num[0]}${next}”`, at);
      out.push({ kind: 'literal', value: Number(num[0]), at });
      i += num[0].length;
      continue;
    }
    if (/[$A-Za-z_]/.test(c)) {
      const word = /^[$A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))![0];
      const next = src[i + word.length] ?? '';
      if ((word === 'true' || word === 'false' || word === 'null') && next !== '.' && next !== '[') {
        out.push({ kind: 'literal', value: word === 'true' ? true : word === 'false' ? false : null, at });
        i += word.length;
        continue;
      }
      const lx = new Lexer(src, i);
      const path = parsePath(lx);
      out.push({ kind: 'path', path, at });
      i = lx.pos;
      continue;
    }
    if (c === '=') fail('判断相等请写 ==', at);
    if (c === '&' || c === '|') fail('并且写 &&，或者写 ||', at);
    fail(`意外的字符 “${String.fromCodePoint(src.codePointAt(i)!)}”`, at);
  }
  out.push({ kind: 'end', at: src.length });
  return out;
}

function evalCondition(node: ConditionNode, scope: EvalScope): unknown {
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'path': {
      const r = resolvePath(node.path.segments, scope);
      return r === MISSING ? null : r;
    }
    case 'pipeline':
      return evalPipeline(node.pipeline, scope, node.raw);
    case 'not':
      return !isTruthy(evalCondition(node.operand, scope));
    case 'and':
      return isTruthy(evalCondition(node.left, scope)) && isTruthy(evalCondition(node.right, scope));
    case 'or':
      return isTruthy(evalCondition(node.left, scope)) || isTruthy(evalCondition(node.right, scope));
    case 'compare':
      return compareValues(node.op, evalCondition(node.left, scope), evalCondition(node.right, scope));
  }
}

/**
 * Comparison rules (expression.md §5):
 * - A boolean on either side: compare truthiness, so `x == false` is `!x`.
 * - null / missing on either side: equal only when both are; ordering is false.
 * - == / != with a number on either side: the other side must be a number or a numeric string; else unequal.
 *   Two strings compare exactly.
 * - > >= < <=: numeric when both sides are numbers or numeric strings; code point order when both are strings; else false.
 */
function compareValues(op: CompareOp, a: unknown, b: unknown): boolean {
  if (op === '==' || op === '!=') {
    const eq = looseEqual(a, b);
    return op === '==' ? eq : !eq;
  }
  const o = ordering(a, b);
  if (o === null) return false;
  if (op === '>') return o > 0;
  if (op === '>=') return o >= 0;
  if (op === '<') return o < 0;
  return o <= 0;
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'boolean' || typeof b === 'boolean') return isTruthy(a) === isTruthy(b);
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an || bn) return an && bn;
  if (typeof a === 'number' || typeof b === 'number') {
    const x = condNumber(a);
    const y = condNumber(b);
    return x !== null && y !== null && x === y;
  }
  return typeof a === 'string' && typeof b === 'string' && a === b;
}

function ordering(a: unknown, b: unknown): number | null {
  const x = condNumber(a);
  const y = condNumber(b);
  if (x !== null && y !== null) return x === y ? 0 : x < y ? -1 : 1;
  if (typeof a === 'string' && typeof b === 'string') return compareCodePoints(a, b);
  return null;
}

function condNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && NUMERIC_TEXT.test(v)) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Code point order, the same as Go's byte-wise comparison of UTF-8 strings. */
function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(j)!;
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

/** Collect variable paths referenced by a template string (for validation / requiredVariables). */
export function collectPaths(src: string | undefined): string[] {
  if (!src) return [];
  try {
    return parseTemplate(src)
      .filter((p): p is Extract<TemplatePart, { kind: 'expr' }> => p.kind === 'expr')
      .map((p) => (p.pipeline.operand.kind === 'path' ? p.pipeline.operand.raw : null))
      .filter((x): x is string => !!x);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Filters

type FilterFn = (v: unknown, args: Literal[], scope: EvalScope, raw: string) => unknown;

const MAX_FILTER_INT = 2_147_483_647;

/** Finite number, or a string Go's ParseFloat accepts. Empty, NaN and Inf are rejected. */
function toFloat(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s === '' || /x/i.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function numberWarnCode(v: unknown): 'filter-input' | 'filter-type' {
  return typeof v === 'string' || typeof v === 'number' ? 'filter-input' : 'filter-type';
}

/** Integer filter argument. Missing → def. Wrong type → filter-type. Out of int32 → filter-input. */
function argInt(args: Literal[], i: number, def: number, scope: EvalScope): { n: number; ok: boolean } {
  if (i >= args.length || args[i] == null) return { n: def, ok: false };
  const v = args[i];
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v > MAX_FILTER_INT || v < -MAX_FILTER_INT) {
      scope.warn?.({ code: 'filter-input', message: '整数参数超出范围' });
      return { n: def, ok: false };
    }
    return { n: Math.trunc(v), ok: true };
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^-?[0-9]+$/.test(s)) {
      scope.warn?.({ code: 'filter-input', message: `整数参数无效：${s}` });
      return { n: def, ok: false };
    }
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n > MAX_FILTER_INT || n < -MAX_FILTER_INT) {
      scope.warn?.({ code: 'filter-input', message: `整数参数无效：${s}` });
      return { n: def, ok: false };
    }
    return { n, ok: true };
  }
  scope.warn?.({ code: 'filter-type', message: '整数参数类型不对' });
  return { n: def, ok: false };
}

function decimals(args: Literal[], i: number, def: number, scope: EvalScope): number {
  const { n } = argInt(args, i, def, scope);
  if (n < 0) {
    scope.warn?.({ code: 'filter-input', message: `小数位 ${n} 已夹到 0` });
    return 0;
  }
  if (n > 20) {
    scope.warn?.({ code: 'filter-input', message: `小数位 ${n} 已夹到 20` });
    return 20;
  }
  return n;
}

/** Empty fill uses def; more than one code point keeps the first. */
function fillChar(args: Literal[], i: number, def: string): string {
  if (i >= args.length || args[i] == null) return def;
  const s = String(args[i]);
  if (s === '') return def;
  return Array.from(s)[0] || def;
}

function str(v: unknown): string {
  return valueToString(v);
}

function codePoints(s: string): string[] {
  return Array.from(s);
}

/** Decimal rounding (half away from zero) on the shortest decimal representation. */
export function formatFixed(n: number, decimals: number, sep = ''): string {
  decimals = Math.max(0, Math.min(20, Math.trunc(decimals)));
  const neg = n < 0;
  const s = numberToString(Math.abs(n));
  let [ip, fp = ''] = s.split('.');
  if (fp.length > decimals) {
    const roundUp = fp.charCodeAt(decimals) - 48 >= 5;
    fp = fp.slice(0, decimals);
    if (roundUp) {
      const digits = (ip + fp).split('').map(Number);
      let i = digits.length - 1;
      while (i >= 0) {
        if (digits[i] === 9) {
          digits[i] = 0;
          i--;
        } else {
          digits[i]++;
          break;
        }
      }
      let all = digits.join('');
      if (i < 0) all = '1' + all;
      ip = all.slice(0, all.length - decimals);
      fp = all.slice(all.length - decimals);
    }
  } else fp = fp.padEnd(decimals, '0');
  if (sep) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const body = decimals > 0 ? `${ip}.${fp}` : ip;
  const isZero = /^[0.,]*$/.test(body.replace(new RegExp(escapeRe(sep), 'g'), ''));
  return neg && !isZero ? '-' + body : body;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const FILTERS: Record<string, FilterFn> = {
  number: (v, args, scope) => {
    const n = toFloat(v);
    if (n === null) {
      if (v !== null && v !== undefined) scope.warn?.({ code: numberWarnCode(v), message: `number 需要数字：${str(v)}` });
      return v;
    }
    return formatFixed(n, decimals(args, 0, 0, scope), args[1] == null ? '' : String(args[1]));
  },
  currency: (v, args, scope) => {
    const n = toFloat(v);
    if (n === null) {
      if (v !== null && v !== undefined) scope.warn?.({ code: numberWarnCode(v), message: `currency 需要数字：${str(v)}` });
      return v;
    }
    const symbol = args[0] == null ? '¥' : String(args[0]);
    const body = formatFixed(Math.abs(n), decimals(args, 1, 2, scope));
    const neg = n < 0 && !/^[0.]*$/.test(body);
    return (neg ? '-' : '') + symbol + body;
  },
  date: (v, a, scope) => {
    if (v === null || v === undefined || v === '') return v === '' ? '' : v;
    const d = parseDate(v, scope);
    if (!d) {
      scope.warn?.({ code: numberWarnCode(v), message: `date 无法解析：${str(v)}` });
      return v;
    }
    return formatDate(d, a[0] == null ? 'YYYY-MM-DD HH:mm:ss' : String(a[0]));
  },
  default: (v, a) => (v === null || v === undefined || v === '' ? a[0] ?? '' : v),
  upper: (v) => str(v).toUpperCase(),
  lower: (v) => str(v).toLowerCase(),
  trim: (v) => str(v).trim(),
  substr: (v, a, scope) => {
    const cps = codePoints(str(v));
    let start = argInt(a, 0, 0, scope).n;
    if (start < 0) start = 0;
    if (start > cps.length) return '';
    const len = argInt(a, 1, 0, scope);
    let end = cps.length;
    if (len.ok) {
      const n = len.n < 0 ? 0 : len.n;
      end = start + n;
      if (end > cps.length) end = cps.length;
    }
    return cps.slice(start, end).join('');
  },
  pad: (v, a, scope) => {
    const s = str(v);
    let n = argInt(a, 0, 0, scope).n;
    if (n < 0) n = 0;
    if (n > 1000) {
      scope.warn?.({ code: 'filter-input', message: `pad 长度 ${n} 已夹到 1000` });
      n = 1000;
    }
    const ch = fillChar(a, 1, '0');
    const cps = codePoints(s);
    if (cps.length >= n) return s;
    return ch.repeat(n - cps.length) + s;
  },
  mask: (v, a, scope) => {
    const cps = codePoints(str(v));
    let ks = argInt(a, 0, 3, scope).n;
    let ke = argInt(a, 1, 4, scope).n;
    if (ks < 0) ks = 0;
    if (ke < 0) ke = 0;
    if (ks > cps.length) ks = cps.length;
    if (ke > cps.length) ke = cps.length;
    const ch = fillChar(a, 2, '*');
    if (cps.length <= ks + ke) return cps.join('');
    return cps.slice(0, ks).join('') + ch.repeat(cps.length - ks - ke) + cps.slice(cps.length - ke).join('');
  },
  replace: (v, a) => {
    const from = a[0] == null ? '' : String(a[0]);
    const to = a[1] == null ? '' : String(a[1]);
    const s = str(v);
    return from === '' ? s : s.split(from).join(to);
  },
};

// ---------------------------------------------------------------------------
// Dates

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function parseDate(v: unknown, scope: Pick<EvalScope, 'tzOffsetMinutes'> = {}): WallTime | null {
  if (typeof v === 'number' && Number.isFinite(v)) return fromEpoch(v, scope.tzOffsetMinutes);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/i.exec(s);
  if (!m) return null;
  const wall: WallTime = {
    year: +m[1],
    month: +m[2],
    day: +m[3],
    hour: m[4] ? +m[4] : 0,
    minute: m[5] ? +m[5] : 0,
    second: m[6] ? +m[6] : 0,
  };
  if (wall.hour > 23 || wall.minute > 59 || wall.second > 60 || !calendarDate(wall.year, wall.month, wall.day)) return null;
  // With an explicit zone the wall time in that zone is used as-is; without one it is local wall time.
  return wall;
}

function calendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function fromEpoch(ms: number, tz?: number): WallTime {
  const d = new Date(ms);
  if (tz === undefined) {
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
    };
  }
  const u = new Date(ms + tz * 60000);
  return {
    year: u.getUTCFullYear(),
    month: u.getUTCMonth() + 1,
    day: u.getUTCDate(),
    hour: u.getUTCHours(),
    minute: u.getUTCMinutes(),
    second: u.getUTCSeconds(),
  };
}

const DATE_TOKENS = ['YYYY', 'YY', 'MM', 'M', 'DD', 'D', 'HH', 'H', 'mm', 'm', 'ss', 's'];

export function formatDate(d: WallTime, fmt: string): string {
  let out = '';
  let i = 0;
  const p2 = (n: number) => String(n).padStart(2, '0');
  while (i < fmt.length) {
    const tok = DATE_TOKENS.find((t) => fmt.startsWith(t, i));
    if (!tok) {
      out += fmt[i++];
      continue;
    }
    i += tok.length;
    switch (tok) {
      case 'YYYY': out += String(d.year).padStart(4, '0'); break;
      case 'YY': out += p2(d.year % 100); break;
      case 'MM': out += p2(d.month); break;
      case 'M': out += String(d.month); break;
      case 'DD': out += p2(d.day); break;
      case 'D': out += String(d.day); break;
      case 'HH': out += p2(d.hour); break;
      case 'H': out += String(d.hour); break;
      case 'mm': out += p2(d.minute); break;
      case 'm': out += String(d.minute); break;
      case 'ss': out += p2(d.second); break;
      case 's': out += String(d.second); break;
    }
  }
  return out;
}

/** RFC 3339 string of an instant in the given offset (or runtime local zone). */
export function toRfc3339(date: Date, tzOffsetMinutes?: number): string {
  const tz = tzOffsetMinutes ?? -date.getTimezoneOffset();
  const w = fromEpoch(date.getTime(), tz);
  const p2 = (n: number) => String(n).padStart(2, '0');
  const sign = tz >= 0 ? '+' : '-';
  const a = Math.abs(tz);
  return `${w.year}-${p2(w.month)}-${p2(w.day)}T${p2(w.hour)}:${p2(w.minute)}:${p2(w.second)}${sign}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}
