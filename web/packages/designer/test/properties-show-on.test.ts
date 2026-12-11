// @vitest-environment happy-dom
import { createElement, type ListElement } from '@labelkit/core';
import { createApp, h, nextTick, provide, ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { EDITOR_KEY, FLOAT_LAYER_KEY } from '../src/components/context';
import PropertiesPanel from '../src/components/panels/PropertiesPanel.vue';
import { Editor } from '../src/editor/editor';

const mounted: Array<() => void> = [];
function mount(ed: Editor) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const floatLayer = ref<HTMLElement | null>(null);
  const app = createApp({
    setup() {
      provide(EDITOR_KEY, ed);
      provide(FLOAT_LAYER_KEY, floatLayer);
      return () => h(PropertiesPanel);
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
const hasShowOn = (host: HTMLElement) => (host.textContent ?? '').includes('分页时显示');
const newEditor = () => new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });

describe('分页时显示 by scope', () => {
  it('is shown for a stack child in stack scope and for a top-level element', async () => {
    const ed = newEditor();
    const a = ed.addElement('text', { x: 1, y: 1 }, { select: false })!;
    const b = ed.addElement('text', { x: 1, y: 8 }, { select: false })!;
    const host = mount(ed);
    ed.setSelection([a.id]);
    await nextTick();
    expect(hasShowOn(host)).toBe(true);
    const sid = ed.groupIntoStack([a.id, b.id])!;
    ed.enterStack(sid);
    ed.setSelection([b.id]);
    await nextTick();
    expect(ed.scope.value).toEqual({ stackId: sid });
    expect(hasShowOn(host)).toBe(true);
  });

  it('is hidden for a list row element in list scope', async () => {
    const ed = newEditor();
    const list = createElement('list', { x: 1, y: 1 }, new Set(), ed.fonts.defaultFamily) as ListElement;
    ed.insertElements([list]);
    ed.enterList(list.id, 'row');
    const host = mount(ed);
    const child = ed.template.value.elements.find((e) => e.id === list.id) as ListElement;
    const row = child.props.row.elements[0] ?? (() => {
      const t = ed.addElement('text', { x: 0, y: 0 }, { select: false })!;
      return t;
    })();
    ed.setSelection([row.id]);
    await nextTick();
    expect(ed.selection.value).toEqual([row.id]);
    expect(hasShowOn(host)).toBe(false);
  });
});
