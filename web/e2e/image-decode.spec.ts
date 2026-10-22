import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { decodeImageBytes, rgbaToGray, type GrayImage } from '../packages/core/src/index.ts';
import { openDesigner } from './helpers';

const require = createRequire(path.resolve('packages/core/package.json'));
const { PNG } = require('pngjs') as typeof import('pngjs');
const jpeg = require('jpeg-js') as typeof import('jpeg-js');

function pngDataUrl(width: number, height: number, paint: (data: Buffer) => void, gamma?: number): string {
  const png = new PNG({ width, height });
  paint(png.data);
  let bytes: Buffer = PNG.sync.write(png);
  if (gamma !== undefined) bytes = Buffer.from(insertGama(bytes, gamma));
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function insertGama(png: Buffer, gamma: number): Uint8Array {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(Math.round(gamma * 100000));
  const body = Buffer.concat([Buffer.from('gAMA'), data]);
  let c = ~0;
  for (const byte of body) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(~c >>> 0);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(4);
  const chunk = Buffer.concat([len, body, crc]);
  const idat = png.indexOf('IDAT');
  return Buffer.concat([png.subarray(0, idat - 4), chunk, png.subarray(idat - 4)]);
}

async function browserGray(page: import('@playwright/test').Page, dataUrl: string): Promise<GrayImage> {
  return page.evaluate(async (src) => {
    const ed = (window as unknown as { designer: { editor: { images: { load(s: string): Promise<GrayImage | null> } } } }).designer.editor;
    const img = await ed.images.load(src);
    if (!img) throw new Error('browser decode failed');
    return { width: img.width, height: img.height, gray: Array.from(img.gray) as unknown as Uint8Array };
  }, dataUrl);
}

test('Chrome decodes PNG and JPEG with the same pixels as the pure JS decoder', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openDesigner(page);
  const semi = pngDataUrl(2, 1, (data) => {
    data[0] = 10;
    data[1] = 20;
    data[2] = 30;
    data[3] = 128;
    data[4] = 255;
    data[5] = 255;
    data[6] = 255;
    data[7] = 255;
  });
  const gama = pngDataUrl(
    2,
    1,
    (data) => {
      data[0] = 10;
      data[1] = 20;
      data[2] = 30;
      data[3] = 128;
      data[4] = 0;
      data[5] = 180;
      data[6] = 0;
      data[7] = 255;
    },
    0.2,
  );
  const raw = Buffer.alloc(2 * 2 * 4, 255);
  raw[0] = 0;
  raw[1] = 0;
  raw[2] = 0;
  raw[3] = 255;
  const jpg = jpeg.encode({ data: raw, width: 2, height: 2 }, 90);
  const jpegUrl = `data:image/jpeg;base64,${Buffer.from(jpg.data).toString('base64')}`;

  for (const url of [semi, gama, jpegUrl]) {
    const fromNode = decodeImageBytes(Uint8Array.from(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')));
    const fromChrome = await browserGray(page, url);
    expect(fromChrome.width).toBe(fromNode.width);
    expect(fromChrome.height).toBe(fromNode.height);
    expect(Array.from(fromChrome.gray as unknown as number[])).toEqual(Array.from(fromNode.gray));
  }
  const expected = rgbaToGray(Uint8Array.from([10, 20, 30, 128, 255, 255, 255, 255]), 2, 1);
  const semiNode = decodeImageBytes(Uint8Array.from(Buffer.from(semi.slice(semi.indexOf(',') + 1), 'base64')));
  expect(Array.from(semiNode.gray)).toEqual(Array.from(expected.gray));
  expect(errors).toEqual([]);
});
