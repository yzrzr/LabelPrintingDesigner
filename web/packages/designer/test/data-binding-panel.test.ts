// @vitest-environment happy-dom
import { createTemplate, FontRegistry, renderLabelSync, type LabelTemplate } from '@labelkit/core';
import { createApp, h, nextTick, provide, ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContextMenu } from '../src/canvas/menu';
import { EDITOR_KEY, FLOAT_LAYER_KEY } from '../src/components/context';
import PagePanel from '../src/components/panels/PagePanel.vue';
import { Editor } from '../src/editor/editor';

const NOW = new Date('2026-11-26T09:00:00Z');

/** Distinct from the factory default, including a host-private field the designer must keep. */
const BINDING = {
  mode: 'perItem' as const,
  source: 'items',
  itemAlias: 'line',
  copies: '2',
  hostOnly: 'keep-me',
};

const SHOWN_TITLES = ['模板', '标签尺寸', '页边距（安全区）', '纸张与打印参数', '数据绑定', '编辑辅助'];
const HIDDEN_TITLES = SHOWN_TITLES.filter((title) => title !== '数据绑定');

function perItemTemplate(): LabelTemplate {
  const t = createTemplate({ width: 60, height: 40 });
  t.variableSchema = [
    {
      key: 'items',
      label: '商品',
      type: 'list',
      fields: [{ key: 'name', label: '商品名称', type: 'string', sample: '鼠标' }],
    },
  ];
  t.dataBinding = { ...BINDING };
  return t;
}

function editor(features?: { dataBinding?: boolean }, template?: LabelTemplate) {
  return new Editor({ template: template ?? perItemTemplate(), ...(features ? { features } : {}) }, { now: () => NOW });
}

const mounted: Array<{ unmount(): void }> = [];

function mountPanel(ed: Editor) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const floatLayer = ref<HTMLElement | null>(null);
  const app = createApp({
    setup() {
      provide(EDITOR_KEY, ed);
      provide(FLOAT_LAYER_KEY, floatLayer);
      return () => h(PagePanel);
    },
  });
  app.mount(host);
  const handle = {
    host,
    unmount() {
      app.unmount();
      host.remove();
    },
  };
  mounted.push(handle);
  return handle;
}

function sectionTitles(host: HTMLElement): string[] {
  const body = host.querySelector('[data-testid="page-panel"]');
  expect(body).toBeTruthy();
  return [...body!.children].map((el) => {
    expect(el.classList.contains('ld-section'), el.outerHTML).toBe(true);
    const title = el.querySelector('.ld-section-title')?.textContent ?? '';
    expect(title.trim().length).toBeGreaterThan(0);
    expect((el.textContent ?? '').trim().length).toBeGreaterThan(0);
    return title;
  });
}

afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted.length = 0;
});

describe('features.dataBinding', () => {
  it.each([undefined, {}, { dataBinding: true }] as const)('shows 出纸方式 and 明细数据源 when the flag is %j', async (features) => {
    const ed = editor(features);
    const live = ed.template.value.dataBinding;
    const { host } = mountPanel(ed);
    await nextTick();

    expect(sectionTitles(host)).toEqual(SHOWN_TITLES);
    const section = host.querySelector('[data-testid="section-data-binding"]');
    expect(section).toBeTruthy();
    expect(section!.textContent).toContain('出纸方式');
    expect(section!.textContent).toContain('每个明细一张');
    expect(section!.textContent).toContain('明细数据源');
    expect(section!.textContent).toContain('商品（items）');
    expect(section!.textContent).toContain('明细变量名');
    expect(section!.textContent).toContain('每条记录份数');
    expect([...section!.querySelectorAll('input')].map((el) => (el as HTMLInputElement).value)).toEqual(['line', '2']);

    expect(ed.template.value.dataBinding).toBe(live);
    expect(live).toEqual(BINDING);
    expect(ed.dirty.value).toBe(false);
  });

  it('removes the whole section when false and leaves template dataBinding unchanged', async () => {
    const ed = editor({ dataBinding: false });
    const live = ed.template.value.dataBinding;
    const { host } = mountPanel(ed);
    await nextTick();

    expect(sectionTitles(host)).toEqual(HIDDEN_TITLES);
    expect(host.querySelector('[data-testid="section-data-binding"]')).toBeNull();
    const text = host.querySelector('[data-testid="page-panel"]')!.textContent ?? '';
    expect(text).not.toContain('数据绑定');
    expect(text).not.toContain('出纸方式');
    expect(text).not.toContain('明细数据源');
    expect(text).not.toContain('明细变量名');
    expect(text).not.toContain('每条记录份数');
    expect(text).toContain('纸张与打印参数');
    expect(text).toContain('编辑辅助');

    expect(ed.template.value.dataBinding).toBe(live);
    expect(live).toEqual(BINDING);
    expect(ed.dirty.value).toBe(false);
    expect(ed.canUndo.value).toBe(false);

    const exported = ed.exportTemplate();
    expect(exported.dataBinding).toEqual(BINDING);
    expect(ed.template.value.dataBinding).toBe(live);

    const out = renderLabelSync(exported, { items: [{ sku: 'a' }, { sku: 'b' }] }, { fonts: new FontRegistry(), now: NOW });
    expect(out.errors).toEqual([]);
    expect(out.pages.map((p) => p.copies)).toEqual([2, 2]);

    const next = perItemTemplate();
    next.dataBinding = { ...BINDING, copies: '3', hostOnly: 'still-here' };
    ed.setTemplate(next);
    await nextTick();
    expect(ed.template.value.dataBinding).toEqual(next.dataBinding);
    expect(host.querySelector('[data-testid="section-data-binding"]')).toBeNull();
    expect(ed.exportTemplate().dataBinding).toEqual({ ...BINDING, copies: '3', hostOnly: 'still-here' });
  });

  it('does not invent dataBinding when the hidden panel loads a template without one', async () => {
    const t = createTemplate();
    delete t.dataBinding;
    const ed = editor({ dataBinding: false }, t);
    expect(ed.template.value.dataBinding).toBeUndefined();
    const { host } = mountPanel(ed);
    await nextTick();
    expect(host.querySelector('[data-testid="section-data-binding"]')).toBeNull();
    expect(ed.template.value.dataBinding).toBeUndefined();
    expect(ed.exportTemplate().dataBinding).toBeUndefined();
    expect(ed.dirty.value).toBe(false);
  });

  it('context menu does not edit template dataBinding', () => {
    const ed = editor({ dataBinding: false });
    const labels = (at: { x: number; y: number }) => buildContextMenu(ed, at).map((item) => `${item.id} ${item.label}`).join('\n');
    expect(labels({ x: 0, y: 0 })).not.toMatch(/数据绑定|出纸方式|明细/);
    ed.addElement('text');
    expect(labels({ x: 1, y: 1 })).not.toMatch(/数据绑定|出纸方式|明细/);
    expect(ed.template.value.dataBinding).toEqual(BINDING);
  });
});
