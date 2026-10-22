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
      const notice = page.getByTestId('dialog');
      await expect(notice).toContainText('近似');
      await notice.getByRole('button', { name: '知道了' }).click();
      await expect(notice).toHaveCount(0);
    }
    await page.getByTestId('btn-preview').click();
    await expect(page.getByTestId('preview-page')).toHaveText(/第 1 \/ \d+ 张/);
    await page.getByTestId('preview-close').click();
    expect(errors).toEqual([]);
  });
}
