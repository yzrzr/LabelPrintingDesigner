# 标签设计器接入手册

把设计器嵌进另一个前端项目时按本文做。设计器不规定后端 URL：宿主把回调和清单地址配进组件。保存、变量、测试数据、打印都由宿主接。

设计器自己会请求这些资源：

- 字体清单、字体文件（`fetch`）
- 模板库条目的 `templateUrl`（没有 `loadTemplate` 时 `fetch`）
- 图片元素的地址（排版时 `fetch`）

条目上的静态 `thumbnail` 放进 `<img src>`，不走这段 `fetch`。

仓库里的可运行例子：

| 路径 | 作用 |
| --- | --- |
| [`web/apps/host-demo/`](apps/host-demo/) | 原生 JS 宿主页。`index.html` 放 `<label-designer>`，[`main.js`](apps/host-demo/main.js) 注入变量、模板库、保存和打印 |
| [`examples/host-backend/`](../examples/host-backend/) | 示例后端。文件头写了 HTTP 路径。这是演示服务，不是设计器规定的接口 |

类型在 [`packages/designer/src/types.ts`](packages/designer/src/types.ts)。模板、目录、字体清单的 JSON Schema 在 [`spec/schema/`](../spec/schema/)。打印侧的 Go SDK 见 [`go/README.md`](../go/README.md)。

## 1. 拿到构建产物

`@labelkit/designer` 和 `@labelkit/core` 都是 `"private": true`，没有发布到 npm。`exports` 指向 TypeScript 源码（`.` → `src/index.ts`，`./element` → `src/element.ts`）。`import … from '@labelkit/designer'` 只在本仓库的 pnpm workspace 里能解析。`web/apps/host-demo` 和 `web/apps/playground` 用的就是这条路径。

别的项目构建后拷贝 `dist`：

```bash
cd web
pnpm install
pnpm --filter @labelkit/designer build
```

Node 22。包管理器版本写在 `web/package.json` 的 `packageManager`（当前是 pnpm 10）。

产物在 `web/packages/designer/dist/`：

| 文件 | 给谁用 |
| --- | --- |
| `label-designer.js` | ESM。`vue` 是 external，`@labelkit/core` 已经打进文件。宿主自己要有 Vue 3.5（本仓库依赖 `vue@^3.5.44`），打包器要能解析产物里的 `import … from 'vue'` |
| `label-designer.standalone.js` | Vue 打进包里。文件在 import 时执行 `defineLabelDesignerElement()`，用 `<script type="module">` 加载后就有 `<label-designer>`。任意框架或原生 JS 用这个 |

两个文件都带 sourcemap。仓库外按文件路径引入，不要 `npm install @labelkit/designer`。

## 2. 三种引入方式

三种入口是同一个设计器。没有单独的「嵌入模式」开关。

自定义事件不冒泡，绑在 `<label-designer>` 或 JS API 的 `on` 上。`document` 上听不到。

### Web Component（任意框架 / 原生 JS）

`host-demo` 用的是这条。仓库外把 standalone 文件和设置放在**同一个** module 里，并且 `<label-designer>` 已经在文档中（脚本放在元素后面，和 `host-demo` 的 `index.html` 一样）：

```html
<label-designer id="designer" fonts-manifest="/api/fonts/manifest.json" fonts-base="/"></label-designer>
<script type="module">
  import './label-designer.standalone.js';
  const el = document.querySelector('label-designer');
  el.options = { variables, sampleData, templateLibrary };
  el.addEventListener('save', (e) => {
    e.detail.waitUntil(saveTemplate(e.detail.template));
  });
</script>
```

`import` 时已经注册了自定义元素。`defineLabelDesignerElement()` 再调一次也可以，已经注册过会直接返回。

本仓库里 `host-demo` 不走 `dist`，而是：

```js
import { defineLabelDesignerElement } from '@labelkit/designer/element';
defineLabelDesignerElement();
```

`el.designer` 要等元素连上文档之后的下一个微任务才有。在 `define` / import 之后、这个微任务之前设置 `el.options` 有效：`connectedCallback` 把挂载放进微任务，同一轮同步代码里写入的 `options` 会进首次挂载。`host-demo` 就是这个顺序。这之前一旦 `await`，微任务会先跑完；`features`、`presets`、`assets`、`layout` 就进不了首次挂载（见「挂载之后」）。

HTML 属性只有：`mode`（`design` / `preview` / `readonly`）、`unit`（`mm` / `inch` / `dot`）、`layout`（`auto` / `desktop` / `touch`）、`fonts-manifest`、`fonts-base`。变量、模板、模板库用 JS 属性 `options` / `template` / `variables` / `sampleData`，不能写成 HTML attribute。

`layout` 缺省是 `auto`：按 `(any-pointer: coarse)` 决定触屏布局，工具栏显示「触屏」开关。开关的初始状态就是这个判断；用户点过之后，这次打开不再跟随设备，刷新后重新按设备判断，不写入 localStorage。按下是触屏布局（大按钮、圆形手柄、选中浮动工具栏）。弹起是桌面密度和方形手柄，不显示浮动工具栏，手指或手写笔点上去也不会改外观，但点选范围仍然更大。传入 `touch` 或 `desktop` 时宿主说了算，开关不显示；`desktop` 仍会在手指或笔落下后使用触屏外观。挂载后再改 `layout` 不会重新加载。

