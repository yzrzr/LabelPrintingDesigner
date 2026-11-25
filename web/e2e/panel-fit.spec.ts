import { expect, test, type Locator, type Page } from '@playwright/test';
import { centerOf, expectPopoverReallyVisible, openDesigner, trackErrors } from './helpers';

async function fullyInsideViewport(page: Page, loc: Locator) {
  const box = (await loc.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.width).toBeGreaterThan(40);
  expect(box.height).toBeGreaterThan(24);
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 1);
  return box;
}

/** The value text and its unit both sit inside the stepper, with the glyphs unclipped. */
async function readStepper(loc: Locator) {
  return loc.evaluate((input: HTMLInputElement) => {
    const cs = getComputedStyle(input);
    const root = input.getRootNode();
    const probe = document.createElement('span');
    probe.textContent = input.value;
    probe.style.cssText = `position:absolute;left:-9999px;top:0;white-space:nowrap;font:${cs.font};`;
    (root instanceof ShadowRoot ? root : document.body).appendChild(probe);
    const textW = probe.getBoundingClientRect().width;
    probe.remove();
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const box = input.parentElement!;
    const br = box.getBoundingClientRect();
    const ir = input.getBoundingClientRect();
    const suffix = box.querySelector('.ld-num-suffix');
    const sr = suffix?.getBoundingClientRect();
    const panel = input.closest('.ld-right')?.getBoundingClientRect();
    const buttons = [...box.querySelectorAll('.ld-num-btn')].map((b) => b.getBoundingClientRect());
    return {
      value: input.value,
      textW,
      client: input.clientWidth,
      fits: textW + pad <= input.clientWidth + 1,
      suffix: suffix?.textContent ?? '',
      suffixFits: !suffix || (!!sr && sr.width > 0 && sr.left >= ir.right - 1 && sr.right <= br.right + 0.5),
      inPanel: !panel || (br.left >= panel.left - 1 && br.right <= panel.right + 1),
      buttonsFit: buttons.length === 2 && buttons.every((r) => r.width > 0 && r.left >= br.left - 0.5 && r.right <= br.right + 0.5),
    };
  });
}

async function setStepper(page: Page, testid: string, value: string, unit: string) {
  const input = page.getByTestId(testid);
  await input.fill(value);
  await input.press('Enter');
  await expect(input).toHaveValue(value);
  const fit = await readStepper(input);
  expect(fit.textW, `${testid} measured`).toBeGreaterThan(20);
  expect(fit.fits, `${testid} ${JSON.stringify(fit)}`).toBe(true);
  expect(fit.suffix).toBe(unit);
  expect(fit.suffixFits, `${testid} suffix ${JSON.stringify(fit)}`).toBe(true);
  expect(fit.inPanel, `${testid} panel ${JSON.stringify(fit)}`).toBe(true);
  if (await page.getByTestId('designer').evaluate((el) => el.classList.contains('ld-coarse'))) {
    expect(fit.buttonsFit, `${testid} buttons ${JSON.stringify(fit)}`).toBe(true);
  }
}

/** Windows "always show scrollbars" reserves about 15px. Overlay Chrome does not, so force it. */
async function reserveClassicScrollbar(page: Page, width = 15) {
  await page.getByTestId('designer').evaluate((root, width) => {
    const parent = root.getRootNode() instanceof ShadowRoot ? root.getRootNode() : document.head;
    let tag = parent.querySelector('#e2e-scrollbar');
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'e2e-scrollbar';
      parent.appendChild(tag);
    }
    tag.textContent = `
      .ld-panel { overflow-y: scroll; scrollbar-gutter: stable; }
      .ld-panel::-webkit-scrollbar { width: ${width}px; height: ${width}px; }
      .ld-panel::-webkit-scrollbar-thumb { background: #c8c8c8; }
    `;
  }, width);
  const gutter = await page.locator('.ld-right .ld-panel').evaluate((el) => el.offsetWidth - el.clientWidth);
  expect(gutter).toBeGreaterThanOrEqual(width - 1);
}

async function setLabeledStepper(page: Page, label: string, value: string, unit: string | null) {
  const input = page.locator('.ld-field-label', { hasText: label }).locator('xpath=..').locator('input');
  await input.fill(value);
  await input.press('Enter');
  await expect(input).toHaveValue(value);
  const fit = await readStepper(input);
  expect(fit.textW, `${label} measured`).toBeGreaterThan(8);
  expect(fit.fits, `${label} ${JSON.stringify(fit)}`).toBe(true);
  if (unit !== null) expect(fit.suffix).toBe(unit);
  expect(fit.suffixFits, `${label} suffix ${JSON.stringify(fit)}`).toBe(true);
  expect(fit.inPanel, `${label} panel ${JSON.stringify(fit)}`).toBe(true);
  if (await page.getByTestId('designer').evaluate((el) => el.classList.contains('ld-coarse'))) {
    expect(fit.buttonsFit, `${label} buttons ${JSON.stringify(fit)}`).toBe(true);
  }
}

