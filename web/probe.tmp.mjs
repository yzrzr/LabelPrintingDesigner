import { chromium } from '@playwright/test';
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
await p.goto('http://127.0.0.1:5173/?fixture=order-60x40');
await p.waitForTimeout(3000);
console.log(await p.locator('.ld-toolbar').evaluate((tb) => {
  const r = tb.closest('.ld-root'); const lab = tb.querySelector('.ld-tb-label');
  return { root: r && getComputedStyle(r).containerType, rw: r?.clientWidth, tbsw: tb.scrollWidth, tbcw: tb.clientWidth, lab: lab && getComputedStyle(lab).position, groups: [...tb.children].map(c => Math.round(c.getBoundingClientRect().width)) };
}));
await b.close();