用 `label-designer.js`（vue external）时要自己调用 `defineLabelDesignerElement()`，并且打包器要解析 `vue`。

### JS API

```js
import { LabelDesigner } from './label-designer.js';
const d = LabelDesigner.create('#designer', {
  variables,
  sampleData,
  fonts: { manifestUrl: '/fonts/manifest.json', baseUrl: '/' },
});
d.on('save', ({ template }) => saveTemplate(template));
```

`options.shadow` 默认 `true`。容器在调用时必须已经在文档里。独立页面 [`web/apps/playground`](apps/playground/) 用这条，模板存在 IndexedDB；嵌入别的系统时存储改接宿主后端，见下文「我的模板」。

`d.on` 返回取消订阅的函数。

### Vue 3 组件

只用 `label-designer.js`（宿主自备 Vue 3.5）：

```vue
<script setup>
import { LabelDesignerView } from './label-designer.js';
</script>

<template>
  <LabelDesignerView
    ref="view"
    v-model:template="tpl"
    :options="options"
    :variables="vars"
    :sample-data="data"
    :mode="mode"
    @save="onSave"
  />
</template>
```

props：`options`、`template`、`variables`、`sampleData`（模板里写 `sample-data`）、`mode`。模板 ref 上可以拿到 `designer`（组件 `expose` 了这个字段），用来调用下面的实例方法。

`options` 只在挂载时展开一次。之后组件会跟着更新的只有 `template`、`variables`、`sampleData`、`mode`。`features`、`presets`、`assets`、`layout`、`fonts`、`templateLibrary` 要写在初次传入的 `options` 里；挂载后再改这份对象不会进设计器。

**Vue 的 `@save` 不能表示保存成败。** 回调参数就是 `{ template }`，不是 `CustomEvent`，没有 `detail`，也没有 `waitUntil`。从 Web Component 示例抄 `e.detail.template` 会得到 `undefined`。[`vue.ts`](packages/designer/src/vue.ts) 里是 `d.on(name, (p) => emit(name, p))`。Vue 3 的 `emit` 不返回监听函数的返回值，所以 `editor.save()` 等到的是 `undefined`，接着就会 `markSaved()`。`@save` 里 `return false`、返回被拒绝的 Promise、或者抛错，设计器都会把模板标成已保存。`v-model:template` 也会在这时更新，那只说明设计器导出了当前模板，不说明宿主已经写完后端。

保存可能失败时，用 Web Component 的 `waitUntil`，或在自己的页面里用 JS API 的 `on('save')`。

## 3. 元素必须有高度

组件内部高度是 `100%`（`:host`、`.ld-root`；Vue 根节点和 JS API 在 shadow 里包的那一层也是 `height: 100%`）。父级没有确定高度时，画布区域高度为 0。

`host-demo` 的页面是网格 `auto / 1fr / auto`，并给自定义元素 `min-height: 0`（[`index.html`](apps/host-demo/index.html)）：

```css
body {
  margin: 0;
  display: grid;
  grid-template-rows: auto 1fr auto;
  height: 100vh;
}
label-designer {
  min-height: 0;
}
```

JS API 的容器同样要有高度。playground 用 `grid-template-rows: auto minmax(0, 1fr)`，`#designer { min-height: 0 }`。

默认样式在 Shadow DOM 里。宿主的全局 CSS 进不去，设计器的 CSS 也不会漏出来。`host-demo` 把页面按钮写成另一套字体和颜色，用来确认设计器不受影响。`LabelDesigner.create` 传入 `shadow: false` 时，样式改注入到 `document.head`。

## 4. 要配的地址

设计器没有写死的 API 根路径。宿主配下面这些：

| 用途 | 配置 |
| --- | --- |
| 字体清单 | 属性 `fonts-manifest`，或 `fonts.manifestUrl`。相对当前文档 URL（`document.baseURI`）解析 |
| 字体文件基准 | 属性 `fonts-base`，或 `fonts.baseUrl`。缺省是 `new URL('.', document.baseURI)`，也就是当前文档所在目录。face 用 `url`，没有则用 `file`，再相对这个基准请求 |
| 内联字体清单 | `fonts.manifest`。给了对象就不再请求清单 URL |
| 模板正文 | 目录条目的 `templateUrl`，或 `templateLibrary.loadTemplate` |
| 图片 | 元素上的地址；或挂载前的 `assets.uploadImage`（见「图片上传」） |

`fonts.verify` 默认校验 sha256（只有显式 `false` 才关掉）。指纹不一致会告警，字体仍然使用。

相对的 `templateUrl` 和 `thumbnail` 先相对目录对象上的 `baseUrl`。这个字段在 TypeScript 的 `TemplateCatalog` 里，[`template-catalog-1.0.json`](../spec/schema/template-catalog-1.0.json) 没有声明它。没有 `baseUrl` 时相对 `document.baseURI`。`host-demo` 的目录把 `templateUrl` 写成以 `/api/library/` 开头的路径，不依赖 `baseUrl`。

