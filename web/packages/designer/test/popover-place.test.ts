import { describe, expect, it } from 'vitest';
import { placePopover, type PopoverRect } from '../src/components/controls/popover-place';

function layer(width: number, height: number, left = 0, top = 0): PopoverRect {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

describe('placePopover', () => {
  it('slides a right-aligned menu left so it stays inside a wide designer', () => {
    const placed = placePopover({
      layer: layer(1280, 720),
      anchor: { left: 1188, top: 180, right: 1260, bottom: 212 },
      viewport: { width: 1280, height: 720 },
      preferredWidth: 300,
      align: 'right',
      preferUp: false,
    });
    expect(placed).not.toBeNull();
    expect(placed!.maxWidth).toBe('300px');
    expect(placed!.up).toBe(false);
    expect(placed!.left).toBe('960px');
    expect(placed!.top).toBe('218px');
    const left = 960;
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 300).toBeLessThanOrEqual(1280 - 8);
  });

  it('shrinks the menu when the visible designer is narrower than its preferred width', () => {
    const placed = placePopover({
      layer: layer(312, 700),
      anchor: { left: 230, top: 120, right: 300, bottom: 152 },
      viewport: { width: 312, height: 700 },
      preferredWidth: 300,
      align: 'right',
      preferUp: false,
    })!;
    expect(placed.maxWidth).toBe('296px');
    expect(placed.left).toBe('8px');
    expect(Number.parseFloat(placed.left) + 296).toBeLessThanOrEqual(312 - 8);
    expect(placed.up).toBe(false);
  });

  it('flips above the anchor when the bottom edge has no room', () => {
    const placed = placePopover({
      layer: layer(800, 500),
      anchor: { left: 500, top: 460, right: 572, bottom: 490 },
      viewport: { width: 800, height: 500 },
      preferredWidth: 300,
      align: 'right',
      preferUp: false,
    })!;
    expect(placed.up).toBe(true);
    expect(placed.top).toBe('auto');
    expect(placed.bottom).toBe('46px');
    expect(placed.maxHeight).toBe('350px');
  });

  it('keeps opening downward when that side is the roomier one', () => {
    const placed = placePopover({
      layer: layer(900, 600),
      anchor: { left: 40, top: 80, right: 120, bottom: 112 },
      viewport: { width: 900, height: 600 },
      preferredWidth: 300,
      align: 'left',
      preferUp: false,
    })!;
    expect(placed.up).toBe(false);
    expect(placed.left).toBe('40px');
    expect(placed.top).toBe('118px');
  });

  it('clamps to the viewport when the designer is scrolled partly off screen', () => {
    const placed = placePopover({
      layer: layer(900, 720, 0, -40),
      anchor: { left: 40, top: 10, right: 120, bottom: 42 },
      viewport: { width: 800, height: 720 },
      preferredWidth: 300,
      align: 'left',
      preferUp: false,
    })!;
    expect(placed.up).toBe(false);
    // Viewport y of the panel top is layer.top + css top = -40 + 88 = 48 (8px margin).
    expect(placed.top).toBe('88px');
    expect(placed.left).toBe('40px');
    expect(Number.parseFloat(placed.maxWidth)).toBeLessThanOrEqual(800 - 16);
  });
});
