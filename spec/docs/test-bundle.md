# 设计器测试包格式 v1（PV-06）

设计器「导出测试包」生成的 zip，`labelprint` 可以直接渲染或打印。文件名建议为 `<模板名>.test-bundle.zip`。

## 内容

| 条目 | 必需 | 说明 |
|---|---|---|
| `template.json` | 是 | 模板，`label-template-1.0.json`；UTF-8，可带 BOM |
| `data.json` | 否 | 测试数据：对象 = 一条记录，数组 = 多条记录（每条一张或多张标签）；缺省时按空对象渲染 |
| `README.txt` | 否 | 给人看的说明，读取端忽略 |
| `preview/page-N.png` | 否 | 设计器的预览位图（与标签同尺寸的 PNG，像素只有纯黑 / 纯白；N 为页序号，从 1 开始，最多 20 张），只供对照，打印以 Go 渲染为准 |
| 其他 | 否 | 例如模板引用的图片；模板中的相对路径先在包内查找 |

- 标准 zip（PKZIP），条目用 Stored 或 Deflate 压缩；条目名为相对路径、用 `/` 分隔，不得以 `/` 开头，不得含 `..` 段或盘符。
- 读取端限制：条目数 ≤ 1000，解压后总大小 ≤ 64 MiB，`preview/*.png` ≤ 20 张。条目名含 `..` 段（`a/../x` 也拒绝，不能先 Clean 再放行）、重复条目名、或声明的解压大小与实际读到的字节不符时，拒绝整个包。按实际读到的字节计大小，不相信 header 里的未压缩大小。
- 模板里的图片优先内嵌为 `assets[id].data`（data URL），这样包内不需要额外文件。

## labelprint 用法

```bash
labelprint render --bundle order.test-bundle.zip --out out/
labelprint print  --bundle order.test-bundle.zip --printer "4BARCODE 3B-T362U"
```

- `--template` 也接受测试包（按文件头 `PK\x03\x04` 识别）；`--data` 给出时覆盖包内的 `data.json`。
- 打印任务名取文件名去掉 `.zip`、`.test-bundle`。

## 样例

`spec/fixtures/bundle/` 中的两个包由 PR #3 的设计器（`Editor.exportTestBundle`）导出，含设计器自己的预览 PNG；Go 测试 `go/label/bundle_test.go` 渲染它们并要求与预览逐像素一致。
