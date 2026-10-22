import { describe, expect, it } from 'vitest';
import { createElement, createTemplate, History, importTemplate, repairIds, sampleDataFromVariables, TemplateImportError, validateTemplate, type LabelTemplate, type ListElement } from '../src';
import { fixture } from './helpers';

describe('History (ED-01)', () => {
  it('undo/redo at least 100 steps', () => {
    const h = new History(createTemplate(), { limit: 200 });
    for (let i = 0; i < 150; i++) h.update((d) => { d.page.width = 61 + i; });
    expect(h.state.page.width).toBe(210);
    for (let i = 0; i < 150; i++) expect(h.undo()).toBe(true);
    expect(h.state.page.width).toBe(60);
    expect(h.undo()).toBe(false);
    for (let i = 0; i < 150; i++) h.redo();
    expect(h.state.page.width).toBe(210);
  });

  it('coalesces edits with the same key and keeps structural sharing', () => {
    const h = new History(createTemplate(), { coalesceMs: 10_000 });
    const before = h.state.elements;
    h.update((d) => { d.meta!.name = 'a'; }, { key: 'name' });
    h.update((d) => { d.meta!.name = 'ab'; }, { key: 'name' });
    expect(h.undoDepth).toBe(1);
    expect(h.state.elements).toBe(before);
    h.undo();
    expect(h.state.meta!.name).toMatch(/新建标签/);
  });

  it('transactions record a drag as one step; rollback restores', () => {
    const h = new History<LabelTemplate>(createTemplate());
    h.begin('drag');
    for (let i = 0; i < 20; i++) h.update((d) => { d.page.height = 40 + i; });
    h.commit();
    expect(h.undoDepth).toBe(1);
    h.undo();
    expect(h.state.page.height).toBe(40);
    h.begin();
    h.update((d) => { d.page.height = 99; });
    h.rollback();
    expect(h.state.page.height).toBe(40);
    expect(h.dirty).toBe(false);
  });

  it('becomes clean again when undo/redo returns to the saved state', () => {
    const h = new History(createTemplate());
    h.update((d) => { d.page.width = 70; });
    h.markSaved();
    expect(h.dirty).toBe(false);
    h.update((d) => { d.page.width = 80; }, { key: 'w' });
    expect(h.dirty).toBe(true);
    h.undo();
    expect(h.dirty).toBe(false);
    h.undo();
    expect(h.dirty).toBe(true);
    h.redo();
    expect(h.dirty).toBe(false);
    h.update((d) => { d.page.width = 90; }, { key: 'w' });
    h.markSaved();
    h.update((d) => { d.page.width = 91; }, { key: 'w' });
    expect(h.undoDepth).toBe(3);
    h.undo();
    expect(h.state.page.width).toBe(90);
    expect(h.dirty).toBe(false);
    h.begin();
    h.update((d) => { d.page.width = 1; });
    expect(h.dirty).toBe(true);
    h.markUnsaved();
    h.rollback();
    expect(h.dirty).toBe(true);
  });
});

describe('import / validate (IO-03)', () => {
  it('rejects unsupported major versions and invalid JSON', () => {
    expect(() => importTemplate('{')).toThrow(TemplateImportError);
    expect(() => importTemplate({ ...createTemplate(), schemaVersion: '2.0' })).toThrow(/高于/);
    try {
      importTemplate({ schemaVersion: '1.0', page: { width: 60 }, elements: [] });
    } catch (e) {
      expect((e as TemplateImportError).errors.length).toBeGreaterThan(0);
    }
  });

  it('accepts 1.y with unknown fields preserved', () => {
    const t = { ...fixture('order-60x40'), schemaVersion: '1.3', futureField: { a: 1 } };
    const r = importTemplate(JSON.stringify(t));
    expect(r.template.futureField).toEqual({ a: 1 });
  });

  it('renames a list child that reuses an id from outside the list', () => {
    const text = createElement('text', { x: 0, y: 0 }, new Set());
    const list = createElement('list', { x: 0, y: 6 }, new Set([text.id])) as ListElement;
    list.props.row.elements[0]!.id = text.id;
    const notes = repairIds([text, list]);
    expect(notes).toHaveLength(1);
    const ids = [text.id, list.id, list.props.row.elements[0]!.id];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('renames duplicate ids', () => {
    const t = fixture('elements-60x40');
    t.elements[1].id = t.elements[0].id;
    const notes = repairIds(t.elements);
    expect(notes).toHaveLength(1);
    expect(new Set(t.elements.map((e) => e.id)).size).toBe(t.elements.length);
  });

  it('sample data from variable schema', () => {
    const t = fixture('order-60x40');
    const d = sampleDataFromVariables(t.variableSchema!) as { order: { receiver: { name: string } }; items: unknown[] };
    expect(d.order.receiver.name).toBe('张三');
    expect(d.items).toHaveLength(1);
  });

  it('reports missing variables and out-of-bounds elements', () => {
    const t = fixture('order-60x40');
    expect(validateTemplate(t).filter((i) => i.code === 'variable-missing')).toEqual([]);
    (t.elements[0].props as { content: string }).content = '{{order.nope}}';
    t.elements[1].x = 58;
    const issues = validateTemplate(t, { maxPrintWidthDots: 400 });
    expect(issues.some((i) => i.code === 'variable-missing' && i.elementId === t.elements[0].id)).toBe(true);
    expect(issues.some((i) => i.code === 'out-of-bounds')).toBe(true);
    expect(issues.some((i) => i.code === 'print-width')).toBe(true);
  });
});
