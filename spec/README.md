# spec：双端共用契约

| 路径 | 内容 |
|---|---|
| `schema/label-template-1.0.json` | 模板 JSON Schema v1.0（draft 2020-12） |
| `schema/ir-1.0.json` | 已解析布局 IR Schema v1.0 |
| `schema/font-manifest-1.0.json` | 字体清单 Schema（`fonts/manifest.json`） |
| `schema/template-catalog-1.0.json` | 模板库目录 Schema（catalog.json） |
| `../printers/profile.schema.json` | 打印机配置档 Schema |
| `docs/layout-rules.md` | 排版与栅格化规范（断行、基线、取整、二值化、条码、列表分页） |
| `docs/expression.md` | 模板字符串与过滤器规范（P0 子集） |
| `docs/test-bundle.md` | 设计器测试包（`.test-bundle.zip`）格式 |
| `fixtures/` | 样例模板 + 数据（一致性测试集的输入） |

## 样例（fixtures）

每个目录含 `template.json` 与 `data.json`（部分有多组数据）。`expr-cases.json` 不是模板，是表达式边界表（见 `docs/expression.md` §8）。`image-decode` 覆盖 alpha、gAMA、JPEG、隔行 1/2/4 位 PNG、8 位灰度、16 位半透明（灰度+alpha 与 RGBA）、真彩色建议调色板、不合法 PLTE 和 GIF 首帧的解码基准。同目录的 `gray.json` 是 `gray/` 下每张 PNG 经 Go `toGray` 得到的灰度十六进制；`gif.json` 是 `gif/` 下每个 GIF 的宽、高和灰度，解不开的记 `error`；`png-bad.json` 是 `png-bad/` 下 Go 拒绝的真彩色 PLTE。三份都由 `go test ./internal/layout -update` 生成，TS 单测逐条比较。`gray/*.png` 的字节由 `web/packages/core/test/lowbit-png.ts` 的 `grayBaselinePngs()` 生成，同一条单测断言与提交的文件逐字节相同。`gif/` 与 `png-bad/` 是提交的样本。Go 端渲染出的 `expected*.ir.json` / `expected*.png`（多张时为 `-p1.png`、`-p2.png`…）由 Go 一致性测试生成并经人工确认后提交（`$now` 固定为 `2026-10-21T10:00:00+08:00`）：在 `go/` 下运行 `go test ./internal/conformance -update`，会同时写入 `spec/fixtures/` 与 `go/testdata/conformance/`。修改 `spec/` 或 `printers/` 后运行 `scripts/sync-go-assets` 把副本同步进 `go/`（`go test ./internal/assets` 会检查是否一致）。

`text-60x40` 中 `wrapCn` / `wrapMixed` 两个文本框故意放不下，用来覆盖 `text-overflow` 告警。

**TS 端（M6）比对基准**：每个样例目录下的 `expected*.ir.json` 与 `expected*.png` 就是基准。数据文件 `data<后缀>.json` 对应 `expected<后缀>.ir.json`；PNG 为 1 位黑白、与标签同尺寸，多页时为 `expected<后缀>-p1.png`、`-p2.png`…（单页时没有 `-pN`）。渲染条件：203 DPI、`$now = 2026-10-21T10:00:00+08:00`（时区 +08:00）、字体为 `fonts/manifest.json` 列出的文件。按 `docs/layout-rules.md` 实现时 IR 应完全相同、位图逐像素相同（§10）。

`bundle/` 是设计器导出的测试包样例（格式见 `docs/test-bundle.md`），包内 `preview/` 是设计器预览，Go 端渲染要求与之逐像素一致。

| 样例 | 尺寸 | 覆盖 |
|---|---|---|
| `order-60x40` | 60×40 | 主场景订单标签：Code128、QR、反白加急（visibleIf）、ellipsis/wrap/shrink、mask/currency 过滤器、单行列表 + 截断提示（`data-multi.json`） |
| `product-60x40` | 60×40 | 商品价签：Logo 抖动、品名缩字号、价格、EAN-13、会员价反白、圆角边框、`$now` |
| `order-70x100` | 70×100 | 需求 6.2 示例：表头 + 行模板 + 分隔线，自动分页（`data.json` 2 条 → 1 张，`data-7.json` → 1 张，`data-20.json` → 3 张），合计只在末张 |
| `text-60x40` | 60×40 | 中文断行与禁则、中英混排与两端对齐、省略号、缩字号、clip、字间距、下划线/删除线、显式换行、6pt 小字 |
| `stack-60x40` | 60×40 | 纵向排列：整行长高、并排分带、收起补位、底线截断与 stack-overflow |
| `stack-mixed-60x45` | 60×45 | 纵向排列混合子元素：斜线（实线/虚线/点线）、旋转 90/180/270 的文字与图片、圆角矩形、QR、Code128，随首个文本长高整体下移（`data-mid.json` 两行、`data-long.json` 多行） |
| `barcodes-60x40` | 60×40 | Code128 / Code39 / EAN-13 / EAN-8 / UPC-A / QR（中文、H 级）/ 小 QR |
| `elements-60x40` | 60×40 | 矩形（黑填充、白覆盖、圆角）、线条（实线/虚线/点线/斜线/竖线/自定义虚线）、旋转 90/180/270、反白、三种图片二值化、visibleIf、printable=false |
| `calib-60x40` | 60×40 | 实机校准：贴边外框、四角标记、左上实心方块、中心十字 |
| `edge-60x40` | 60×40 | TS/Go 对齐用的边界情况：行末空格（clip / ellipsis）、长文本省略号、两端对齐下划线、maxLines 省略号、行尾禁则前缀拆长词、段首空格、合成斜体与删除线、缩字号失败告警、圆角上限、线条忽略 rotation、斜虚线、solid 忽略 dash、带 alpha 的图片（cover + invert + ordered / contain + Floyd–Steinberg） |
| `bundle/` | — | 设计器测试包样例：`product-60x40.test-bundle.zip`、`order-70x100-20.test-bundle.zip`（3 页） |
| `builtin-catalog.json` | — | 内置示例模板库目录（引用上面 3 个模板） |

## 校验

所有样例都应通过 `label-template-1.0.json` 校验（Ajv draft 2020-12 与 Go `santhosh-tekuri/jsonschema` 结果一致）。未知字段允许存在并须原样保留（向前兼容）；宿主私有数据放 `extensions`。

## 与需求文档 6.2 示例的差异
- `showOn`（firstPage / lastPage）是元素通用字段，不放在 `props` 里。
- 线条 `x2/y2` 为相对元素 (x, y) 的终点偏移；矩形类型名为 `rect`。
- 列表区域新增 `truncateIndicator`（截断提示）与 `footer`。
