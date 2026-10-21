import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFontData } from '../src';
import { REPO } from './helpers';

// A TrueType (glyf) font registered by the example host; SourceHanSans is CFF.
const file = path.join(REPO, 'examples/host-backend/fonts/JetBrainsMono-Regular.ttf');

describe('TrueType outlines match golang.org/x/image/font/sfnt', () => {
  const buf = fs.readFileSync(file);
  const face = parseFontData(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, 'JetBrainsMono', 400, false);

  it('uses integer font units (implicit on-curve points are truncated midpoints)', () => {
    let quads = 0;
    for (const ch of 'aOS8@&gÅéŒ') {
      const cmds = face.outline(ch.codePointAt(0)!);
      expect(cmds.length).toBeGreaterThan(0);
      for (const c of cmds) {
        if (c.type === 'Z') continue;
        expect(Number.isInteger(c.x) && Number.isInteger(c.y)).toBe(true);
        if (c.type === 'Q') {
          quads++;
          expect(Number.isInteger(c.x1) && Number.isInteger(c.y1)).toBe(true);
        }
      }
    }
    expect(quads).toBeGreaterThan(20);
  });

  it('closes every contour back to its start point', () => {
    for (const ch of 'oB%ü') {
      let start: { x: number; y: number } | null = null;
      let pen: { x: number; y: number } | null = null;
      for (const c of face.outline(ch.codePointAt(0)!)) {
        if (c.type === 'M') start = pen = c;
        else if (c.type === 'Z') expect(pen).toEqual({ x: start!.x, y: start!.y });
        else pen = { x: c.x, y: c.y };
      }
    }
  });

  it('positions compound glyph components (Å = A + ring)', () => {
    const a = face.outline('A'.codePointAt(0)!).filter((c) => c.type === 'M').length;
    const ring = face.outline('Å'.codePointAt(0)!).filter((c) => c.type === 'M').length;
    expect(ring).toBeGreaterThan(a);
    const ys = face.outline('Å'.codePointAt(0)!).flatMap((c) => (c.type === 'Z' ? [] : [c.y]));
    expect(Math.max(...ys)).toBeGreaterThan(Math.max(...face.outline('A'.codePointAt(0)!).flatMap((c) => (c.type === 'Z' ? [] : [c.y]))));
  });
});
