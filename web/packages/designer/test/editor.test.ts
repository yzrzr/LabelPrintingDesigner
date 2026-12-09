import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createElement, importTemplate, validateSchema, type LabelTemplate, type ListElement, type TextElement, type VariableField } from '@labelkit/core';
import { readImageAsset } from '../src/editor/browser';
import { Editor, EXT_KEY } from '../src/editor/editor';
import { flattenVariables } from '../src/editor/variables';

const FIXTURES = path.resolve(__dirname, '../../../../spec/fixtures');
const order = (): LabelTemplate => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'order-60x40/template.json'), 'utf8'));
const NOW = new Date('2026-10-21T01:30:00Z');

function editor(t?: LabelTemplate, vars?: VariableField[]) {
  return new Editor({ template: t, variables: vars }, { now: () => NOW });
}

describe('Editor basics', () => {
  it('keeps the editing canvas on smooth and ignores setRenderMode', () => {
    const ed = editor();
    expect(ed.ui.renderMode).toBe('smooth');
    const version = ed.renderVersion.value;
    const store = {
      getItem: () => 'dots',
      setItem: () => {
        throw new Error('render mode must not be persisted');
      },
    };
    ed.setRenderMode('dots', store as unknown as Storage);
    ed.setRenderMode('smooth');
    expect(ed.ui.renderMode).toBe('smooth');
    expect(ed.renderVersion.value).toBe(version);
  });

  it('creates a 60×40 mm label by default', () => {
    const ed = editor();
    expect(ed.template.value.page).toMatchObject({ width: 60, height: 40 });
    expect(ed.template.value.elements).toEqual([]);
    expect(validateSchema(ed.template.value)).toEqual([]);
    expect(ed.dirty.value).toBe(false);
  });

  it('adds elements inside the page and supports undo/redo', () => {
    const ed = editor();
    const el = ed.addElement('barcode')!;
    expect(el).toBeTruthy();
    expect(ed.selection.value).toEqual([el.id]);
    expect(el.x).toBeGreaterThanOrEqual(0);
    expect(el.x + el.width).toBeLessThanOrEqual(60);
    expect(ed.dirty.value).toBe(true);
    ed.undo();
    expect(ed.template.value.elements).toHaveLength(0);
    expect(ed.selection.value).toEqual([]);
    expect(ed.dirty.value).toBe(false);
    ed.redo();
    expect(ed.template.value.elements).toHaveLength(1);
  });

  it('coalesces repeated property edits into one undo step', () => {
    const ed = editor();
    const el = ed.addElement('text')!;
    ed.setProp([el.id], ['props', 'font', 'size'], 10);
    ed.setProp([el.id], ['props', 'font', 'size'], 11);
    ed.setProp([el.id], ['props', 'font', 'size'], 12);
    expect(ed.template.value.elements[0]).toMatchObject({ props: { font: { size: 12 } } });
    ed.undo();
    expect(ed.template.value.elements).toHaveLength(1);
    expect(ed.template.value.elements[0]).not.toMatchObject({ props: { font: { size: 10 } } });
    ed.undo();
    expect(ed.template.value.elements).toHaveLength(0);
  });

  it('keeps at least 100 undo steps', () => {
    const ed = editor();
    const el = ed.addElement('rect')!;
    for (let i = 0; i < 150; i++) {
      ed.moveBy([el.id], 0.1, 0);
      ed.history.seal();
    }
    let steps = 0;
    while (ed.canUndo.value) {
      ed.undo();
      steps++;
    }
    expect(steps).toBeGreaterThanOrEqual(100);
    for (let i = 0; i < 100; i++) ed.redo();
    expect(ed.template.value.elements).toHaveLength(1);
  });

  it('wraps drags in a transaction and rolls back on cancel', () => {
    const ed = editor(order());
    const before = ed.template.value;
    ed.beginTransaction('移动');
    ed.moveBy(['orderNo'], 1, 0);
    ed.moveBy(['orderNo'], 1, 0);
    ed.rollbackTransaction();
    expect(ed.template.value).toEqual(before);
    ed.beginTransaction('移动');
    ed.moveBy(['orderNo'], 1, 0);
    ed.moveBy(['orderNo'], 1.5, 0);
    ed.commitTransaction();
    const x0 = before.elements.find((e) => e.id === 'orderNo')!.x;
    expect(ed.template.value.elements.find((e) => e.id === 'orderNo')!.x).toBeCloseTo(x0 + 2.5);
    ed.undo();
    expect(ed.template.value.elements.find((e) => e.id === 'orderNo')!.x).toBeCloseTo(x0);
  });

  it('nudges by 0.1 mm, 1 mm, or by printer dots', () => {
    const ed = editor(order());
    const x0 = ed.template.value.elements[0].x;
    ed.setSelection(['orderNo']);
    ed.nudge(1, 0, false);
    expect(ed.template.value.elements[0].x).toBeCloseTo(x0 + 0.1);
    ed.nudge(1, 0, true);
    expect(ed.template.value.elements[0].x).toBeCloseTo(x0 + 1.1);
    ed.ui.nudgeByDot = true;
    ed.nudge(-1, 0, false);
    expect(ed.template.value.elements[0].x).toBeCloseTo(x0 + 1.1 - 25.4 / 203, 3);
  });

  it('skips locked elements on delete and reorders layers', () => {
    const ed = editor(order());
    ed.toggleFlag(['qr'], 'locked');
    ed.removeElements(['qr', 'urgent']);
    const ids = ed.template.value.elements.map((e) => e.id);
    expect(ids).toContain('qr');
    expect(ids).not.toContain('urgent');
    ed.reorder(['orderNo'], 'front');
    expect(ed.template.value.elements.at(-1)!.id).toBe('orderNo');
    ed.reorder(['orderNo'], 'backward');
    expect(ed.template.value.elements.at(-2)!.id).toBe('orderNo');
  });

  it('rotates in 90° steps and leaves lines alone', () => {
    const ed = editor(order());
    ed.rotate(['barcode', 'sep1'], 90);
    expect(ed.template.value.elements.find((e) => e.id === 'barcode')!.rotation).toBe(90);
    expect(ed.template.value.elements.find((e) => e.id === 'sep1')!.rotation).toBeUndefined();
    ed.rotate(['barcode'], -90);
    expect(ed.template.value.elements.find((e) => e.id === 'barcode')!.rotation).toBeUndefined();
  });

  it('copies, pastes with offset and fresh ids, and accepts a system clipboard payload', () => {
    const ed = editor(order());
    ed.setSelection(['orderNo', 'barcode']);
    const text = ed.copy()!;
    expect(JSON.parse(text).kind).toBe('labelkit/elements');
    expect(ed.paste()).toBe(true);
    const els = ed.template.value.elements;
    expect(els).toHaveLength(12);
    const pasted = els.slice(-2);
    expect(new Set(els.map((e) => e.id)).size).toBe(els.length);
    expect(pasted[0].x).toBeCloseTo(els[0].x + 2);
    expect(ed.selection.value).toEqual(pasted.map((e) => e.id));

    const other = editor();
    expect(other.paste(text)).toBe(true);
    expect(other.template.value.elements.map((e) => e.type)).toEqual(['text', 'barcode']);
    expect(other.paste('not json')).toBe(false);
  });

  it('aligns the selection and distributes it', () => {
    const ed = editor();
    const a = ed.addElement('rect', { x: 10, y: 10 })!;
    const b = ed.addElement('rect', { x: 30, y: 20 })!;
    const c = ed.addElement('rect', { x: 50, y: 30 })!;
    ed.setSelection([a.id, b.id, c.id]);
    ed.align('top');
    const ys = ed.template.value.elements.map((e) => e.y);
    expect(new Set(ys).size).toBe(1);
    ed.setSelection([a.id]);
    ed.align('right');
    const ea = ed.template.value.elements.find((e) => e.id === a.id)!;
    expect(ea.x + ea.width).toBeCloseTo(60);
  });

  it('stores ruler guides in the template extensions', () => {
    const ed = editor();
    expect(ed.addGuide('x', 12.345)).toBe(0);
    ed.moveGuide('x', 0, 15);
    expect((ed.template.value.extensions?.[EXT_KEY] as { guides: { x: number[] } }).guides.x).toEqual([15]);
    expect(ed.guides.value.x).toEqual([15]);
    ed.removeGuide('x', 0);
    expect(ed.guides.value.x).toEqual([]);
    expect(validateSchema(ed.template.value)).toEqual([]);
  });

  it('is read-only in preview mode', () => {
    const ed = editor(order());
    ed.setMode('preview');
    expect(ed.addElement('text')).toBeNull();
    ed.removeElements(['orderNo']);
    expect(ed.template.value.elements).toHaveLength(10);
  });

  it('zooms around a screen point', () => {
    const ed = editor();
    Object.assign(ed.view, { width: 1000, height: 600 });
    ed.fit();
    const p = ed.screenToPage(300, 200);
    ed.zoomAt(ed.view.zoom * 2, 300, 200);
    const q = ed.screenToPage(300, 200);
    expect(q.x).toBeCloseTo(p.x);
    expect(q.y).toBeCloseTo(p.y);
    ed.zoomAt(100);
    expect(ed.view.zoom).toBe(8);
  });
});

