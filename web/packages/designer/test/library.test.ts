import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadManifest, validateSchema, type FontManifest, type LabelTemplate, type VariableField } from '@labelkit/core';
import { setEditorFonts } from '../src/editor/browser';
import { Editor, loadRenderMode, RENDER_MODE_KEY } from '../src/editor/editor';
import { BUILTIN_CATALOG } from '../src/library/builtin';
import { IndexedDbStore } from '../src/library/idb';
import type { DesignerEvents, TemplateLibraryOptions } from '../src/types';

const REPO = path.resolve(__dirname, '../../../..');
const order = (): LabelTemplate => JSON.parse(fs.readFileSync(path.join(REPO, 'spec/fixtures/order-60x40/template.json'), 'utf8'));
const NOW = new Date('2026-10-21T01:30:00Z');
const WMS: VariableField[] = [{ key: 'sku', label: '货品', type: 'object', fields: [{ key: 'code', type: 'string' }] }];

function editor(opts: { template?: LabelTemplate; variables?: VariableField[]; templateLibrary?: TemplateLibraryOptions } = {}) {
  return new Editor(opts, { now: () => NOW });
}

async function loadFonts(ed: Editor) {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'fonts/manifest.json'), 'utf8')) as FontManifest;
  await loadManifest(ed.fonts, manifest, async (face) => {
    const b = fs.readFileSync(path.join(REPO, 'fonts', face.file!));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  });
  ed.fontState.status = 'ready';
  ed.renderVersion.value++;
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('template library', () => {
  it('lists the built-in samples with inline, schema-valid templates', async () => {
    const ed = editor();
    await ed.library.refresh();
    const items = ed.library.items();
    expect(items.map((i) => i.entry.id)).toEqual(['order-60x40', 'product-60x40', 'order-70x100']);
    for (const it of items) expect(validateSchema(await ed.library.loadTemplate(it))).toEqual([]);
  });

  it('merges host catalogs, rejects invalid ones and hides the builtin library on request', async () => {
    const host = { libraryId: 'wms', name: '仓储', templates: [{ id: 'loc', name: '库位', size: { width: 60, height: 40 }, template: order() }] };
    const bad = { libraryId: 'bad', name: '坏库', templates: [{ id: 'x', name: 'x', size: { width: 1, height: 1 } }] };
    const ed = editor({ templateLibrary: { showBuiltin: false, catalogs: [host as never], loadCatalogs: async () => [bad as never] } });
    await ed.library.refresh();
    expect(ed.library.items().map((i) => i.key)).toEqual(['wms/loc']);
    expect(ed.library.state.errors[0]).toContain('坏库');
  });

  it('loads templates lazily through the host loader', async () => {
    const calls: unknown[] = [];
    const host = { libraryId: 'wms', name: '仓储', templates: [{ id: 'loc', name: '库位', size: { width: 60, height: 40 }, templateUrl: 'loc.json', version: '2.0.0' }] };
    const ed = editor({
      templateLibrary: {
        showBuiltin: false,
        catalogs: [host as never],
        loadTemplate: async (ref) => {
          calls.push(ref);
          return order();
        },
      },
    });
    await ed.library.refresh();
    const it = ed.library.items()[0];
    await ed.library.loadTemplate(it);
    await ed.library.loadTemplate(it);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ libraryId: 'wms', templateId: 'loc', version: '2.0.0', templateUrl: 'loc.json' });
  });

  it('new from preset records the origin, stays unsaved and reports missing variables', async () => {
    const ed = editor({ variables: WMS });
    await ed.library.refresh();
    const events: DesignerEvents['templateCreateFromPreset'][] = [];
    ed.events.on('templateCreateFromPreset', (e) => void events.push(e));
    const it = ed.library.items().find((i) => i.entry.id === 'order-60x40')!;
    const t = await ed.library.createFrom(it);
    expect(t!.meta!.origin).toEqual({ libraryId: 'builtin', templateId: 'order-60x40', version: '1.0.0' });
    expect(t!.meta!.id).not.toBe('tpl_order_60x40');
    expect(ed.template.value.meta!.origin!.templateId).toBe('order-60x40');
    expect(ed.dirty.value).toBe(true);
    expect(events[0].source!.missingVariables).toEqual(it.entry.requiredVariables);
    expect(ed.ui.dialog?.details).toEqual(it.entry.requiredVariables);
    expect(BUILTIN_CATALOG.templates[0].template!.meta!.origin!.templateId).toBe('order-60x40');
    expect(BUILTIN_CATALOG.templates[0].template!.meta!.id).toBe('tpl_order_60x40');
  });

  it('checks the variable contract on import', async () => {
    const ed = editor({ variables: WMS });
    const imports: DesignerEvents['import'][] = [];
    ed.events.on('import', (e) => void imports.push(e));
    expect(await ed.importJson(JSON.stringify(order()))).toBe(true);
    expect(imports[0].missingVariables).toContain('order.orderNo');
    expect(ed.ui.dialog?.details?.some((d) => d.includes('order.orderNo'))).toBe(true);
    const ok = editor({ variables: order().variableSchema });
    await ok.importJson(JSON.stringify(order()));
    expect(ok.ui.dialog).toBeNull();
  });

  it('asks before replacing a saved template with the same id', async () => {
    const stored = order();
    stored.meta = { ...stored.meta!, id: 'tpl_same', name: '已保存' };
    const store = {
      list: async () => [],
      get: async (id: string) => (id === 'tpl_same' ? stored : null),
      save: async () => {},
      remove: async () => {},
    };
    const ed = editor({ templateLibrary: { userTemplates: store } });
    const before = ed.template.value.meta?.id;
    const incoming = order();
    incoming.meta = { ...incoming.meta!, id: 'tpl_same', name: '导入的' };

    const cancelled = ed.importJson(JSON.stringify(incoming));
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('模板已存在'));
    ed.closeDialog('cancel');
    expect(await cancelled).toBe(false);
    expect(ed.template.value.meta?.id).toBe(before);
    expect(ed.template.value.meta?.name).not.toBe('导入的');

    const overwritten = ed.importJson(JSON.stringify(incoming));
    await vi.waitFor(() => expect(ed.ui.dialog?.actions?.some((a) => a.id === 'overwrite')).toBe(true));
    ed.closeDialog('overwrite');
    expect(await overwritten).toBe(true);
    expect(ed.template.value.meta).toMatchObject({ id: 'tpl_same', name: '导入的' });
    expect(ed.ui.dialog?.details?.some((d) => d.includes('覆盖'))).toBe(true);

    const renamed = ed.importJson(JSON.stringify(incoming));
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('模板已存在'));
    ed.closeDialog('rename');
    expect(await renamed).toBe(true);
    expect(ed.template.value.meta?.id).not.toBe('tpl_same');
    expect(ed.template.value.meta?.id?.startsWith('tpl_')).toBe(true);
    expect(ed.ui.dialog?.details?.some((d) => d.includes('新编号'))).toBe(true);
  });

  it('does not cancel an overwrite choice when another dialog is requested', async () => {
    const stored = order();
    stored.meta = { ...stored.meta!, id: 'tpl_same', name: '已保存' };
    const store = {
      list: async () => [],
      get: async (id: string) => (id === 'tpl_same' ? stored : null),
      save: async () => {},
      remove: async () => {},
    };
    const ed = editor({ templateLibrary: { userTemplates: store } });
    const incoming = order();
    incoming.meta = { ...incoming.meta!, id: 'tpl_same', name: '导入的' };

    const pending = ed.importJson(JSON.stringify(incoming));
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('模板已存在'));
    ed.showDialog('自动保存失败', '磁盘已满');
    await Promise.resolve();
    expect(ed.ui.dialog?.title).toBe('模板已存在');
    expect(ed.template.value.meta?.name).not.toBe('导入的');

    ed.closeDialog('overwrite');
    expect(await pending).toBe(true);
    expect(ed.template.value.meta).toMatchObject({ id: 'tpl_same', name: '导入的' });
    expect(ed.ui.dialog?.title).toBe('导入完成');
    ed.closeDialog();
    await vi.waitFor(() => expect(ed.ui.dialog?.title).toBe('自动保存失败'));
    expect(ed.ui.dialog?.message).toBe('磁盘已满');
  });

  it('flags templates that do not fit the printer', async () => {
    const wide = { libraryId: 'w', name: 'w', templates: [{ id: 'wide', name: '宽幅', size: { width: 100, height: 150 }, minPrintWidth: 100, template: { ...order(), page: { ...order().page, width: 100, height: 150 } } }] };
    const ed = editor({ templateLibrary: { catalogs: [wide as never] } });
    await ed.library.refresh();
    const it = ed.library.items().find((i) => i.entry.id === 'wide')!;
    expect(ed.library.fit(it).ok).toBe(false);
    expect(ed.library.fit(ed.library.items()[0]).ok).toBe(true);
  });
});

