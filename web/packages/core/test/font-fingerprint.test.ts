import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement, createTemplate, FontRegistry, loadManifest, renderLabelSync, sha256Hex } from '../src';

const fontFile = path.resolve(__dirname, '../../../../fonts/LabelKitHeiGB2312-Regular.otf');

describe('font fingerprint', () => {
  it('records the file hash and warns when the manifest hash differs', async () => {
    const buf = fs.readFileSync(fontFile);
    const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const actual = await sha256Hex(data);
    const reg = new FontRegistry();
    const results = await loadManifest(
      reg,
      { defaultFamily: 'SourceHanSansSC', fonts: [{ family: 'SourceHanSansSC', faces: [{ weight: 400, style: 'normal', sha256: 'ab'.repeat(32) }] }] },
      async () => data,
    );
    expect(results[0]?.sha256Mismatch).toBe(true);
    const face = reg.matchFace('SourceHanSansSC', 400, false);
    expect(face?.sha256).toBe(actual);
    expect(face?.fingerprintMismatch).toBe(true);

    const t = createTemplate();
    const el = createElement('text', { x: 1, y: 1 }, new Set());
    if (el.type !== 'text') throw new Error('text');
    el.props.content = 'A';
    el.props.font.family = 'SourceHanSansSC';
    t.elements = [el];
    const out = renderLabelSync(t, {}, { fonts: reg, irPayloads: false });
    expect(out.warnings.some((w) => w.code === 'font-fingerprint-mismatch' && w.elementId === el.id)).toBe(true);
    const op = out.pages[0]?.ops.find((o) => o.op === 'text');
    expect((op?.font as { sha256?: string } | undefined)?.sha256).toBe(actual);
  });
});