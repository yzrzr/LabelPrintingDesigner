import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { openDesigner, trackErrors } from './helpers';

const FIXTURES = path.resolve(import.meta.dirname, '../../spec/fixtures');
const names = fs.readdirSync(FIXTURES).filter((n) => fs.existsSync(path.join(FIXTURES, n, 'template.json')));

for (const name of names) {
  test(`opens fixture ${name} without errors`, async ({ page }) => {
    const errors = trackErrors(page);
    await openDesigner(page, `fixture=${name}`);
    if (name === 'image-decode') {
      const notice = page.getByTestId('notice');
      await expect(notice).toContainText('近似');
      await expect(page.getByTestId('dialog')).toHaveCount(0);
      const focusedDismiss = await notice.getByTestId('notice-dismiss').evaluate((el) => {
        const root = el.getRootNode();
        return root instanceof ShadowRoot ? root.activeElement === el : el.ownerDocument.activeElement === el;
      });
      expect(focusedDismiss).toBe(false);
    }
    await page.getByTestId('btn-preview').click();
    await expect(page.getByTestId('preview-page')).toHaveText(/第 1 \/ \d+ 张/);
    await page.getByTestId('preview-close').click();
    if (name === 'image-decode') {
      await page.getByTestId('notice-dismiss').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('notice')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}

test('jpeg notice paints under a tall dialog', async ({ page }) => {
  await openDesigner(page, 'fixture=image-decode');
  await expect(page.getByTestId('notice')).toBeVisible();
  await page.evaluate(() => {
    const ed = (window as unknown as { designer: { editor: { showDialog(title: string, message: string, details: string[]): void } } }).designer.editor;
    ed.showDialog(
      '导入完成',
      '模板已导入，请检查以下事项：',
      Array.from({ length: 48 }, (_, i) => `缺少变量：order.field${i}（当前系统未定义，打印时为空）`),
    );
  });
  const probe = await page.getByTestId('dialog-ok').evaluate((button) => {
    const root = button.getRootNode() as ShadowRoot;
    const notice = root.querySelector('[data-testid="notice"]') as HTMLElement | null;
    const backdrop = button.closest('.ld-modal-backdrop') as HTMLElement | null;
    if (!notice || !backdrop) return { error: 'missing notice or backdrop' };
    notice.style.pointerEvents = 'auto';
    const nb = notice.getBoundingClientRect();
    const bb = button.getBoundingClientRect();
    const x = bb.left + bb.width / 2;
    const y = bb.top + 1;
    const overlaps = y >= nb.top && y <= nb.bottom && x >= nb.left && x <= nb.right;
    const hit = root.elementFromPoint(x, y);
    const hitTestId = hit?.getAttribute('data-testid') ?? hit?.closest('[data-testid]')?.getAttribute('data-testid') ?? null;
    return {
      overlaps,
      hitTestId,
      zNotice: Number(getComputedStyle(notice).zIndex),
      zModal: Number(getComputedStyle(backdrop).zIndex),
    };
  });
  expect(probe, JSON.stringify(probe)).toMatchObject({ overlaps: true, hitTestId: 'dialog-ok' });
  expect(probe.zModal).toBeGreaterThan(probe.zNotice);
});
