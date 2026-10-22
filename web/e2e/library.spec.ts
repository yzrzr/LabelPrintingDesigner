import path from 'node:path';
import { expect, test } from '@playwright/test';
import { openDesigner, template, trackErrors } from './helpers';

const FIXTURES = path.resolve(import.meta.dirname, '../../spec/fixtures');

const uniqueDb = () => `e2e-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('template library: categories, search, preview, new from a preset records its origin', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, `db=${uniqueDb()}`);
  const before = (await template(page)).meta!.id;
  await page.getByTestId('btn-library').click();
  const lib = page.getByTestId('library');
  await expect(lib).toBeVisible();
  for (const id of ['order-60x40', 'product-60x40', 'order-70x100']) await expect(lib.getByTestId(`lib-card-${id}`)).toBeVisible();
  // Rendered thumbnails.
  await expect(lib.getByTestId('lib-card-order-60x40').locator('img')).toBeVisible();

  await lib.getByTestId('lib-cat-price-tag').click();
  await expect(lib.getByTestId('lib-card-product-60x40')).toBeVisible();
  await expect(lib.getByTestId('lib-card-order-60x40')).toHaveCount(0);
  await lib.getByTestId('lib-cat-all').click();
  await lib.getByTestId('lib-search').fill('分页');
  await expect(lib.getByTestId('lib-card-order-70x100')).toBeVisible();
  await expect(lib.getByTestId('lib-card-order-60x40')).toHaveCount(0);
  await lib.getByTestId('lib-search').fill('');
  await lib.getByTestId('lib-size').selectOption('60x40');
  await expect(lib.getByTestId('lib-card-order-70x100')).toHaveCount(0);
  await lib.getByTestId('lib-size').selectOption('');

  // Contract check: the playground host defines the order variables only.
  await lib.getByTestId('lib-card-product-60x40').click();
  await expect(lib.getByTestId('lib-detail-name')).toHaveText('商品价签 60×40');
  await expect(lib.getByTestId('lib-preview-img')).toBeVisible();
  await expect(lib.getByTestId('lib-missing')).toContainText('5 个变量');

  await lib.getByTestId('lib-card-order-60x40').click();
  await expect(lib.getByTestId('lib-detail-name')).toHaveText('订单标签 60×40');
  await expect(lib.getByTestId('lib-missing')).toHaveCount(0);
  await expect(lib.getByTestId('lib-vars')).toContainText('order.orderNo');
  await lib.getByTestId('lib-create').click();
  await expect(lib).toHaveCount(0);
  await expect(page.getByTestId('toast')).toContainText('已从「订单标签 60×40」新建');

  const t = await template(page);
  expect(t.meta!.id).not.toBe(before);
  expect(t.meta!.id).not.toBe('tpl_order_60x40');
  expect(t.meta!.origin).toEqual({ libraryId: 'builtin', templateId: 'order-60x40', version: '1.0.0' });
  expect(t.elements.length).toBeGreaterThan(5);
  await expect(page.getByTestId('btn-save')).toHaveClass(/is-dirty/);
  expect(errors).toEqual([]);
});

test('new from a library template that needs undefined variables lists them', async ({ page }) => {
  await openDesigner(page, `db=${uniqueDb()}`);
  await page.getByTestId('btn-library').click();
  await page.getByTestId('lib-card-product-60x40').click();
  await page.getByTestId('lib-create').click();
  const dlg = page.getByTestId('dialog');
  await expect(dlg).toContainText('从模板新建');
  await expect(dlg).toContainText('item.barcode');
  expect((await template(page)).meta!.origin?.templateId).toBe('product-60x40');
});

test('我的模板 live in IndexedDB: save, rename, copy, reload, open, delete', async ({ page }) => {
  const errors = trackErrors(page);
  page.on('dialog', (d) => void d.accept());
  const db = uniqueDb();
  await openDesigner(page, `fixture=order-60x40&db=${db}`);
  const id = (await template(page)).meta!.id!;
  await page.getByTestId('btn-save').click();
  await expect(page.locator('#note')).toContainText('已保存到本地');

  await page.locator('#mine').click();
  const lib = page.getByTestId('library');
  const row = lib.getByTestId(`mine-${id}`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId('mine-name')).toHaveText('订单标签 60×40');
  await expect(row).toContainText('内置通用示例');

  await row.getByTestId('mine-rename').click();
  await row.getByTestId('mine-rename-input').fill('出库订单标签');
  await row.getByTestId('mine-rename-input').press('Enter');
  await expect(row.getByTestId('mine-name')).toHaveText('出库订单标签');
  expect((await template(page)).meta!.name).toBe('出库订单标签');

  await row.getByTestId('mine-copy').click();
  await expect(lib.locator('[data-testid^="mine-tpl"]')).toHaveCount(2);
  await expect(lib.getByTestId('mine-name').filter({ hasText: '出库订单标签 副本' })).toBeVisible();

  // Nothing in localStorage; everything survives a reload from IndexedDB.
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('labelkit.playground')))).toEqual([]);
  await openDesigner(page, `fresh&db=${db}`);
  await page.locator('#mine').click();
  await expect(lib.locator('[data-testid^="mine-tpl"]')).toHaveCount(2);
  const copyRow = lib.locator('[data-testid^="mine-tpl"]').filter({ hasText: '副本' });
  await copyRow.getByTestId('mine-open').click();
  await expect(lib).toHaveCount(0);
  const opened = await template(page);
  expect(opened.meta!.name).toBe('出库订单标签 副本');
  expect(opened.meta!.id).not.toBe(id);
  expect(opened.meta!.origin?.templateId).toBe('order-60x40');

  await page.locator('#mine').click();
  await lib.getByTestId(`mine-${id}`).getByTestId('mine-delete').click();
  await lib.getByTestId(`mine-${id}`).getByTestId('mine-delete-confirm').click();
  await expect(lib.getByTestId(`mine-${id}`)).toHaveCount(0);
  await expect(lib.locator('[data-testid^="mine-tpl"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('library hides templates that do not fit the printer when asked', async ({ page }) => {
  await openDesigner(page, `db=${uniqueDb()}`);
  await page.evaluate(() =>
    (window as unknown as { designer: { setTemplateLibrary(o: unknown): void } }).designer.setTemplateLibrary({
      catalogs: [
        {
          libraryId: 'wide',
          name: '宽幅',
          templates: [{ id: 'w100', name: '宽幅 100×50', size: { width: 100, height: 50 }, minPrintWidth: 100, template: { schemaVersion: '1.0', meta: { id: 'w', name: 'w' }, unit: 'mm', page: { width: 100, height: 50 }, elements: [] } }],
        },
      ],
    }),
  );
  await page.getByTestId('btn-library').click();
  const lib = page.getByTestId('library');
  await lib.getByTestId('lib-card-w100').click();
  await expect(lib.getByTestId('lib-unfit')).toContainText('100mm');
  await lib.getByTestId('lib-hide-unfit').check();
  await expect(lib.getByTestId('lib-card-w100')).toHaveCount(0);
  await expect(lib.getByTestId('lib-card-order-60x40')).toBeVisible();
});

test('importing a saved template id asks to overwrite, save as new, or cancel', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await openDesigner(page, `fixture=order-60x40&db=${uniqueDb()}`);
  const id = (await template(page)).meta!.id!;
  await page.getByTestId('btn-save').click();
  await expect(page.locator('#note')).toContainText('已保存到本地');

  const file = path.join(FIXTURES, 'order-60x40/template.json');
  const choose = async () => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('btn-import').click();
    await (await chooser).setFiles(file);
  };

  await choose();
  const dlg = page.getByTestId('dialog');
  await expect(dlg).toContainText('模板已存在');
  await page.getByTestId('dialog-cancel').click();
  await expect(dlg).toHaveCount(0);
  expect((await template(page)).meta!.id).toBe(id);

  await choose();
  await expect(page.getByTestId('dialog-overwrite')).toBeVisible();
  await page.getByTestId('dialog-overwrite').click();
  await expect(dlg).toContainText('保存后会覆盖');
  expect((await template(page)).meta!.id).toBe(id);
  await page.getByTestId('dialog-ok').click();

  await choose();
  await page.getByTestId('dialog-rename').click();
  await expect(dlg).toContainText('新编号');
  expect((await template(page)).meta!.id).not.toBe(id);
});
