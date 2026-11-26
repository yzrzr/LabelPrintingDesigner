// @vitest-environment happy-dom
import {
  createElement,
  createTemplate,
  collectImageSrcs,
  FontRegistry,
  renderLabelSync,
  type ImageElement,
  type LabelElement,
  type LabelTemplate,
  type ListElement,
} from '@labelkit/core';
import { createApp, h, nextTick, provide, ref, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContextMenu } from '../src/canvas/menu';
import { EDITOR_KEY, FLOAT_LAYER_KEY } from '../src/components/context';
import PropertiesPanel from '../src/components/panels/PropertiesPanel.vue';
import VariablesPanel from '../src/components/panels/VariablesPanel.vue';
import { Editor } from '../src/editor/editor';
import {
  imageLinkFromDrop,
  imageSourceBlocked,
  imageSourceKind,
  rejectDroppedImageLink,
  shouldAcceptExternalDrop,
} from '../src/editor/image-source';
import type { DesignerOptions } from '../src/types';

const { pickFile, readImageAsset } = vi.hoisted(() => ({
  pickFile: vi.fn(async () => null as File | null),
  readImageAsset: vi.fn(),
}));

vi.mock('../src/editor/browser', async () => {
  const actual = await vi.importActual<typeof import('../src/editor/browser')>('../src/editor/browser');
  return { ...actual, pickFile, readImageAsset };
});

const NOW = new Date('2026-11-26T09:00:00Z');
const URL = 'https://cdn.example/a.png';
const VAR = '{{sku.image}}';
const DATA = 'data:image/png;base64,iVBORw0KGgo=';
const RESOLVED = 'https://cdn.example/from-var.png';
const GRAY = { width: 2, height: 2, gray: new Uint8Array(4) };

const IMAGE_FIELD = { key: 'image', type: 'image' as const, label: '图片' };
const CODE_FIELD = { key: 'code', type: 'string' as const, label: '编码' };

function picture(id: string, src: string, x: number): ImageElement {
  return {
    id,
    type: 'image',
    name: id,
    x,
    y: 2,
    width: 12,
    height: 12,
    extensions: { keep: id },
    props: { src, fit: 'contain', dither: 'floyd-steinberg', hostOnly: id },
  };
}

function template(): LabelTemplate {
  const t = createTemplate({ width: 60, height: 40 });
  t.elements = [picture('urlImg', URL, 1), picture('varImg', VAR, 16), picture('assetImg', 'asset:logo', 31), picture('dataImg', DATA, 46)];
  t.assets = { logo: { type: 'image', mime: 'image/png', data: DATA } };
  t.variableSchema = [
    {
      key: 'sku',
      label: 'SKU',
      type: 'object',
      fields: [
        { key: 'image', label: '图片', type: 'image', sample: RESOLVED },
        { key: 'code', label: '编码', type: 'string', sample: 'A-1' },
      ],
    },
  ];
  return t;
}

function make(overrides: Partial<DesignerOptions> = {}, t = template()): Editor {
  return new Editor({ template: t, variables: t.variableSchema, sampleData: { sku: { image: RESOLVED, code: 'A-1' } }, ...overrides }, { now: () => NOW });
}

function img(ed: Editor, id: string): ImageElement {
  const el = ed.template.value.elements.find((e) => e.id === id);
  if (!el || el.type !== 'image') throw new Error(`missing image ${id}`);
  return el;
}

function expectUntouched(ed: Editor, t: LabelTemplate) {
  expect(ed.template.value.elements).toEqual(t.elements);
  expect(ed.template.value.assets).toEqual(t.assets);
  expect(ed.dirty.value).toBe(false);
  expect(ed.canUndo.value).toBe(false);
  const exported = ed.exportTemplate();
  expect(exported.elements).toEqual(t.elements);
  expect(exported.assets).toEqual(t.assets);
  const data = { sku: { image: RESOLVED, code: 'A-1' } };
  expect(collectImageSrcs(exported, data)).toEqual(expect.arrayContaining([URL, RESOLVED, DATA]));
  const out = renderLabelSync(exported, data, { fonts: new FontRegistry(), images: { get: () => GRAY, load: async () => GRAY }, now: NOW });
  expect(out.errors).toEqual([]);
  const ops = out.pages.flatMap((p) => p.ops);
  expect(ops.some((o) => o.elementId === 'urlImg' && o.op === 'bitmap')).toBe(true);
  expect(ops.some((o) => o.elementId === 'varImg' && o.op === 'bitmap')).toBe(true);
  expect(ops.some((o) => o.elementId === 'dataImg' && o.op === 'bitmap')).toBe(true);
}

