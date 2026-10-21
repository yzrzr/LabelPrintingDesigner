import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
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

// Host backend (examples/host-backend): shared catalog, "我的模板" over HTTP, Go SDK printing.
test('host backend: shared catalog, save to backend, print TSPL with the Go SDK', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto(HOST_DEMO);
  const host = page.locator('label-designer');
  await expect(page.getByTestId('host-backend')).toContainText('后端已连接');
  await expect(host.getByTestId('canvas')).toBeVisible();

  await host.getByTestId('btn-library').click();
  const lib = host.getByTestId('library');
  await expect(lib.getByTestId('lib-catalog-wms')).toBeVisible();
  await lib.getByTestId('lib-catalog-wms').click();
  for (const id of ['location-60x40', 'sku-60x40', 'pallet-100x70']) await expect(lib.getByTestId(`lib-card-${id}`)).toBeVisible();
  await expect(lib.getByTestId('lib-card-order-60x40')).toHaveCount(0);

  // Wide template: does not fit the 72 mm printer, and needs pallet.* which the host does not define.
  await lib.getByTestId('lib-card-pallet-100x70').click();
  await expect(lib.getByTestId('lib-unfit')).toContainText('100mm');
  await expect(lib.getByTestId('lib-missing')).toContainText('2 个变量');

  await lib.getByTestId('lib-card-location-60x40').click();
  await expect(lib.getByTestId('lib-missing')).toHaveCount(0);
  await lib.getByTestId('lib-create').click();
  await expect(page.getByTestId('host-log')).toContainText('templateCreateFromPreset wms/location-60x40@1.0.0');
  const t = await page.evaluate(() => (window as unknown as { hostDesigner: { designer: { getTemplate(): { meta: { id: string; name: string; origin?: unknown } } } } }).hostDesigner.designer.getTemplate());
  expect(t.meta.origin).toEqual({ libraryId: 'wms', templateId: 'location-60x40', version: '1.0.0' });

  await host.getByTestId('btn-save').click();
  await expect(page.getByTestId('host-log')).toContainText('→ 后端');
  await expect(page.getByTestId('host-dirty')).toHaveText('未修改');
  const saved = await (await page.request.get(`${HOST_DEMO}/api/templates`)).json();
  expect(saved).toEqual(expect.arrayContaining([expect.objectContaining({ id: t.meta.id, name: t.meta.name, origin: { libraryId: 'wms', templateId: 'location-60x40', version: '1.0.0' } })]));

  await page.getByTestId('host-mine').click();
  await expect(lib.getByTestId(`mine-${t.meta.id}`)).toContainText('仓储共享模板');
  await lib.getByTestId('lib-close').click();

  // Print: the backend renders with the Go SDK (3 sample records) and returns TSPL.
  await page.getByTestId('host-print').click();
  await expect(page.getByTestId('print-status')).toContainText('3 张标签');
  await expect(page.getByTestId('print-page')).toHaveCount(3);
  await expect(page.getByTestId('print-warning')).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('print-download').click()]);
  expect(download.suggestedFilename()).toMatch(/\.tspl$/);
  const tspl = await readFile(await download.path(), 'latin1');
  expect(tspl).toContain('SIZE 60 mm');
  expect(tspl.match(/PRINT /g)).toHaveLength(3);
  await page.getByTestId('print-close').click();

  await page.getByTestId('host-mine').click();
  await lib.getByTestId(`mine-${t.meta.id}`).getByTestId('mine-delete').click();
  await lib.getByTestId(`mine-${t.meta.id}`).getByTestId('mine-delete-confirm').click();
  await expect(lib.getByTestId(`mine-${t.meta.id}`)).toHaveCount(0);
  const after = await (await page.request.get(`${HOST_DEMO}/api/templates`)).json();
  expect(after.map((x: { id: string }) => x.id)).not.toContain(t.meta.id);
  expect(errors).toEqual([]);
});
