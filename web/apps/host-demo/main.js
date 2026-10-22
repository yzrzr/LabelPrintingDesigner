// Plain-JS host: no framework, only the custom element.
import { defineLabelDesignerElement } from '@labelkit/designer/element';

defineLabelDesignerElement();

const el = document.getElementById('designer');
const log = (msg) => {
  const pre = document.getElementById('log');
  pre.textContent = `${new Date().toLocaleTimeString()} ${msg}\n` + pre.textContent;
};

// Host-owned variable groups and test data (requirements 3.11.2).
el.options = {
  variables: [
    {
      key: 'sku',
      label: '货品',
      type: 'object',
      fields: [
        { key: 'code', label: '货品编码', type: 'string', sample: 'SKU-100234' },
        { key: 'name', label: '品名', type: 'string', sample: '不锈钢保温杯 500ml' },
        { key: 'barcode', label: '条码', type: 'string', sample: '6901234567892' },
      ],
    },
    {
      key: 'location',
      label: '库位',
      type: 'object',
      fields: [
        { key: 'code', label: '库位编码', type: 'string', sample: 'A-03-12-2' },
        { key: 'zone', label: '库区', type: 'string', sample: '常温区' },
      ],
    },
  ],
  sampleData: { sku: { code: 'SKU-100234', name: '不锈钢保温杯 500ml', barcode: '6901234567892' }, location: { code: 'A-03-12-2', zone: '常温区' } },
};

el.addEventListener('ready', () => log('ready'));
el.addEventListener('dirtyChange', (e) => {
  document.getElementById('dirty').textContent = e.detail.dirty ? '有未保存修改' : '未修改';
});
el.addEventListener('elementAdd', (e) => log(`elementAdd ${e.detail.elements.map((x) => x.id).join(',')}`));
el.addEventListener('save', (e) => {
  // A real host would POST to its own backend here.
  e.detail.waitUntil(new Promise((r) => setTimeout(() => r(true), 100)));
  log(`save ${e.detail.template.meta.name}（${e.detail.template.elements.length} 个元素）`);
});
document.getElementById('host-save').addEventListener('click', () => {
  const t = el.designer.getTemplate();
  log(`getTemplate → ${t.page.width}×${t.page.height}mm, ${t.elements.length} 个元素`);
});
window.hostDesigner = el;