function payload(elements: LabelElement[]) {
  return JSON.stringify({ kind: 'labelkit/elements', version: '1.0', elements });
}

function templateWithList(): LabelTemplate {
  const t = template();
  const list = createElement('list', { x: 0, y: 28 }, new Set(t.elements.map((e) => e.id))) as ListElement;
  list.id = 'rows';
  list.props.header = { height: 4, elements: [picture('headUrl', URL, 0)] };
  list.props.row.elements = [picture('nestedUrl', URL, 0), picture('nestedVar', VAR, 6), picture('nestedAsset', 'asset:logo', 12)];
  list.props.footer = { height: 4, elements: [picture('footVar', VAR, 0)] };
  t.elements.push(list);
  return t;
}

function listOf(ed: Editor): ListElement {
  const el = ed.template.value.elements.find((e) => e.id === 'rows');
  if (!el || el.type !== 'list') throw new Error('missing list');
  return el;
}

function nested(ed: Editor, id: string): ImageElement {
  const list = listOf(ed);
  const found = [list.props.header, list.props.row, list.props.footer].flatMap((sec) => sec?.elements ?? []).find((e) => e.id === id);
  if (!found || found.type !== 'image') throw new Error(`missing nested image ${id}`);
  return found;
}

const mounted: Array<{ unmount(): void }> = [];

