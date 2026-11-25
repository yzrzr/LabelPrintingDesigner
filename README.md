# LabelPrintingDesigner

Web 标签打印设计器（Vue 3）+ Go 打印 SDK / 命令行工具 `labelprint`（模板 + 数据 → 203 DPI 单色位图 → TSPL → 打印机）。

| 目录 | 内容 |
|---|---|
| `spec/` | 双端共用契约：模板 / IR / 字体清单 / 模板库目录 JSON Schema，排版与表达式规范，样例 fixtures（见 [spec/README.md](spec/README.md)） |
| `fonts/` | 内置默认字体 LabelKit 黑体 GB2312（思源黑体的 GB2312 子集，SIL OFL；见 `fonts/README.md`）与字体清单 `manifest.json` |
| `printers/` | 打印机配置档 Schema 与 4BARCODE 3B-T362U 配置档 |
| `go/` | Go SDK 与 `labelprint` 命令行工具（独立 Go module，见 [go/README.md](go/README.md)） |
| `scripts/` | `sync-go-assets`（把 Schema、配置档、fixtures 同步进 `go/`）、`build-labelprint`（交叉编译内嵌字体的 `labelprint`） |
| `web/` | Vue 3 设计器。嵌入其他前端见 [web/embed.md](web/embed.md) |
