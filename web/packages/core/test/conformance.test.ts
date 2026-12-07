// M6 consistency gate: TS output must match the Go-rendered baselines in spec/fixtures exactly
// (IR identical, bitmaps pixel-identical). spec/docs/layout-rules.md §10.
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { createTemplate, evalVisibleIf, FontRegistry, renderLabel, renderLabelSync, renderTemplate, type LabelTemplate, type Warning } from '../src';
import { FIXTURES, fixtureNames, fonts, images } from './helpers';

const NOW = '2026-10-21T10:00:00+08:00';
const TZ = 480;

interface Case {
  name: string;
  suffix: string;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const name of fixtureNames()) {
    for (const f of fs.readdirSync(path.join(FIXTURES, name))) {
      const m = /^expected(.*)\.ir\.json$/.exec(f);
      if (m) out.push({ name, suffix: m[1] });
    }
  }
  return out.sort((a, b) => `${a.name}${a.suffix}`.localeCompare(`${b.name}${b.suffix}`));
}

/** Omitted fields and their zero values (0 / false / "" / []) are equivalent. */
function isZero(v: unknown): boolean {
  return v === undefined || v === null || v === 0 || v === false || v === '' || (Array.isArray(v) && v.length === 0);
}

/** Exact comparison (floats bit-for-bit); returns the paths that differ. */
function diff(a: unknown, b: unknown, at: string, out: string[]) {
  if (out.length > 20) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${at}: length ${a.length} ≠ ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${at}[${i}]`, out);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
      if (isZero(ra[k]) && isZero(rb[k])) continue;
      diff(ra[k], rb[k], `${at}.${k}`, out);
    }
    return;
  }
  if (!Object.is(a, b) && !(isZero(a) && isZero(b))) out.push(`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

function warningSet(ws: Array<{ code: string; elementId?: string }>): string[] {
  return [...new Set(ws.map((w) => `${w.code}:${w.elementId ?? ''}`))].sort();
}

function readPng(file: string): { w: number; h: number; bits: Uint8Array } {
  const png = PNG.sync.read(fs.readFileSync(file));
  const bits = new Uint8Array(png.width * png.height);
  for (let i = 0; i < bits.length; i++) bits[i] = png.data[i * 4] < 128 ? 1 : 0;
  return { w: png.width, h: png.height, bits };
}

describe('expression cases (spec/fixtures/expr-cases.json)', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expr-cases.json'), 'utf8')) as {
    cases: Array<{
      name: string;
      kind?: string;
      template?: string;
      data?: unknown;
      output?: string;
      input?: string;
      copies?: number;
      error?: string;
      items?: unknown;
      outputs?: string[];
      visible?: boolean;
      warnings: string[];
    }>;
  };

  for (const c of doc.cases) {
    it(c.name, async () => {
      const warnings: string[] = [];
      const warn = (w: Warning) => warnings.push(w.code);
      if (c.kind === 'visibleIf') {
        expect(evalVisibleIf(c.template, { data: c.data ?? {}, system: { $now: NOW }, tzOffsetMinutes: TZ, warn })).toBe(c.visible);
        expect(warnings).toEqual(c.warnings);
        return;
      }
      if (c.kind === 'copies') {
        const t = createTemplate({ width: 20, height: 15 });
        t.dataBinding = { copies: c.input ?? '' };
        const out = await renderLabel(t, {}, { fonts: new FontRegistry(), now: NOW, tzOffsetMinutes: TZ });
        expect(out.warnings.map((w) => w.code)).toEqual(c.warnings);
        if (c.error) {
          expect(out.pages).toEqual([]);
          expect(out.errors.map((e) => e.code)).toEqual([c.error]);
          return;
        }
        expect(out.errors).toEqual([]);
        expect(out.pages).toHaveLength(1);
        expect(out.pages[0].copies).toBe(c.copies);
        return;
      }
      if (c.kind === 'perItem') {
        const items = c.items;
        if (!Array.isArray(items)) {
          const t = createTemplate({ width: 40, height: 30 });
          t.dataBinding = { mode: 'perItem', source: 'items', itemAlias: 'item' };
          const out = renderLabelSync(t, { items }, { fonts: new FontRegistry(), now: NOW, tzOffsetMinutes: TZ });
          expect(out.pages).toHaveLength(0);
          expect(out.warnings.map((w) => w.code)).toEqual(c.warnings);
          return;
        }
        const outputs = items.map((item, i) =>
          renderTemplate(c.template ?? '', {
            data: {},
            locals: { item },
            system: { $now: NOW, $index: i + 1, $count: items.length },
            tzOffsetMinutes: TZ,
            warn,
          }),
        );
        expect(outputs).toEqual(c.outputs);
        expect(warnings).toEqual(c.warnings);
        return;
      }
      const output = renderTemplate(c.template ?? '', { data: c.data ?? {}, system: { $now: NOW }, tzOffsetMinutes: TZ, warn });
      expect(output).toBe(c.output);
      expect(warnings).toEqual(c.warnings);
    });
  }
});

describe('M6 consistency with Go baselines', () => {
  const all = cases();

  it('has baselines for every fixture', () => {
    expect(new Set(all.map((c) => c.name))).toEqual(new Set(fixtureNames()));
  });

  for (const c of all) {
    it(`${c.name}${c.suffix || ''}: IR identical, bitmap pixel-identical`, async () => {
      const dir = path.join(FIXTURES, c.name);
      const t = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8')) as LabelTemplate;
      const dataFile = path.join(dir, `data${c.suffix}.json`);
      const data = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : {};
      const expected = JSON.parse(fs.readFileSync(path.join(dir, `expected${c.suffix}.ir.json`), 'utf8'));

      const out = await renderLabel(t, data, { fonts: await fonts(), images: images(), now: NOW, tzOffsetMinutes: TZ });
      expect(out.errors).toEqual([]);

      const { warnings: irWarnings, ...ir } = out.ir as unknown as { warnings: Array<{ code: string; elementId?: string }> } & Record<string, unknown>;
      const { warnings: expWarnings, ...exp } = expected;
      const d: string[] = [];
      diff(ir, exp, 'ir', d);
      expect(d, 'IR differences').toEqual([]);
      expect(warningSet(irWarnings), 'warnings').toEqual(warningSet(expWarnings));

      expect(out.pages.length).toBe(expected.pages.length);
      out.pages.forEach((page, i) => {
        const file = path.join(dir, out.pages.length > 1 ? `expected${c.suffix}-p${i + 1}.png` : `expected${c.suffix}.png`);
        const png = readPng(file);
        expect([png.w, png.h]).toEqual([out.widthDots, out.heightDots]);
        let n = 0;
        let first = -1;
        for (let k = 0; k < png.bits.length; k++)
          if (png.bits[k] !== page.bitmap[k]) {
            n++;
            if (first < 0) first = k;
          }
        expect(n, `page ${i + 1}: ${n} pixels differ, first at (${first % png.w}, ${Math.floor(first / png.w)})`).toBe(0);
      });
    });
  }
});
