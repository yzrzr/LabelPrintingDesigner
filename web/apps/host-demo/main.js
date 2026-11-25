// Plain-JS host: no framework, only the custom element. Templates, the shared catalog and printing
// go through the example Go backend (examples/host-backend, proxied at /api).
import { defineLabelDesignerElement } from '@labelkit/designer/element';

const hostToken = import.meta.env.VITE_HOST_TOKEN || 'dev-token';

// The designer fetches the font manifest, font files and library templates itself.
// Attach the token only to this page's own /api calls. A substring check would
// also match https://evil.example/api/x and ?r=/api/.
const nativeFetch = window.fetch.bind(window);
function sameOriginApi(input) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let url;
  try {
    url = new URL(raw, location.href);
  } catch {
    return false;
  }
  return url.origin === location.origin && url.pathname.startsWith('/api/');
}
window.fetch = (input, init) => {
  if (!sameOriginApi(input)) return nativeFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${hostToken}`);
  return nativeFetch(input, { ...init, headers });
};

defineLabelDesignerElement();

const el = document.getElementById('designer');
const $ = (id) => document.getElementById(id);
const log = (msg) => {
  const pre = $('log');
  pre.textContent = `${new Date().toLocaleTimeString()} ${msg}\n` + pre.textContent;
};

async function api(method, path, body) {
  const headers = { Authorization: `Bearer ${hostToken}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(json?.error ?? `HTTP ${res.status}`), { status: res.status, body: json });
  return json;
}

/** "我的模板" stored by the host backend (UserTemplateStore). */
const backendTemplates = {
  list: () => api('GET', '/api/templates'),
  async get(id) {
    try {
      return await api('GET', `/api/templates/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  },
  save: (t) => api('PUT', `/api/templates/${encodeURIComponent(t.meta.id)}`, t),
  remove: (id) => api('DELETE', `/api/templates/${encodeURIComponent(id)}`),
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
  templateLibrary: {
    loadCatalogs: () => api('GET', '/api/catalog'),
    userTemplates: backendTemplates,
  },
};

el.addEventListener('ready', () => log('ready'));
el.addEventListener('dirtyChange', (e) => {
  $('dirty').textContent = e.detail.dirty ? '有未保存修改' : '未修改';
});
el.addEventListener('elementAdd', (e) => log(`elementAdd ${e.detail.elements.map((x) => x.id).join(',')}`));
el.addEventListener('templateCreateFromPreset', (e) => {
  const o = e.detail.source;
  log(`templateCreateFromPreset ${o ? `${o.libraryId}/${o.templateId}@${o.version ?? ''}${o.missingVariables.length ? ` 缺变量 ${o.missingVariables.join(',')}` : ''}` : e.detail.preset?.name ?? ''}`);
});
el.addEventListener('fontMissing', (e) => log(`fontMissing ${e.detail.family}：${e.detail.message}`));
el.addEventListener('save', (e) => {
  const t = e.detail.template;
  e.detail.waitUntil(
    backendTemplates
      .save(t)
      .then(() => {
        log(`save ${t.meta.name}（${t.elements.length} 个元素）→ 后端`);
        return el.designer.editor.library.refreshUser().then(() => true);
      })
      .catch((err) => {
        log(`保存失败：${err.message}`);
        return false;
      }),
  );
});

$('host-save').addEventListener('click', () => {
  const t = el.designer.getTemplate();
  log(`getTemplate → ${t.page.width}×${t.page.height}mm, ${t.elements.length} 个元素`);
});
$('host-mine').addEventListener('click', () => el.designer.openLibrary('mine'));

// Printing: the backend renders with the Go SDK and returns TSPL (or sends it with "send": true).
let lastTspl = null;
async function print(send) {
  const dlg = $('print-dialog');
  $('print-status').textContent = '正在等待字体…';
  $('print-pages').replaceChildren();
  $('print-warnings').replaceChildren();
  $('print-download').hidden = true;
  if (!dlg.open) dlg.showModal();
  try {
    await el.designer.whenOutputFonts();
  } catch (e) {
    $('print-status').textContent = e.message;
    return;
  }
  const t = el.designer.getTemplate();
  $('print-status').textContent = send ? '正在发送到打印机…' : '正在渲染…';
  let out;
  try {
    out = await api('POST', '/api/print', { template: t, send });
  } catch (e) {
    $('print-status').textContent = e.message;
    out = e.body?.result;
    if (!out) return;
  }
  const missing = out.warnings.filter((w) => w.code === 'missing-variables').map((w) => w.message);
  if (!send || out.sent) {
    const base = out.sent ? `已发送到 ${out.sent.printer}（${out.sent.via}${out.sent.jobId ? `，作业 ${out.sent.jobId}` : ''}）` : `TSPL ${out.tsplBytes} 字节，${out.labels} 张标签`;
    $('print-status').textContent = missing.length ? `${base}。${missing.join(' ')}` : base;
  }
  const pages = $('print-pages');
  for (const [i, src] of out.pages.entries()) {
    const img = document.createElement('img');
    img.dataset.testid = 'print-page';
    img.alt = `第 ${i + 1} 张`;
    img.src = src;
    pages.append(img);
  }
  const warnings = $('print-warnings');
  for (const w of out.warnings) {
    const li = document.createElement('li');
    li.dataset.testid = 'print-warning';
    li.dataset.code = w.code;
    li.textContent = `${w.elementId ? `[${w.elementId}] ` : ''}${w.message}`;
    warnings.append(li);
  }
  lastTspl = { name: `${t.meta.name || 'label'}.tspl`, data: Uint8Array.from(atob(out.tspl), (c) => c.charCodeAt(0)) };
  $('print-download').hidden = false;
  log(`print ${send ? 'send' : 'TSPL'} ${out.labels} 张，${out.warnings.length} 条警告`);
}
$('host-print').addEventListener('click', () => void print(false));
$('print-send').addEventListener('click', () => void print(true));
$('print-close').addEventListener('click', () => $('print-dialog').close());
$('print-download').addEventListener('click', () => {
  if (!lastTspl) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lastTspl.data], { type: 'application/octet-stream' }));
  a.download = lastTspl.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

api('GET', '/api/health')
  .then((h) => {
    $('backend').textContent = `后端已连接（${h.profile}${h.fontProblems.length ? `，字体问题 ${h.fontProblems.length} 条` : ''}）`;
    $('backend').dataset.state = 'ok';
  })
  .catch(() => {
    $('backend').textContent = '后端未连接（cd examples/host-backend && go run .）';
    $('backend').dataset.state = 'down';
  });

window.hostDesigner = el;