仓库自带清单 [`fonts/manifest.json`](../fonts/manifest.json) 里的地址是 `fonts/LabelKitHeiGB2312-Regular.otf`（粗体是 `fonts/LabelKitHeiGB2312-Bold.otf`）。这是思源黑体的 GB2312 子集（另含 `fonts/extra-characters.txt`），family 仍叫 `SourceHanSansSC`，显示名是「思源黑体 GB2312」。来源、改名和未收录的字符见 [`fonts/README.md`](../fonts/README.md)。`baseUrl: '/'` 时浏览器请求 `/fonts/LabelKitHeiGB2312-Regular.otf`。playground 把仓库根目录 `fonts/` 挂到 `/fonts/`。

`host-demo` 的字体清单是 `/api/fonts/manifest.json`，`fonts-base` 是 `/`。示例后端把清单重写成实际加载成功的字体，face 的 `url` 已是 `/api/fonts/{套序号}/{sha256}/{文件名}`。

开发时 Vite 把 `/api` 代理到示例后端（[`vite.config.js`](apps/host-demo/vite.config.js)），可用环境变量 `HOST_BACKEND` 改目标，缺省 `http://127.0.0.1:8090`：

```bash
cd examples/host-backend && go run . -addr 127.0.0.1:8090 -data ./data
```

只在监听回环地址、且没有 `-token` / `HOST_TOKEN` 时，bearer 默认 `dev-token`。回环地址上显式传入 `dev-token` 或更短的 token 也能启动，`go run . -addr 127.0.0.1:8090` 的本地用法不变。监听非回环地址时，必须自己设 `-token` 或 `HOST_TOKEN`；值如果是 `dev-token`，或短于 32 字节，进程拒绝启动并在日志里写出原因。长度按字节计。`host-demo` 读 `VITE_HOST_TOKEN`，缺省也是 `dev-token`，只配合回环上的示例后端。规则的完整说明在 [`examples/host-backend/README.md`](../examples/host-backend/README.md)。

挂载前还可以给这些选项（挂载后改 `options` 不会再生效，见「挂载之后」）：

- `presets.sizes` / `presets.printers` / `presets.defaultSize` / `presets.printerId`。缺省新建 60×40 mm。打印机预设缺省是 `4barcode-3b-t362u`（4BARCODE 3B-T362U，203 DPI）。
- `features.elements`：不传则全部可用，取值为 `text`、`barcode`、`qrcode`、`image`、`line`、`rect`、`list`、`stack`（纵向排列，由选中的元素组成，没有插入面板入口；不含 `stack` 时「组成纵向排列」不可用）。
- `features.panels`：`layers`、`variables`、`data`、`library`、`fonts`，设 `false` 关掉对应面板。
- `features.shortcuts`：整组快捷键开关，不能逐条改绑定。
- `features.allowCreate` / `features.allowDelete`：能否新建、删除。
- `features.save`：是否显示保存按钮以及响应 Ctrl+S。默认显示。设 `false` 时 `save()` 直接返回，不发 `save` 事件。
- `features.jpegPreviewNotice`：加载仍含 JPEG 的模板时，是否在设计器底部显示一条不抢焦点的提示。默认显示。设 `false` 只关掉这条提示，`jpegPreviewNotice` 事件仍会发出。要在挂载前设置。
- `features.dataBinding`：右侧「标签设置」里的「数据绑定」区（出纸方式、明细数据源、明细变量名、每条记录份数）。默认显示（不传或 `true`）。设 `false` 时整块不渲染，不留标题，也不留这段的空白。模板里的 `dataBinding` 原样保留，预览、导出和打印仍用这份值。要在挂载前放进 `options`，例如 `features: { dataBinding: false }`。没有对应的 HTML 属性。左侧「数据」面板仍由 `features.panels.data` 控制。
- `features.imageSources`：图片来源开关，`url` 和 `variable` 各自默认允许（不传或 `true`）。`url: false` 关掉地址（http(s)、`data:`、blob、相对路径，以及其它不是 `asset:`、也不是写完整的 `{{变量}}` 的字符串；没写完的 `{{` 也算地址，不会抛错）。`variable: false` 关掉写完整的 `{{变量}}`。属性面板只留下仍允许的入口，不留空输入框；两个都关时只剩「上传图片」。上传仍走 `assets.uploadImage`，没有回调时嵌成 `asset:`。已经写在模板里的 URL 或变量不改写、不清空，预览、导出和打印照旧；面板用只读的「当前来源」标出，并可以改成上传。粘贴、复制一份、`addElement`、`updateElement`、`setProp` 和变量面板（点击或拖到画布）都不能新写入被关掉的来源，列表里的子图片也一样。把链接拖到画布上不会变成图片地址；`url: false` 时这次拖放会被拒绝。`setTemplate` 和导入整份模板不改已有图片。要在挂载前放进 `options`，例如 `features: { imageSources: { url: false } }`。没有对应的 HTML 属性。

## 5. 保存和保存失败

用户点工具栏「保存」或按 Ctrl+S 时发出 `save`。`template` 是整份模板 JSON。导出时会把模板里实际引用的路径写进 `meta.requiredVariables`；宿主传过变量时，还会带上 `variableSchema` 快照。

