import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkFontFormat,
  checkVariableContract,
  DEFAULT_PRINTERS,
  filterCatalogEntries,
  normalizeVariablePath,
  printerFit,
  importTemplate,
  readLibraryPack,
  renderLabel,
  templateFromPreset,
  validateCatalog,
  validateSchema,
  type FontRegistry,
  type TemplateCatalog,
} from '../src';
import { FIXTURES, REPO, fixture, fixtureData, fonts, images } from './helpers';

const catalog = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'builtin-catalog.json'), 'utf8')) as TemplateCatalog;
const printer = DEFAULT_PRINTERS[0];

describe('catalog', () => {
  it('builtin catalog passes the schema and references existing templates', () => {
    expect(validateCatalog(catalog)).toEqual([]);
    for (const e of catalog.templates) {
      const t = fixture(path.dirname(e.templateUrl!));
      expect(t.page.width).toBe(e.size.width);
      expect(t.page.height).toBe(e.size.height);
      expect([...(t.meta?.requiredVariables ?? [])].sort()).toEqual([...(e.requiredVariables ?? [])].sort());
    }
  });

  it('rejects invalid catalogs', () => {
    expect(validateCatalog({ libraryId: 'x', name: 'x', templates: [{ id: 'a', name: 'a', size: { width: 1, height: 1 } }] }).length).toBeGreaterThan(0);
    const dup = { libraryId: 'x', name: 'x', templates: [0, 1].map(() => ({ id: 'a', name: 'a', size: { width: 1, height: 1 }, templateUrl: 'a.json', categoryId: 'nope' })) };
    const errs = validateCatalog(dup).map((e) => e.message);
    expect(errs.some((m) => m.includes('重复'))).toBe(true);
    expect(errs.some((m) => m.includes('分类不存在'))).toBe(true);
  });

  it('filters by category subtree, tag, size, query and printer fit', () => {
    const ids = (f: Parameters<typeof filterCatalogEntries>[1]) => filterCatalogEntries(catalog, f).map((e) => e.id);
    expect(ids({ categoryId: 'retail' })).toEqual(['product-60x40']);
    expect(ids({ categoryId: 'order' })).toEqual(['order-60x40', 'order-70x100']);
    expect(ids({ tag: '分页' })).toEqual(['order-70x100']);
    expect(ids({ size: '60x40' })).toEqual(['order-60x40', 'product-60x40']);
    expect(ids({ query: 'ean' })).toEqual(['product-60x40']);
    expect(ids({ query: '订单 70×100' })).toEqual(['order-70x100']);
    const wide = { ...catalog, templates: [...catalog.templates, { id: 'wide', name: 'wide', size: { width: 100, height: 150 }, templateUrl: 'x' }] };
    expect(filterCatalogEntries(wide, { printer, hideUnfit: true }).map((e) => e.id)).not.toContain('wide');
  });

  it('printer fit reports width and printer list problems', () => {
    expect(printerFit(catalog.templates[0], printer)).toEqual({ ok: true, reasons: [] });
    const r = printerFit({ size: { width: 100, height: 150 }, minPrintWidth: 100, printers: ['other'] }, printer);
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(3);
    expect(printerFit({ size: { width: 100, height: 150 } }, undefined).ok).toBe(true);
  });

  it('variable contract lists missing paths', () => {
    const order = fixture('order-60x40');
    const req = order.meta!.requiredVariables!;
    expect(checkVariableContract(req, order.variableSchema!).missing).toEqual([]);
    const wms = [{ key: 'sku', type: 'object' as const, fields: [{ key: 'code', type: 'string' as const }] }];
    expect(checkVariableContract(req, wms).missing).toEqual(req);
    const partial = [{ key: 'order', type: 'object' as const, fields: [{ key: 'orderNo', type: 'string' as const }, { key: 'receiver', type: 'string' as const }] }];
    expect(checkVariableContract(req, partial).missing).toEqual(['order.isUrgent', 'order.totalAmount', 'items']);
    expect(normalizeVariablePath('items[0].name')).toBe('items[].name');
    expect(checkVariableContract(['items[0].name', '$now'], [{ key: 'items', type: 'list', fields: [{ key: 'name', type: 'string' }] }]).missing).toEqual([]);
  });

  it('new from preset records the origin and keeps the preset untouched', () => {
    const src = fixture('product-60x40');
    const before = JSON.stringify(src);
    const entry = catalog.templates.find((e) => e.id === 'product-60x40')!;
    const t = templateFromPreset(src, catalog, entry, { id: 'tpl_x', name: '我的价签', now: new Date('2026-10-21T00:00:00Z') });
    expect(t.meta).toMatchObject({ id: 'tpl_x', name: '我的价签', origin: { libraryId: 'builtin', templateId: 'product-60x40', version: '1.0.0' }, createdAt: '2026-10-21T00:00:00Z' });
    expect(t.meta!.version).toBeUndefined();
    expect(validateSchema(t)).toEqual([]);
    expect(JSON.stringify(src)).toBe(before);
  });
});

/** Rewrite one local-header uncompressed size so a header check cannot be the only guard. */
function patchLocalUncompressed(zip: Uint8Array, name: string, size: number) {
  const enc = new TextEncoder().encode(name);
  for (let i = 0; i + 30 + enc.length <= zip.length; i++) {
    if (zip[i] !== 0x50 || zip[i + 1] !== 0x4b || zip[i + 2] !== 0x03 || zip[i + 3] !== 0x04) continue;
    const fnl = zip[i + 26] | (zip[i + 27] << 8);
    if (fnl !== enc.length) continue;
    let match = true;
    for (let j = 0; j < enc.length; j++) if (zip[i + 30 + j] !== enc[j]) match = false;
    if (!match) continue;
    zip[i + 22] = size & 0xff;
    zip[i + 23] = (size >>> 8) & 0xff;
    zip[i + 24] = (size >>> 16) & 0xff;
    zip[i + 25] = (size >>> 24) & 0xff;
    return;
  }
  throw new Error(`local header for ${name} not found`);
}

