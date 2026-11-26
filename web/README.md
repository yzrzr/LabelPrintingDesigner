# web/ — 标签设计器（Vue 3）

pnpm workspace，Node 22。

| 包 | 说明 |
| --- | --- |
| `packages/core` (`@labelkit/core`) | 与框架无关的 TS 核心：模板模型、Schema 校验、表达式、排版（严格按 `spec/docs/layout-rules.md`）、1-bit 光栅化、Code128/EAN/QR、撤销历史、测试包 |
| `packages/designer` (`@labelkit/designer`) | Vue 3 设计器：画布、面板、预览；Web Component / JS API / Vue 组件三种接入 |
| `apps/playground` | 独立模式页面（本地草稿、「我的模板」与导入的模板库存 IndexedDB；`?db=名称` 换库） |
| `apps/host-demo` | 原生 JS 宿主页，嵌入 `<label-designer>`，接 `examples/host-backend`（Go）：共享模板库、模板保存/读取、Go SDK 渲染出 TSPL / 打印 |

```bash
pnpm install
pnpm dev                          # playground → http://127.0.0.1:5173
pnpm --filter host-demo dev       # host-demo  → http://127.0.0.1:5174（/api 代理到 127.0.0.1:8090）
(cd ../examples/host-backend && go run .)   # host-demo 的后端，需要 go/（Go SDK）
pnpm test                         # 单元测试（vitest）
pnpm typecheck
pnpm gen:validator --check        # Schema 校验器与 spec/schema 同步
pnpm --filter @labelkit/designer build   # dist/label-designer.js（vue external）+ label-designer.standalone.js
pnpm e2e                          # Playwright，仅 Chrome：1920×950 主视口、1280×720 下限、触控；会自动 go run 后端
```

字体：开发服务器把仓库根目录 `fonts/` 挂到 `/fonts/`，设计器读取与 Go 端相同的 `fonts/manifest.json` 并校验 sha256。默认文件是思源黑体的 GB2312 子集（`fonts/README.md`）。默认家族的常规体就绪后即可编辑，其余字重在后台加载；本地渲染、导出和测试包会等模板用到的字重到齐。
「字体」面板列出已注册字体、指纹校验结果和当前模板的字体问题（未注册的字体回退到默认字体并告警，模板 `fonts[].faces[].sha256` 与本地文件不一致时告警；`FontStrict` 下拒绝）。

画布显示：编辑画布始终平滑绘制文字（抗锯齿），换行和外框与打印用同一次排版结果。`editor.ui.renderMode` 固定为 `'smooth'`。`editor.setRenderMode('smooth' | 'dots', storage?)` 仍可调用，参数被忽略，也不再读写 localStorage `labelkit.designer.renderMode`。
预览对话框把 1-bit 打印位图按最近邻放大，边缘保持纯黑/纯白。显示尺寸按 devicePixelRatio 落到设备像素上，Retina 和 Windows 缩放都不再把点阵滤成灰边。导出 PNG 和模板库缩略图始终是 1-bit，与 Go 端像素一致。

触屏：`layout` 默认 `auto`。工具栏有「触屏」开关，打开时按 `(any-pointer: coarse)` 决定是否按下。点一下在开/关之间切换，只在这次打开里有效，不写入 localStorage；还没点过时，这个媒体查询变了会跟着变。按下时是触屏布局（大按钮、圆形手柄、选中浮动工具栏）。弹起时是桌面布局和方形手柄，手指或手写笔点上去也不会变成触屏外观，但点选范围仍然更大。宿主传入 `layout: 'touch'` 或 `'desktop'` 时以宿主为准，开关不显示；`desktop` 仍会在手指或笔落下后使用触屏外观。

模板库：`templateLibrary` 选项注入宿主模板库（`catalogs` / `loadCatalogs`，格式 `spec/schema/template-catalog-1.0.json`）和「我的模板」存储（`userTemplates`，独立模式用 `createIndexedDbStore()`）。
从预设新建会复制一份并写入 `meta.origin`；打开、导入、新建时按宿主变量校验模板的 `requiredVariables`。

## 接入

嵌入其他前端的步骤（构建产物、元素高度、保存失败、字体、打印、认证）见 [接入手册](embed.md)。下面三段是三种入口。`fetch` 在 HTTP 4xx/5xx 时仍然 resolve，保存必须看 `res.ok`。

### Web Component（任意框架 / 原生 JS）

```html
<script type="module">
  import { defineLabelDesignerElement } from '@labelkit/designer/element';
  defineLabelDesignerElement(); // <label-designer>
  const el = document.querySelector('label-designer');
  el.options = { variables, sampleData, template };
  el.addEventListener('save', (e) => {
    const t = e.detail.template;
    e.detail.waitUntil(
      fetch(`/api/templates/${encodeURIComponent(t.meta.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(t),
      }).then((res) => {
        if (!res.ok) return false;
      }),
    );
  });
