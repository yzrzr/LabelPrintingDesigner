import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import encode, { init as initEncode } from '@jsquash/webp/encode';
import { decodeImage } from '../src';

describe('webp', () => {
  it('roundtrips a solid image', async () => {
    const wasmPath = fileURLToPath(new URL('../node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm', import.meta.url));
    await initEncode((await WebAssembly.compile(await readFile(wasmPath))) as unknown as Parameters<typeof initEncode>[0]);
    const data = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < 8 * 8; i++) {
      data[i * 4] = 255;
      data[i * 4 + 3] = 255;
    }
    const bytes = new Uint8Array(await encode({ data, width: 8, height: 8, colorSpace: 'srgb' }, { quality: 100, lossless: 1 }));
    const gray = await decodeImage(bytes);
    expect(gray.width).toBe(8);
    expect(gray.height).toBe(8);
    expect(gray.gray.length).toBe(64);
    expect(gray.gray.every((v) => v === gray.gray[0])).toBe(true);
  });
});