`assets` 只保留图片还在引用的资源。删掉或换掉内嵌图片后，旧的 `asset:` 数据不会再出现在 `save`、`getTemplate()`、`exportTemplate()` 和测试包里，宿主可以直接把 `template` 整份写进数据库。判定规则：`src` 为 `asset:<id>` 时保留这个 id；`src` 以 `asset:` 开头并带插值（如 `asset:tag_{{item.kind}}`）时，保留 id 以 `{{` 前那段开头的所有资源；纯变量（如 `{{sku.image}}`）不算引用，数据里返回 `asset:<id>` 指向的资源会被清掉。编辑中的模板不清理，撤销删除后图片还在；`change` 事件给的是编辑中的模板，资源也没有清理。

### Web Component

监听必须加在元素自己身上。失败放进交给 `waitUntil` 的 Promise。`host-demo` 的写法（[`main.js`](apps/host-demo/main.js)）是：`PUT` 当前模板，HTTP 失败时在页面日志里记一笔并 `return false`。

```js
el.addEventListener('save', (e) => {
  const t = e.detail.template;
  e.detail.waitUntil(saveTemplate(t));
});

async function saveTemplate(t) {
  const res = await fetch(`/api/templates/${encodeURIComponent(t.meta.id)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer dev-token',
    },
    body: JSON.stringify(t),
  });
  if (!res.ok) return false;
}
```

示例里的 `dev-token` 是回环地址上的默认 bearer。示例后端如果改听非回环地址，会拒绝这个值，以及任何短于 32 字节的 token，进程不会启动。

`editor.save()` 会等待这些 Promise：

| 回调结果 | 设计器 |
| --- | --- |
| 没人调用 `waitUntil` | 把当前版本标成已保存 |
| Promise 的结果里有 `false` | 保持未保存。不弹失败提示，宿主自己提示。`host-demo` 走这条 |
| Promise 拒绝 | 保持未保存，toast「保存失败：」加上错误信息，并发送 `error` 事件 |
| 监听函数同步抛错 | 不会取消已经调用的 `waitUntil`。浏览器把异常报到控制台，`dispatchEvent` 不会再把异常抛出来，设计器的事件分发器接不住。已经收进数组的 Promise 仍会被等：结果里有 `false` 就保持未保存，拒绝就 toast「保存失败：」并发 `error`。还没调用 `waitUntil` 就抛、数组仍是空的，这次才会被标成已保存 |

`fetch` 在 HTTP 4xx/5xx 时仍然 resolve。只把 `fetch(...)` 交给 `waitUntil`、不看 `res.ok`，失败也会被标成已保存。要设计器弹出「保存失败」，在 Promise 里 `throw`，而不是 `return false`。

保存请求还没结束、用户又改了模板时，即使回调成功，设计器也不会把这份新修改标成已保存。

### JS API

```js
d.on('save', async ({ template }) => {
  const res = await fetch(/* 同上 PUT */);
  if (!res.ok) return false;
});
```

返回 `false`，或 Promise 解析成 `false`：保持未保存，不弹提示。返回被拒绝的 Promise：保持未保存并 toast「保存失败：…」。同步 `throw` 不会让保存失败，事件分发器把它记到控制台后丢掉这个返回值。没有监听器，或返回 `undefined` / `true`：设计器自己 `markSaved()`。保存完成后再调一次 `d.markSaved()` 也可以。

### Vue 组件

见上文。`@save` 的返回值到不了 `editor.save()`。

### 示例后端怎么存

设计器不调用这些 URL。`examples/host-backend` 的做法如下，接入方可以换成自己的 API。`POST` 和 `PUT` 的 `Content-Type` 必须是 `application/json`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/templates` | 「我的模板」列表 |
| `GET` | `/api/templates/{id}` | 整份模板。不存在则 404 |
| `PUT` | `/api/templates/{id}` | 保存。body 为模板 JSON |
| `DELETE` | `/api/templates/{id}` | 删除。成功是 204，没有 body |

id 必须匹配 `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`。存盘时转成小写。`meta.id` 必须和 URL 里的 id 忽略大小写后一致；只有大小写不同时，后端把 `meta.id` 改成小写再写入。点号前的那一段如果是 `con`、`prn`、`aux`、`nul`、`com1`–`com9`、`lpt1`–`lpt9`，会被拒绝。单份最大 16MB。

`PUT` 成功时响应 `{ id, name, updatedAt?, size?: { width, height }, origin? }`。

## 6. 我的模板

工具栏「保存」和库里的打开、另存、重命名、复制、删除是两条路。只监听 `save` 时，后面这些不会发生。

`templateLibrary.userTemplates` 的类型是 `UserTemplateStore`：

```ts
list(): Promise<{ id: string; name: string; updatedAt?: string; size?: { width: number; height: number }; origin?: { libraryId: string; templateId: string; version?: string } }[]>
get(id: string): Promise<LabelTemplate | null>
save(t: LabelTemplate): Promise<void | 上面的摘要>
remove(id: string): Promise<void>
```

不传 `userTemplates` 时，对话框里没有「我的模板」。`host-demo` 的 `backendTemplates` 把这四者接到上一节的 `/api/templates`：`get` 在 404 时返回 `null`，`save` 用模板的 `meta.id` 做 `PUT`。

