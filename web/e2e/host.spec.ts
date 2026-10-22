import { expect, test } from '@playwright/test';
import { HOST_DEMO, trackErrors } from './helpers';

// <label-designer> custom element inside a plain-JS host page with hostile global CSS.
test('web component is isolated from host CSS and talks to the host through events', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto(HOST_DEMO);
  const host = page.locator('label-designer');
  await expect(host.getByTestId('canvas')).toBeVisible();
  await expect(page.getByTestId('host-log')).toContainText('ready');

  expect(await host.evaluate((el) => !!el.shadowRoot)).toBe(true);
  const style = await host.getByTestId('btn-undo').evaluate((b) => {
    const cs = getComputedStyle(b);
    return { font: cs.fontFamily, bg: cs.backgroundColor };
  });
  expect(style.font).not.toMatch(/Georgia/);
  expect(style.bg).not.toBe('rgb(255, 105, 180)');

  // Host variable groups are shown.
  await host.getByTestId('tab-variables').click();
  await expect(host.getByTestId('var-sku.code')).toBeVisible();
  await host.getByTestId('var-sku.code').click();
  await expect(page.getByTestId('host-log')).toContainText('elementAdd');
  await expect(page.getByTestId('host-dirty')).toHaveText('有未保存修改');

  await host.getByTestId('btn-save').click();
  await expect(page.getByTestId('host-log')).toContainText('save');
  await expect(page.getByTestId('host-dirty')).toHaveText('未修改');

  const t = await page.evaluate(() => (window as unknown as { hostDesigner: { designer: { getTemplate(): { elements: Array<{ props: { content?: string } }> } } } }).hostDesigner.designer.getTemplate());
  expect(t.elements[0].props.content).toBe('{{sku.code}}');
  expect(errors).toEqual([]);
});