describe('library pack', () => {
  const parse = (raw: unknown) => importTemplate(raw).template;

  it('reads a zip pack: templates inlined, thumbnails as data URLs', () => {
    const files: Record<string, Uint8Array> = { 'pack/catalog.json': strToU8(JSON.stringify({ ...catalog, libraryId: 'imported', templates: catalog.templates.map((e) => ({ ...e, thumbnail: 'thumbs/' + e.id + '.png' })) })) };
    for (const e of catalog.templates) files['pack/' + e.templateUrl] = fs.readFileSync(path.join(FIXTURES, e.templateUrl!));
    files['pack/thumbs/order-60x40.png'] = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const c = readLibraryPack(zipSync(files), parse);
    expect(c.libraryId).toBe('imported');
    expect(c.readonly).toBe(true);
    expect(c.templates.every((e) => e.template && !e.templateUrl)).toBe(true);
    expect(c.templates[0].thumbnail).toBe('data:image/png;base64,iVBORw==');
    expect(c.templates[1].thumbnail).toBeUndefined();
  });

  it('drops remote thumbnails and rejects oversized packs', () => {
    const inline = {
      ...catalog,
      templates: catalog.templates.map((e) => ({ ...e, templateUrl: undefined, template: fixture(path.dirname(e.templateUrl!)), thumbnail: 'https://cdn.example/a.png' })),
    };
    const c = readLibraryPack(JSON.stringify(inline), parse);
    expect(c.templates.every((e) => e.thumbnail === undefined)).toBe(true);
    const big = new Uint8Array(16 * 1024 * 1024 + 1);
    big[0] = 0x50;
    big[1] = 0x4b;
    expect(() => readLibraryPack(big, parse)).toThrow(/16 MB/);
  });

  it('rejects a header that already claims more than 32 MB', () => {
    const zip = zipSync({ 'catalog.json': strToU8(JSON.stringify({ libraryId: 'x', name: 'x', templates: [] })), 'a.txt': strToU8('hello hello hello') });
    patchLocalUncompressed(zip, 'a.txt', 40 * 1024 * 1024);
    expect(() => readLibraryPack(zip, parse)).toThrow(/32 MB/);
  });

  it('stops when the real output passes 32 MB even if the header size is 1', () => {
    const zeros = new Uint8Array(32 * 1024 * 1024 + 64 * 1024);
    const zip = zipSync({ 'bomb.bin': zeros, 'catalog.json': strToU8(JSON.stringify(catalog)) });
    patchLocalUncompressed(zip, 'bomb.bin', 1);
    expect(() => readLibraryPack(zip, parse)).toThrow(/32 MB/);
  });

  it('rejects packs with missing or invalid templates', () => {
    expect(() => readLibraryPack(zipSync({ 'catalog.json': strToU8(JSON.stringify(catalog)) }), parse)).toThrow(/缺少内容/);
    const bad = { ...catalog, templates: [{ ...catalog.templates[0], templateUrl: undefined, template: { schemaVersion: '1.0' } }] };
    expect(() => readLibraryPack(JSON.stringify(bad), parse)).toThrow(/无效/);
    expect(() => readLibraryPack(zipSync({ 'a.txt': strToU8('x') }), parse)).toThrow(/catalog\.json/);
  });
});

describe('fonts', () => {
  let reg: FontRegistry;
  beforeAll(async () => {
    reg = await fonts();
  });

  it('loaded faces carry the verified file fingerprint', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'fonts/manifest.json'), 'utf8'));
    expect(reg.matchFace('SourceHanSansSC', 400, false)!.sha256).toBe(manifest.fonts[0].faces[0].sha256);
  });

  it('warns font-fingerprint-mismatch once per face when the template records another fingerprint', async () => {
    const t = fixture('order-60x40');
    const out0 = await renderLabel(t, fixtureData('order-60x40'), { fonts: reg, images: images(), now: '2026-10-21T10:00:00+08:00' });
    expect(out0.warnings.filter((w) => w.code === 'font-fingerprint-mismatch')).toEqual([]);
    t.fonts = [{ family: 'SourceHanSansSC', faces: [{ weight: 400, sha256: 'f'.repeat(64) }, { weight: 700, sha256: 'e'.repeat(64) }] }];
    const out = await renderLabel(t, fixtureData('order-60x40'), { fonts: reg, images: images(), now: '2026-10-21T10:00:00+08:00' });
    const ws = out.warnings.filter((w) => w.code === 'font-fingerprint-mismatch');
    expect(ws.length).toBe(2);
    expect(new Set(ws.map((w) => w.message.slice(0, 26))).size).toBe(2);
  });

  it('rejects WOFF and non-font data', () => {
    const woff = new Uint8Array(64);
    woff.set([0x77, 0x4f, 0x46, 0x46]);
    expect(checkFontFormat(woff.buffer)).toContain('WOFF');
    expect(checkFontFormat(new Uint8Array(64).buffer)).toContain('不是');
    const otf = fs.readFileSync(path.join(REPO, 'fonts/LabelKitHeiGB2312-Regular.otf'));
    expect(checkFontFormat(otf.buffer.slice(otf.byteOffset, otf.byteOffset + 4096) as ArrayBuffer)).toBeNull();
  });
});
