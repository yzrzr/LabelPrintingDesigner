// @vitest-environment happy-dom
import { createApp, h, nextTick, provide, ref, type Component } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { EDITOR_KEY, FLOAT_LAYER_KEY } from '../src/components/context';
import FontDialog from '../src/components/FontDialog.vue';
import Toolbar from '../src/components/Toolbar.vue';
import { Editor } from '../src/editor/editor';

const mounted: Array<() => void> = [];
function mount(ed: Editor, comp: Component) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const floatLayer = ref<HTMLElement | null>(null);
  const app = createApp({
    setup() {
      provide(EDITOR_KEY, ed);
      provide(FLOAT_LAYER_KEY, floatLayer);
      return () => h(comp);
    },
  });
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}
afterEach(() => {
  mounted.forEach((f) => f());
  mounted.length = 0;
});
const newEditor = () => new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });

describe('toolbar 组成纵向排列', () => {
  it('is enabled for a selection with locked elements', async () => {
    const ed = newEditor();
    const a = ed.addElement('text', { x: 10, y: 5 }, { select: false })!;
    const b = ed.addElement('text', { x: 10, y: 15 }, { select: false })!;
    ed.editElements([a.id], (el) => {
      el.locked = true;
    });
    const host = mount(ed, Toolbar);
    ed.setSelection([a.id, b.id]);
    await nextTick();
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="btn-group-stack"]')!;
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(ed.template.value.elements.map((e) => e.type)).toEqual(['stack']);
  });
});

describe('toolbar 组成纵向排列 tooltip', () => {
  it('names the reason while the button is disabled', async () => {
    const ed = newEditor();
    const a = ed.addElement('text', { x: 10, y: 5 }, { select: false })!;
    const host = mount(ed, Toolbar);
    await nextTick();
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="btn-group-stack"]')!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('请先选择要组成纵向排列的元素');
    ed.setSelection([a.id]);
    await nextTick();
    expect(btn.disabled).toBe(false);
    expect(btn.title).toBe('把选中的元素组成纵向排列');
    const sid = ed.groupIntoStack([a.id])!;
    ed.enterStack(sid);
    await nextTick();
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('正在编辑纵向排列，请先退出再组成新的纵向排列');
  });
});

describe('font problems', () => {
  it('clicking a problem of stack children enters the stack and selects them', async () => {
    const ed = newEditor();
    const top = ed.addElement('text', { x: 10, y: 30 }, { select: false })!;
    const a = ed.addElement('text', { x: 10, y: 5 }, { select: false })!;
    const b = ed.addElement('text', { x: 10, y: 15 }, { select: false })!;
    ed.editElements([a.id, b.id], (el) => {
      if (el.type === 'text') el.props.font.family = 'NoSuchFont';
    });
    const sid = ed.groupIntoStack([a.id, b.id])!;
    ed.setSelection([top.id]);
    // No font is registered: both families are reported missing.
    ed.fontState.status = 'ready';
    ed.renderVersion.value++;
    ed.ui.fontsOpen = true;
    const host = mount(ed, FontDialog);
    await nextTick();
    const items = [...host.querySelectorAll<HTMLElement>('[data-testid="font-problem-missing"]')];
    const item = items.find((li) => li.textContent?.includes('NoSuchFont'))!;
    expect(item).toBeTruthy();
    item.click();
    expect(ed.scope.value).toEqual({ stackId: sid });
    expect(ed.selection.value).toEqual([a.id, b.id]);
    expect(ed.ui.fontsOpen).toBe(false);
  });
});
