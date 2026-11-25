import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { centerOf, element, openDesigner, selection, toClient, trackErrors } from './helpers';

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
}

/** Chrome applies `(any-pointer: coarse)` through touch emulation, not emulated media features. */
async function setAnyPointer(page: Page, value: 'coarse' | 'fine') {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', value === 'coarse' ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
}

function deviceCoarse(page: Page) {
  return page.evaluate(() => matchMedia('(any-pointer: coarse)').matches);
}

test('touch switch follows the device until toggled, then stays for this page only', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  const btn = page.getByTestId('btn-touch');
  const designer = page.getByTestId('designer');
  await expect(btn).toBeVisible();
  const stored = () => page.evaluate(() => Object.keys(localStorage).sort());
  const before = await stored();

  await setAnyPointer(page, 'coarse');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveClass(/is-active/);
  await expect(designer).toHaveClass(/ld-coarse/);
  expect((await page.getByTestId('btn-undo').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await btn.getAttribute('title')).toContain('点击关闭');

  await setAnyPointer(page, 'fine');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(btn).not.toHaveClass(/is-active/);
  await expect(designer).not.toHaveClass(/ld-coarse/);
  expect((await page.getByTestId('btn-undo').boundingBox())!.height).toBeLessThan(40);
  expect(await btn.getAttribute('title')).toContain('点击开启');

  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(designer).toHaveClass(/ld-coarse/);
  await setAnyPointer(page, 'coarse');
  await setAnyPointer(page, 'fine');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(designer).toHaveClass(/ld-coarse/);
  expect(await stored()).toEqual(before);

  await openDesigner(page, 'fixture=order-60x40');
  expect(await page.getByTestId('btn-touch').getAttribute('aria-pressed')).toBe(String(await deviceCoarse(page)));
  expect(errors).toEqual([]);
});

test('explicit host layout hides the switch and wins', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40&layout=touch');
  await expect(page.getByTestId('btn-touch')).toHaveCount(0);
  await expect(page.getByTestId('designer')).toHaveClass(/ld-coarse/);
  expect((await page.getByTestId('btn-undo').boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await openDesigner(page, 'fixture=order-60x40&layout=desktop');
  await expect(page.getByTestId('btn-touch')).toHaveCount(0);
  await expect(page.getByTestId('designer')).not.toHaveClass(/ld-coarse/);
  expect((await page.getByTestId('btn-undo').boundingBox())!.height).toBeLessThan(40);

  const touch = await Touch.on(page);
  await touch.tap(await centerOf(page, 'qr'));
  expect(await selection(page)).toEqual(['qr']);
  await expect(page.getByTestId('float-toolbar')).toBeVisible();
  expect(errors).toEqual([]);
});

test('switch off keeps desktop visuals but a finger can still grab a handle', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  await setAnyPointer(page, 'fine');
  const btn = page.getByTestId('btn-touch');
  const touch = await Touch.on(page);
  await expect(btn).toHaveAttribute('aria-pressed', 'false');

  await touch.tap(await centerOf(page, 'qr'));
  expect(await selection(page)).toEqual(['qr']);
  await expect(page.getByTestId('float-toolbar')).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const ed = (window as unknown as { designer: { editor: { ui: { touch: boolean; coarse: boolean }; usesTouchVisuals(): boolean } } }).designer.editor;
      return { touch: ed.ui.touch, coarse: ed.ui.coarse, visuals: ed.usesTouchVisuals() };
    }),
  ).toEqual({ touch: false, coarse: false, visuals: false });

  const el = (await element(page, 'qr'))!;
  const corner = await toClient(page, el.x + el.width, el.y + el.height);
  const start = { x: corner.x + 13, y: corner.y + 13 };
  await touch.drag([start], [{ x: start.x - 60, y: start.y - 60 }]);
  const after = (await element(page, 'qr'))!;
  expect(after.width).toBeLessThan(el.width - 2);
  await expect(page.getByTestId('float-toolbar')).toHaveCount(0);

  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('float-toolbar')).toBeVisible();
  await btn.click();
  await expect(page.getByTestId('float-toolbar')).toHaveCount(0);
  await touch.tap(await centerOf(page, 'qr'));
  await expect(page.getByTestId('float-toolbar')).toHaveCount(0);
  expect(errors).toEqual([]);
});
