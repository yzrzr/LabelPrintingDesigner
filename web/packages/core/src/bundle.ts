// Test bundle (PV-06): template + test data that `labelprint` can render/print directly.
import { strToU8, zipSync } from 'fflate';
import type { LabelTemplate } from './model/types';

export interface TestBundleInput {
  template: LabelTemplate;
  data: unknown;
  /** Extra files, e.g. preview PNGs: { 'preview/page-1.png': bytes }. */
  extra?: Record<string, Uint8Array>;
  printerName?: string;
}

export function testBundleReadme(printerName = '4BARCODE 3B-T362U'): string {
  return [
    '标签测试包（由标签设计器导出）',
    '',
    'template.json  模板（label-template 1.0）',
    'data.json      测试数据（对象 = 一条记录；数组 = 多条记录）',
    'preview/       设计器本地预览（203 DPI 1-bit，仅供对照，打印以 Go 渲染为准）',
    '',
    '直接使用本 zip（不用解压，spec/docs/test-bundle.md）：',
    '  labelprint render --bundle 本文件.zip --out out/',
    `  labelprint print  --bundle 本文件.zip --printer "${printerName}"`,
    '',
    '解压后使用：',
    '  labelprint render --template template.json --data data.json --out out/',
    `  labelprint print  --template template.json --data data.json --printer "${printerName}"`,
    '',
  ].join('\r\n');
}

export function buildTestBundle(input: TestBundleInput): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'template.json': strToU8(JSON.stringify(input.template, null, 2)),
    'data.json': strToU8(JSON.stringify(input.data ?? {}, null, 2)),
    'README.txt': strToU8(testBundleReadme(input.printerName)),
    ...(input.extra ?? {}),
  };
  return zipSync(files, { level: 6 });
}