function mount(ed: Editor, panel: Component) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const floatLayer = ref<HTMLElement | null>(null);
  const app = createApp({
    setup() {
      provide(EDITOR_KEY, ed);
      provide(FLOAT_LAYER_KEY, floatLayer);
      return () => h(panel);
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

function mountProps(ed: Editor, id = 'urlImg') {
  ed.setSelection([id]);
  return mount(ed, PropertiesPanel);
}

function section(host: HTMLElement): HTMLElement {
  const el = host.querySelector('[data-testid="section-image"]');
  expect(el).toBeTruthy();
  return el as HTMLElement;
}

beforeEach(() => {
  pickFile.mockReset();
  pickFile.mockResolvedValue(null);
  readImageAsset.mockReset();
});

afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted.length = 0;
});

describe('image source classification', () => {
  it('splits empty, asset, variable, and url', () => {
    expect(imageSourceKind('')).toBe('empty');
    expect(imageSourceKind('  ')).toBe('empty');
    expect(imageSourceKind('asset:logo')).toBe('asset');
    expect(imageSourceKind('{{sku.image}}')).toBe('variable');
    expect(imageSourceKind('https://cdn.example/{{id}}.png')).toBe('variable');
    expect(imageSourceKind('asset:{{name}}')).toBe('variable');
    expect(imageSourceKind(URL)).toBe('url');
    expect(imageSourceKind(DATA)).toBe('url');
    expect(imageSourceKind('blob:https://example/111')).toBe('url');
    expect(imageSourceKind('/images/a.png')).toBe('url');
    expect(imageSourceKind('https://example.com/\\{{x}}')).toBe('url');
    expect(() => imageSourceKind('https://x/{{id')).not.toThrow();
    expect(imageSourceKind('https://x/{{id')).toBe('url');
    expect(imageSourceKind('{{sku.image')).toBe('url');
    expect(imageSourceKind('{{')).toBe('url');
    expect(imageSourceKind('asset:{{logo')).toBe('asset');
  });

  it('blocks only the switch that is false', () => {
    expect(imageSourceBlocked(URL, undefined)).toBeNull();
    expect(imageSourceBlocked(VAR, {})).toBeNull();
    expect(imageSourceBlocked(URL, { url: false })).toBe('url');
    expect(imageSourceBlocked(DATA, { url: false })).toBe('url');
    expect(imageSourceBlocked('asset:logo', { url: false, variable: false })).toBeNull();
    expect(imageSourceBlocked(VAR, { url: false })).toBeNull();
    expect(imageSourceBlocked(VAR, { variable: false })).toBe('variable');
    expect(imageSourceBlocked(URL, { variable: false })).toBeNull();
    expect(imageSourceBlocked('https://x/{{id', { url: false })).toBe('url');
    expect(imageSourceBlocked('https://x/{{id', { variable: false })).toBeNull();
    expect(imageSourceBlocked('{{sku.image', { variable: false })).toBeNull();
  });

  it('treats a dropped link as a url only when that source is off', () => {
    const uri = '# comment\nhttps://cdn.example/drop.png';
    expect(imageLinkFromDrop(uri, 'see https://cdn.example/inside-a-sentence')).toBe('https://cdn.example/drop.png');
    expect(imageLinkFromDrop('', 'not a url')).toBeNull();
    expect(rejectDroppedImageLink(uri, '', true)).toBeNull();
    expect(rejectDroppedImageLink(uri, '', false)).toContain('URL');
    expect(shouldAcceptExternalDrop(['application/x-labelkit'], true)).toBe(true);
    expect(shouldAcceptExternalDrop(['text/uri-list'], true)).toBe(false);
    expect(shouldAcceptExternalDrop(['text/uri-list', 'text/plain'], false)).toBe(true);
    expect(shouldAcceptExternalDrop(['text/plain'], false)).toBe(true);
    expect(shouldAcceptExternalDrop(['text/plain'], true)).toBe(false);
  });
});

describe('features.imageSources default', () => {
  it.each([undefined, {}, { imageSources: {} }, { imageSources: { url: true, variable: true } }] as const)('keeps url and variable controls for %j', async (features) => {
    const t = template();
    const ed = make(features ? { features } : {});
    expectUntouched(ed, t);
    const { host } = mountProps(ed, 'urlImg');
    await nextTick();
    const body = section(host);
    const input = body.querySelector('[data-testid="image-src"]') as HTMLInputElement;
    expect(input.value).toBe(URL);
    expect(input.placeholder).toBe('图片 URL 或 {{变量}}');
    expect(body.querySelector('[data-testid="image-var"]')).toBeTruthy();
    expect(body.querySelector('[data-testid="image-src-readonly"]')).toBeNull();
    expect(body.querySelector('[data-testid="image-upload"]')).toBeTruthy();
    expect((body.querySelector('[data-testid="image-src-field"]')!.textContent ?? '').trim().length).toBeGreaterThan(0);

    input.value = 'https://cdn.example/typed.png';
    input.dispatchEvent(new Event('change'));
    await nextTick();
    expect(img(ed, 'urlImg').props.src).toBe('https://cdn.example/typed.png');
    expect(img(ed, 'urlImg').props.hostOnly).toBe('urlImg');

    input.value = VAR;
    input.dispatchEvent(new Event('change'));
    await nextTick();
    expect(img(ed, 'urlImg').props.src).toBe(VAR);
  });

  it('binds, pastes, duplicates, and still ignores a bare link drop', () => {
    const ed = make();
    ed.setSelection(['assetImg']);
    ed.bindVariable('sku.image', IMAGE_FIELD);
    expect(img(ed, 'assetImg').props.src).toBe(VAR);

    ed.setSelection([]);
    const before = ed.template.value.elements.length;
    ed.bindVariable('sku.image', IMAGE_FIELD, { x: 30, y: 8 });
    expect(ed.template.value.elements).toHaveLength(before + 1);
    expect(ed.template.value.elements.at(-1)).toMatchObject({ type: 'image', props: { src: VAR } });

    expect(ed.dropImageLink('https://cdn.example/drop.png')).toBe(false);
    expect(ed.ui.toast).toBeNull();
    expect(ed.paste('https://cdn.example/clip.png')).toBe(false);

    const n = ed.template.value.elements.length;
    expect(ed.paste(payload([picture('extra', 'https://cdn.example/extra.png', 4)]))).toBe(true);
    expect(ed.template.value.elements).toHaveLength(n + 1);
    expect(ed.template.value.elements.some((e) => e.type === 'image' && e.props.src === 'https://cdn.example/extra.png')).toBe(true);

    ed.setSelection(['urlImg']);
    ed.duplicate();
    expect(ed.template.value.elements.filter((e) => e.type === 'image' && (e as ImageElement).props.src === URL).length).toBeGreaterThan(1);

    const labels = buildContextMenu(ed, { x: 1, y: 1 }).map((item) => item.label).join('\n');
    expect(labels).not.toMatch(/来源|URL|变量/);
    expect(buildContextMenu(ed, { x: 1, y: 1 }).some((item) => item.id === 'paste')).toBe(true);
  });
});

describe('features.imageSources url off', () => {
  const features = { imageSources: { url: false } } as const;

  it('hides the url field, keeps the variable control, and leaves an existing url in place', async () => {
    const t = template();
    const ed = make({ features });
    expectUntouched(ed, t);
    const { host } = mountProps(ed, 'urlImg');
    await nextTick();
    const body = section(host);
    expect(body.querySelector('[data-testid="image-src"]')).toBeNull();
    expect(body.querySelector('[data-testid="image-var"]')).toBeTruthy();
    expect(body.querySelector('[data-testid="image-src-readonly"]')!.textContent).toContain(URL);
    expect(body.querySelector('[data-testid="image-src-readonly"]')!.querySelector('input')).toBeNull();
    const field = body.querySelector('[data-testid="image-src-field"]') as HTMLElement;
    expect(field.querySelector('input')).toBeNull();
    expect((field.textContent ?? '').trim().length).toBeGreaterThan(0);
    expect(body.querySelector('[data-testid="image-upload"]')!.previousElementSibling).toBe(field);

    ed.setSelection(['varImg']);
    await nextTick();
    expect(section(host).querySelector('[data-testid="image-src-readonly"]')).toBeNull();
    expect(section(host).querySelector('[data-testid="image-src-current"]')!.textContent).toContain(VAR);
    expect(section(host).querySelector('[data-testid="image-src"]')).toBeNull();

    ed.setSelection(['dataImg']);
    await nextTick();
    expect(section(host).querySelector('[data-testid="image-src-readonly"]')!.textContent).toContain('内嵌 data URL');
  });

  it('refuses url from the field, paste, duplicate, commands, and a dropped link', async () => {
    const t = template();
    const ed = make({ features });
    expect(ed.setProp(['urlImg'], ['props', 'src'], 'https://cdn.example/other.png', '图片来源')).toBe(false);
    expect(ed.setProp(['urlImg'], ['props', 'src'], DATA, '图片来源')).toBe(false);
    expect(ed.setProp(['varImg'], ['props', 'src'], '{{sku.code}}', '绑定变量')).toBe(true);
    expect(img(ed, 'varImg').props.src).toBe('{{sku.code}}');
    expect(ed.setProp(['urlImg'], ['props', 'fit'], 'cover', '缩放')).toBe(true);
    expect(img(ed, 'urlImg').props.src).toBe(URL);
    expect(ed.updateElement('urlImg', { width: 18 })).toBe(true);
    expect(ed.updateElement('urlImg', { props: { src: 'https://cdn.example/other.png', fit: 'contain', dither: 'floyd-steinberg' } })).toBe(false);
    expect(img(ed, 'urlImg')).toMatchObject({ width: 18, props: { src: URL, hostOnly: 'urlImg' } });
    expect(ed.insertElements([picture('extra', 'https://cdn.example/extra.png', 3)])).toEqual([]);
    expect(ed.template.value.elements.some((e) => e.type === 'image' && (e as ImageElement).props.src === 'https://cdn.example/extra.png')).toBe(false);

    const n = ed.template.value.elements.length;
    expect(ed.paste(payload([picture('pasted', URL, 2)]))).toBe(false);
    expect(ed.template.value.elements).toHaveLength(n);
    expect(ed.paste('https://cdn.example/clip.png')).toBe(false);
    ed.setSelection(['urlImg']);
    ed.copy();
    ed.duplicate();
    expect(ed.template.value.elements.filter((e) => e.id === 'urlImg' || (e.type === 'image' && (e as ImageElement).props.src === URL))).toHaveLength(1);
    await ed.pasteFromSystem();
    expect(ed.template.value.elements.filter((e) => e.type === 'image' && (e as ImageElement).props.src === URL)).toHaveLength(1);
    const menu = buildContextMenu(ed, { x: 2, y: 2 });
    expect(menu.some((item) => item.id === 'paste')).toBe(true);
    expect(menu.map((item) => item.label).join('\n')).not.toMatch(/来源|URL|变量/);

    expect(ed.dropImageLink('# keep\nhttps://cdn.example/drop.png', 'https://cdn.example/plain.png')).toBe(true);
    expect(ed.ui.toast?.message).toContain('URL');
    expect(img(ed, 'urlImg').props.src).toBe(URL);
    expect(t.elements[0]).toMatchObject({ props: { src: URL } });

    const list = createElement('list', { x: 0, y: 20 }, new Set()) as ListElement;
    list.props.row.elements.push(picture('nested', 'https://cdn.example/nested.png', 0));
    expect(ed.paste(payload([list]))).toBe(true);
    const pasted = ed.template.value.elements.filter((e) => e.type === 'list').at(-1) as ListElement;
    expect(pasted.props.row.elements.some((e) => e.type === 'text')).toBe(true);
    expect(pasted.props.row.elements.some((e) => e.type === 'image')).toBe(false);
    expect(JSON.stringify(ed.template.value)).not.toContain('https://cdn.example/nested.png');
    expect(img(ed, 'urlImg').props.src).toBe(URL);
  });

  it('does not fall back to the internal clipboard when a pasted image url is refused', async () => {
    const ed = make({ features });
    const text = createElement('text', { x: 1, y: 30 }, new Set(ed.template.value.elements.map((e) => e.id)));
    ed.insertElements([text]);
    ed.setSelection([text.id]);
    ed.copy();
    const n = ed.template.value.elements.length;
    const previous = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => payload([picture('blocked', URL, 3)]), writeText: async () => undefined },
    });
    try {
      expect(await ed.pasteFromSystem()).toBe(false);
      expect(ed.template.value.elements).toHaveLength(n);
      expect(ed.template.value.elements.filter((e) => e.type === 'text')).toHaveLength(1);
      const item = buildContextMenu(ed, { x: 2, y: 2 }).find((entry) => entry.id === 'paste');
      item?.run?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(ed.ui.toast?.message).toContain('URL');
      expect(ed.template.value.elements).toHaveLength(n);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: previous });
    }
  });

  it('still accepts a variable and an upload that returns a url', async () => {
    const uploadImage = vi.fn(async () => 'https://uploads.example/a.png');
    const ed = make({ features, assets: { uploadImage } });
    ed.setSelection(['urlImg']);
    ed.bindVariable('sku.image', IMAGE_FIELD);
    expect(img(ed, 'urlImg').props.src).toBe(VAR);

    const { host } = mountProps(ed, 'urlImg');
    await nextTick();
    pickFile.mockResolvedValueOnce(new File(['x'], 'a.png', { type: 'image/png' }));
    (host.querySelector('[data-testid="image-upload"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(img(ed, 'urlImg').props.src).toBe('https://uploads.example/a.png'));
    expect(img(ed, 'assetImg').props.src).toBe('asset:logo');
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(uploadImage).toHaveBeenCalledOnce();
  });
});

