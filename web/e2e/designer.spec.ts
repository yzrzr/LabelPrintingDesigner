import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { validateSchema } from '../packages/core/src/schema';
import { centerOf, element, mouseDrag, openDesigner, selection, template, toClient, trackErrors, zoom } from './helpers';

const FIXTURES = path.resolve(import.meta.dirname, '../../spec/fixtures');

test.describe('editing', () => {
  test('adds an element, drags it with snapping and undoes/redoes', async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page);
    await expect(page.getByTestId('btn-undo')).toBeDisabled();
    await page.getByTestId('add-rect').click();
    const [id] = await selection(page);
    expect(id).toBeTruthy();
    const before = (await element(page, id))!;

    const from = await centerOf(page, id);
    const to = await toClient(page, before.x + before.width / 2 + 7.3, before.y + before.height / 2 + 3.1);
    await mouseDrag(page, from, to);
    const after = (await element(page, id))!;
    expect(after.x).toBeGreaterThan(before.x + 6);
    expect(after.y).toBeGreaterThan(before.y + 2);

    await page.getByTestId('btn-undo').click();
    expect((await element(page, id))!.x).toBeCloseTo(before.x);
    await page.getByTestId('btn-redo').click();
    expect((await element(page, id))!.x).toBeCloseTo(after.x);
    await page.getByTestId('btn-undo').click();
    await page.getByTestId('btn-undo').click();
    expect(await element(page, id)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('snaps a dragged element to the page edge', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const el = (await element(page, 'qr'))!;
    const from = await centerOf(page, 'qr');
    // 0.2 mm short of the right edge: inside the 6 px snap threshold at fit zoom
    const dx = 60 - (el.x + el.width) - 0.2;
    const to = await toClient(page, el.x + el.width / 2 + dx, el.y + el.height / 2);
    await mouseDrag(page, from, to);
    const moved = (await element(page, 'qr'))!;
    expect(moved.x + moved.width).toBeCloseTo(60, 2);
  });

  test('resizes with a corner handle and edits geometry in the properties panel', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const c = await centerOf(page, 'barcode');
    await page.mouse.click(c.x, c.y);
    expect(await selection(page)).toEqual(['barcode']);
    const el = (await element(page, 'barcode'))!;
    const se = await toClient(page, el.x + el.width, el.y + el.height);
    const target = await toClient(page, el.x + el.width - 5.17, el.y + el.height + 1.33);
    await mouseDrag(page, se, target);
    const resized = (await element(page, 'barcode'))!;
    expect(resized.width).toBeLessThan(el.width - 4);
    expect(resized.height).toBeGreaterThan(el.height + 0.5);

    const x = page.getByTestId('prop-x');
    await x.fill('3.5');
    await x.press('Enter');
    expect((await element(page, 'barcode'))!.x).toBeCloseTo(3.5);
    const content = page.getByTestId('prop-barcode-content');
    await content.fill('{{order.orderNo}}-X');
    await content.blur();
    await expect.poll(async () => ((await element(page, 'barcode')) as { props: { content: string } }).props.content).toBe('{{order.orderNo}}-X');
  });

  test('marquee selects several elements, keyboard copy/paste/delete work', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const a = await toClient(page, 0.5, 20.9);
    const b = await toClient(page, 59.5, 33);
    await mouseDrag(page, a, b);
    expect((await selection(page)).sort()).toEqual(['address', 'receiver', 'sep1']);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    expect((await template(page)).elements).toHaveLength(13);
    await page.keyboard.press('Delete');
    expect((await template(page)).elements).toHaveLength(10);
    await page.keyboard.press('Control+z');
    expect((await template(page)).elements).toHaveLength(13);
  });

  test('right click opens the context menu and rotates', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const p = await centerOf(page, 'barcode');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await page.getByTestId('menu-rotate').click();
    expect((await element(page, 'barcode'))!.rotation).toBe(90);
    await expect(page.getByTestId('context-menu')).toBeHidden();
  });

  test('ctrl+wheel zooms around the pointer, fit restores', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const z0 = await zoom(page);
    const p = await centerOf(page, 'qr');
    await page.mouse.move(p.x, p.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    await expect.poll(() => zoom(page)).toBeGreaterThan(z0 * 1.2);
    const q = await centerOf(page, 'qr');
    expect(Math.abs(q.x - p.x)).toBeLessThan(3);
    await page.getByTestId('btn-fit').click();
    expect(await zoom(page)).toBeCloseTo(z0, 3);
  });

  test('double click edits text inline', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    const p = await centerOf(page, 'urgent');
    await page.mouse.dblclick(p.x, p.y);
    const ed = page.getByTestId('inline-editor');
    await expect(ed).toBeVisible();
    await ed.fill('特急');
    await page.keyboard.press('Escape');
    await expect(ed).toBeHidden();
    expect(((await element(page, 'urgent')) as { props: { content: string } }).props.content).toBe('特急');
  });

  test('new label from a preset defaults to 60×40 and custom sizes apply', async ({ page }) => {
    await openDesigner(page);
    expect((await template(page)).page).toMatchObject({ width: 60, height: 40 });
    await page.getByTestId('tab-page').click();
    const w = page.getByTestId('page-w');
    await w.fill('70');
    await w.press('Enter');
    const h = page.getByTestId('page-h');
    await h.fill('100');
    await h.press('Enter');
    expect((await template(page)).page).toMatchObject({ width: 70, height: 100 });
  });
});

