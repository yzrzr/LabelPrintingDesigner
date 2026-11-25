import { expect, test } from '@playwright/test';
import { centerOf, expectPopoverReallyVisible, openDesigner, popoverVisibility, trackErrors } from './helpers';

// 1920×950 is this suite's stand-in for a 1920×1080 Chrome window at 100% zoom
// (tab and address bars already subtracted; see playwright.config.ts).

test('新建 and 对齐 popovers are fully visible', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  const toolbar = page.locator('.ld-toolbar');
  expect(await toolbar.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');

  await page.getByRole('button', { name: '新建', exact: true }).click();
  const newPop = page.getByTestId('pop-new');
  await expect(newPop).toContainText('标签尺寸');
  await expectPopoverReallyVisible(page, 'pop-new');
  const newBtn = (await page.getByTestId('btn-new').boundingBox())!;
  const newBox = (await newPop.boundingBox())!;
  expect(newBox.y).toBeGreaterThan(newBtn.y + newBtn.height + 2);
  expect(newBox.y).toBeLessThan(newBtn.y + newBtn.height + 14);
  expect(Math.abs(newBox.x - newBtn.x)).toBeLessThan(4);
  // A control inside the menu is actually clickable, not a 1px clipped sliver.
  await expect(newPop.locator('.ld-preset').first()).toBeVisible();

  await page.getByRole('button', { name: '新建', exact: true }).click();
  await expect(newPop).toBeHidden();

  const qr = await centerOf(page, 'qr');
  await page.mouse.click(qr.x, qr.y);
  const alignBtn = page.getByRole('button', { name: '对齐', exact: true });
  await expect(alignBtn).toBeEnabled();
  const scrollBefore = await toolbar.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
  await alignBtn.click();
  const alignPop = page.getByTestId('pop-align');
  await expect(alignPop).toContainText('对齐到');
  await expectPopoverReallyVisible(page, 'pop-align');
  const alignBtnBox = (await page.getByTestId('btn-align').boundingBox())!;
  const alignBox = (await alignPop.boundingBox())!;
  expect(alignBox.y).toBeGreaterThan(alignBtnBox.y + alignBtnBox.height + 2);
  expect(alignBox.y).toBeLessThan(alignBtnBox.y + alignBtnBox.height + 14);
  expect(Math.abs(alignBox.x - alignBtnBox.x)).toBeLessThan(4);
  await page.getByTestId('align-left').click();
  const scrollAfter = await toolbar.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
  expect(scrollAfter).toEqual(scrollBefore);
  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  await page.getByTestId('canvas').click({ position: { x: canvas.width - 24, y: canvas.height - 24 } });
  await expect(alignPop).toBeHidden();
  expect(errors).toEqual([]);
});

test('keyboard Tab enters the new popover and Escape closes it', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  const btn = page.getByTestId('btn-new');
  const pop = page.getByTestId('pop-new');

  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(pop).toBeVisible();
  await expect(pop).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pop.locator('button, input, select, textarea').first()).toBeFocused();

  // Focus can leave the panel; Escape still closes and returns to the button.
  await page.getByTestId('designer').focus();
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await expect(btn).toBeFocused();
  expect(errors).toEqual([]);
});

test('toolbar scroll keeps an open popover fully visible', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  const toolbar = page.locator('.ld-toolbar');
  // Shrink until the fixed toolbar groups overflow by enough to move an anchor.
  // 960px used to do that; removing the canvas-mode control made that width only barely overflow.
  let width = 960;
  for (; width >= 640; width -= 40) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth);
    if (overflow > 120) break;
  }
  await expect.poll(async () => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(80);
  expect(await toolbar.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');

  await page.getByRole('button', { name: '新建', exact: true }).click();
  await expectPopoverReallyVisible(page, 'pop-new');
  const before = await toolbar.evaluate((el) => el.scrollLeft);
  await toolbar.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect.poll(async () => toolbar.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before + 80);
  const pop = page.getByTestId('pop-new');
  await expect
    .poll(async () => {
      if ((await pop.count()) === 0 || !(await pop.isVisible())) return 'closed';
      const box = await popoverVisibility(page, 'pop-new');
      const fully =
        !box.inToolbar && box.layoutH > 48 && box.visibleH > box.layoutH * 0.9 && box.visibleW > box.layoutW * 0.9 && box.hitInside;
      return fully ? 'visible' : 'clipped';
    })
    .toMatch(/^(visible|closed)$/);
  expect(errors).toEqual([]);
});