describe('features.imageSources variable off', () => {
  const features = { imageSources: { variable: false } } as const;

  it('hides the variable control and shows an existing variable read-only', async () => {
    const t = template();
    const ed = make({ features });
    expectUntouched(ed, t);
    const { host } = mountProps(ed, 'varImg');
    await nextTick();
    const body = section(host);
    expect(body.querySelector('[data-testid="image-var"]')).toBeNull();
    expect(body.querySelector('[data-testid="image-src-readonly"]')!.textContent).toContain(VAR);
    const input = body.querySelector('[data-testid="image-src"]') as HTMLInputElement;
    expect(input.placeholder).toBe('图片 URL');
    expect(input.value).toBe('');
    expect(body.querySelector('[data-testid="image-upload"]')).toBeTruthy();

    input.value = '{{sku.code}}';
    input.dispatchEvent(new Event('change'));
    await nextTick();
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(ed.ui.toast?.message).toContain('变量');
    expect(input.value).toBe('');

    input.value = 'https://cdn.example/typed.png';
    input.dispatchEvent(new Event('change'));
    await nextTick();
    expect(img(ed, 'varImg').props.src).toBe('https://cdn.example/typed.png');

    ed.setSelection(['urlImg']);
    await nextTick();
    const urlInput = section(host).querySelector('[data-testid="image-src"]') as HTMLInputElement;
    expect(section(host).querySelector('[data-testid="image-src-readonly"]')).toBeNull();
    expect(urlInput.value).toBe(URL);
    expect(section(host).querySelector('[data-testid="image-var"]')).toBeNull();
  });

  it('does not bind a variable onto an image from the panel, a drag, or a command', async () => {
    const t = template();
    const ed = make({ features });
    const { host } = mount(ed, VariablesPanel);
    ed.setSelection(['assetImg']);
    await nextTick();
    expect(host.textContent).toContain('新建绑定该变量的文字');
    expect(host.textContent).not.toContain('绑定到选中的图片');
    const before = ed.template.value.elements.length;
    (host.querySelector('[data-testid="var-sku.image"]') as HTMLElement).click();
    await nextTick();
    expect(img(ed, 'assetImg').props.src).toBe('asset:logo');
    expect(ed.template.value.elements).toHaveLength(before);
    expect(ed.ui.toast?.message).toContain('变量');

    (host.querySelector('[data-testid="var-sku.code"]') as HTMLElement).click();
    await nextTick();
    expect(img(ed, 'assetImg').props.src).toBe('asset:logo');
    expect(ed.template.value.elements).toHaveLength(before + 1);
    expect(ed.template.value.elements.at(-1)).toMatchObject({ type: 'text', props: { content: '{{sku.code}}' } });

    ed.setSelection([]);
    ed.bindVariable('sku.image', IMAGE_FIELD, { x: 12, y: 12 });
    expect(ed.template.value.elements.filter((e) => e.type === 'image')).toHaveLength(4);
    expect(ed.paste(payload([picture('pasted', VAR, 1)]))).toBe(false);
    expect(ed.setProp(['assetImg'], ['props', 'src'], VAR, '绑定变量')).toBe(false);
    expect(ed.updateElement('assetImg', { props: { src: VAR, fit: 'contain', dither: 'floyd-steinberg' } })).toBe(false);
    expect(img(ed, 'assetImg').props.src).toBe('asset:logo');
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(t.elements.find((e) => e.id === 'varImg')).toMatchObject({ props: { src: VAR } });
    expect(ed.setProp(['assetImg'], ['props', 'src'], 'https://cdn.example/other.png')).toBe(true);
    expect(img(ed, 'assetImg').props.src).toBe('https://cdn.example/other.png');
  });
});

