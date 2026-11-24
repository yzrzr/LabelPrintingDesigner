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