</script>
<label-designer fonts-manifest="/fonts/manifest.json" fonts-base="/"></label-designer>
```

属性：`mode`（design / preview / readonly）、`unit`、`layout`（auto / desktop / touch）、`fonts-manifest`、`fonts-base`。`layout` 为 `auto`（缺省）时显示工具栏「触屏」开关；`touch` / `desktop` 固定密度并隐藏开关。
`el.designer` 在挂载后（连接到文档后的下一个微任务）返回下面的 JS API 对象。

### JS API

```ts
import { LabelDesigner } from '@labelkit/designer';
const d = LabelDesigner.create('#designer', { variables, sampleData, fonts: { manifestUrl: '/fonts/manifest.json' } });
d.on('change', ({ template }) => autosave(template));
d.getTemplate(); d.setTemplate(t); d.setVariables(v); d.setSampleData(data);
d.undo(); d.redo(); d.isDirty(); d.markSaved(); d.validate();
await d.renderLocal(data, { format: 'png' });   // 本地预览，每页一个 PNG；会等模板用到的字体
await d.exportTemplate(); await d.exportTestBundle(); await d.importTemplate(json);
d.destroy();
```

### Vue 组件

```vue
<LabelDesignerView v-model:template="tpl" :variables="vars" :sample-data="data" @save="onSave" />
```

### 数据绑定区

选项名：`features.dataBinding`。默认显示：不传，或传 `true`，右侧「标签设置」里的「数据绑定」都在。传 `false` 时这一整块不渲染，包括标题、「出纸方式」、「明细数据源」、「明细变量名」和「每条记录份数」，面板上也不留出这段的空白。

模板里已经有的 `dataBinding` 保持原样。设计器不会清空它，也不会改写。预览、导出和打印仍按模板里的值算出纸方式和份数。快捷键、右键菜单和命令都不写这份数据，页面上只有这一块会编辑它。左侧「数据」面板（测试数据）由 `features.panels.data` 控制；列表元素自己的数据源在元素属性里。这两处跟 `features.dataBinding` 无关。

和其它 `features` 一样，在挂载前传入。自定义元素没有对应的 HTML 属性。

```ts
import { LabelDesigner } from '@labelkit/designer';

const d = LabelDesigner.create('#designer', {
  variables,
  sampleData,
  features: { dataBinding: false },
});
```

```html
<script type="module">
  import { defineLabelDesignerElement } from '@labelkit/designer/element';
  defineLabelDesignerElement();
  const el = document.querySelector('label-designer');
  el.options = { variables, sampleData, template, features: { dataBinding: false } };
</script>
<label-designer></label-designer>
```

```vue
<LabelDesignerView :options="{ features: { dataBinding: false } }" :variables="vars" :sample-data="data" />
```

### 图片来源

选项名：`features.imageSources.url` 和 `features.imageSources.variable`。两个都默认允许：不传 `imageSources`，或某个字段不传 / 传 `true`，对应来源就开着。可以只关一个。

- `url`：图片地址。包括 http(s)、`data:`、blob、相对路径，以及其它不是 `asset:`、也不是写完整的 `{{变量}}` 的字符串。没写完的 `{{`（例如 `https://x/{{id`）也算地址，判定时不会抛错。
- `variable`：写完整的 `{{变量}}`。属性里的「变量」按钮、变量面板里点击、以及把变量拖到画布，都算这一条。

传 `false` 关掉对应来源。属性面板只渲染还开着的入口，不留空的输入框。两个都关时，图片区块在「上传图片」前面没有来源框，也没有变量按钮。上传不受影响：有 `assets.uploadImage` 就用它的返回值，否则把文件嵌成 `asset:`（内容是 data URL）。上传回调返回的字符串即使是 URL，也会写入。

模板里已经是 URL 或变量的图片保持原样，设计器不会改写或清空。预览、导出和打印仍用这个地址。面板上用只读的「当前来源」标出来，用户可以改成上传；另一个来源如果还开着，也可以改成那个来源。

粘贴、复制一份、`addElement`、`updateElement`、`setProp` 同样不能新写入被关掉的来源，列表表头、表体、表尾里的图片也一样。列表里已经是这个来源的图片保持原样，改行高这类其它字段仍然可以。右键菜单没有单独的设来源项，菜单里的粘贴走同一条限制。把链接拖到画布上本来就不会变成图片地址；`url: false` 时这次拖放会被拒绝并提示。`setTemplate` 和导入整份模板不改已有图片。

和其它 `features` 一样，在挂载前传入。自定义元素没有对应的 HTML 属性。

```ts
import { LabelDesigner } from '@labelkit/designer';

const d = LabelDesigner.create('#designer', {
  variables,
  sampleData,
  features: { imageSources: { url: false, variable: false } },
});
```

只关地址、仍允许变量：`features: { imageSources: { url: false } }`。只关变量：`features: { imageSources: { variable: false } }`。

```html
<script type="module">
  import { defineLabelDesignerElement } from '@labelkit/designer/element';
  defineLabelDesignerElement();
  const el = document.querySelector('label-designer');
  el.options = { variables, sampleData, template, features: { imageSources: { url: false } } };
</script>
<label-designer></label-designer>
```

```vue
<LabelDesignerView :options="{ features: { imageSources: { variable: false } } }" :variables="vars" :sample-data="data" />
```

事件：`ready`、`change`、`dirtyChange`、`save`、`selectionChange`、`elementAdd`、`elementRemove`、`templateCreateFromPreset`、`import`、`export`、`fontMissing`、`jpegPreviewNotice`、`validate`、`error`。
选项见 `packages/designer/src/types.ts`（尺寸/打印机预设、字体、功能裁剪、图片上传、`features.dataBinding`、`features.imageSources`）。
