import { expect, test } from '@playwright/test';
import { openDesigner, trackErrors } from './helpers';

// Runs at 1920×950 (main) and 1280×720 (lower bound).
test('designer layout fits the viewport without overflow', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  const vp = page.viewportSize()!;
  const doc = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  expect(doc.w).toBeLessThanOrEqual(vp.width);
  expect(doc.h).toBeLessThanOrEqual(vp.height);

  const toolbar = page.locator('.ld-toolbar');
  const tb = await toolbar.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(tb.sw).toBeLessThanOrEqual(tb.cw + 1);
  for (const id of ['btn-new', 'btn-import', 'btn-export', 'btn-undo', 'btn-redo', 'btn-preview', 'btn-fit']) await expect(page.getByTestId(id)).toBeInViewport();

  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  expect(canvas.width).toBeGreaterThan(vp.width * 0.4);
  expect(canvas.height).toBeGreaterThan(vp.height * 0.5);
  await expect(page.getByTestId('tab-insert')).toBeInViewport();
  await expect(page.getByTestId('tab-props')).toBeInViewport();
  await expect(page.locator('.ld-small-note')).toHaveCount(0);

  // Left tab labels stay on one line.
  const tabHeights = await page.locator('.ld-tabs').first().locator('button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.max(...tabHeights) - Math.min(...tabHeights)).toBeLessThan(2);
  expect(errors).toEqual([]);
});

test('touch layout uses 44px targets', async ({ page }) => {
  await openDesigner(page, 'fixture=order-60x40&layout=touch');
  for (const id of ['btn-undo', 'btn-preview', 'add-text']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.height, id).toBeGreaterThanOrEqual(44);
  }
  const doc = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(doc).toBeLessThanOrEqual(page.viewportSize()!.width);
});