describe('features.imageSources url and variable off', () => {
  const features = { imageSources: { url: false, variable: false } } as const;

  it('shows only upload for an embedded image, and a read-only source for an existing url or variable', async () => {
    const t = template();
    const ed = make({ features });
    expectUntouched(ed, t);

    const asset = mountProps(ed, 'assetImg');
    await nextTick();
    const assetBody = section(asset.host);
    expect(assetBody.querySelector('[data-testid="image-src-field"]')).toBeNull();
    expect(assetBody.querySelector('[data-testid="image-src"]')).toBeNull();
    expect(assetBody.querySelector('[data-testid="image-var"]')).toBeNull();
    expect(assetBody.querySelector('[data-testid="image-src-readonly"]')).toBeNull();
    const upload = assetBody.querySelector('[data-testid="image-upload"]') as HTMLButtonElement;
    expect(upload.disabled).toBe(false);
    expect(upload.previousElementSibling?.classList.contains('ld-section-title')).toBe(true);
    expect(assetBody.textContent).toContain('上传图片');
    expect(assetBody.textContent).toContain('缩放');
    expect(assetBody.textContent).not.toContain('来源');
    expect(assetBody.textContent).not.toContain('变量');
    expect(assetBody.textContent).not.toContain('URL');
    asset.unmount();

    const url = mountProps(ed, 'urlImg');
    await nextTick();
    const urlBody = section(url.host);
    expect(urlBody.querySelector('[data-testid="image-src-field"]')).toBeNull();
    expect(urlBody.querySelector('[data-testid="image-src"]')).toBeNull();
    expect(urlBody.querySelector('[data-testid="image-var"]')).toBeNull();
    const readonly = urlBody.querySelector('[data-testid="image-src-readonly"]') as HTMLElement;
    expect(readonly.textContent).toContain('当前来源');
    expect(readonly.textContent).toContain(URL);
    expect(readonly.querySelector('input, textarea')).toBeNull();
    expect(urlBody.querySelector('[data-testid="image-upload"]')!.previousElementSibling).toBe(readonly);

    ed.setSelection(['varImg']);
    await nextTick();
    expect(section(url.host).querySelector('[data-testid="image-src-readonly"]')!.textContent).toContain(VAR);
    expect(img(ed, 'urlImg').props.src).toBe(URL);
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(ed.dirty.value).toBe(false);
  });

  it('blocks both sources from every editor command and still renders the original template', async () => {
    const t = template();
    const ed = make({ features });
    expect(ed.setProp(['urlImg'], ['props', 'src'], 'https://cdn.example/other.png')).toBe(false);
    expect(ed.setProp(['varImg'], ['props', 'src'], '{{sku.code}}')).toBe(false);
    expect(ed.setProp(['dataImg'], ['props', 'src'], DATA)).toBe(false);
    expect(ed.setImageSrc(['urlImg'], 'https://uploads.example/from-upload.png', '更换图片', 'upload')).toBe(true);
    expect(img(ed, 'urlImg').props.src).toBe('https://uploads.example/from-upload.png');
    ed.undo();
    expect(img(ed, 'urlImg').props.src).toBe(URL);

    expect(ed.insertElements([picture('a', URL, 1), picture('b', VAR, 2)])).toEqual([]);
    expect(ed.paste(payload([picture('a', URL, 1)]))).toBe(false);
    expect(ed.paste(payload([picture('b', VAR, 1)]))).toBe(false);
    expect(ed.paste(payload([createElement('text', { x: 1, y: 1 }, new Set()), picture('b', VAR, 2)]))).toBe(true);
    expect(ed.template.value.elements.some((e) => e.type === 'text' && e.props.content === '文本')).toBe(true);
    expect(ed.template.value.elements.filter((e) => e.type === 'image')).toHaveLength(4);

    ed.setSelection(['varImg']);
    ed.duplicate();
    expect(ed.template.value.elements.filter((e) => e.type === 'image' && (e as ImageElement).props.src === VAR)).toHaveLength(1);
    ed.bindVariable('sku.image', IMAGE_FIELD, { x: 8, y: 8 });
    expect(ed.dropImageLink('https://cdn.example/drop.png')).toBe(true);
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(img(ed, 'dataImg').props.src).toBe(DATA);
    expect(img(ed, 'assetImg').props).toMatchObject({ src: 'asset:logo', hostOnly: 'assetImg' });

    const next = structuredClone(t);
    (next.elements[0] as ImageElement).props.src = 'https://cdn.example/other.png';
    (next.elements[1] as ImageElement).props.src = '{{sku.code}}';
    ed.setTemplate(next);
    expect(img(ed, 'urlImg').props.src).toBe('https://cdn.example/other.png');
    expect(img(ed, 'varImg').props.src).toBe('{{sku.code}}');
    expect(ed.exportTemplate().elements).toEqual(next.elements);
    expect(ed.dirty.value).toBe(false);
    const out = renderLabelSync(ed.exportTemplate(), { sku: { image: RESOLVED, code: 'A-1' } }, { fonts: new FontRegistry(), images: { get: () => GRAY, load: async () => GRAY }, now: NOW });
    expect(out.errors).toEqual([]);
    const ops = out.pages.flatMap((p) => p.ops);
    expect(ops.some((o) => o.elementId === 'urlImg' && o.op === 'bitmap')).toBe(true);
    expect(ops.some((o) => o.elementId === 'varImg' && o.op === 'bitmap')).toBe(true);
    expect(collectImageSrcs(ed.exportTemplate(), { sku: { code: 'A-1', image: RESOLVED } })).toEqual(expect.arrayContaining(['https://cdn.example/other.png', 'A-1']));

    const imported = make({ features });
    expect(await imported.importJson(JSON.stringify(next))).toBe(true);
    expect(img(imported, 'urlImg').props.src).toBe('https://cdn.example/other.png');
    expect(img(imported, 'varImg').props.src).toBe('{{sku.code}}');
    expect(imported.template.value.assets).toEqual(next.assets);
  });

  it('replaces an existing url with an uploaded asset and leaves the other images', async () => {
    const ed = make({ features });
    const { host } = mountProps(ed, 'urlImg');
    await nextTick();
    readImageAsset.mockResolvedValueOnce({ mime: 'image/png', data: 'data:image/png;base64,aaaa', name: 'photo.png', width: 1, height: 1 });
    pickFile.mockResolvedValueOnce(new File(['x'], 'photo.png', { type: 'image/png' }));
    (host.querySelector('[data-testid="image-upload"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(img(ed, 'urlImg').props.src.startsWith('asset:')).toBe(true));
    const key = img(ed, 'urlImg').props.src.slice('asset:'.length);
    expect(ed.template.value.assets?.[key]).toMatchObject({ type: 'image', mime: 'image/png', data: 'data:image/png;base64,aaaa' });
    expect(img(ed, 'varImg').props.src).toBe(VAR);
    expect(img(ed, 'dataImg').props.src).toBe(DATA);
    expect(ed.template.value.assets?.logo).toMatchObject({ data: DATA });
  });
});

describe('image sources inside a list', () => {
  const features = { imageSources: { url: false, variable: false } } as const;

  it('refuses a new url or variable on a nested image and keeps the ones already there', () => {
    const ed = make({ features }, templateWithList());
    expect(nested(ed, 'nestedUrl').props.src).toBe(URL);
    expect(nested(ed, 'headUrl').props.src).toBe(URL);
    expect(nested(ed, 'footVar').props.src).toBe(VAR);

    expect(ed.updateElement('rows', { width: 40 })).toBe(true);
    expect(listOf(ed).width).toBe(40);
    expect(ed.setProp(['rows'], ['props', 'rowHeight'], 6)).toBe(true);
    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 2, 'props', 'fit'], 'cover')).toBe(true);
    expect(nested(ed, 'nestedAsset').props).toMatchObject({ src: 'asset:logo', fit: 'cover' });
    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 2, 'props', 'src'], 'asset:other')).toBe(true);
    expect(nested(ed, 'nestedAsset').props.src).toBe('asset:other');

    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 0, 'props', 'src'], 'https://cdn.example/other.png')).toBe(false);
    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 1, 'props', 'src'], '{{sku.code}}')).toBe(false);
    expect(ed.setProp(['rows'], ['props', 'header', 'elements', 0, 'props', 'src'], 'https://cdn.example/head.png')).toBe(false);
    expect(ed.setProp(['rows'], ['props', 'footer', 'elements', 0, 'props', 'src'], '{{sku.code}}')).toBe(false);
    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 3], picture('extra', URL, 18))).toBe(false);
    expect(nested(ed, 'nestedUrl').props.src).toBe(URL);
    expect(nested(ed, 'nestedVar').props.src).toBe(VAR);
    expect(nested(ed, 'headUrl').props.src).toBe(URL);
    expect(nested(ed, 'footVar').props.src).toBe(VAR);
    expect(listOf(ed).props.row.elements).toHaveLength(3);
    expect(ed.ui.toast?.message).toContain('URL');

    const list = listOf(ed);
    expect(
      ed.updateElement('rows', {
        props: {
          ...list.props,
          row: { ...list.props.row, elements: [...list.props.row.elements, picture('extraUrl', 'https://cdn.example/extra.png', 18), picture('extraVar', VAR, 24)] },
        },
      }),
    ).toBe(false);
    expect(listOf(ed).props.row.elements.map((e) => e.id)).toEqual(['nestedUrl', 'nestedVar', 'nestedAsset']);
    expect(ed.ui.toast?.message).toContain('变量');
    expect(ed.updateElement('nestedUrl', { props: { src: 'https://cdn.example/other.png', fit: 'contain', dither: 'floyd-steinberg' } })).toBe(false);
    expect(nested(ed, 'nestedUrl').props).toMatchObject({ src: URL, hostOnly: 'nestedUrl' });

    ed.enterList('rows');
    expect(ed.setProp(['nestedUrl'], ['props', 'src'], 'https://cdn.example/other.png')).toBe(false);
    expect(nested(ed, 'nestedUrl').props.src).toBe(URL);
  });

  it('writes a nested url when that source is allowed', () => {
    const ed = make({}, templateWithList());
    expect(ed.setProp(['rows'], ['props', 'row', 'elements', 0, 'props', 'src'], 'https://cdn.example/other.png')).toBe(true);
    expect(nested(ed, 'nestedUrl').props.src).toBe('https://cdn.example/other.png');
    const list = listOf(ed);
    expect(
      ed.updateElement('rows', {
        props: { ...list.props, row: { ...list.props.row, elements: [...list.props.row.elements, picture('extra', URL, 20)] } },
      }),
    ).toBe(true);
    expect(listOf(ed).props.row.elements.some((e) => e.id === 'extra')).toBe(true);
  });
});