`allowRename`、`allowCopy`、`allowDelete`、`allowSaveAs` 默认允许，设成 `false` 才关掉。`mode` 不是 `design` 时这些操作也不可用。

`templateLibrary.saveShared(template) => Promise<void>`：提供了这个函数，界面才有「保存为共享模板」。

公开方法里没有「刷新我的模板列表」。对话框每次打开都会重新 `list()`，只拉「我的模板」，不重新请求目录。`host-demo` 在保存成功后调用了 `el.designer.editor.library.refreshUser()`，这样对话框正开着时列表也会更新。这不在实例方法列表里，接入时不要依赖。关掉再打开对话框会重新 `list()`。

导入模板库包需要 `catalogStore`（`listCatalogs` / `saveCatalog` / `removeCatalog`）。不传则不能导入。`host-demo` 没有传。独立页面用 `createIndexedDbStore()` 同时充当 `userTemplates` 和 `catalogStore`。

## 7. 变量

`options.variables` 是 `VariableField[]`，顶层每一项是一组。字段：`key`、`label?`、`type`（`string` | `number` | `boolean` | `date` | `datetime` | `image` | `list` | `object`）、`sample?`、`format?`、`description?`、`fields?`（对象和列表的子字段）。

`host-demo` 传了两组，模板里按 `sku.code` 这种路径绑定。库条目的 `requiredVariables` 同样是这种路径。完整数组在 [`main.js`](apps/host-demo/main.js)：

- `sku`（货品）：`code`、`name`、`barcode`
- `location`（库位）：`code`、`zone`

示例值分别是 `SKU-100234`、`不锈钢保温杯 500ml`、`6901234567892`，以及 `A-03-12-2`、`常温区`。

运行中用 `setVariables(groups)` 更新。元素挂载前也可以给 `el.variables`，挂载后这个 setter 会调用 `setVariables`。

打开、导入、从预设新建时，用模板的 `meta.requiredVariables`（没有就扫描模板里实际引用的路径）和当前变量对比，缺的会列出来。宿主一个变量都不传（空数组）时，不做这项检查。

`options.sampleData`：一个对象是一条记录，数组是多条。之后用 `setSampleData(data)` 改。`host-demo` 传了一条，字段和上面的 `sample` 相同。

## 8. 预览

预览在设计器内部完成。工具栏「预览」打开预览框。数据来自变量的 `sample`、宿主传入的 `sampleData`，或用户在数据面板里手填。

```js
const pngs = await d.renderLocal(data, { format: 'png' });
// pngs: 每页一个 PNG Blob

const bitmaps = await d.renderLocal(data, { format: 'bitmap' });
// bitmaps: { width, height, dpi, data }
// data 是 Uint8Array，长度 width × height，行优先。
// 每个像素一个字节，值为 0 或 1，1 为黑。
// 不是 Go 那种按行打包、高位在左的位图。
```

不传 `data` 时用设计器当前的测试数据。

设计器没有打印方法，也不把预览交给外部服务。要拿 Go 渲出来的图，宿主自己做一屏。`host-demo` 页头「打印（TSPL）」用的是 `POST /api/print` 返回的 PNG data URL，不是 `renderLocal`。

## 9. 模板库

`options.templateLibrary`：

| 字段 | 作用 |
| --- | --- |
| `catalogs` | 直接传入的目录数组 |
| `loadCatalogs()` | 第一次打开库时调用，与 `catalogs` 合并。返回值必须是目录对象数组。再次打开不再请求，只重拉「我的模板」。要更新目录就调用 `setTemplateLibrary` |
| `loadTemplate(ref)` | 条目没有内联 `template` 时由宿主加载。不提供则 `fetch(ref.url)`。`ref.url` 是解析后的绝对地址 |
| `showBuiltin` | 是否显示内置示例库，默认 `true`。业务系统设 `false` |
| `userTemplates` | 「我的模板」。不传则没有这一栏 |
| `catalogStore` | 导入的库包存哪。不传则不能导入 |
| `unfitPrinter` | 当前打印机放不下的条目：`hint`（默认，标出来）或 `hide` |
| `allowRename` / `allowCopy` / `allowDelete` / `allowSaveAs` | 见「我的模板」，默认允许 |
| `saveShared` | 交给宿主存成共享模板 |

只要 `showBuiltin` 不是 `false`，或者有目录、`loadCatalogs`、`userTemplates`、`catalogStore` 之一，并且没有把 `features.panels.library` 设成 `false`，工具栏就有「模板库」。

目录格式见 [`spec/schema/template-catalog-1.0.json`](../spec/schema/template-catalog-1.0.json)。必填 `libraryId`、`name`、`templates[]`。每条要有 `id`、`name`、`size`（`width`、`height`），以及 `templateUrl` 或内联 `template`。可选分类、版本、`requiredVariables`、`thumbnail`、`printers`（打印机配置档 id）、`minPrintWidth`。

示例文件是 [`examples/host-backend/library/catalog.json`](../examples/host-backend/library/catalog.json)，`libraryId` 为 `wms`，条目包括 `location-60x40`、`sku-60x40`、`pallet-100x70`。`GET /api/catalog` 返回 `[单个目录]`，直接给 `loadCatalogs`：

