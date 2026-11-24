/** layout-rules §11. Shared with the Go SDK defaults. */
export const MAX_LABELS = 100;
export const MAX_LIST_ROWS = 200;
export const MAX_BITMAP_PIXELS = 16_777_216;
export const MAX_IMAGE_PIXELS = 4_000_000;
export const MAX_IMAGE_EDGE = 16_384;
/** data URL character cap (about 4 MiB of base64). */
export const MAX_DATA_URL_CHARS = 6_000_000;
/** Encoded image bytes (upload, paste, decode). */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Template JSON import cap, same as Go `MaxTemplateBytes`. */
export const MAX_TEMPLATE_BYTES = 16 * 1024 * 1024;
/** A scaled dimension at or above 2³¹ is `image-too-large`. */
export const MAX_SCALED_DIM = 2_147_483_648;

export class ImageDecodeError extends Error {
  constructor(
    message: string,
    public readonly code: 'image-too-large' | 'image-load-failed' = 'image-load-failed',
  ) {
    super(message);
    this.name = 'ImageDecodeError';
  }
}

/** Stops the whole render job (layout-rules §11). Not a per-element warning. */
export class RenderLimitError extends Error {
  constructor(
    public readonly code: 'limit-labels' | 'limit-rows' | 'limit-bitmap' | 'list-source' | 'image-too-large',
    message: string,
    public readonly elementId = '',
  ) {
    super(message);
    this.name = 'RenderLimitError';
  }
}

/** True when a source image is outside the pixel or edge cap. */
export function exceedsPixels(w: number, h: number, max = MAX_IMAGE_PIXELS): boolean {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return true;
  if (w > MAX_IMAGE_EDGE || h > MAX_IMAGE_EDGE) return true;
  if (w > max || h > max) return true;
  return h > Math.floor(max / w);
}

/** True when a scaled width or height is non-finite or not strictly below 2³¹. */
export function scaledDimTooLarge(n: number): boolean {
  return !Number.isFinite(n) || n < 1 || n >= MAX_SCALED_DIM;
}
