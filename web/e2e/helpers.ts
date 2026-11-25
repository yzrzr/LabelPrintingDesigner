import { expect, type Page } from '@playwright/test';
import type { LabelElement, LabelTemplate } from '../packages/core/src';

export const PLAYGROUND = 'http://127.0.0.1:5173';
export const HOST_DEMO = 'http://127.0.0.1:5174';
export const HOST_TOKEN = 'dev-token';

export function hostHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${HOST_TOKEN}` };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

interface DesignerWindow {
  designer: {
    getTemplate(): LabelTemplate;
    getSelection(): string[];
    editor: {
      fontState: { status: string };
      view: { zoom: number; panX: number; panY: number };
      pageToScreen(x: number, y: number): { x: number; y: number };
      scope: { value: unknown };
    };
  };
}

/** Collects console errors and uncaught exceptions; assert empty at the end of a test. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

export async function openDesigner(page: Page, query = 'fresh') {
  await page.goto(`${PLAYGROUND}/?${query}`);
  // Usable as soon as the default regular face is ready; tests wait until every
  // face has settled so bold text is not still on its loading placeholder.
  await page.waitForFunction(() => {
    const ed = (window as unknown as DesignerWindow).designer?.editor;
    if (!ed) return false;
    const faces = (ed as unknown as { fontFaces: { value: Array<{ status: string }> } }).fontFaces.value;
    return ed.fontState.status === 'error' || (ed.fontState.status === 'ready' && faces.length > 0 && faces.every((f) => f.status !== 'loading'));
  }, null, { timeout: 30_000 });
  await expect(page.getByTestId('canvas')).toBeVisible();
}

export function template(page: Page): Promise<LabelTemplate> {
  return page.evaluate(() => (window as unknown as DesignerWindow).designer.getTemplate());
}

export async function element(page: Page, id: string): Promise<LabelElement | undefined> {
  return (await template(page)).elements.find((e) => e.id === id);
}

export function selection(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as DesignerWindow).designer.getSelection());
}

export function zoom(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as DesignerWindow).designer.editor.view.zoom);
}

/** Page mm → viewport CSS px. */
export async function toClient(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('canvas').boundingBox())!;
  const s = await page.evaluate(([px, py]) => (window as unknown as DesignerWindow).designer.editor.pageToScreen(px, py), [x, y] as const);
  return { x: box.x + s.x, y: box.y + s.y };
}

/** Viewport point at the centre of a top-level element. */
export async function centerOf(page: Page, id: string) {
  const el = (await element(page, id))!;
  return toClient(page, el.x + el.width / 2, el.y + el.height / 2);
}

export async function mouseDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** Layout box minus ancestor overflow clipping. `toBeVisible()` ignores that clipping,
 *  which is why a 1px sliver of the old toolbar popover still looked "visible". */
export async function popoverVisibility(page: Page, testid: string) {
  return page.getByTestId(testid).evaluate((pop) => {
    const rect = pop.getBoundingClientRect();
    let top = rect.top;
    let left = rect.left;
    let right = rect.right;
    let bottom = rect.bottom;
    let node: Node | null = pop;
    while (node) {
      const parent: Element | null = node instanceof ShadowRoot ? node.host : node instanceof Element ? node.parentElement : null;
      if (!parent) break;
      const cs = getComputedStyle(parent);
      const clipY = cs.overflowY !== 'visible';
      const clipX = cs.overflowX !== 'visible';
      if (clipX || clipY) {
        const pr = parent.getBoundingClientRect();
        if (clipY) {
          top = Math.max(top, pr.top);
          bottom = Math.min(bottom, pr.bottom);
        }
        if (clipX) {
          left = Math.max(left, pr.left);
          right = Math.min(right, pr.right);
        }
      }
      node = parent;
    }
    top = Math.max(0, top);
    left = Math.max(0, left);
    right = Math.min(window.innerWidth, right);
    bottom = Math.min(window.innerHeight, bottom);

    const sampleX = rect.left + Math.min(40, Math.max(rect.width / 2, 1));
    const sampleY = rect.top + Math.min(24, Math.max(rect.height / 2, 1));
    function deepFromPoint(x: number, y: number): Element | null {
      let hit: Element | null = document.elementFromPoint(x, y);
      const seen = new Set<Element>();
      while (hit?.shadowRoot && !seen.has(hit)) {
        seen.add(hit);
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      return hit;
    }
    const hit = deepFromPoint(sampleX, sampleY);
    return {
      inToolbar: !!pop.closest('.ld-toolbar'),
      layoutW: rect.width,
      layoutH: rect.height,
      visibleW: Math.max(0, right - left),
      visibleH: Math.max(0, bottom - top),
      hitInside: !!hit && (hit === pop || pop.contains(hit)),
    };
  });
}

export async function expectPopoverReallyVisible(page: Page, testid: string) {
  const pop = page.getByTestId(testid);
  await expect(pop).toBeVisible();
  await expect
    .poll(async () => {
      const box = await popoverVisibility(page, testid);
      if (box.inToolbar || box.layoutH <= 48) return false;
      if (box.visibleH <= box.layoutH * 0.9 || box.visibleW <= box.layoutW * 0.9) return false;
      return box.hitInside;
    })
    .toBe(true);
}