```js
templateLibrary: {
  showBuiltin: false,
  loadCatalogs: () => api('GET', '/api/catalog'),
  userTemplates: backendTemplates,
}
```

`host-demo` 没有设 `showBuiltin: false`，所以内置示例库和这份仓储目录会一起出现。业务系统要藏内置库时加上 `showBuiltin: false`。

对话框用 `v-if` 挂上。第一次打开时 `loaded` 还是 false，才会 `refresh()`：这时调用 `loadCatalogs`，并读入 `catalogs`、内置库和 `catalogStore`。之后每次打开只 `refreshUser()`，也就是「我的模板」的 `list()`。界面上没有刷新目录的按钮。第一次请求失败也会把 `loaded` 设为 true，重开对话框不会自动再拉目录。

要重新拉目录，调用 `setTemplateLibrary`（它会把 `loaded` 清掉）。对话框关着，下次打开再拉；正开着则马上 `refresh()`。

从库里「从此模板新建」会复制模板并写入 `meta.origin`（`libraryId`、`templateId`、`version`），同时发 `templateCreateFromPreset`，带 `source`。`source.missingVariables` 是当前宿主没有的变量路径。工具栏按尺寸「新建」也发这个事件，只有 `preset`，没有 `source`，也不写 `meta.origin`。读 `source` 之前先判断有没有。

## 10. 字体

不配清单时，界面提示「未配置字体清单（fonts.manifest / fonts.manifestUrl），文字无法渲染」。字体文件要由宿主网站供出来，页面能 `fetch` 到；跨域时响应要允许这个页面。全部加载失败时提示「字体全部加载失败，文字无法渲染」。

Go 侧用同一份字体。[`go/README.md`](../go/README.md) 里是 `fontreg` 的 `LoadManifestFile`。指纹不一致时两端都是告警后继续用该文件。

示例后端默认加载仓库根 `fonts/`；若存在 `examples/host-backend/fonts/manifest.json` 再追加（其中有 JetBrains Mono）。对外的 `/api/fonts/manifest.json` 只包含实际加载成功的 face。

这两个目录、`LABELKIT_FONTS` 和程序旁边的 `fonts/` 都找不到时，示例后端改用**它所在那台电脑**上的系统字体，仍然通过 `/api/fonts/manifest.json` 和 `/api/fonts/{套}/{sha256}/{文件}` 把同一份字节交给设计器，预览和打印因此读到同一个文件。只收单个 TTF/OTF，不收 WOFF/WOFF2，也不收可变字体。常见中文 TTC（`msyh.ttc`、`simsun.ttc`）不在候选表内。日志里会有一行「使用系统字体 …」。传入 `-fonts` 后只加载指定清单，不会改用系统字体。第一份路径打不开，或一个脸都没加载成功，进程退出；从第二份起，清单能打开但加载失败只记问题。清单在、只是其中某个字体文件缺失时，只要还有别的脸能加载，启动成功。查找顺序和候选文件名见 [`examples/host-backend/README.md`](../examples/host-backend/README.md) 与 [`go/README.md`](../go/README.md)。换一台没有同款字体的机器，排版会不同：字体文件不会被写进模板。

默认家族的常规体（weight 400）单独下载，校验通过后设计器就进入可用状态。其余字重等这次请求成功或失败后再开始，避免和常规体抢带宽；请求超过 10 秒仍未返回时，其余字重也会开始。到了会重画。模板用到还没到的字重时，对应元素显示「字体加载中」，不会先用另一个字重顶上。`fontState.status === 'ready'` 表示已经可以编辑。`whenFontsReady()` 仍要等到清单里的每个 face 都结束（成功、指纹不符或失败）。`renderLocal`、`exportTemplate`、`exportTestBundle` 和宿主打印前应调用的 `whenOutputFonts()` 只等待当前模板用到的 face；超时会抛出「字体加载超时，已停止输出以免用尚未加载的字重」，不会用错字重出图。

挂载之后换字体调用 `setFonts`，不要改 `fonts-manifest` 属性（见下一节）。`setFonts` 会先清掉已经生效的 `manifest` 和 `manifestUrl`，再套上这次传入的字段。只传 `baseUrl` 或 `verify` 时清单被清掉，界面变成「未配置字体清单」。调用时要带上 `manifest` 或 `manifestUrl`，例如 `setFonts({ manifestUrl, baseUrl })`。`getFontStatus()` 返回每个 face 的状态和当前模板的字体问题。`openFontManager()` 打开字体面板。

已经保存的模板如果 family 仍是 `SourceHanSansSC`、但 `fonts[].faces[].sha256` 还是旧的完整字体，打开时只告警，排版用现在这份子集。`FontStrict` 下这种指纹不一致会被拒绝。

## 11. 打印

设计器不连打印机。宿主 `getTemplate()`，把模板和业务数据交给自己的后端，后端用 Go SDK。

[`go/README.md`](../go/README.md) 的调用顺序：`label.LoadTemplate` → `label.Render` → `printer.EncodeJob`，或 `printer.Open` 再 `Print`。模块路径前缀 `github.com/yzrzr/LabelPrintingDesigner/go`。移植步骤在该文「移植」。

示例后端 `POST /api/print`。body：

```json
{ "template": {}, "send": false }
```

