import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { HOST_DEMO, hostHeaders, trackErrors } from './helpers';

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

// M7 acceptance: a host-registered font (JetBrains Mono, TrueType) renders identically in the designer and the Go SDK.
test('host-registered font: designer preview and Go print output are pixel-identical', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto(HOST_DEMO);
  const host = page.locator('label-designer');
  await expect(host.getByTestId('canvas')).toBeVisible();
  await page.waitForFunction(() => {
    const ed = (window as unknown as { hostDesigner: { designer?: { editor: { fontState: { status: string }; fontFaces: { value: Array<{ status: string }> } } } } }).hostDesigner.designer?.editor;
    if (!ed) return false;
    const faces = ed.fontFaces.value;
    return ed.fontState.status === 'ready' && faces.length > 0 && faces.every((f) => f.status !== 'loading');
  });

  await host.getByTestId('btn-fonts').click();
  const fonts = host.getByTestId('fonts');
  await expect(fonts.getByTestId('font-row-JetBrainsMono')).toContainText('JetBrains Mono（宿主注册）');
  await expect(fonts.getByTestId('font-row-JetBrainsMono')).toContainText('SIL Open Font License');
  await expect(fonts.getByTestId('fonts-summary')).toContainText('2 个字体 · 4 个字重文件 · 全部校验通过');
  await fonts.getByTestId('fonts-close').click();

  // The WMS location label (code in JetBrains Mono Bold) with the backend's records, plus a glyph sheet:
  // ASCII and accented (compound) glyphs in both weights at several sizes.
  let chars = '';
  for (let c = 33; c < 127; c++) chars += String.fromCharCode(c);
  chars += ' ÀÅÇÉÎÑÕÜàåçéîñõüÿĀăĄćČďĘěğİıŁńŇőŒřŚşŠţŤůűŸźżŽ€™©®°±§¶•…';
  const sheet = {
    schemaVersion: '1.0',
    meta: { id: 'glyph_sheet', name: 'glyph sheet' },
    unit: 'mm',
    page: { width: 72, height: 125 },
    elements: [6, 8, 9.5, 11, 14].flatMap((size, i) =>
      [400, 700].map((weight, j) => ({ id: `t${i}_${weight}`, type: 'text', x: 1, y: 1 + (i * 2 + j) * 12.3, width: 70, height: 12, props: { content: chars, font: { family: 'JetBrainsMono', size, weight }, lineHeight: 1.1, overflow: 'clip' } })),
    ),
  };
  const cases = [
    { tpl: await (await page.request.get(`${HOST_DEMO}/api/library/location-60x40.json`, { headers: hostHeaders() })).json(), data: await (await page.request.get(`${HOST_DEMO}/api/records`, { headers: hostHeaders() })).json(), pages: 3, size: '480x320' },
    { tpl: sheet, data: {}, pages: 1, size: '575x999' },
  ];
  for (const c of cases) {
    const goOut = await (await page.request.post(`${HOST_DEMO}/api/print`, { headers: hostHeaders(true), data: { template: c.tpl, data: c.data } })).json();
    expect(goOut.warnings).toEqual([]);
    expect(goOut.pages).toHaveLength(c.pages);
    const diff = await page.evaluate(
      async ({ tpl, data, goPages }) => {
        const d = (window as unknown as { hostDesigner: { designer: { setTemplate(t: unknown): void; renderLocal(data: unknown, o: { format: 'png' }): Promise<Blob[]> } } }).hostDesigner.designer;
        d.setTemplate(tpl);
        const mine = await d.renderLocal(data, { format: 'png' });
        const pixels = async (src: Blob | string) => {
          const bmp = await createImageBitmap(typeof src === 'string' ? await (await fetch(src)).blob() : src);
          const cv = new OffscreenCanvas(bmp.width, bmp.height);
          const ctx = cv.getContext('2d')!;
          ctx.drawImage(bmp, 0, 0);
          const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
          const ink = new Uint8Array(bmp.width * bmp.height);
          let n = 0;
          for (let i = 0; i < ink.length; i++) n += ink[i] = px[i * 4] < 128 ? 1 : 0;
          return { w: bmp.width, h: bmp.height, ink, n };
        };
        const res = [];
        for (let i = 0; i < goPages.length; i++) {
          const a = await pixels(mine[i]);
          const b = await pixels(goPages[i]);
          let diff = 0;
          for (let j = 0; j < a.ink.length; j++) diff += a.ink[j] !== b.ink[j] ? 1 : 0;
          res.push({ size: `${a.w}x${a.h}/${b.w}x${b.h}`, ink: a.n, diff });
        }
        return { pages: mine.length, res };
      },
      { tpl: c.tpl, data: c.data, goPages: goOut.pages as string[] },
    );
    expect(diff.pages).toBe(c.pages);
    for (const r of diff.res) {
      expect(r.size).toBe(`${c.size}/${c.size}`);
      expect(r.ink).toBeGreaterThan(1000);
      expect(r.diff).toBe(0);
    }
  }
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
  const saved = await (await page.request.get(`${HOST_DEMO}/api/templates`, { headers: hostHeaders() })).json();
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
  const after = await (await page.request.get(`${HOST_DEMO}/api/templates`, { headers: hostHeaders() })).json();
  expect(after.map((x: { id: string }) => x.id)).not.toContain(t.meta.id);
  expect(errors).toEqual([]);
});

// Print data that omits a requiredVariables path: the backend warns, and the dialog shows it.
test('print dialog shows missing variables reported by the Go SDK', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto(HOST_DEMO);
  const host = page.locator('label-designer');
  await expect(host.getByTestId('canvas')).toBeVisible();
  const tpl = await (await page.request.get(`${HOST_DEMO}/api/library/location-60x40.json`, { headers: hostHeaders() })).json();
  // exportTemplate() recomputes requiredVariables from bindings, so the missing path has to be used.
  tpl.elements.find((e: { id: string }) => e.id === 'zone').props.content = '缺：{{order.notInRecords}}';
  await page.evaluate((t) => {
    (window as unknown as { hostDesigner: { designer: { setTemplate(t: unknown): void } } }).hostDesigner.designer.setTemplate(t);
  }, tpl);
  await page.getByTestId('host-print').click();
  const warn = page.locator('[data-testid="print-warning"][data-code="missing-variables"]');
  await expect(warn).toBeVisible();
  await expect(warn).toContainText('order.notInRecords');
  await expect(warn).not.toContainText('location.code');
  await expect(page.getByTestId('print-status')).toContainText('order.notInRecords');
  await expect(page.getByTestId('print-page')).toHaveCount(3);
  expect(errors).toEqual([]);
});
