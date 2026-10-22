import { describe, expect, it } from 'vitest';
import { createElement } from '@labelkit/core';
import { alignItems, distributeItems } from '../src/editor/align';
import { geometryForBounds, hitElement, MIN_SIZE, resizeRect, unionRects } from '../src/editor/geometry';
import { buildTargets, snapMove, snapPoint } from '../src/editor/snap';

describe('geometry', () => {
  it('resizes from each edge and keeps a minimum size', () => {
    const r = { x: 10, y: 10, w: 20, h: 10 };
    expect(resizeRect(r, 'se', { x: 40, y: 25 })).toEqual({ x: 10, y: 10, w: 30, h: 15 });
    expect(resizeRect(r, 'nw', { x: 5, y: 8 })).toEqual({ x: 5, y: 8, w: 25, h: 12 });
    expect(resizeRect(r, 'e', { x: 0, y: 99 })).toEqual({ x: 10, y: 10, w: MIN_SIZE, h: 10 });
    expect(resizeRect(r, 'n', { x: 99, y: 15 })).toEqual({ x: 10, y: 15, w: 20, h: 5 });
  });

  it('keeps the aspect ratio on corner handles when asked', () => {
    const r = { x: 0, y: 0, w: 20, h: 10 };
    const out = resizeRect(r, 'se', { x: 40, y: 12 }, true);
    expect(out.w / out.h).toBeCloseTo(2);
    expect(out.h).toBeCloseTo(12);
    const side = resizeRect(r, 'e', { x: 40, y: 12 }, true);
    expect(side).toEqual({ x: 0, y: 0, w: 40, h: 10 });
  });

  it('maps visual bounds back to geometry for 90° rotations', () => {
    const el = createElement('text', { x: 0, y: 0 }, new Set());
    el.rotation = 90;
    expect(geometryForBounds(el, { x: 10, y: 10, w: 4, h: 20 })).toEqual({ x: 2, y: 18, width: 20, height: 4 });
    el.rotation = 180;
    expect(geometryForBounds(el, { x: 10, y: 10, w: 4, h: 20 })).toEqual({ x: 10, y: 10, width: 4, height: 20 });
  });

  it('hit-tests lines by distance to the segment', () => {
    const line = createElement('line', { x: 0, y: 0 }, new Set());
    if (line.type !== 'line') throw new Error('type');
    line.x = 10;
    line.y = 10;
    line.props.x2 = 20;
    line.props.y2 = 0;
    expect(hitElement(line, { x: 20, y: 10.3 }, 0.5)).toBe(true);
    expect(hitElement(line, { x: 20, y: 11 }, 0.5)).toBe(false);
    expect(hitElement(line, { x: 31, y: 10 }, 0.5)).toBe(false);
  });

  it('gives tiny elements at least the pointer tolerance', () => {
    const el = createElement('rect', { x: 0, y: 0 }, new Set());
    el.x = 10;
    el.y = 10;
    el.width = 0.4;
    el.height = 0.4;
    expect(hitElement(el, { x: 11, y: 10.2 }, 1)).toBe(true);
    expect(hitElement(el, { x: 12, y: 10.2 }, 1)).toBe(false);
  });

  it('unions rectangles', () => {
    expect(unionRects([])).toBeNull();
    expect(unionRects([{ x: 1, y: 2, w: 3, h: 4 }, { x: 10, y: 0, w: 1, h: 1 }])).toEqual({ x: 1, y: 0, w: 10, h: 6 });
  });
});

describe('snapping', () => {
  const targets = buildTargets({
    page: { w: 60, h: 40 },
    margin: { left: 2, right: 2, top: 2, bottom: 2 },
    others: [{ x: 20, y: 20, w: 10, h: 5 }],
    guides: { x: [45], y: [] },
  });

  it('snaps the closest edge to page, margins, elements and guides', () => {
    expect(snapMove({ x: 2.3, y: 10, w: 5, h: 5 }, targets, { threshold: 0.5 }).dx).toBeCloseTo(-0.3);
    const center = snapMove({ x: 27.2, y: 10, w: 5, h: 5 }, targets, { threshold: 0.5 });
    expect(center.dx).toBeCloseTo(0.3);
    expect(center.guides.some((g) => g.axis === 'x' && g.pos === 30)).toBe(true);
    expect(snapMove({ x: 39.8, y: 10, w: 5, h: 5 }, targets, { threshold: 0.5 }).guides[0]).toMatchObject({ kind: 'guide', pos: 45 });
  });

  it('prefers objects over the grid and falls back to the grid', () => {
    const near = snapMove({ x: 2.3, y: 10.3, w: 5, h: 5 }, targets, { threshold: 0.5, grid: 1 });
    expect(near.dx).toBeCloseTo(-0.3);
    expect(near.dy).toBeCloseTo(-0.3);
    const far = snapMove({ x: 11.3, y: 11.6, w: 5.1, h: 5.1 }, targets, { threshold: 0.2, grid: 1 });
    expect(far.dx).toBeCloseTo(-0.3);
    expect(far.dy).toBeCloseTo(0.4);
    expect(far.guides).toEqual([]);
  });

  it('does not snap outside the threshold', () => {
    expect(snapMove({ x: 11.3, y: 11.6, w: 5.1, h: 5.1 }, targets, { threshold: 0.2 })).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('snaps single points on the requested axes only', () => {
    const r = snapPoint({ x: 29.8, y: 19.9 }, { x: true, y: false }, targets, { threshold: 0.5 });
    expect(r.dx).toBeCloseTo(0.2);
    expect(r.dy).toBe(0);
  });
});

describe('align and distribute', () => {
  const items = [
    { id: 'a', rect: { x: 0, y: 0, w: 10, h: 10 } },
    { id: 'b', rect: { x: 30, y: 5, w: 5, h: 5 } },
    { id: 'c', rect: { x: 12, y: 20, w: 4, h: 2 } },
  ];
  const ref = { x: 0, y: 0, w: 60, h: 40 };

  it('aligns to a reference rectangle', () => {
    expect(alignItems(items, 'right', ref).get('b')).toEqual({ dx: 25, dy: 0 });
    expect(alignItems(items, 'hcenter', ref).get('a')).toEqual({ dx: 25, dy: 0 });
    expect(alignItems(items, 'bottom', ref).get('c')).toEqual({ dx: 0, dy: 18 });
  });

  it('distributes with equal gaps and keeps the ends fixed', () => {
    const m = distributeItems(items, 'x');
    expect(m.get('a')).toEqual({ dx: 0, dy: 0 });
    expect(m.get('b')).toEqual({ dx: 0, dy: 0 });
    // span 35, sizes 19 → gap 8; c moves from 12 to 18
    expect(m.get('c')!.dx).toBeCloseTo(6);
    expect(distributeItems(items.slice(0, 2), 'x').size).toBe(0);
  });
});