describe('list scope', () => {
  it('routes edits to the list row and keeps positions relative to the section', () => {
    const ed = editor(order());
    const list = ed.template.value.elements.find((e) => e.id === 'items') as ListElement;
    ed.enterList('items', 'row');
    expect(ed.container.value.list?.id).toBe('items');
    expect(ed.container.value.elements.map((e) => e.id)).toEqual(list.props.row.elements.map((e) => e.id));
    const el = ed.addElement('text')!;
    expect(el.props).toBeTruthy();
    expect(el.height).toBeLessThanOrEqual(list.props.rowHeight);
    const row = (ed.template.value.elements.find((e) => e.id === 'items') as ListElement).props.row.elements;
    expect(row.map((e) => e.id)).toContain(el.id);
    expect(ed.template.value.elements).toHaveLength(10);
    expect(ed.addElement('list')).toBeNull();
    ed.exitList();
    expect(ed.scope.value).toBeNull();
    expect(ed.selection.value).toEqual(['items']);
  });

  it('creates a missing footer on demand as one undoable step', () => {
    const ed = editor(order());
    const had = !!(ed.template.value.elements.find((e) => e.id === 'items') as ListElement).props.footer;
    ed.enterList('items', 'footer');
    expect(ed.scope.value).toEqual({ listId: 'items', section: 'footer' });
    expect((ed.template.value.elements.find((e) => e.id === 'items') as ListElement).props.footer).toBeTruthy();
    if (!had) {
      ed.undo();
      expect(ed.scope.value).toBeNull();
    }
  });

  it('binds list fields through the item alias inside the row', () => {
    const ed = editor(order());
    ed.enterList('items', 'row');
    expect(ed.bindingPath('items[].name')).toBe('item.name');
    ed.exitList();
    expect(ed.bindingPath('items[].name')).toBe('items[0].name');
  });
});

