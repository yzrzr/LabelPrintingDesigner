# web/ — 标签设计器（Vue 3）

pnpm workspace，Node 22。

| 包 | 说明 |
| --- | --- |
| `packages/core` (`@labelkit/core`) | 与框架无关的 TS 核心：模板模型、Schema 校验、表达式、排版（严格按 `spec/docs/layout-rules.md`）、1-bit 光栅化、Code128/EAN/QR、撤销历史、测试包 |
| `packages/designer` (`@labelkit/designer`) | Vue 3 设计器：画布、面板、预览；Web Component / JS API / Vue 组件三种接入 |
| `apps/playground` | 独立模式页面（本地草稿与「我的模板」存 localStorage） |
| `apps/host-demo` | 原生 JS 宿主页，嵌入 `<label-designer>`，验证 Shadow DOM 样式隔离与事件 |

```bash
pnpm install
pnpm dev                          # playground → http://127.0.0.1:5173
pnpm --filter host-demo dev       # host-demo  → http://127.0.0.1:5174
pnpm test                         # 单元测试（vitest）
pnpm typecheck
pnpm gen:validator --check        # Schema 校验器与 spec/schema 同步
pnpm --filter @labelkit/designer build   # dist/label-designer.js（vue external）+ label-designer.standalone.js
pnpm e2e                          # Playwright，仅 Chrome：1920×950 主视口、1280×720 下限、触控
```

字体：开发服务器把仓库根目录 `fonts/` 挂到 `/fonts/`，设计器读取与 Go 端相同的 `fonts/manifest.json` 并校验 sha256。

## 接入

### Web Component（任意框架 / 原生 JS）

```html
<script type="module">
  import { defineLabelDesignerElement } from '@labelkit/designer/element';
  defineLabelDesignerElement(); // <label-designer>
  const el = document.querySelector('label-designer');
  el.options = { variables, sampleData, template };
  el.addEventListener('save', (e) => e.detail.waitUntil(fetch('/api/templates', { method: 'POST', body: JSON.stringify(e.detail.template) })));
</script>
<label-designer fonts-manifest="/fonts/manifest.json" fonts-base="/"></label-designer>
```

属性：`mode`（design / preview / readonly）、`unit`、`layout`（auto / desktop / touch）、`fonts-manifest`、`fonts-base`。
`el.designer` 在挂载后（连接到文档后的下一个微任务）返回下面的 JS API 对象。

### JS API

```ts
import { LabelDesigner } from '@labelkit/designer';
const d = LabelDesigner.create('#designer', { variables, sampleData, fonts: { manifestUrl: '/fonts/manifest.json' } });
d.on('change', ({ template }) => autosave(template));
d.getTemplate(); d.setTemplate(t); d.setVariables(v); d.setSampleData(data);
d.undo(); d.redo(); d.isDirty(); d.markSaved(); d.validate();
await d.renderLocal(data, { format: 'png' });   // 本地预览，每页一个 PNG
d.exportTemplate(); d.exportTestBundle(); d.importTemplate(json);
d.destroy();
```

### Vue 组件

```vue
<LabelDesignerView v-model:template="tpl" :variables="vars" :sample-data="data" @save="onSave" />
```

事件：`ready`、`change`、`dirtyChange`、`save`、`selectionChange`、`elementAdd`、`elementRemove`、`templateCreateFromPreset`、`import`、`export`、`fontMissing`、`validate`、`error`。
选项见 `packages/designer/src/types.ts`（尺寸/打印机预设、字体、功能裁剪、图片上传）。
