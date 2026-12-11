import { describe, expect, it } from 'vitest';
import { createElement, type StackElement, type TextElement } from '@labelkit/core';
import { buildContextMenu, canGroupIntoStack } from '../src/canvas/menu';
import { Editor } from '../src/editor/editor';

function setup() {
  const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
  const mk = (y: number) => {
    const t = createElement('text', { x: 1, y }, new Set(ed.template.value.elements.map((e) => e.id)), ed.fonts.defaultFamily) as TextElement;
    ed.insertElements([t]);
    return t.id;
  };
  const a = mk(1);
  const b = mk(8);
  return { ed, a, b };
}
const ids = (ed: Editor) => buildContextMenu(ed, { x: 0, y: 0 }).map((i) => i.id);

describe('stack UI wiring', () => {
  it('offers "组成纵向排列" for a top-level selection without list or stack', () => {
    const { ed, a, b } = setup();
    ed.setSelection([a, b]);
    const items = buildContextMenu(ed, { x: 0, y: 0 });
    expect(items.find((i) => i.id === 'groupStack')?.label).toBe('组成纵向排列');
    items.find((i) => i.id === 'groupStack')!.run!();
    expect(ed.template.value.elements.map((e) => e.type)).toEqual(['stack']);
  });

  it('a selection with locked elements can be grouped; they stay locked inside the stack', () => {
    const { ed, a, b } = setup();
    ed.editElements([a], (el) => {
      el.locked = true;
    });
    ed.setSelection([a, b]);
    expect(canGroupIntoStack(ed)).toBe(true);
    const item = buildContextMenu(ed, { x: 0, y: 0 }).find((i) => i.id === 'groupStack')!;
    expect(item.disabled).toBe(false);
    item.run!();
    const s = ed.template.value.elements[0] as StackElement;
    expect(s.type).toBe('stack');
    expect(s.props.elements.map((e) => [e.id, !!e.locked])).toEqual([
      [a, true],
      [b, false],
    ]);
  });

  it('single stack: edit and ungroup items, no group item; scope exit label follows the scope', () => {
    const { ed, a, b } = setup();
    const id = ed.groupIntoStack([a, b])!;
    ed.setSelection([id]);
    const list = ids(ed);
    expect(list).toContain('editStack');
    expect(list).toContain('ungroupStack');
    expect(list).not.toContain('groupStack');
    buildContextMenu(ed, { x: 0, y: 0 }).find((i) => i.id === 'editStack')!.run!();
    expect(ed.scope.value).toEqual({ stackId: id });
    const exit = buildContextMenu(ed, { x: 0, y: 0 }).find((i) => i.id === 'exitList')!;
    expect(exit.label).toBe('退出纵向排列编辑');
    expect(ids(ed)).not.toContain('groupStack');
    exit.run!();
    expect(ed.scope.value).toBeNull();
    expect(ed.selection.value).toEqual([id]);
  });

  it('issue navigation enters the stack for a child and selects it', () => {
    const { ed, a, b } = setup();
    const id = ed.groupIntoStack([a, b])!;
    expect(ed.focusElement(b)).toBe(true);
    expect(ed.scope.value).toEqual({ stackId: id });
    expect(ed.selection.value).toEqual([b]);
    // a container or top-level element leaves the scope and selects it
    expect(ed.focusElement(id)).toBe(true);
    expect(ed.scope.value).toBeNull();
    expect(ed.selection.value).toEqual([id]);
    expect(ed.focusElement('nope')).toBe(false);
  });

  it('rotate leaves a stack alone when selected together with other elements', () => {
    const { ed, a, b } = setup();
    const t = createElement('text', { x: 20, y: 1 }, new Set(ed.template.value.elements.map((e) => e.id)), ed.fonts.defaultFamily) as TextElement;
    ed.insertElements([t]);
    const id = ed.groupIntoStack([a, b])!;
    ed.rotate([id, t.id], 90);
    const els = ed.template.value.elements;
    expect(els.find((e) => e.id === id)!.rotation).toBeUndefined();
    expect(els.find((e) => e.id === t.id)!.rotation).toBe(90);
  });

  it('grouping respects features.elements', () => {
    const ed = new Editor({ features: { elements: ['text'] } }, { now: () => new Date('2026-10-21T01:30:00Z') });
    const t = createElement('text', { x: 1, y: 1 }, new Set<string>(), ed.fonts.defaultFamily) as TextElement;
    ed.insertElements([t]);
    ed.setSelection([t.id]);
    expect(canGroupIntoStack(ed)).toBe(false);
    expect(ed.groupIntoStack([t.id])).toBeNull();
    const ok = new Editor({ features: { elements: ['text', 'stack'] } }, { now: () => new Date('2026-10-21T01:30:00Z') });
    const t2 = createElement('text', { x: 1, y: 1 }, new Set<string>(), ok.fonts.defaultFamily) as TextElement;
    ok.insertElements([t2]);
    expect(ok.groupIntoStack([t2.id])).not.toBeNull();
  });
});
