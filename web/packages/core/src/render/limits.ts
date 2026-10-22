/** Shared with Go `layout.MaxImagePixels`. */
export const MAX_IMAGE_PIXELS = 25_000_000;
/** Scaled `dw × dh` cap. Cover must not allocate the off-canvas pixels, and must not accept a target this large either. */
export const MAX_SCALED_PIXELS = 25_000_000;
/** Encoded image bytes (upload, paste, decode). */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Template JSON import cap, same as Go `MaxTemplateBytes`. */
export const MAX_TEMPLATE_BYTES = 16 * 1024 * 1024;

export class ImageDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageDecodeError';
  }
}

/** True when `w * h` is not a safe integer inside `max` (rejects overflow and non-positive sizes). */
export function exceedsPixels(w: number, h: number, max = MAX_IMAGE_PIXELS): boolean {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return true;
  if (w > max || h > max) return true;
  return h > Math.floor(max / w);
}
