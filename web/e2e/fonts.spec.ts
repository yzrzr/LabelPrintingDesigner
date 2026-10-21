import { expect, test, type Page } from '@playwright/test';
import type { LabelTemplate } from '../packages/core/src';
import { openDesigner, template, trackErrors } from './helpers';

interface Win {
  designer: {
    setTemplate(t: LabelTemplate): void;
    on(name: string, fn: (p: unknown) => void): void;
  };
  fontEvents: Array<{ family: string; kind?: string; elementIds?: string[] }>;
}

async function load(page: Page, t: LabelTemplate) {
  await page.evaluate((tpl) => {
    const w = window as unknown as Win;
    w.fontEvents ??= [];
    if (!(w as unknown as { hooked?: boolean }).hooked) {
      w.designer.on('fontMissing', (p) => w.fontEvents.push(p as Win['fontEvents'][number]));
      (w as unknown as { hooked?: boolean }).hooked = true;
    }
    w.designer.setTemplate(tpl);
  }, t);
}

test('font manager lists the registered fonts with verified fingerprints', async ({ page }) => {
  const errors = trackErrors(page);
  await openDesigner(page, 'fixture=order-60x40');
  await expect(page.getByTestId('font-status')).toHaveText('字体正常');
  await page.getByTestId('btn-fonts').click();
  const dlg = page.getByTestId('fonts');
  await expect(dlg.getByTestId('fonts-summary')).toContainText('1 个字体 · 2 个字重文件 · 全部校验通过');
  const row = dlg.getByTestId('font-row-SourceHanSansSC');
  await expect(row).toContainText('思源黑体');
  await expect(row.getByTestId('font-face-SourceHanSansSC-400')).toHaveClass(/is-ok/);
  await expect(row.getByTestId('font-face-SourceHanSansSC-700')).toHaveClass(/is-ok/);
  await expect(dlg.getByTestId('fonts-problems')).toHaveCount(0);
  await dlg.getByTestId('fonts-close').click();
  await expect(dlg).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('missing font falls back with a warning; fingerprint mismatch is reported', async ({ page }) => {
  await openDesigner(page, 'fixture=order-60x40');
  const t = await template(page);

  const missing = structuredClone(t);
  const el = missing.elements.find((e) => e.id === 'orderNo')!;
  (el.props as { font: { family: string } }).font.family = 'NoSuchFont';
  await load(page, missing);
  await expect(page.getByTestId('font-status')).toContainText('字体：1 个问题');
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).fontEvents.map((e) => `${e.family}:${e.kind}:${e.elementIds?.join(',')}`))).toContain('NoSuchFont:missing:orderNo');
  await page.getByTestId('font-status').click();
  const dlg = page.getByTestId('fonts');
  await expect(dlg.getByTestId('font-problem-missing')).toContainText('NoSuchFont');
  await expect(dlg.getByTestId('font-problem-missing')).toContainText('SourceHanSansSC');
  // Clicking the problem selects the affected element.
  await dlg.getByTestId('font-problem-missing').click();
  await expect(dlg).toHaveCount(0);
  await page.getByTestId('tab-props').click();
  await expect(page.getByTestId('prop-font-info')).toContainText('未注册，打印时回退到默认字体');

  const mismatch = structuredClone(t);
  mismatch.fonts = [{ family: 'SourceHanSansSC', faces: [{ weight: 400, style: 'normal', sha256: '0'.repeat(64) }] }];
  await load(page, mismatch);
  await expect(page.getByTestId('font-status')).toContainText('个问题');
  await page.getByTestId('btn-fonts').click();
  await expect(dlg.getByTestId('font-problem-fingerprint')).toContainText('SourceHanSansSC');
  await expect(dlg.getByTestId('font-problem-missing')).toHaveCount(0);
});