describe('unclosed image interpolation', () => {
  it('saves an unfinished brace as a url and does not throw while typing', async () => {
    const ed = make();
    const { host } = mountProps(ed, 'assetImg');
    await nextTick();
    const input = section(host).querySelector('[data-testid="image-src"]') as HTMLInputElement;
    input.value = 'https://x/{{id';
    expect(() => input.dispatchEvent(new Event('change', { bubbles: true }))).not.toThrow();
    await nextTick();
    expect(img(ed, 'assetImg').props.src).toBe('https://x/{{id');

    const variableOff = make({ features: { imageSources: { variable: false } } });
    expect(variableOff.setProp(['assetImg'], ['props', 'src'], 'https://x/{{id')).toBe(true);
    expect(img(variableOff, 'assetImg').props.src).toBe('https://x/{{id');
  });

  it('refuses that url when the url source is off without throwing', async () => {
    const ed = make({ features: { imageSources: { url: false } } });
    expect(() => ed.setProp(['assetImg'], ['props', 'src'], 'https://x/{{id')).not.toThrow();
    expect(ed.setProp(['assetImg'], ['props', 'src'], 'https://x/{{id')).toBe(false);
    expect(img(ed, 'assetImg').props.src).toBe('asset:logo');
    expect(ed.ui.toast?.message).toContain('URL');

    const t = template();
    (t.elements[0] as ImageElement).props.src = 'https://x/{{id';
    const loaded = make({ features: { imageSources: { url: false } } }, t);
    const panel = mountProps(loaded, 'urlImg');
    await nextTick();
    expect(section(panel.host).querySelector('[data-testid="image-src-readonly"]')!.textContent).toContain('https://x/{{id');
    expect(img(loaded, 'urlImg').props.src).toBe('https://x/{{id');
    expect(() => renderLabelSync(loaded.exportTemplate(), { sku: { image: RESOLVED, code: 'A-1' } }, { fonts: new FontRegistry(), images: { get: () => GRAY, load: async () => GRAY }, now: NOW })).not.toThrow();
  });
});