describe('variables', () => {
  const vars = order().variableSchema!;

  it('flattens grouped variables with list children', () => {
    const flat = flattenVariables(vars);
    const paths = flat.map((f) => f.path);
    expect(paths).toContain('order.receiver.name');
    expect(paths).toContain('items[].qty');
    expect(flat.find((f) => f.path === 'items[].qty')!.inList).toBe(true);
  });

  it('binds a variable to the selected element or creates a text element', () => {
    const ed = editor(undefined, vars);
    const bc = ed.addElement('barcode')!;
    ed.bindVariable('order.orderNo', { key: 'orderNo', type: 'string' });
    expect(ed.template.value.elements[0]).toMatchObject({ id: bc.id, props: { content: '{{order.orderNo}}' } });
    ed.setSelection([]);
    ed.bindVariable('order.receiver.name', { key: 'name', type: 'string' }, { x: 30, y: 20 });
    expect(ed.template.value.elements).toHaveLength(2);
    expect(ed.template.value.elements[1]).toMatchObject({ type: 'text', props: { content: '{{order.receiver.name}}' } });
  });

  it('inserts a list region for a list group with header and row cells', () => {
    const ed = editor(undefined, vars);
    const items = vars.find((v) => v.key === 'items')!;
    ed.bindVariable('items', items);
    const list = ed.template.value.elements[0] as ListElement;
    expect(list.type).toBe('list');
    expect(list.props.source).toBe('items');
    expect(list.props.row.elements.map((e) => (e.type === 'text' ? e.props.content : ''))).toEqual([
      '{{item.name}}',
      '{{item.spec}}',
      '{{item.qty}}',
      '{{item.price}}',
    ]);
    expect(list.props.header?.elements).toHaveLength(4);
    const cells = list.props.row.elements;
    expect(cells.at(-1)!.x + cells.at(-1)!.width).toBeCloseTo(list.width);
    expect(validateSchema(ed.template.value)).toEqual([]);
  });

  it('uses host data, sample data or manual JSON as test data', () => {
    const ed = new Editor({ template: order(), variables: vars, sampleData: { order: { orderNo: 'HOST-1' } } });
    expect(ed.dataSource.value).toBe('host');
    expect(ed.testData.value).toEqual({ order: { orderNo: 'HOST-1' } });
    ed.setDataSource('sample');
    expect((ed.testData.value as { order: { orderNo: string } }).order.orderNo).toBe('SO202610210001');
    expect(ed.setManualData('{bad')).toBe(false);
    expect(ed.manualDataError.value).not.toBe('');
    expect(ed.setManualData('{"order":{"orderNo":"M-1"}}')).toBe(true);
    expect(ed.dataSource.value).toBe('manual');
    expect(ed.testData.value).toEqual({ order: { orderNo: 'M-1' } });
  });
});

