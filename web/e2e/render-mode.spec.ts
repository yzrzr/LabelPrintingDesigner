import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { element, openDesigner, toClient, trackErrors } from './helpers';

interface Ink {
  gray: number;
  black: number;
  total: number;
  /** Bands of rows that contain ink (one per rendered text line). */
  bands: number;
}

/** Pixel statistics of the design canvas inside a page-mm box. */
async function ink(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<Ink> {
  const canvas = page.getByTestId('canvas');
  const cb = (await canvas.boundingBox())!;
  const a = await toClient(page, box.x, box.y);
  const b = await toClient(page, box.x + box.width, box.y + box.height);
  return canvas.evaluate(
    (c: HTMLCanvasElement, r) => {
      const k = c.width / c.getBoundingClientRect().width;
      const x0 = Math.round(r.x0 * k) + 2;
      const y0 = Math.round(r.y0 * k) + 2;
      const w = Math.round((r.x1 - r.x0) * k) - 4;
      const h = Math.round((r.y1 - r.y0) * k) - 4;
      const d = c.getContext('2d')!.getImageData(x0, y0, w, h).data;
      let gray = 0;
      let black = 0;
      let bands = 0;
      let inBand = false;
      for (let y = 0; y < h; y++) {
        let rowInk = 0;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          if (l < 40) black++;
          else if (l < 215) gray++;
          if (l < 128) rowInk++;
        }
        if (rowInk > 0 && !inBand) bands++;
        inBand = rowInk > 0;
      }
      return { gray, black, total: w * h, bands };
    },
    { x0: a.x - cb.x, y0: a.y - cb.y, x1: b.x - cb.x, y1: b.y - cb.y },
  );
}

test('editing canvas stays anti-aliased and ignores a stored dots mode', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => localStorage.setItem('labelkit.designer.renderMode', 'dots'));
  await openDesigner(page, 'fixture=order-60x40');
  await expect(page.getByTestId('render-smooth')).toHaveCount(0);
  await expect(page.getByTestId('render-dots')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('labelkit.designer.renderMode'))).toBe('dots');
  await page.getByTestId('btn-fit').click();
  const address = (await element(page, 'address'))!;
  const inked = await ink(page, address);
  expect(inked.gray).toBeGreaterThan(inked.total * 0.02);
  expect(inked.black).toBeGreaterThan(0);
  expect(inked.bands).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});

/** Scaled preview buffer: only opaque black and white, sized in device pixels. */
async function previewPixels(page: Page, minCssWidth: number, dpr: number) {
  const canvas = page.getByTestId('preview-canvas');
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement, minW: number) => {
        if (c.width < 2 || c.height < 2) return null;
        const cssW = c.getBoundingClientRect().width;
        if (cssW < minW) return null;
        const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let black = 0;
        let white = 0;
        let other = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a === 255 && r === 0 && g === 0 && b === 0) black++;
          else if (a === 255 && r === 255 && g === 255 && b === 255) white++;
          else other++;
        }
        // Wait until the 1-bit page has been scaled in; an empty canvas is transparent.
        if (black === 0 || white === 0) return null;
        const ratio = window.devicePixelRatio || 1;
        const styleW = parseFloat(c.style.width);
        const styleH = parseFloat(c.style.height);
        return {
          other,
          smoothing: c.getContext('2d')!.imageSmoothingEnabled,
          pixelated: getComputedStyle(c).imageRendering === 'pixelated',
          aligned: c.width === Math.round(styleW * ratio) && c.height === Math.round(styleH * ratio),
          dpr: ratio,
        };
      }, minCssWidth),
    )
    .toEqual({ other: 0, smoothing: false, pixelated: true, aligned: true, dpr });
}

test('preview scales the 1-bit bitmap with nearest neighbor', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=product-60x40');
  await page.getByTestId('btn-preview').click();
  const preview = page.getByTestId('preview');
  const canvas = page.getByTestId('preview-canvas');
  await expect(canvas).toBeVisible();
  await expect(page.getByText('热敏点阵')).toHaveCount(0);
  // Fit enlarges the page. 1:1 and 200% are smaller on screen but still resampled.
  // imageSmoothingEnabled defaults to true, so sample pixels instead of the flag.
  for (const [label, minCssWidth] of [
    ['适应', 200],
    ['实际大小', 40],
    ['200%', 40],
  ] as const) {
    await preview.getByRole('button', { name: label, exact: true }).click();
    await previewPixels(page, minCssWidth, 1);
  }
  expect(errors).toEqual([]);
});

test('preview nearest neighbor stays binary at 2x device pixels', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 950 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = trackErrors(page);
  try {
    await openDesigner(page, 'fixture=product-60x40');
    await page.getByTestId('btn-preview').click();
    await expect(page.getByTestId('preview-canvas')).toBeVisible();
    await page.getByTestId('preview').getByRole('button', { name: '适应', exact: true }).click();
    await previewPixels(page, 200, 2);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('exported PNG stays 1-bit', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=product-60x40');
  await page.getByTestId('btn-preview').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('preview-png').click()]);
  const b64 = (await readFile(await download.path())).toString('base64');
  const colors = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const set = new Set<string>();
    for (let i = 0; i < d.length; i += 4) set.add(`${d[i]},${d[i + 1]},${d[i + 2]},${d[i + 3]}`);
    return [...set];
  }, `data:image/png;base64,${b64}`);
  expect(colors.length).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});
