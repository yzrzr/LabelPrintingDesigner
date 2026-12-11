import { expect, test, type Page } from '@playwright/test';
import { centerOf, mouseDrag, openDesigner, selection, template, toClient, trackErrors } from './helpers';

/** Two text elements 6 mm apart, both selected. */
async function addTwoTexts(page: Page): Promise<string[]> {
  const ids: string[] = [];
  for (const y of ['2', '8']) {
    await page.getByTestId('add-text').click();
    const [id] = await selection(page);
    ids.push(id);
    const field = page.getByTestId('prop-y');
    await field.fill(y);
    await field.press('Enter');
  }
  const { page: sheet } = await template(page);
  await mouseDrag(page, await toClient(page, -2, -2), await toClient(page, sheet.width + 2, sheet.height + 2));
  expect((await selection(page)).sort()).toEqual([...ids].sort());
  return ids;
}

async function groupIntoStack(page: Page): Promise<string> {
  await addTwoTexts(page);
  const first = (await template(page)).elements[0];
  const at = await centerOf(page, first.id);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByTestId('menu-groupStack').click();
  const stacks = (await template(page)).elements.filter((e) => e.type === 'stack');
  expect(stacks).toHaveLength(1);
  return stacks[0].id;
}

test.describe('stack (纵向排列)', () => {
  test('groups two texts into a stack from the context menu', async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page);
    await groupIntoStack(page);
    const els = (await template(page)).elements;
    expect(els).toHaveLength(1);
    expect(els[0].type).toBe('stack');
    expect(errors).toEqual([]);
  });

  test('double click enters the stack and Esc exits', async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page);
    const id = await groupIntoStack(page);
    const at = await centerOf(page, id);
    await page.mouse.dblclick(at.x, at.y);
    await expect.poll(() => page.evaluate(() => (window as any).designer.editor.scope.value)).toEqual({ stackId: id });
    await expect(page.getByTestId('exit-list')).toContainText('完成纵向排列编辑');
    await page.keyboard.press('Escape'); // clears the selection first (if any)
    if (await page.evaluate(() => (window as any).designer.editor.scope.value)) await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => (window as any).designer.editor.scope.value)).toBeNull();
    expect(await selection(page)).toEqual([id]);
    expect(errors).toEqual([]);
  });

  test('preview lists the stack overflow warning', async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page);
    const id = await groupIntoStack(page);
    const at = await centerOf(page, id);
    await page.mouse.click(at.x, at.y);
    expect(await selection(page)).toEqual([id]);
    const h = page.getByTestId('prop-h');
    await h.fill('6');
    await h.press('Enter');
    await page.getByTestId('btn-preview').click();
    await expect(page.getByTestId('preview-warnings')).toContainText('纵向排列超出底线');
    expect(errors).toEqual([]);
  });

  test('groups from the toolbar button, disabled without a selection', async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page);
    await expect(page.getByTestId('btn-group-stack')).toBeDisabled();
    await addTwoTexts(page);
    await expect(page.getByTestId('btn-group-stack')).toBeEnabled();
    await page.getByTestId('btn-group-stack').click();
    const els = (await template(page)).elements;
    expect(els.map((e) => e.type)).toEqual(['stack']);
    await expect(page.getByTestId('btn-group-stack')).toBeDisabled(); // a stack is not groupable
    expect(errors).toEqual([]);
  });
});