这是 `host-demo` 实际发送的形状（`template` 换成当前画布）。`template` 与 `templateId` 至少给一个。`template` 是未保存的整份 JSON。`templateId` 读已保存的模板。`send: false` 只返回结果；`send: true` 才送到打印机。

`data` 省略时用内置的 [`library/records.json`](../examples/host-backend/library/records.json)（三条仓储记录）。body 里写上 `"data": {}` 时长度不为 0，不会用这三条，而是当成一条空记录。`copies` 省略或为 `0` 时沿用模板的 `printProfile.copies`；大于 0 会盖掉它。模板若还有 `dataBinding.copies`，会再乘上这个份数。`host-demo` 这两个字段都不传。可选的 `printer` 见下文白名单。

成功时响应：

| 字段 | 含义 |
| --- | --- |
| `labels` | 标签张数 |
| `widthDots` | 点宽 |
| `pages` | PNG data URL。最多 20 张；`labels` 仍是全部张数 |
| `tspl` | TSPL 的 base64 |
| `tsplBytes` | TSPL 字节数 |
| `warnings` | `{ code, message, elementId? }[]` |
| `sent` | 仅发送成功时有。`via`、`printer`，可能还有 `transport`、`jobId` |

发送失败时 HTTP 502，body 是 `{ "error": "打印失败", "result": { …上面的结果字段 } }`。`host-demo` 在 `catch` 里读 `e.body.result`，仍然画出预览，见 `main.js` 的 `print()`。

未配置 `-printers` 时，请求里的 `printer` 被忽略，用进程启动时的打印机名。配置了白名单则名字必须在名单里，否则 403。

`host-demo` 页头「打印（TSPL）」先 `send: false` 打开对话框，里面可以再「发送到打印机」，并下载 TSPL。

## 12. 图片上传

默认把图片嵌进模板的 `assets`，元素 `src` 写成 `asset:{键}`。接受 PNG、JPEG、GIF、WebP。文件超过 8MB 会拒绝。JPEG 会转成 PNG 再嵌入。data URL 还有长度上限（600 万字符）。

已经带有 JPEG 的模板（外部导入，或宿主用初始 `template` / `setTemplate` 传入）预览只是近似。设计器不再为此弹出必须点掉的对话框，改为设计器根节点里的一条底部提示（Shadow DOM 内，样式不漏到页面）。它不在工具栏弹出层（`.ld-float-layer`）里。模态对话框打开时，这条提示画在对话框下面。它不抢焦点：出现时不会把焦点移走，「关闭」按钮在 Tab 序里，快捷键开着时按 Esc 也能关掉。提示不自动消失。每个设计器实例只提示一次。`features.jpegPreviewNotice: false` 关掉这条界面提示。无论是否显示，都会发 `jpegPreviewNotice`（见「事件和实例方法」）。

要改成宿主保存文件，在**挂载前**传入：

```js
el.options = {
  assets: {
    uploadImage: async (file) => {
      // 返回设计器之后能 fetch 到的地址
      return url;
    },
    resolveUrl: (url) => url,
  },
};
```

返回的字符串写入图片元素的 `props.src`。之后排版时设计器 `fetch` 这个地址，不会另加认证头。`resolveUrl` 可选，在加载前改写地址。`features.imageSources` 关掉 URL 或变量之后，这个回调返回的地址仍然写入，不受那两个开关限制。

示例后端没有图片上传接口。`assets` 必须在挂载前放进 `options`；挂载后再写 `el.options = { assets }` 不会生效。

## 13. 认证

设计器的 `fetch` 没有 `headers` 参数，也没有可替换的 `fetch` 选项。它自己请求的是字体清单、字体文件、没有 `loadTemplate` 时的 `templateUrl`、以及图片元素的地址。静态缩略图是 `<img src>`，替换 `window.fetch` 加不上这个图片请求的头。

接口要登录时，可以：

1. 像 `host-demo` 那样替换 `window.fetch`。它先把地址解析成 URL，只给同源、且路径以 `/api/` 开头的请求加上 `Authorization`，避免用子串匹配误伤其他站点。代码在 [`main.js`](apps/host-demo/main.js) 开头。
2. 把字体和模板文件放到不需要登录的同源地址。
3. 用内联 `fonts.manifest`，并用 `loadTemplate` 自己带认证去拉模板。图片地址仍然会被设计器 `fetch`；要带 Token 就继续走第 1 种，或让图片地址可以匿名访问。

示例后端除了不带 Token 的 `GET /api/health`（只返回 `{ "ok": true }`）以外，都要 `Authorization: Bearer <token>`。回环地址上没设置 token 时，这个值是 `dev-token`。非回环地址上，`dev-token` 和短于 32 字节的 token 会让进程拒绝启动。带 Token 的 health 还会返回 `profile`、`fontProblems`、`send`。`host-demo` 的 `api()` 每次都带这个头。设计器发出的字体和库模板请求能通过，是因为页面替换了 `fetch`。

## 14. 挂载之后还能改什么

元素已经挂上时，`options` 的 setter 只处理 `template`、`variables`、`sampleData`、`mode`、`templateLibrary`、`fonts`。

