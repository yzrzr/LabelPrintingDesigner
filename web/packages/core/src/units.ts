/** Round half away from zero (layout-rules §1). */
export function roundHalfAway(v: number): number {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

/** mm → dots: d(v) = roundHalfAwayFromZero(v × dpi / 25.4). */
export function mmToDots(mm: number, dpi: number): number {
  return roundHalfAway((mm * dpi) / 25.4);
}

/** Quantities that must be at least one dot (line widths, module widths). */
export function mmToDotsMin1(mm: number, dpi: number): number {
  return Math.max(1, mmToDots(mm, dpi));
}

export function dotsToMm(dots: number, dpi: number): number {
  return (dots * 25.4) / dpi;
}

/** Font size in dots per em (not rounded). */
export function ptToDots(pt: number, dpi: number): number {
  return (pt * dpi) / 72;
}

export type DisplayUnit = 'mm' | 'inch' | 'dot';

export function mmToUnit(mm: number, unit: DisplayUnit, dpi: number): number {
  if (unit === 'inch') return mm / 25.4;
  if (unit === 'dot') return (mm * dpi) / 25.4;
  return mm;
}

export function unitToMm(v: number, unit: DisplayUnit, dpi: number): number {
  if (unit === 'inch') return v * 25.4;
  if (unit === 'dot') return (v * 25.4) / dpi;
  return v;
}

/** Template coordinates are stored with two decimals (requirements 6.1). */
export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