test.describe('variables', () => {
  test('binds a variable and inserts a list region that can be edited in place', async ({ page }) => {
    await openDesigner(page);
    await page.getByTestId('tab-variables').click();
    const panel = page.getByTestId('variables-panel');
    await expect(panel).toBeVisible();
    await panel.getByTestId('var-order.orderNo').click();
    let t = await template(page);
    expect(t.elements).toHaveLength(1);
    expect(t.elements[0]).toMatchObject({ type: 'text', props: { content: '{{order.orderNo}}' } });

    await page.getByTestId('var-search').fill('收件');
    await expect(panel.getByTestId('var-order.orderNo')).toBeHidden();
    await expect(panel.getByTestId('var-order.receiver')).toBeVisible();
    await expect(panel.getByTestId('var-order.receiver.name')).toBeVisible();
    await expect(panel.getByTestId('var-order')).toBeVisible();
    await page.getByTestId('var-search').fill('');

    await panel.getByTestId('insert-list-items').click();
    t = await template(page);
    const list = t.elements.find((e) => e.type === 'list')!;
    expect(list).toMatchObject({ props: { source: 'items', itemAlias: 'item' } });

    await page.getByTestId('edit-list').click();
    await expect(page.getByTestId('exit-list')).toBeVisible();
    await page.getByTestId('tab-insert').click();
    await page.getByTestId('add-text').click();
    t = await template(page);
    expect((t.elements.find((e) => e.type === 'list') as { props: { row: { elements: unknown[] } } }).props.row.elements).toHaveLength(5);
    await page.getByTestId('exit-list').click();
    expect(await selection(page)).toEqual([list.id]);
    expect(validateSchema(t)).toEqual([]);
  });

  test('manual JSON test data drives the design view', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    await page.getByTestId('tab-data').click();
    await page.getByTestId('data-src-manual').click();
    await page.getByTestId('data-json').fill(JSON.stringify({ order: { orderNo: 'MANUAL-1' } }));
    await page.getByTestId('data-apply').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { designer: { editor: { testData: { value: unknown } } } }).designer.editor.testData.value)).toEqual({ order: { orderNo: 'MANUAL-1' } });
  });
});

test.describe('preview and export', () => {
  test('previews multi-page output and pages through it', async ({ page }) => {
    await openDesigner(page, 'fixture=order-70x100');
    const data20 = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'order-70x100/data-20.json'), 'utf8'));
    await page.evaluate((d) => (window as unknown as { designer: { setSampleData(d: unknown): void } }).designer.setSampleData(d), data20);
    await page.getByTestId('btn-preview').click();
    await expect(page.getByTestId('preview')).toBeVisible();
    await expect(page.getByTestId('preview-page')).toHaveText('第 1 / 3 张');
    await page.getByTestId('preview-next').click();
    await expect(page.getByTestId('preview-page')).toHaveText('第 2 / 3 张');
    const download = page.waitForEvent('download');
    await page.getByTestId('preview-png').click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/);
    await page.getByTestId('preview-close').click();
    await expect(page.getByTestId('preview')).toBeHidden();
  });

  test('exports schema-valid template JSON and a test bundle', async ({ page }) => {
    await openDesigner(page, 'fixture=order-60x40');
    await page.getByTestId('add-qrcode').click();
    const dl = page.waitForEvent('download');
    await page.getByTestId('btn-export').click();
    const file = await (await dl).path();
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(validateSchema(json)).toEqual([]);
    expect(json.elements).toHaveLength(11);
    expect(json.meta.requiredVariables).toContain('order.orderNo');

    const dl2 = page.waitForEvent('download');
    await page.getByTestId('btn-bundle').click();
    const zip = fs.readFileSync(await (await dl2).path());
    expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(zip.toString('latin1')).toContain('template.json');
  });

  test('imports a template JSON file', async ({ page }) => {
    await openDesigner(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('btn-import').click();
    await (await chooser).setFiles(path.join(FIXTURES, 'product-60x40/template.json'));
    await expect.poll(async () => (await template(page)).elements.length).toBeGreaterThan(0);
    expect((await template(page)).meta?.id).toBe(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'product-60x40/template.json'), 'utf8')).meta?.id);
  });
});