`features`、`presets`、`assets`、`layout` 要在挂载前给：`define` / import 之后、微任务挂载之前用同步代码写入 `options`，或作为 `LabelDesigner.create` 的参数、Vue 组件第一次的 props。自定义元素在 `define` / import 时就把挂载放进微任务。这之前只要有 `await`，微任务会先执行，这四项就进不去。`fonts` 和 `templateLibrary` 还可以在挂载后用 `setFonts`、`setTemplateLibrary` 补。

属性变化只处理 `mode` 和 `unit`。改 `layout`、`fonts-manifest`、`fonts-base` 属性不会重新加载。换字体用 `setFonts`，并且要带上 `manifest` 或 `manifestUrl`（只传 `baseUrl` 或 `verify` 会清掉原清单，见「字体」）。换模板库用 `setTemplateLibrary`。

对应的实例方法在挂载后可用：`setTemplate`、`setVariables`、`setSampleData`、`setMode`、`setTemplateLibrary`、`setFonts`。

## 15. 事件和实例方法

事件：`ready`、`change`、`dirtyChange`、`save`、`selectionChange`、`elementAdd`、`elementRemove`、`templateCreateFromPreset`、`import`、`export`、`fontMissing`、`jpegPreviewNotice`、`validate`、`error`。

Web Component 上是 `CustomEvent`，`detail` 为载荷；`save` 的 detail 多一个 `waitUntil`。Vue 组件的回调参数是载荷本身（`save` 就是 `{ template }`），不是 `CustomEvent`。JS API 的 `on` 也是载荷本身。

`jpegPreviewNotice` 的载荷是 `{ message: string }`。当前设计器第一次加载到仍嵌入 JPEG 的模板时发出，只发一次。事件放在微任务里：`LabelDesigner.create` 返回后的同一段同步代码里 `on('jpegPreviewNotice', …)` 收得到；自定义元素在连接到文档之前 `addEventListener` 也收得到。它排在 `ready` 前面。写在 `ready` 回调里才开始听，会错过。`features.jpegPreviewNotice: false` 时界面不显示，事件照发，宿主可以自己提示。

实例方法：

`getTemplate`、`setTemplate`、`setVariables`、`setSampleData`、`setTemplateLibrary`、`openLibrary('library' | 'mine')`、`closeLibrary`、`setFonts`、`openFontManager`、`getFontStatus`、`validate`、`undo`、`redo`、`canUndo`、`canRedo`、`isDirty`、`markSaved`、`addElement`、`updateElement`、`removeElement`、`select`、`getSelection`、`renderLocal`、`exportTemplate`、`exportTestBundle`、`importTemplate`、`setMode`、`getMode`、`whenFontsReady`、`whenOutputFonts`、`on`、`off`、`destroy`。

`getTemplate()` 返回模板对象，不发事件，也不等待字体。保存用它，或用 `save` 事件里的 `template`。`exportTemplate()` 与 `exportTestBundle()` 都是异步的：先等当前模板用到的字体就绪，再返回。`exportTemplate()` 解析为已经格式化的 JSON 字符串，并发送 `export` 事件；再 `JSON.stringify` 一次会套两层。

`openLibrary('mine')` 打开「我的模板」。`host-demo` 页头按钮就是这样调的。

## 16. 把示例跑起来

```bash
cd examples/host-backend && go run . -addr 127.0.0.1:8090 -data ./data
cd web && pnpm install && pnpm --filter host-demo dev
```

这条命令监听回环地址，不带 `-token` / `HOST_TOKEN` 时使用 `dev-token`。非回环地址会拒绝 `dev-token` 和短于 32 字节的 token，见上文「要配的地址」。

`host-demo` 在 `http://127.0.0.1:5174`。页头请求 `GET /api/health`。后端没起来时显示「后端未连接（cd examples/host-backend && go run .）」。

独立页面（浏览器本地草稿，不是嵌入）：

```bash
cd web && pnpm dev
```

`http://127.0.0.1:5173`。查询参数只对这个页面有效：`?fresh` 不读草稿，`?layout=auto|desktop|touch`，`?fixture=`，`?db=`。省略 `layout` 或写成 `auto` 时，工具栏有「触屏」开关；`touch` / `desktop` 隐藏开关。

| | playground | host-demo |
| --- | --- | --- |
| 挂载 | `LabelDesigner.create('#designer', …)` | `<label-designer>` |
| 模板存在哪 | IndexedDB。编辑后约 500ms 自动存草稿。页面写明「模板保存在浏览器本地」 | `UserTemplateStore` 指向 `/api/templates` |
| 模板库 | 内置示例，以及导入的库包，都在同一个 IndexedDB | `loadCatalogs` 拉 `/api/catalog`。没有 `catalogStore`，不能导入库包 |
| 变量和测试数据 | `spec/fixtures/order-60x40`，工具栏可换其他 fixture | 写死的货品、库位，和一条测试数据 |
| 字体 | `/fonts/manifest.json`，`baseUrl: '/'` | `/api/fonts/manifest.json`，`fonts-base="/"` |
| 保存 | `save` 回调写入 IndexedDB | `save` 的 `waitUntil` 里 `PUT` |
| 打印 | 没有。可以本地预览、导出模板或测试包 | 页头「打印（TSPL）」走 `POST /api/print` |
| 认证 | 无 | 示例 bearer。设计器包本身不加认证头 |
