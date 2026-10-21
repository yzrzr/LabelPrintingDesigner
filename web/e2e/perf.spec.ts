import { expect, test, type Page } from '@playwright/test';
import { openDesigner, template } from './helpers';

// M5 acceptance: dragging with 200 elements on the label stays ≥ 50 FPS.
async function load200(page: Page) {
  await page.evaluate(() => {
    const d = (window as unknown as { designer: { getTemplate(): { elements: Array<Record<string, unknown>> }; setTemplate(t: unknown): void } }).designer;
    const t = d.getTemplate();
    const base = t.elements.filter((e) => e.type !== 'list');
    t.elements = Array.from({ length: 200 }, (_, i) => {
      const e = structuredClone(base[i % base.length]) as Record<string, number | string>;
      e.id = `p${i}`;
      e.x = (i % 10) * 5;
      e.y = Math.floor(i / 10) * 1.8;
      e.width = Math.min(e.width as number, 12);
      if (e.height) e.height = Math.min(e.height as number, 6);
      return e;
    });
    d.setTemplate(t);
  });
  await page.waitForTimeout(1000);
}

async function measureDrag(page: Page) {
  const box = (await page.getByTestId('canvas').boundingBox())!;
  const s = await page.evaluate(() => {
    const ed = (window as unknown as { designer: { editor: { template: { value: { elements: Array<{ x: number; y: number }> } }; pageToScreen(x: number, y: number): { x: number; y: number } } } }).designer.editor;
    const e = ed.template.value.elements[55];
    return ed.pageToScreen(e.x + 1, e.y + 0.5);
  });
  const x0 = box.x + s.x;
  const y0 = box.y + s.y;
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __run: boolean };
    w.__frames = [];
    w.__run = true;
    let last = performance.now();
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 90; i++) {
    await page.mouse.move(x0 + Math.sin(i / 10) * 200 + i, y0 + Math.cos(i / 13) * 100);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __run: boolean };
    w.__run = false;
    return w.__frames.slice(5);
  });
  return 1000 / (frames.reduce((a, b) => a + b, 0) / frames.length);
}

test('drag with 200 elements stays at or above 50 FPS', async ({ page }) => {
  await openDesigner(page, 'fixture=order-60x40');
  await load200(page);
  expect((await template(page)).elements).toHaveLength(200);
  const fps = await measureDrag(page);
  test.info().annotations.push({ type: 'fps', description: fps.toFixed(1) });
  expect(fps).toBeGreaterThanOrEqual(50);
});