test('variable picker stays fully visible on a small viewport', async ({ page }) => {
  const errors = trackErrors(page);
  await page.setViewportSize({ width: 960, height: 560 });
  await openDesigner(page, 'fixture=order-60x40');
  const order = await centerOf(page, 'orderNo');
  await page.mouse.click(order.x, order.y);
  const btn = page.locator('.ld-props').getByRole('button', { name: '变量', exact: true }).first();
  await btn.click();
  const pop = page.getByTestId('pop-vars');
  await expect(pop).toContainText('订单编号');
  await expect(pop).toContainText('order.orderNo');
  await expect(pop).toContainText('$now');
  await expect(pop).toContainText('$page');
  await expect(pop).toContainText('$copy');
  await expectPopoverReallyVisible(page, 'pop-vars');
  const box = await fullyInsideViewport(page, pop);
  expect(box.width).toBeLessThanOrEqual(960 - 16);
  expect(await pop.evaluate((el) => !!el.closest('.ld-panel'))).toBe(false);

  const label = pop.locator('.ld-menu-item', { hasText: '订单编号' }).locator('span').first();
  const labelBox = await label.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const popR = el.closest('.ld-popover')!.getBoundingClientRect();
    return {
      left: r.left,
      right: r.right,
      popLeft: popR.left,
      popRight: popR.right,
      text: el.textContent,
      ellipsized: el.scrollWidth > el.clientWidth + 1,
    };
  });
  expect(labelBox.text).toBe('订单编号');
  expect(labelBox.ellipsized).toBe(false);
  expect(labelBox.left).toBeGreaterThanOrEqual(labelBox.popLeft - 0.5);
  expect(labelBox.right).toBeLessThanOrEqual(labelBox.popRight + 0.5);

  await pop.locator('.ld-menu-item', { hasText: '订单编号' }).click();
  await expect(pop).toBeHidden();
  await expect(page.getByTestId('prop-content')).toHaveValue(/\{\{order\.orderNo\}\}/);

  // The condition picker sits at the bottom of the panel; a short window must flip or clamp it.
  await page.locator('.ld-props').getByRole('button', { name: '变量', exact: true }).last().click();
  await expectPopoverReallyVisible(page, 'pop-vars');
  await fullyInsideViewport(page, page.getByTestId('pop-vars'));
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();

  await page.getByTestId('issues').click();
  const issues = page.getByTestId('pop-issues');
  await expect(issues).toBeVisible();
  await expectPopoverReallyVisible(page, 'pop-issues');
  const issuesBox = await fullyInsideViewport(page, issues);
  expect(issuesBox.width).toBeLessThanOrEqual(960 - 16);
  expect(errors).toEqual([]);
});

test('variable picker shrinks and truncates when the designer is narrower than the menu', async ({ page }) => {
  const errors = trackErrors(page);
  await page.setViewportSize({ width: 960, height: 700 });
  await openDesigner(page, 'fixture=order-60x40');
  await page.evaluate(() => {
    (window as unknown as { designer: { setVariables(v: unknown[]): void } }).designer.setVariables([
      {
        key: 'sku',
        label: '货品',
        type: 'object',
        fields: [
          { key: 'code', label: '货品编码', type: 'string', sample: 'SKU-100234' },
          { key: 'name', label: '这是一个非常非常非常非常非常非常非常非常非常非常非常非常长的品名标签', type: 'string' },
          ...Array.from({ length: 14 }, (_, i) => ({ key: `f${i}`, label: `附加字段${i}`, type: 'string' })),
        ],
      },
    ]);
  });
  const order = await centerOf(page, 'orderNo');
  await page.mouse.click(order.x, order.y);
  await page.locator('.ld-props').getByRole('button', { name: '变量', exact: true }).first().click();
  const pop = page.getByTestId('pop-vars');
  await expect(pop).toContainText('货品编码');
  await expect(pop).toContainText('sku.code');
  await expect(pop).toContainText('$now');
  const longSpan = pop.locator('.ld-menu-item', { hasText: '长的品名' }).locator('span').first();
  await expect
    .poll(() =>
      longSpan.evaluate((el) => ({
        ellipsis: getComputedStyle(el).textOverflow,
        clipped: el.scrollWidth > el.clientWidth + 1,
        inside: el.getBoundingClientRect().right <= el.closest('.ld-popover')!.getBoundingClientRect().right + 1,
      })),
    )
    .toEqual({ ellipsis: 'ellipsis', clipped: true, inside: true });

  const list = pop.locator('.ld-varpicker-list');
  const scrolls = await list.evaluate((el) => el.scrollHeight > el.clientHeight + 2 || el.parentElement!.scrollHeight > el.parentElement!.clientHeight + 2);
  expect(scrolls).toBe(true);
  await list.evaluate((el) => {
    const scroller = el.scrollHeight > el.clientHeight + 2 ? el : el.parentElement!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await fullyInsideViewport(page, pop);

  await page.locator('.ld-collapse-left').click();
  await page.setViewportSize({ width: 312, height: 700 });
  await page.locator('.ld-props').getByRole('button', { name: '变量', exact: true }).first().click();
  await expect(pop).toBeVisible();
  const narrow = await fullyInsideViewport(page, pop);
  expect(narrow.width).toBeLessThan(300);
  expect(narrow.width).toBeLessThanOrEqual(312 - 16);
  const code = pop.locator('.ld-menu-item', { hasText: '货品编码' }).locator('span').first();
  const codeBox = await code.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, text: el.textContent, ellipsized: el.scrollWidth > el.clientWidth + 1 };
  });
  expect(codeBox.text).toBe('货品编码');
  expect(codeBox.left).toBeGreaterThanOrEqual(narrow.x - 0.5);
  expect(codeBox.ellipsized).toBe(false);
  expect(errors).toEqual([]);
});

