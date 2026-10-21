import type { LabelTemplate, TemplateCatalog } from '@labelkit/core';
import catalog from '../../../../../spec/fixtures/builtin-catalog.json';
import order6040 from '../../../../../spec/fixtures/order-60x40/template.json';
import order70100 from '../../../../../spec/fixtures/order-70x100/template.json';
import product6040 from '../../../../../spec/fixtures/product-60x40/template.json';

const INLINE: Record<string, unknown> = {
  'order-60x40/template.json': order6040,
  'order-70x100/template.json': order70100,
  'product-60x40/template.json': product6040,
};

export const BUILTIN_LIBRARY_ID = 'builtin';

/** The built-in sample library (spec/fixtures/builtin-catalog.json), templates inlined. */
export const BUILTIN_CATALOG: TemplateCatalog = {
  ...(catalog as unknown as TemplateCatalog),
  readonly: true,
  templates: (catalog as unknown as TemplateCatalog).templates.map(({ templateUrl, ...e }) => ({ ...e, template: INLINE[templateUrl!] as LabelTemplate })),
};
