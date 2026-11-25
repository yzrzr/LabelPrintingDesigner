/** Box in viewport coordinates. */
export interface PopoverRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PlacePopoverInput {
  layer: PopoverRect;
  anchor: Pick<PopoverRect, 'left' | 'top' | 'right' | 'bottom'>;
  viewport: { width: number; height: number };
  /** Unconstrained border-box width (the stylesheet width). */
  preferredWidth: number;
  align: 'left' | 'right';
  preferUp: boolean;
}

export interface PlacePopoverResult {
  /** CSS top relative to the layer. `auto` when the panel opens upward. */
  top: string;
  left: string;
  right: string;
  bottom: string;
  maxWidth: string;
  maxHeight: string;
  up: boolean;
}

const GAP = 6;
const MARGIN = 8;
/** Flip when the preferred side cannot show a usable panel and the other side is taller. */
const FLIP_AT = 160;

/**
 * Keep a floating panel inside the visible designer (the layer clipped to the
 * viewport). Shrink it to the free width, and open it on the side that has room.
 * `top`/`left`/`bottom` are offsets from the layer's padding edge.
 */
export function placePopover(input: PlacePopoverInput): PlacePopoverResult | null {
  const { layer, anchor, viewport } = input;
  if (layer.width < 1 || layer.height < 1 || viewport.width < 1 || viewport.height < 1) return null;

  const boundsLeft = Math.max(layer.left, 0);
  const boundsTop = Math.max(layer.top, 0);
  const boundsRight = Math.min(layer.right, viewport.width);
  const boundsBottom = Math.min(layer.bottom, viewport.height);
  const boundsW = boundsRight - boundsLeft;
  const boundsH = boundsBottom - boundsTop;
  if (boundsW < 1 || boundsH < 1) return null;

  const availW = Math.max(0, boundsW - MARGIN * 2);
  const width = Math.min(Math.max(0, input.preferredWidth), availW);
  const maxWidth = Math.floor(width);

  const spaceBelow = boundsBottom - anchor.bottom - GAP - MARGIN;
  const spaceAbove = anchor.top - boundsTop - GAP - MARGIN;
  let up = input.preferUp;
  const preferredSpace = up ? spaceAbove : spaceBelow;
  const otherSpace = up ? spaceBelow : spaceAbove;
  if (preferredSpace < FLIP_AT && otherSpace > preferredSpace) up = !up;

  const cap = Math.floor(Math.min(viewport.height, boundsH) * 0.7);
  let top = 'auto';
  let bottom = 'auto';
  let maxH: number;
  if (up) {
    const bottomEdge = Math.min(anchor.top - GAP, boundsBottom - MARGIN);
    const available = Math.max(0, bottomEdge - (boundsTop + MARGIN));
    maxH = fitHeight(available, cap);
    bottom = `${Math.round(layer.bottom - bottomEdge)}px`;
  } else {
    const topEdge = Math.max(anchor.bottom + GAP, boundsTop + MARGIN);
    const available = Math.max(0, boundsBottom - MARGIN - topEdge);
    maxH = fitHeight(available, cap);
    top = `${Math.round(topEdge - layer.top)}px`;
  }

  let left = input.align === 'right' ? anchor.right - layer.left - maxWidth : anchor.left - layer.left;
  const minLeft = boundsLeft - layer.left + MARGIN;
  const maxLeft = boundsRight - layer.left - maxWidth - MARGIN;
  left = maxLeft < minLeft ? minLeft : Math.min(Math.max(left, minLeft), maxLeft);

  return {
    top,
    left: `${Math.round(left)}px`,
    right: 'auto',
    bottom,
    maxWidth: `${maxWidth}px`,
    maxHeight: `${maxH}px`,
    up,
  };
}

function fitHeight(available: number, cap: number): number {
  if (available <= 0) return Math.min(cap, 48);
  return Math.min(cap, Math.floor(available));
}
