import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { centerOf, element, expectPopoverReallyVisible, openDesigner, selection, toClient, zoom } from './helpers';

// Real touch input through CDP so the designer sees pointerType "touch" (Windows touch all-in-one + Chrome).
type Pt = { x: number; y: number };

class Touch {
  constructor(private cdp: CDPSession) {}
  static async on(page: Page) {
    return new Touch(await page.context().newCDPSession(page));
  }
  private send(type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) {
    return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
  }
  async drag(from: Pt[], to: Pt[], steps = 12) {
    await this.send('touchStart', from);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      await this.send('touchMove', from.map((f, i) => ({ x: f.x + (to[i].x - f.x) * t, y: f.y + (to[i].y - f.y) * t })));
    }
    await this.send('touchEnd', []);
  }
  async tap(p: Pt) {
    await this.send('touchStart', [p]);
    await this.send('touchEnd', []);
  }
  async hold(p: Pt, ms: number, page: Page) {
    await this.send('touchStart', [p]);
    await page.waitForTimeout(ms);
    await this.send('touchEnd', []);
  }
}

test.beforeEach(async ({ page }) => {
  await openDesigner(page, 'fixture=order-60x40&layout=touch');
});

test('tap selects, touch drag moves the selected element', async ({ page }) => {
  const touch = await Touch.on(page);
  const p = await centerOf(page, 'qr');
  await touch.tap(p);
  expect(await selection(page)).toEqual(['qr']);
  await expect(page.getByTestId('float-toolbar')).toBeVisible();
  const before = (await element(page, 'qr'))!;
  const to = await toClient(page, before.x + before.width / 2 - 8.3, before.y + before.height / 2 + 2.7);
  await touch.drag([p], [to]);
  const after = (await element(page, 'qr'))!;
  expect(after.x).toBeLessThan(before.x - 7);
  expect(after.y).toBeGreaterThan(before.y + 2);
});

test('one-finger drag on empty canvas pans instead of selecting', async ({ page }) => {
  const touch = await Touch.on(page);
  const box = (await page.getByTestId('canvas').boundingBox())!;
  const pan0 = await page.evaluate(() => (window as unknown as { designer: { editor: { view: { panX: number } } } }).designer.editor.view.panX);
  const start = { x: box.x + 20, y: box.y + box.height / 2 };
  await touch.drag([start], [{ x: start.x + 120, y: start.y }]);
  const pan1 = await page.evaluate(() => (window as unknown as { designer: { editor: { view: { panX: number } } } }).designer.editor.view.panX);
  expect(pan1 - pan0).toBeGreaterThan(100);
  expect(await selection(page)).toEqual([]);
});

test('two-finger pinch zooms and never moves elements', async ({ page }) => {
  const touch = await Touch.on(page);
  await page.getByTestId('btn-zoom-out').click();
  await page.getByTestId('btn-zoom-out').click();
  const before = JSON.stringify((await element(page, 'barcode'))!);
  const z0 = await zoom(page);
  const c = await centerOf(page, 'barcode');
  // Both fingers start on an element: must still zoom, not drag.
  await touch.drag(
    [{ x: c.x - 40, y: c.y }, { x: c.x + 40, y: c.y }],
    [{ x: c.x - 80, y: c.y }, { x: c.x + 80, y: c.y }],
  );
  expect(await zoom(page)).toBeCloseTo(z0 * 2, 1);
  expect(JSON.stringify((await element(page, 'barcode'))!)).toBe(before);
  await expect(page.getByTestId('btn-undo')).toBeDisabled();
});

test('long press opens the designer context menu (not the browser one)', async ({ page }) => {
  const touch = await Touch.on(page);
  const p = await centerOf(page, 'barcode');
  await touch.hold(p, 700, page);
  await expect(page.getByTestId('context-menu')).toBeVisible();
  expect(await selection(page)).toEqual(['barcode']);
  const item = (await page.getByTestId('menu-duplicate').boundingBox())!;
  expect(item.height).toBeGreaterThanOrEqual(44);
  await touch.tap({ x: item.x + item.width / 2, y: item.y + item.height / 2 });
  await expect(page.getByTestId('context-menu')).toBeHidden();
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { designer: { getTemplate(): { elements: unknown[] } } }).designer.getTemplate().elements.length))).toBe(11);
});

test('double tap on text opens the inline editor', async ({ page }) => {
  const touch = await Touch.on(page);
  const p = await centerOf(page, 'urgent');
  await touch.tap(p);
  await page.waitForTimeout(80);
  await touch.tap(p);
  await expect(page.getByTestId('inline-editor')).toBeVisible();
});

test('新建 popover is fully visible', async ({ page }) => {
  const touch = await Touch.on(page);
  const b = (await page.getByTestId('btn-new').boundingBox())!;
  await touch.tap({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const pop = page.getByTestId('pop-new');
  await expect(pop).toContainText('标签尺寸');
  await expectPopoverReallyVisible(page, 'pop-new');
  const box = (await pop.boundingBox())!;
  expect(box.y).toBeGreaterThan(b.y + b.height + 2);
  expect(Math.abs(box.x - b.x)).toBeLessThan(4);
});

test('touch resize handle has a 44px hit area', async ({ page }) => {
  const touch = await Touch.on(page);
  const p = await centerOf(page, 'qr');
  await touch.tap(p);
  const el = (await element(page, 'qr'))!;
  const corner = await toClient(page, el.x + el.width, el.y + el.height);
  // 18px off the corner: outside a mouse handle, inside the touch target.
  const start = { x: corner.x + 13, y: corner.y + 13 };
  await touch.drag([start], [{ x: start.x - 60, y: start.y - 60 }]);
  const after = (await element(page, 'qr'))!;
  expect(after.width).toBeLessThan(el.width - 2);
  expect(after.height).toBeCloseTo(after.width, 1);
  expect(after.x).toBeCloseTo(el.x, 1);
});