test('coarse and desktop steppers keep values readable', async ({ page }) => {
  const errors = trackErrors(page);

  await page.setViewportSize({ width: 1920, height: 950 });
  await openDesigner(page, 'fixture=order-60x40&layout=touch');
  await expect(page.getByTestId('designer')).toHaveClass(/ld-coarse/);
  const wide = (await page.locator('.ld-right').boundingBox())!;
  // Fixed 360px. 36px buttons and 2px padding keep a 3-digit, 2-decimal mm
  // value ("123.55") inside the stepper, and the rail must not grow with vw.
  expect(wide.width).toBeGreaterThanOrEqual(356);
  expect(wide.width).toBeLessThanOrEqual(364);

  const order = await centerOf(page, 'orderNo');
  await page.mouse.click(order.x, order.y);
  await setStepper(page, 'prop-x', '123.55', 'mm');
  await setStepper(page, 'prop-y', '100.25', 'mm');
  await setStepper(page, 'prop-w', '123.55', 'mm');
  await setStepper(page, 'prop-h', '100.25', 'mm');
  await setLabeledStepper(page, '字间距', '12.5', 'mm');
  await setLabeledStepper(page, '内边距', '123.55', 'mm');
  await setLabeledStepper(page, '最多行数', '12', '');
  await setLabeledStepper(page, '行高倍数', '1.25', '');

  await page.setViewportSize({ width: 1280, height: 720 });
  const doc = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  expect(doc.w).toBeLessThanOrEqual(1280);
  expect(doc.h).toBeLessThanOrEqual(720);
  const narrowPanel = (await page.locator('.ld-right').boundingBox())!;
  expect(narrowPanel.width).toBeGreaterThanOrEqual(356);
  expect(narrowPanel.width).toBeLessThanOrEqual(364);
  expect(Math.abs(narrowPanel.width - wide.width)).toBeLessThanOrEqual(1);
  for (const [id, value] of [
    ['prop-x', '123.55'],
    ['prop-y', '100.25'],
  ] as const) {
    const fit = await readStepper(page.getByTestId(id));
    expect(fit.value).toBe(value);
    expect(fit.fits, JSON.stringify(fit)).toBe(true);
    expect(fit.suffix).toBe('mm');
    expect(fit.suffixFits).toBe(true);
    expect(fit.inPanel).toBe(true);
    expect(fit.buttonsFit, JSON.stringify(fit)).toBe(true);
  }

  await reserveClassicScrollbar(page);
  for (const id of ['prop-x', 'prop-y', 'prop-w', 'prop-h']) {
    const fit = await readStepper(page.getByTestId(id));
    expect(fit.fits, `${id} scrollbar ${JSON.stringify(fit)}`).toBe(true);
    expect(fit.buttonsFit, `${id} scrollbar ${JSON.stringify(fit)}`).toBe(true);
    expect(fit.suffixFits, `${id} scrollbar ${JSON.stringify(fit)}`).toBe(true);
  }

  await page.setViewportSize({ width: 1280, height: 720 });
  await openDesigner(page, 'fixture=order-60x40&layout=desktop');
  await expect(page.getByTestId('designer')).not.toHaveClass(/ld-coarse/);
  const desktop = (await page.locator('.ld-right').boundingBox())!;
  expect(desktop.width).toBeLessThan(400);
  const again = await centerOf(page, 'orderNo');
  await page.mouse.click(again.x, again.y);
  for (const id of ['prop-x', 'prop-y', 'prop-w', 'prop-h']) await setStepper(page, id, '123.5', 'mm');
  const scrolled = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrolled).toBeLessThanOrEqual(1280);
  expect(errors).toEqual([]);
});
