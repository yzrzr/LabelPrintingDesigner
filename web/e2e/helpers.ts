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
  await page.waitForFunction(() => (window as unknown as DesignerWindow).designer?.editor.fontState.status === 'ready', null, { timeout: 30_000 });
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