describe('import / export', () => {
  it('exports a schema-valid template with metadata and required variables', () => {
    const ed = editor(order());
    ed.addElement('qrcode');
    const t = ed.exportTemplate();
    expect(validateSchema(t)).toEqual([]);
    expect(t.meta?.updatedAt).toBe('2026-10-21T01:30:00Z');
    expect(t.meta?.requiredVariables).toEqual(expect.arrayContaining(['order.orderNo', 'items']));
    expect(importTemplate(JSON.stringify(t)).template.elements).toHaveLength(11);
  });

  it('includes host variable schema in the export', () => {
    const vars: VariableField[] = [{ key: 'sku', type: 'string', label: 'SKU', sample: 'A-1' }];
    const ed = editor(undefined, vars);
    expect(ed.exportTemplate().variableSchema).toEqual(vars);
  });

  it('round-trips every spec fixture through import → export', async () => {
    for (const name of fs.readdirSync(FIXTURES)) {
      const file = path.join(FIXTURES, name, 'template.json');
      if (!fs.existsSync(file)) continue;
      const ed = editor();
      expect(await ed.importJson(fs.readFileSync(file, 'utf8')), name).toBe(true);
      expect(validateSchema(ed.exportTemplate()), name).toEqual([]);
    }
  });

  it('warns once with a non-modal notice when a template still embeds a JPEG', async () => {
    const t = order();
    t.assets = { logo: { type: 'image', mime: 'image/jpeg', data: 'data:image/jpeg;base64,/9j/xx' } };

    const openedEvents: string[] = [];
    const opened = editor(t);
    opened.events.on('jpegPreviewNotice', (e) => openedEvents.push(e.message));
    await vi.waitFor(() => expect(openedEvents).toHaveLength(1));
    expect(opened.ui.dialog).toBeNull();
    expect(opened.ui.notice?.message).toContain('近似');
    expect(openedEvents[0]).toContain('JPEG');

    const ed = editor();
    const events: string[] = [];
    ed.events.on('jpegPreviewNotice', (e) => events.push(e.message));
    ed.setTemplate(t);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(ed.ui.dialog).toBeNull();
    expect(ed.ui.notice?.message).toContain('近似');
    const seen = ed.ui.notice;
    ed.setTemplate(t);
    await Promise.resolve();
    expect(ed.ui.notice).toBe(seen);
    expect(events).toHaveLength(1);

    const imported = editor();
    const importedEvents: string[] = [];
    imported.events.on('jpegPreviewNotice', (e) => importedEvents.push(e.message));
    expect(await imported.importJson(JSON.stringify(t))).toBe(true);
    expect(importedEvents).toHaveLength(1);
    expect(imported.ui.dialog).toBeNull();
    expect(imported.ui.notice?.message).toContain('JPEG');
    expect(imported.ui.toast?.message).toContain('已导入');
    const importSeen = imported.ui.notice;
    expect(await imported.importJson(JSON.stringify(t))).toBe(true);
    expect(imported.ui.notice).toBe(importSeen);
    expect(importedEvents).toHaveLength(1);
  });

  it('still emits jpegPreviewNotice when the host hides the notice', async () => {
    const t = order();
    t.assets = { logo: { type: 'image', mime: 'image/jpeg', data: 'data:image/jpeg;base64,/9j/xx' } };
    const ed = new Editor({ template: t, features: { jpegPreviewNotice: false } }, { now: () => NOW });
    const events: string[] = [];
    ed.events.on('jpegPreviewNotice', (e) => events.push(e.message));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(ed.ui.notice).toBeNull();
    expect(ed.ui.dialog).toBeNull();
  });

  it('queues ordinary dialogs while a choice dialog is open', async () => {
    const ed = editor();
    let settled = false;
    const pending = ed
      .chooseDialog('选择', '请选择', [
        { id: 'cancel', label: '取消' },
        { id: 'overwrite', label: '覆盖', primary: true },
      ])
      .then((id) => {
        settled = true;
        return id;
      });
    ed.showDialog('自动保存失败', '磁盘已满', ['细节']);
    ed.showDialog('字体', '加载失败');
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(ed.ui.dialog?.title).toBe('选择');
    expect(ed.ui.dialog?.actions?.some((a) => a.id === 'overwrite')).toBe(true);

    ed.closeDialog('overwrite');
    expect(await pending).toBe('overwrite');
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('自动保存失败'));
    expect(ed.ui.dialog?.details).toEqual(['细节']);
    ed.closeDialog();
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('字体'));
    ed.closeDialog();
    await vi.waitFor(() => expect(ed.ui.dialog).toBeNull());
  });

  it('keeps a dequeued dialog when the choice handler shows another after awaiting', async () => {
    const ed = editor();
    const pending = ed
      .chooseDialog('选择', '请选择', [{ id: 'ok', label: '确定', primary: true }])
      .then(async (id) => {
        await Promise.resolve();
        ed.showDialog('稍后', '选择之后');
        return id;
      });
    ed.showDialog('排队', '应保留', ['细节']);
    ed.closeDialog('ok');
    expect(await pending).toBe('ok');
    expect(ed.ui.dialog?.title).toBe('稍后');
    ed.closeDialog();
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('排队'));
    expect(ed.ui.dialog?.message).toBe('应保留');
    expect(ed.ui.dialog?.details).toEqual(['细节']);
  });

  it('drops queued dialogs on destroy and does not resolve the open choice', async () => {
    const ed = editor();
    let settled = false;
    void ed.chooseDialog('选择', '请选择', [{ id: 'ok', label: '确定' }]).then(() => {
      settled = true;
    });
    ed.showDialog('排队', 'a');
    ed.showDialog('再一个', 'b');
    ed.discardDialogQueue();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(ed.ui.dialog?.title).toBe('选择');
    ed.closeDialog('ok');
    await vi.waitFor(() => expect(ed.ui.dialog).toBeNull());
    expect(settled).toBe(true);
  });

  it('stores an uploaded JPEG as a PNG asset', async () => {
    const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRQBAwQEBQQFCQUFCRQNCw0UFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFP/AABEIAAIAAgMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AP1ToA//2Q==', 'base64');
    const asset = await readImageAsset(new File([jpg], 'photo.jpg', { type: 'image/jpeg' }));
    expect(asset.mime).toBe('image/png');
    expect(asset.name).toBe('photo.png');
    expect(asset.data.startsWith('data:image/png;base64,')).toBe(true);
    const stored = Buffer.from(asset.data.slice(asset.data.indexOf(',') + 1), 'base64');
    expect(stored[24]).toBe(8);
    expect(stored[25]).toBe(0);
  });

  it('rejects a JPEG over about 4 million pixels with the Chinese limit', async () => {
    const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 2000 >> 8, 2000 & 0xff, 2100 >> 8, 2100 & 0xff, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    await expect(readImageAsset(new File([jpg], 'big.jpg', { type: 'image/jpeg' }))).rejects.toMatchObject({
      message: '图片太大，请缩小到约 400 万像素以内',
      code: 'image-too-large',
    });
  });

  it('rejects a non-JPEG whose data URL is too long', async () => {
    const bytes = new Uint8Array(4_600_000);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(readImageAsset(new File([bytes], 'big.png', { type: 'image/png' }))).rejects.toMatchObject({
      message: '图片文件太大',
      code: 'image-too-large',
    });
  });

  it('reports import errors in a dialog instead of throwing', async () => {
    const ed = editor();
    expect(await ed.importJson('{"schemaVersion":"1.0"}')).toBe(false);
    expect(ed.ui.dialog?.title).toBe('导入失败');
    expect(await ed.importJson('nope')).toBe(false);
  });

  it('builds a test bundle zip', () => {
    const ed = editor(order());
    const zip = ed.exportTestBundle({ 'preview/page-1.png': new Uint8Array([1, 2, 3]) });
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    const text = new TextDecoder('latin1').decode(zip);
    expect(text).toContain('template.json');
    expect(text).toContain('data.json');
    expect(text).toContain('preview/page-1.png');
  });

  it('does not mark edits made during save as saved', async () => {
    const ed = editor();
    ed.addElement('text');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    ed.events.on('save', () => gate.then(() => true));
    const pending = ed.save();
    ed.addElement('rect');
    release();
    expect(await pending).toBe(true);
    expect(ed.dirty.value).toBe(true);
  });

  it('gives pasted list children new ids and rejects a non-image asset', () => {
    const ed = editor();
    const list = ed.addElement('list') as ListElement;
    const child = list.props.row.elements[0]!.id;
    ed.copy();
    expect(ed.paste()).toBe(true);
    const lists = ed.template.value.elements.filter((e) => e.type === 'list') as ListElement[];
    expect(lists).toHaveLength(2);
    const ids = lists.flatMap((l) => [l.id, ...l.props.row.elements.map((c) => c.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(lists[1]!.props.row.elements[0]!.id).not.toBe(child);

    const before = ed.template.value.elements.length;
    ed.paste(JSON.stringify({ kind: 'labelkit/elements', version: '1.0', elements: [list], assets: { bad: { type: 'image', mime: 'image/bmp', data: 'data:image/bmp;base64,Qk0=' } } }));
    expect(ed.template.value.assets?.bad).toBeUndefined();
    expect(ed.template.value.elements.length).toBe(before + 1);
    expect(ed.ui.toast?.kind).toBe('error');
  });

  it('keeps font entries that the template already declared', () => {
    const ed = editor();
    ed.addElement('text');
    ed.edit((d) => {
      d.fonts = [{ family: 'UnusedFamily', faces: [{ weight: 400, style: 'normal' }] }];
    });
    const out = ed.exportTemplate();
    expect(out.fonts?.filter((f) => f.family === 'UnusedFamily')).toHaveLength(1);
  });

  it('refuses an element patch that changes type or fails the schema', () => {
    const ed = editor();
    const el = ed.addElement('text') as TextElement;
    expect(ed.updateElement(el.id, { id: 'other', type: 'rect' } as unknown as Partial<TextElement>)).toBe(true);
    expect(ed.template.value.elements[0]).toMatchObject({ id: el.id, type: 'text' });
    const cur = ed.template.value.elements[0] as TextElement;
    expect(ed.updateElement(el.id, { props: { ...cur.props, content: '改过' } })).toBe(true);
    expect((ed.template.value.elements[0] as TextElement).props.content).toBe('改过');
    expect(ed.updateElement(el.id, { props: { ...(ed.template.value.elements[0] as TextElement).props, maxLines: 0 } })).toBe(false);
    expect((ed.template.value.elements[0] as TextElement).props.maxLines).toBeUndefined();
  });

  it('invalidates the render cache when the print profile or assets change', () => {
    const ed = editor();
    const v = ed.renderVersion.value;
    ed.edit((d) => {
      d.printProfile!.threshold = 90;
    });
    expect(ed.renderVersion.value).toBe(v + 1);
    const v2 = ed.renderVersion.value;
    ed.edit((d) => {
      d.assets = { logo: { type: 'image', mime: 'image/png' } };
    });
    expect(ed.renderVersion.value).toBe(v2 + 1);
    const v3 = ed.renderVersion.value;
    ed.edit((d) => {
      d.dataBinding = { ...d.dataBinding, copies: '2' };
    });
    expect(ed.renderVersion.value).toBe(v3 + 1);
  });

  it('drops unreferenced assets from the save payload and the export, but keeps them in the live template', async () => {
    const png = (n: string) => ({ type: 'image' as const, mime: 'image/png', data: `data:image/png;base64,${n}` });
    const ed = editor();
    const top = ed.addElement('image')!;
    const list = ed.addElement('list') as ListElement;
    const gone = ed.addElement('image')!;
    ed.edit((d) => {
      d.assets = { top: png('AA'), inList: png('BB'), gone: png('CC'), stale: png('DD'), tag_a: png('EE'), tag_b: png('FF') };
      for (const el of d.elements) {
        if (el.id === top.id && el.type === 'image') el.props.src = 'asset:top';
        if (el.id === gone.id && el.type === 'image') el.props.src = 'asset:gone';
        if (el.id === list.id && el.type === 'list') {
          const child = createElement('image', { x: 0, y: 0 }, new Set(['x']));
          if (child.type === 'image') child.props.src = 'asset:inList';
          const tagged = createElement('image', { x: 0, y: 0 }, new Set(['x', 'y']));
          if (tagged.type === 'image') tagged.props.src = 'asset:tag_{{item.kind}}';
          el.props.row.elements.push(child, tagged);
        }
      }
    });
    ed.removeElements([gone.id]);

    let saved: LabelTemplate | undefined;
    ed.events.on('save', ({ template }) => {
      saved = template;
      return true;
    });
    expect(await ed.save()).toBe(true);
    expect(Object.keys(saved!.assets ?? {}).sort()).toEqual(['inList', 'tag_a', 'tag_b', 'top']);
    expect(Object.keys(ed.exportTemplate().assets ?? {}).sort()).toEqual(['inList', 'tag_a', 'tag_b', 'top']);
    expect(validateSchema(saved!)).toEqual([]);

    expect(Object.keys(ed.template.value.assets ?? {})).toContain('gone');
    ed.undo();
    expect(ed.exportTemplate().assets?.gone).toEqual(png('CC'));
  });

  it('awaits save handlers and keeps the template dirty when one rejects the save', async () => {
    const ed = editor();
    ed.addElement('text');
    const off = ed.events.on('save', async () => false);
    expect(await ed.save()).toBe(false);
    expect(ed.dirty.value).toBe(true);
    off();
    ed.events.on('save', async () => true);
    expect(await ed.save()).toBe(true);
    expect(ed.dirty.value).toBe(false);
  });
});
