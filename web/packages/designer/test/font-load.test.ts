import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createElement, createTemplate, sha256Hex, type LabelTemplate } from '@labelkit/core';
import { RenderCache } from '../src/canvas/cache';
import { setEditorFonts } from '../src/editor/browser';
import { Editor } from '../src/editor/editor';

const fontPath = path.resolve(__dirname, '../../../../examples/host-backend/fonts/JetBrainsMono-Regular.ttf');

function textTemplate(weight: number): LabelTemplate {
  const t = createTemplate({ family: 'Fam' });
  const el = createElement('text', { x: 1, y: 1 }, new Set(), 'Fam');
  if (el.type !== 'text') throw new Error('text');
  el.props.content = weight === 700 ? '粗体' : '常规';
  el.props.font.weight = weight;
  t.elements = [el];
  return t;
}

describe('progressive font load', () => {
  it('becomes ready after the default regular face and holds output that needs a later face', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const sha = await sha256Hex(bytes);
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf', sha256: sha },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf', sha256: sha },
          ],
        },
      ],
    };
    let releaseBold = () => {};
    const boldGate = new Promise<void>((r) => {
      releaseBold = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/b.ttf')) await boldGate;
      return new Response(bytes);
    }) as typeof fetch;
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.setTemplate(textTemplate(400));
    const done = setEditorFonts(ed, { manifest });
    try {
      await vi.waitFor(() => expect(ed.fontState.status).toBe('ready'), { timeout: 10_000 });
      expect(ed.fontState.message).toBe('其余字体仍在加载…');
      expect(ed.fonts.matchFace('Fam', 400, false)?.weight).toBe(400);
      expect(ed.fonts.matchFace('Fam', 700, false)?.weight).toBe(400);
      expect(ed.loadingFaceFor('Fam', 700, false)?.status).toBe('loading');
      expect(ed.usesLoadingFont()).toBe(false);
      await ed.whenOutputFonts();

      ed.setTemplate(textTemplate(700));
      const bold = ed.template.value.elements[0];
      expect(ed.elementFontLoading(bold)).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);
      const cached = new RenderCache(ed).get(bold, false).entry;
      expect(cached.fontLoading).toBe(true);
      expect(cached.mask).toBeNull();

      let released = false;
      const waiting = ed.whenOutputFonts().then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(released).toBe(false);

      releaseBold();
      await done;
      await waiting;
      expect(ed.fonts.matchFace('Fam', 700, false)?.weight).toBe(700);
      expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok');
      expect(ed.usesLoadingFont()).toBe(false);
      expect(ed.elementFontLoading(ed.template.value.elements[0])).toBe(false);
      expect(ed.fontState.status).toBe('ready');
      expect(ed.fontState.message).toBe('');
    } finally {
      releaseBold();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('keeps waiting for a fallback weight that still has the missing glyph', async () => {
    const latinBuf = fs.readFileSync(fontPath);
    const latin = latinBuf.buffer.slice(latinBuf.byteOffset, latinBuf.byteOffset + latinBuf.byteLength);
    const cjkPath = path.resolve(__dirname, '../../../../fonts/LabelKitHeiGB2312-Regular.otf');
    const cjkBuf = fs.readFileSync(cjkPath);
    const cjk = cjkBuf.buffer.slice(cjkBuf.byteOffset, cjkBuf.byteOffset + cjkBuf.byteLength);
    let releaseBold = () => {};
    const boldGate = new Promise<void>((r) => {
      releaseBold = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/cjk-bold')) await boldGate;
      return new Response(String(input).includes('/latin') ? latin : cjk);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Cjk',
      fonts: [
        { family: 'Latin', displayName: '拉丁', fallback: ['Cjk'], faces: [{ weight: 700, style: 'normal' as const, url: 'https://fonts.test/latin.ttf' }] },
        {
          family: 'Cjk',
          displayName: '黑体',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/cjk.otf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/cjk-bold.otf' },
          ],
        },
      ],
    };
    const t = createTemplate({ family: 'Cjk' });
    const el = createElement('text', { x: 1, y: 1 }, new Set(), 'Latin');
    if (el.type !== 'text') throw new Error('text');
    el.props.content = '中';
    el.props.font.weight = 700;
    t.elements = [el];
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.setTemplate(t);
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(ed.fontState.status).toBe('ready'), { timeout: 20_000 });
      expect(ed.loadingFaceFor('Latin', 700, false)).toBeNull();
      expect(ed.fonts.matchFace('Cjk', 700, false)?.weight).toBe(400);
      expect(ed.loadingFaceFor('Cjk', 700, false)?.status).toBe('loading');
      expect(ed.elementFontLoading(el)).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);
      let released = false;
      const waiting = ed.whenOutputFonts().then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(released).toBe(false);
      releaseBold();
      await waiting;
      await done;
      expect(ed.usesLoadingFont()).toBe(false);
      expect(ed.fonts.matchFace('Cjk', 700, false)?.weight).toBe(700);
    } finally {
      releaseBold();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('waits for the default face when a barcode omits its text font', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    let releaseRegular = () => {};
    const regularGate = new Promise<void>((r) => {
      releaseRegular = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/r.ttf')) await regularGate;
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const t = createTemplate({ family: 'Fam' });
    const el = createElement('barcode', { x: 1, y: 1 }, new Set(), 'Fam');
    if (el.type !== 'barcode') throw new Error('barcode');
    el.props.humanReadable = { show: true };
    t.elements = [el];
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.fontRegularHeadStartMs = 40;
    ed.setTemplate(t);
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok'), { timeout: 10_000 });
      expect(ed.fontFaces.value.find((f) => f.weight === 400)?.status).toBe('loading');
      expect(ed.elementFontLoading(el)).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);
      let released = false;
      const waiting = ed.whenOutputFonts().then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(released).toBe(false);
      releaseRegular();
      await waiting;
      await done;
      expect(ed.usesLoadingFont()).toBe(false);
    } finally {
      releaseRegular();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('fails a hung face on timeout and does not wait again', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    let releaseRegular = () => {};
    const regularGate = new Promise<void>((r) => {
      releaseRegular = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/r.ttf')) await regularGate;
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.fontWaitMs = 200;
    ed.fontRegularHeadStartMs = 40;
    ed.setTemplate(textTemplate(400));
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok'), { timeout: 10_000 });
      await expect(ed.whenOutputFonts()).rejects.toThrow('字体加载超时');
      expect(ed.fontFaces.value.find((f) => f.weight === 400)?.status).toBe('failed');
      expect(ed.fontState.status).toBe('ready');
      const started = Date.now();
      await ed.whenOutputFonts();
      expect(Date.now() - started).toBeLessThan(150);
      expect(ed.fonts.matchFace('Fam', 400, false)?.weight).toBe(700);
    } finally {
      releaseRegular();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('fetches other weights only after the regular face returns', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const order: string[] = [];
    let releaseRegular = () => {};
    const regularGate = new Promise<void>((r) => {
      releaseRegular = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/r.ttf')) {
        order.push('regular');
        await regularGate;
        return new Response('no', { status: 500 });
      }
      order.push('bold');
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.fontRegularHeadStartMs = 60_000;
    ed.setTemplate(textTemplate(400));
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(order).toEqual(['regular']));
      await new Promise((r) => setTimeout(r, 80));
      expect(order).toEqual(['regular']);
      expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('loading');
      releaseRegular();
      await done;
      expect(order).toEqual(['regular', 'bold']);
      expect(ed.fontFaces.value.find((f) => f.weight === 400)?.status).toBe('failed');
      expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok');
      expect(ed.fontState.status).toBe('ready');
    } finally {
      releaseRegular();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('starts other weights when the regular request does not return', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    let boldStarted = false;
    let releaseRegular = () => {};
    const regularGate = new Promise<void>((r) => {
      releaseRegular = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/r.ttf')) await regularGate;
      else boldStarted = true;
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.fontRegularHeadStartMs = 50;
    ed.setTemplate(textTemplate(700));
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(boldStarted).toBe(true));
      await vi.waitFor(() => expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok'));
      expect(ed.fontFaces.value.find((f) => f.weight === 400)?.status).toBe('loading');
      expect(ed.fontState.status).toBe('loading');
      expect(ed.usesLoadingFont()).toBe(false);
      await ed.whenOutputFonts();
      expect(ed.fonts.matchFace('Fam', 700, false)?.weight).toBe(700);
    } finally {
      releaseRegular();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('follows the template as it changes and refuses to draw when every face failed', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    let releaseBold = () => {};
    const boldGate = new Promise<void>((r) => {
      releaseBold = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/b.ttf')) await boldGate;
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.setTemplate(textTemplate(700));
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(ed.fontState.status).toBe('ready'), { timeout: 10_000 });
      const waiting = ed.whenOutputFonts();
      await new Promise((r) => setTimeout(r, 50));
      ed.setTemplate(textTemplate(400));
      await waiting;
      expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('loading');
    } finally {
      releaseBold();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }

    globalThis.fetch = (async () => new Response('no', { status: 500 })) as typeof fetch;
    const failed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    failed.setTemplate(textTemplate(400));
    try {
      await setEditorFonts(failed, { manifest, verify: false });
      expect(failed.fontState.status).toBe('error');
      await expect(failed.whenOutputFonts()).rejects.toThrow('字体全部加载失败');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('waits for a fallback weight when the bound text matches the canvas and the printed records', async () => {
    const latinBuf = fs.readFileSync(fontPath);
    const latin = latinBuf.buffer.slice(latinBuf.byteOffset, latinBuf.byteOffset + latinBuf.byteLength);
    const cjkPath = path.resolve(__dirname, '../../../../fonts/LabelKitHeiGB2312-Regular.otf');
    const cjkBuf = fs.readFileSync(cjkPath);
    const cjk = cjkBuf.buffer.slice(cjkBuf.byteOffset, cjkBuf.byteOffset + cjkBuf.byteLength);
    let releaseBold = () => {};
    const boldGate = new Promise<void>((r) => {
      releaseBold = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/cjk-bold')) await boldGate;
      return new Response(String(input).includes('/latin') ? latin : cjk);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Cjk',
      fonts: [
        { family: 'Latin', displayName: '拉丁', fallback: ['Cjk'], faces: [{ weight: 700, style: 'normal' as const, url: 'https://fonts.test/latin.ttf' }] },
        {
          family: 'Cjk',
          displayName: '黑体',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/cjk.otf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/cjk-bold.otf' },
          ],
        },
      ],
    };
    const latinText = (content: string, binding?: LabelTemplate['dataBinding']) => {
      const t = createTemplate({ family: 'Cjk' });
      const el = createElement('text', { x: 1, y: 1 }, new Set(), 'Latin');
      if (el.type !== 'text') throw new Error('text');
      el.props.content = content;
      el.props.font.weight = 700;
      t.elements = [el];
      if (binding) t.dataBinding = binding;
      return t;
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.setTemplate(latinText('{{name}}'));
    const done = setEditorFonts(ed, { manifest, verify: false });
    const blocked = async () => {
      let released = false;
      const waiting = ed.whenOutputFonts().then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(released).toBe(false);
      return { waiting };
    };
    try {
      await vi.waitFor(() => expect(ed.fontFaces.value.find((f) => f.family === 'Latin')?.status).toBe('ok'), { timeout: 20_000 });
      expect(ed.fontFaces.value.find((f) => f.family === 'Cjk' && f.weight === 700)?.status).toBe('loading');

      ed.setManualData(JSON.stringify([{ name: '中' }]));
      expect(ed.elementFontLoading(ed.template.value.elements[0])).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);

      ed.setManualData(JSON.stringify([{ name: 'ABC' }, { name: '中' }]));
      expect(ed.elementFontLoading(ed.template.value.elements[0])).toBe(false);
      expect(ed.usesLoadingFont()).toBe(true);
      const { waiting } = await blocked();
      ed.setTemplate(latinText('ABC'));
      await waiting;

      ed.setTemplate(latinText('{{item.name}}', { mode: 'perItem', source: 'rows' }));
      ed.setManualData(JSON.stringify({ rows: [{ name: '中' }] }));
      expect(ed.elementFontLoading(ed.template.value.elements[0])).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);

      ed.setTemplate(latinText("{{$now | date('YYYY年')}}"));
      ed.setManualData('{}');
      expect(ed.elementFontLoading(ed.template.value.elements[0])).toBe(true);
      expect(ed.usesLoadingFont()).toBe(true);

      ed.setTemplate(latinText('{{name}}'));
      ed.setManualData(JSON.stringify({ name: 'ABC' }));
      expect(ed.usesLoadingFont()).toBe(false);
      let released = false;
      const passed = ed.whenOutputFonts(undefined, { name: '中' }).then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(released).toBe(false);
      releaseBold();
      await passed;
      await done;
      expect(ed.usesLoadingFont()).toBe(false);
    } finally {
      releaseBold();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });

  it('fetches a later weight only once when the head start begins it and the regular face then succeeds', async () => {
    const buf = fs.readFileSync(fontPath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const counts = { regular: 0, bold: 0 };
    let releaseRegular = () => {};
    const regularGate = new Promise<void>((r) => {
      releaseRegular = r;
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/r.ttf')) {
        counts.regular++;
        await regularGate;
        return new Response(bytes);
      }
      counts.bold++;
      return new Response(bytes);
    }) as typeof fetch;
    const manifest = {
      defaultFamily: 'Fam',
      fonts: [
        {
          family: 'Fam',
          displayName: '测试',
          faces: [
            { weight: 400, style: 'normal' as const, url: 'https://fonts.test/r.ttf' },
            { weight: 700, style: 'normal' as const, url: 'https://fonts.test/b.ttf' },
          ],
        },
      ],
    };
    const ed = new Editor({}, { now: () => new Date('2026-10-21T01:30:00Z') });
    ed.fontRegularHeadStartMs = 40;
    ed.setTemplate(textTemplate(400));
    const done = setEditorFonts(ed, { manifest, verify: false });
    try {
      await vi.waitFor(() => expect(ed.fontFaces.value.find((f) => f.weight === 700)?.status).toBe('ok'), { timeout: 10_000 });
      expect(counts).toEqual({ regular: 1, bold: 1 });
      expect(ed.fontFaces.value.find((f) => f.weight === 400)?.status).toBe('loading');
      releaseRegular();
      await done;
      expect(counts).toEqual({ regular: 1, bold: 1 });
      expect(ed.fontFaces.value.every((f) => f.status === 'ok')).toBe(true);
      expect(ed.fontState.status).toBe('ready');
      expect(ed.fontState.message).toBe('');
      expect(ed.fonts.matchFace('Fam', 400, false)?.weight).toBe(400);
      expect(ed.fonts.matchFace('Fam', 700, false)?.weight).toBe(700);
    } finally {
      releaseRegular();
      globalThis.fetch = realFetch;
      await done.catch(() => {});
    }
  });
});
