// Designer smooth display: text handed to `textSink` must keep the exact print layout.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  frameMatrix,
  LocalMask,
  placeMask,
  rasterizeGlyphs,
  renderAny,
  sampleDataFromVariables,
  type EvalScope,
  type FontRegistry,
  type LabelTemplate,
  type PageMask,
  type RenderContext,
  type Rotation,
  type TextRun,
} from '../src';
import { fixture, fixtureData, fixtureNames, fonts, images } from './helpers';

let reg: FontRegistry;
beforeAll(async () => {
  reg = await fonts();
});

function ctxFor(t: LabelTemplate, data: unknown, sink?: (r: TextRun) => void): RenderContext {
  const root = Array.isArray(data) ? data[0] : data;
  const scope: EvalScope = { data: root, system: { $now: '2026-10-21T10:00:00+08:00', $page: 1, $pages: 1, $copy: 1 } };
  const db = t.dataBinding;
  if (db?.mode === 'perItem' && db.source) {
    const items = (root as Record<string, unknown>)[db.source.split('.')[0]];
    if (Array.isArray(items)) scope.locals = { [db.itemAlias ?? 'item']: items[0] };
  }
  return { template: t, dpi: t.printProfile?.dpi ?? 203, fonts: reg, images: images(), scope, warn: () => {}, irPayloads: false, textSink: sink };
}

function toSet(m: PageMask | null): Set<string> {
  const out = new Set<string>();
  if (!m) return out;
  const cover = m.cover ?? m.ink;
  for (let j = 0; j < m.h; j++) for (let i = 0; i < m.w; i++) if (cover[j * m.w + i] && m.ink[j * m.w + i]) out.add(`${m.x + i},${m.y + j}`);
  return out;
}

/** Rasterize a run the way the printer path does and place it on the page. */
function runMask(r: TextRun): Set<string> {
  const local = new LocalMask(r.frame.w + Math.max(0, r.box.x + r.box.w - r.frame.w) - Math.min(0, r.box.x), Math.max(r.frame.h, r.box.y + r.box.h), Math.min(0, r.box.x), 0);
  const g = rasterizeGlyphs(r.glyphs, r.box.w, r.box.h);
  for (let j = 0; j < r.box.h; j++) for (let i = 0; i < r.box.w; i++) if (g[j * r.box.w + i]) local.set(r.box.x + i, r.box.y + j);
  return toSet(placeMask(local, r.frame.x0, r.frame.y0, r.frame.w, r.frame.h, r.rotation));
}

describe('smooth display text runs', () => {
  it('keep IR and line breaks identical, and glyphs rasterize back to the print mask', async () => {
    let checked = 0;
    for (const name of fixtureNames()) {
      const t = fixture(name);
      const data = fixtureData(name) ?? sampleDataFromVariables(t.variableSchema ?? []);
      for (const el of t.elements) {
        if (el.type === 'image') continue;
        const plain = renderAny(el, ctxFor(t, data), { page: 1, pages: 1, design: true });
        const runs: TextRun[] = [];
        const smooth = renderAny(el, ctxFor(t, data, (r) => runs.push(r)), { page: 1, pages: 1, design: true });
        expect(smooth.ops, `${name}/${el.id} ops`).toEqual(plain.ops);
        const textOps = plain.ops.filter((o) => o.op === 'text');
        expect(runs.length, `${name}/${el.id} runs`).toBe(textOps.length);
        runs.forEach((r, i) => expect(r.lines, `${name}/${el.id} lines`).toBe((textOps[i].lines as unknown[]).length));
        if (runs.some((r) => r.reverse)) continue;
        const merged = toSet(smooth.mask);
        for (const r of runs) for (const k of runMask(r)) merged.add(k);
        const want = toSet(plain.mask);
        expect(merged.size, `${name}/${el.id} pixels`).toBe(want.size);
        for (const k of want) expect(merged.has(k), `${name}/${el.id} ${k}`).toBe(true);
        checked += runs.length;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('frameMatrix maps local pixel centres onto placeMask pixels for every rotation', () => {
    for (const rotation of [0, 90, 180, 270] as Rotation[])
      for (const [bw, bh] of [
        [40, 12],
        [13, 30],
        [9, 9],
      ]) {
        const frame = { x0: 100, y0: 50, w: bw, h: bh };
        const [a, b, c, d, e, f] = frameMatrix(frame, rotation);
        for (const [u, v] of [
          [0, 0],
          [bw - 1, 0],
          [3, bh - 1],
          [bw - 1, bh - 1],
        ]) {
          const local = new LocalMask(bw, bh);
          local.set(u, v);
          const m = placeMask(local, frame.x0, frame.y0, bw, bh, rotation);
          const k = m.ink.indexOf(1);
          const px = m.x + (k % m.w) + 0.5;
          const py = m.y + Math.floor(k / m.w) + 0.5;
          const cu = u + 0.5;
          const cv = v + 0.5;
          expect([a * cu + c * cv + e, b * cu + d * cv + f], `${rotation} ${bw}x${bh} (${u},${v})`).toEqual([px, py]);
        }
      }
  });
});
