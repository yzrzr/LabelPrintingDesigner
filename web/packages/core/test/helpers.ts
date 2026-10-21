import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { CachedImageProvider, FontRegistry, loadManifest, rgbaToGray, type FontManifest, type LabelTemplate } from '../src';

export const REPO = path.resolve(__dirname, '../../../..');
export const FIXTURES = path.join(REPO, 'spec/fixtures');

let registry: Promise<FontRegistry> | null = null;

export function fonts(): Promise<FontRegistry> {
  if (!registry) {
    registry = (async () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'fonts/manifest.json'), 'utf8')) as FontManifest;
      const reg = new FontRegistry();
      const results = await loadManifest(reg, manifest, async (face) => {
        const buf = fs.readFileSync(path.join(REPO, 'fonts', face.file!));
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      });
      for (const r of results) if (!r.ok || r.sha256Mismatch) throw new Error(`font load failed: ${JSON.stringify(r)}`);
      return reg;
    })();
  }
  return registry;
}

export function images() {
  return new CachedImageProvider(async (src) => {
    const m = /^data:image\/png;base64,(.*)$/.exec(src);
    if (!m) throw new Error('only png data urls in tests');
    const png = PNG.sync.read(Buffer.from(m[1], 'base64'));
    return rgbaToGray(png.data, png.width, png.height);
  });
}

export function fixture(name: string, file = 'template.json'): LabelTemplate {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name, file), 'utf8'));
}

export function fixtureData(name: string, file = 'data.json'): unknown {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name, file), 'utf8'));
}

export function fixtureNames(): string[] {
  return fs.readdirSync(FIXTURES).filter((d) => fs.existsSync(path.join(FIXTURES, d, 'template.json')));
}

export function countBlack(bits: Uint8Array): number {
  let n = 0;
  for (const b of bits) n += b;
  return n;
}
