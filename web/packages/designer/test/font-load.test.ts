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
});
