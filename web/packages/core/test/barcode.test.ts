import { describe, expect, it } from 'vitest';
import { CODE128_PATTERNS, CODE39_PATTERNS, code128, code128Values, code39, ean13, ean8, eanCheckDigit, elementDots, encodeQr, qrMode, upca } from '../src';

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('Code128 (layout-rules §5.1)', () => {
  it('pattern table is consistent', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.slice(0, 106).forEach((p) => expect(sum([...p].map(Number))).toBe(11));
    expect(CODE128_PATTERNS[106]).toBe('2331112');
  });

  it('shortest encoding with C, B, A preference', () => {
    expect(code128Values('123456')).toEqual([105, 12, 34, 56]);
    // two letters in B, then switch to C for 12 digits
    expect(code128Values('SO202610210001')).toEqual([104, 51, 47, 99, 20, 26, 10, 21, 0, 1]);
    // odd digit count: C for pairs, B for the rest
    expect(code128Values('12345')).toEqual([105, 12, 34, 100, 21]);
    // control chars need A
    expect(code128Values('A\tB')[0]).toBe(103);
    expect(code128Values('ab')).toEqual([104, 65, 66]);
  });

  it('AB uses 57 modules and code 102 stays 411131', () => {
    expect(sum(code128('AB').elements)).toBe(57);
    expect(CODE128_PATTERNS[102]).toBe('411131');
    expect(sum([...CODE128_PATTERNS[106]].map(Number))).toBe(13);
  });

  it('check symbol and total modules', () => {
    const enc = code128('SO202610210001');
    // 10 symbols + check (11 modules each) + stop (13)
    expect(sum(enc.elements)).toBe(11 * 11 + 13);
    expect(enc.elements.length % 2).toBe(1);
  });

  it('rejects non-ASCII', () => {
    expect(() => code128('中文')).toThrow();
    expect(() => code128('')).toThrow();
  });
});

describe('Code39 (§5.2)', () => {
  it('each pattern has three wide elements', () => {
    for (const p of Object.values(CODE39_PATTERNS)) expect([...p].filter((c) => c === 'w')).toHaveLength(3);
  });
  it('wide = max(m + 1, round(ratio × m))', () => {
    const enc = code39('ab-1');
    expect(enc.data).toBe('AB-1');
    const dots = elementDots(enc, 2, 2.5);
    expect(new Set(dots)).toEqual(new Set([2, 5]));
    expect(dots.length).toBe(6 * 9 + 5);
    expect(elementDots(enc, 1, 2)[0]).toBe(1);
    expect(Math.max(...elementDots(enc, 1, 2))).toBe(2);
  });
  it('Mod43 checksum', () => {
    expect(code39('CODE39', true).data).toBe('CODE39W');
    expect(() => code39('a*b')).toThrow();
  });
});

describe('EAN / UPC (§5.3)', () => {
  it('check digits', () => {
    expect(eanCheckDigit('690123456789')).toBe(2);
    expect(ean13('690123456789').data).toBe('6901234567892');
    expect(() => ean13('6901234567891')).toThrow(/校验位/);
    expect(() => ean13('69012345678')).toThrow();
    expect(ean8('9638507').data).toBe('96385074');
    expect(upca('03600029145').data).toBe('036000291452');
  });
  it('module counts', () => {
    expect(sum(ean13('6901234567892').elements)).toBe(95);
    expect(sum(ean8('96385074').elements)).toBe(67);
    expect(sum(upca('036000291452').elements)).toBe(95);
  });
});

describe('QR (§6)', () => {
  it('mode selection', () => {
    expect(qrMode('0123')).toBe('numeric');
    expect(qrMode('HTTPS://A.B/1')).toBe('alphanumeric');
    expect(qrMode('https://example.com')).toBe('byte');
  });
  it('minimum version, UTF-8 byte mode', () => {
    const q = encodeQr('https://example.com/o/SO202610210001', 'M');
    expect(q.version).toBe(3);
    expect(q.size).toBe(29);
    expect(q.mask).toBeGreaterThanOrEqual(0);
    // 15 UTF-8 bytes do not fit version 2-H (14 bytes)
    expect(encodeQr('中文二维码', 'H').version).toBe(3);
  });
});
