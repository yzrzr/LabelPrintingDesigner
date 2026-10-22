import { expect, test, type Page } from '@playwright/test';
import { centerOf, openDesigner, trackErrors } from './helpers';

// 1920×950 is this suite's stand-in for a 1920×1080 Chrome window at 100% zoom
// (tab and address bars already subtracted; see playwright.config.ts).

/** Layout box minus ancestor overflow clipping. `toBeVisible()` ignores that clipping,
 *  which is why a 1px sliver of the old popover still looked "visible". */
async function popoverVisibility(page: Page, testid: string) {
  return page.getByTestId(testid).evaluate((pop) => {
    const rect = pop.getBoundingClientRect();
    let top = rect.top;
    let left = rect.left;
    let right = rect.right;
    let bottom = rect.bottom;
    let node: Node | null = pop;
    while (node) {
      const parent: Element | null = node instanceof ShadowRoot ? node.host : node instanceof Element ? node.parentElement : null;
      if (!parent) break;
      const cs = getComputedStyle(parent);
      const clipY = cs.overflowY !== 'visible';
      const clipX = cs.overflowX !== 'visible';
      if (clipX || clipY) {
        const pr = parent.getBoundingClientRect();
        if (clipY) {
          top = Math.max(top, pr.top);
          bottom = Math.min(bottom, pr.bottom);
        }
        if (clipX) {
          left = Math.max(left, pr.left);
          right = Math.min(right, pr.right);
        }
      }
      node = parent;
    }
    top = Math.max(0, top);
    left = Math.max(0, left);
    right = Math.min(window.innerWidth, right);
    bottom = Math.min(window.innerHeight, bottom);

    const sampleX = rect.left + Math.min(40, Math.max(rect.width / 2, 1));
    const sampleY = rect.top + Math.min(24, Math.max(rect.height / 2, 1));
    function deepFromPoint(x: number, y: number): Element | null {
      let hit: Element | null = document.elementFromPoint(x, y);
      const seen = new Set<Element>();
      while (hit?.shadowRoot && !seen.has(hit)) {
        seen.add(hit);
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      return hit;
    }
    const hit = deepFromPoint(sampleX, sampleY);
    return {
      inToolbar: !!pop.closest('.ld-toolbar'),
      layoutW: rect.width,
      layoutH: rect.height,
      visibleW: Math.max(0, right - left),
      visibleH: Math.max(0, bottom - top),
      hitInside: !!hit && (hit === pop || pop.contains(hit)),
    };
  });
}

async function expectPopoverReallyVisible(page: Page, testid: string) {
  const pop = page.getByTestId(testid);
  await expect(pop).toBeVisible();
  const box = await popoverVisibility(page, testid);
  expect(box.inToolbar, `${testid} is still inside the toolbar scrollport`).toBe(false);
  expect(box.layoutH, `${testid} layout height`).toBeGreaterThan(48);
  expect(box.visibleH, `${testid} unclipped height`).toBeGreaterThan(box.layoutH * 0.9);
  expect(box.visibleW, `${testid} unclipped width`).toBeGreaterThan(box.layoutW * 0.9);
  expect(box.hitInside, `${testid} receives hits at its top`).toBe(true);
}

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

test('narrow embed keeps horizontal toolbar scrolling and the popover follows the button', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  await page.setViewportSize({ width: 960, height: 800 });
  const toolbar = page.locator('.ld-toolbar');
  await expect.poll(async () => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(40);
  expect(await toolbar.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');

  await page.getByRole('button', { name: '新建', exact: true }).click();
  await expectPopoverReallyVisible(page, 'pop-new');
  const before = (await page.getByTestId('btn-new').boundingBox())!;
  await toolbar.evaluate((el) => {
    el.scrollLeft = 36;
  });
  await expect.poll(async () => toolbar.evaluate((el) => el.scrollLeft)).toBeGreaterThan(10);
  await expect.poll(async () => {
    const btn = await page.getByTestId('btn-new').boundingBox();
    const pop = await page.getByTestId('pop-new').boundingBox();
    if (!btn || !pop) return 999;
    return Math.abs(pop.x - btn.x);
  }).toBeLessThan(4);
  const after = (await page.getByTestId('btn-new').boundingBox())!;
  expect(before.x - after.x).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});