describe('IndexedDB user templates', () => {
  it('saves, lists, renames, copies and deletes through the library', async () => {
    const store = new IndexedDbStore(`test-${Math.random()}`);
    const ed = editor({ template: order(), templateLibrary: { userTemplates: store, catalogStore: store } });
    await ed.library.saveAs('我的订单');
    let list = await store.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: '我的订单', size: { width: 60, height: 40 } });
    const id = list[0].id;
    expect(ed.template.value.meta!.id).toBe(id);
    expect(ed.dirty.value).toBe(false);
    await ed.library.rename(id, '改名');
    expect(ed.template.value.meta!.name).toBe('改名');
    await ed.library.copy(id);
    list = await store.list();
    expect(list.map((x) => x.name).sort()).toEqual(['改名', '改名 副本']);
    expect(ed.library.state.user).toHaveLength(2);
    const copy = list.find((x) => x.name === '改名 副本')!;
    expect((await store.get(copy.id))!.elements.length).toBe(order().elements.length);
    await ed.library.remove(id);
    expect((await store.list()).map((x) => x.id)).toEqual([copy.id]);
    expect(await store.get(id)).toBeNull();
  });

  it('keeps imported library packs', async () => {
    const store = new IndexedDbStore(`test-${Math.random()}`);
    const ed = editor({ templateLibrary: { userTemplates: store, catalogStore: store } });
    const pack = { libraryId: 'pack', name: '导入库', templates: [{ id: 'p', name: 'p', size: { width: 60, height: 40 }, template: order() }] };
    expect(await ed.library.importPack(new Blob([JSON.stringify(pack)]))).toBe(true);
    expect((await store.listCatalogs()).map((c) => c.libraryId)).toEqual(['pack']);
    const again = editor({ templateLibrary: { catalogStore: store } });
    await again.library.refresh();
    expect(again.library.items().some((i) => i.key === 'pack/p' && i.source === 'imported')).toBe(true);
    expect(await ed.library.importPack(new Blob([JSON.stringify({ ...pack, libraryId: 'builtin' })]))).toBe(false);
  });
});

