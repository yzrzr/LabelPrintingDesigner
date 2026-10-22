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

async function setMode(page: Page, mode: 'smooth' | 'dots') {
  await page.getByTestId(`render-${mode}`).click();
  await expect(page.getByTestId(`render-${mode}`)).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(150);
}

test('canvas defaults to smooth display, the choice is remembered', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  await expect(page.getByTestId('render-smooth')).toHaveAttribute('aria-checked', 'true');
  await setMode(page, 'dots');
  expect(await page.evaluate(() => localStorage.getItem('labelkit.designer.renderMode'))).toBe('dots');
  await openDesigner(page, 'fixture=order-60x40');
  await expect(page.getByTestId('render-dots')).toHaveAttribute('aria-checked', 'true');
  await setMode(page, 'smooth');
  await openDesigner(page, 'fixture=order-60x40');
  await expect(page.getByTestId('render-smooth')).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('smooth text is anti-aliased, dots are 1-bit, line breaks are identical', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  await page.getByTestId('btn-fit').click();
  const address = (await element(page, 'address'))!;
  const receiver = (await element(page, 'receiver'))!;

  await setMode(page, 'smooth');
  const sAddr = await ink(page, address);
  const sRecv = await ink(page, receiver);
  await setMode(page, 'dots');
  const dAddr = await ink(page, address);
  const dRecv = await ink(page, receiver);

  // Anti-aliasing produces many intermediate grey pixels; the dot view has (almost) none.
  expect(sAddr.gray).toBeGreaterThan(sAddr.total * 0.02);
  expect(dAddr.gray).toBeLessThan(sAddr.gray / 5);
  expect(sAddr.black).toBeGreaterThan(0);
  expect(dAddr.black).toBeGreaterThan(0);
  // Same layout: the address wraps to the same number of lines in both modes.
  expect(sAddr.bands).toBe(dAddr.bands);
  expect(sAddr.bands).toBeGreaterThanOrEqual(2);
  expect(sRecv.bands).toBe(dRecv.bands);
  expect(errors).toEqual([]);
});

test('preview stays 1-bit in smooth mode', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=product-60x40');
  await expect(page.getByTestId('render-smooth')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('btn-preview').click();
  const canvas = page.getByTestId('preview-canvas');
  await expect(canvas).toBeVisible();
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const set = new Set<string>();
    for (let i = 0; i < d.length; i += 4) set.add(`${d[i]},${d[i + 1]},${d[i + 2]},${d[i + 3]}`);
    return [...set];
  });
  expect(colors.length).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('exported PNG stays 1-bit in smooth mode', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=product-60x40');
  await expect(page.getByTestId('render-smooth')).toHaveAttribute('aria-checked', 'true');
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
