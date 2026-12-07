import { describe, expect, it } from 'vitest';
import { collectConditionPaths, conditionProblem, evalVisibleIf, ExprError, formatFixed, numberToString, parseTemplate, renderTemplate, type Warning } from '../src';

const data = {
  order: { orderNo: 'SO202610210001', totalAmount: 1234.5, isUrgent: true, createdAt: '2026-10-21T09:30:05+08:00', receiver: { phone: '13812345678', name: '张三' } },
  items: [{ name: '无线鼠标', qty: 2, price: 99.5 }],
  zero: 0,
  empty: '',
  list: [],
};
const r = (s: string, extra: Partial<Parameters<typeof renderTemplate>[1]> = {}) => renderTemplate(s, { data, ...extra });

describe('template strings (expression.md §1–§3)', () => {
  it('fixed text and interpolation', () => {
    expect(r('固定文本')).toBe('固定文本');
    expect(r('订单号：{{order.orderNo}}')).toBe('订单号：SO202610210001');
    expect(r('{{ order.receiver.name }}/{{items[0].name}}/{{items.0.qty}}')).toBe('张三/无线鼠标/2');
  });

  it('escapes \\{{ and keeps other backslashes', () => {
    expect(r('\\{{order.orderNo}} \\n')).toBe('{{order.orderNo}} \\n');
  });

  it('value to string', () => {
    expect(r('{{order.isUrgent}}|{{zero}}|{{items[0].price}}')).toBe('true|0|99.5');
    expect(numberToString(1e21)).toBe('1000000000000000000000');
    expect(numberToString(1e-7)).toBe('0.0000001');
    expect(numberToString(0.1)).toBe('0.1');
  });

  it('missing variables give empty string and a warning', () => {
    const ws: Warning[] = [];
    expect(r('[{{order.nope}}]', { warn: (w) => ws.push(w) })).toBe('[]');
    expect(ws[0].code).toBe('variable-missing');
  });

  it('scopes: alias → system → data', () => {
    expect(r('{{item.name}} {{$index}}/{{$count}}', { locals: { item: { name: 'A' } }, system: { $index: 2, $count: 5 } })).toBe('A 2/5');
  });

  it('syntax errors throw', () => {
    expect(() => parseTemplate('{{order.orderNo')).toThrow(ExprError);
    expect(() => parseTemplate('{{order.orderNo | nope}}')).toThrow(/未知过滤器/);
    expect(() => parseTemplate('{{order. }}')).toThrow(ExprError);
    expect(() => parseTemplate("{{ x | pad(4, '0' }}")).toThrow(ExprError);
  });
});

describe('filters (expression.md §4)', () => {
  it('number / currency', () => {
    expect(r("{{order.totalAmount | number(2, ',')}}")).toBe('1,234.50');
    expect(r("{{items[0].price | currency('¥', 2)}}")).toBe('¥99.50');
    expect(r('{{ -1 | currency }}')).toBe('-¥1.00');
    expect(formatFixed(1.005, 2)).toBe('1.01');
    expect(formatFixed(2.5, 0)).toBe('3');
    expect(formatFixed(-2.5, 0)).toBe('-3');
    expect(formatFixed(999.995, 2)).toBe('1000.00');
    expect(formatFixed(-0.001, 2)).toBe('0.00');
    expect(r("{{ '12.5' | number(1) }}")).toBe('12.5');
    expect(r("{{ 'abc' | number(1) }}")).toBe('abc');
  });

  it('date', () => {
    expect(r("{{order.createdAt | date('MM-DD HH:mm')}}")).toBe('10-21 09:30');
    expect(r('{{order.createdAt | date}}')).toBe('2026-10-21 09:30:05');
    expect(r("{{ '2026-01-05' | date('YY/M/D H:m:s') }}")).toBe('26/1/5 0:0:0');
    expect(renderTemplate("{{ 0 | date('YYYY-MM-DD HH:mm') }}", { data: {}, tzOffsetMinutes: 480 })).toBe('1970-01-01 08:00');
  });

  it('string filters', () => {
    expect(r('{{order.receiver.phone | mask(3, 4)}}')).toBe('138****5678');
    expect(r('{{ 7 | pad(4) }}')).toBe('0007');
    expect(r("{{ 'abc' | upper }}{{ 'DEF' | lower }}[{{ '  x ' | trim }}]")).toBe('ABCdef[x]');
    expect(r("{{ '中文字符串测试' | substr(1, 3) }}")).toBe('文字符');
    expect(r("{{ 'a-b-c' | replace('-', '/') }}")).toBe('a/b/c');
    expect(r("{{ empty | default('-') }}{{ nope | default('无') }}")).toBe('-无');
    expect(r("{{ 'ab' | mask(1, 1) }}")).toBe('ab');
  });
});

describe('visibleIf (expression.md §5)', () => {
  const v = (e: string, ws: Warning[] = []) => evalVisibleIf(e, { data, warn: (w) => ws.push(w) });
  it('path and !path', () => {
    expect(v('order.isUrgent')).toBe(true);
    expect(v('!order.isUrgent')).toBe(false);
    expect(v('zero')).toBe(false);
    expect(v('empty')).toBe(false);
    expect(v('list')).toBe(false);
    expect(v('missing.path')).toBe(false);
    expect(v('! missing')).toBe(true);
  });
  it('comparisons and logic', () => {
    const ws: Warning[] = [];
    expect(v('order.isUrgent && zero == 0', ws)).toBe(true);
    expect(v('!order.isUrgent || missing != null', ws)).toBe(false);
    expect(ws).toEqual([]);
  });
  it('bad syntax shows and warns', () => {
    const ws: Warning[] = [];
    expect(v('order.isUrgent = 1', ws)).toBe(true);
    expect(ws[0].code).toBe('feature-unsupported');
    expect(ws[0].message).toContain('==');
  });
  it('conditionProblem and collectConditionPaths', () => {
    expect(conditionProblem('')).toBeNull();
    expect(conditionProblem("a.b != 'x' && (c > 1 || !d)")).toBeNull();
    expect(conditionProblem('a &')).toContain('&&');
    expect(conditionProblem('(a')).toContain(')');
    expect(collectConditionPaths("order.a == 'x' && {{order.b | upper}} != '' || !$index")).toEqual(['order.a', 'order.b', '$index']);
    expect(collectConditionPaths('a =')).toEqual([]);
  });
});