describe('fonts', () => {
  it('reports unregistered families with the fallback used and the affected elements', async () => {
    const t = order();
    const txt = t.elements.find((e) => e.type === 'text')!;
    if (txt.type === 'text') txt.props.font.family = 'MissingSans';
    const ed = editor({ template: t });
    await loadFonts(ed);
    const p = ed.fontReport.value.problems.find((x) => x.kind === 'missing')!;
    expect(p).toMatchObject({ family: 'MissingSans', usedFamily: 'SourceHanSansSC', elementIds: [txt.id] });
    const seen: DesignerEvents['fontMissing'][] = [];
    ed.events.on('fontMissing', (e) => void seen.push(e));
    ed.reportRenderWarnings([]);
    ed.reportRenderWarnings([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ family: 'MissingSans', kind: 'missing', elementIds: [txt.id] });
  });

  it('reports a template fingerprint that differs from the loaded face (aligned with Go)', async () => {
    const t = order();
    t.fonts = [{ family: 'SourceHanSansSC', faces: [{ weight: 400, sha256: 'a'.repeat(64) }] }];
    const ed = editor({ template: t });
    await loadFonts(ed);
    const p = ed.fontReport.value.problems.filter((x) => x.kind === 'fingerprint');
    expect(p).toHaveLength(1);
    expect(p[0].templateSha256).toBe('a'.repeat(64));
    expect(p[0].localSha256).toBe('58d9deeb007788de00f00d5e8d2cb48fe17ad9f153a40f85e582778cc227596b');
  });
});

describe('library cache', () => {
  it('uses the new template after the same library is refreshed at a new version', async () => {
    const catalog = (version: string, name: string) => {
      const t = order();
      t.meta = { ...t.meta, name };
      return { libraryId: 'wms', name: '仓储', templates: [{ id: 'loc', name: '库位', version, size: { width: 60, height: 40 }, template: t }] };
    };
    let version = '1.0.0';
    const ed = editor({ templateLibrary: { showBuiltin: false, loadCatalogs: async () => [catalog(version, version === '1.0.0' ? 'v1-name' : 'v2-name') as never] } });
    await ed.library.refresh();
    expect((await ed.library.loadTemplate(ed.library.items()[0])).meta!.name).toBe('v1-name');
    version = '2.0.0';
    await ed.library.refresh();
    expect(ed.library.items()[0].key).toBe('wms/loc@2.0.0');
    expect((await ed.library.loadTemplate(ed.library.items()[0])).meta!.name).toBe('v2-name');
  });
});

describe('setFonts generation', () => {
  it('does not keep a family from a load that finished after it was replaced', async () => {
    const font = fs.readFileSync(path.join(REPO, 'fonts', 'LabelKitHeiGB2312-Regular.otf'));
    const bytes = font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
    const manifest = (family: string) => ({ fonts: [{ family, faces: [{ weight: 400, style: 'normal' as const, url: 'https://fonts.test/' + family + '.otf' }] }] });
    const ed = editor();
    const realFetch = globalThis.fetch;
    let release = () => {};
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) await new Promise<void>((r) => { release = r; });
      return new Response(bytes);
    }) as typeof fetch;
    try {
      const first = setEditorFonts(ed, { manifest: manifest('FamOld') });
      for (let i = 0; i < 50 && calls < 1; i++) await new Promise((r) => setTimeout(r, 10));
      expect(calls).toBe(1);
      const second = setEditorFonts(ed, { manifest: manifest('FamNew') });
      await second;
      release();
      await first;
      expect(ed.fonts.hasFamily('FamOld')).toBe(false);
      expect(ed.fonts.hasFamily('FamNew')).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('canvas render mode', () => {
  it('defaults to smooth and remembers the choice', () => {
    const store = new MemoryStorage();
    expect(loadRenderMode(store as unknown as Storage)).toBe('smooth');
    const ed = editor();
    const v = ed.renderVersion.value;
    ed.setRenderMode('dots', store as unknown as Storage);
    expect(ed.ui.renderMode).toBe('dots');
    expect(ed.renderVersion.value).toBe(v + 1);
    expect(store.getItem(RENDER_MODE_KEY)).toBe('dots');
    expect(loadRenderMode(store as unknown as Storage)).toBe('dots');
    expect(loadRenderMode(null)).toBe('smooth');
  });
});
