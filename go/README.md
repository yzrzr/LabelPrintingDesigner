# Go SDK 与 labelprint

模板 JSON + 业务数据 → 排版（IR）→ 203 DPI 单色位图 → TSPL → 打印机。独立 Go module（`go 1.24`，toolchain `go1.24.5`，与目标项目一致；无 CGO），可整体复制到其他项目。不要使用高于 Go 1.24 的语言或标准库特性；CI（`.github/workflows/go.yml`）按 `go.mod` 的版本运行。

## 包结构

| 包 | 对外 | 内容 |
|---|---|---|
| `label` | ✓ | 入口：`LoadTemplate[File]`、`Render`（→ IR + 位图）、`Result.Job`（→ 打印作业）、`DecodeData` |
| `fontreg` | ✓ | 字体注册表：加载 `manifest.json` / 字体目录、sha256 指纹、family 回退 |
| `profile` | ✓ | 打印机配置档：Schema 校验、内置配置档（`4barcode-3b-t362u`）、按电脑覆盖 |
| `printer` | ✓ | `Encoder` / `Transport` 接口与注册表、`Open` / `Print` / `SendRaw`、批量上限、打印日志、打印机名匹配 |
| `tspl` | ✓ | TSPL 编码器（SIZE/GAP/DIRECTION/REFERENCE/SPEED/DENSITY/CLS/BITMAP/PRINT、极性取反、原点偏移、份数） |
| `winprint` | ✓ | `winspool-raw` 通道：Windows RAW 作业、打印机枚举（`//go:build windows`，其他平台返回 `ErrUnavailable`） |
| `cupsprint` | ✓ | `cups-lp` 通道：macOS/Linux 上 `lp -d 队列 -o raw`、`lpstat`/`lpoptions` 枚举（测试用；Windows 上返回 `ErrUnavailable`） |
| `bitmap` | ✓ | 1-bit 位图（1 = 黑，行内高位在左）与 PNG 输出 |
| `internal/template` | | 加载、版本检查、迁移框架、Schema 校验 |
| `internal/expr` | | 模板字符串与过滤器（`spec/docs/expression.md`） |
| `internal/layout` | | 数据绑定、文字排版、列表展开与分页、纵向排列 → IR（`spec/docs/layout-rules.md`） |
| `internal/render` | | IR → 位图 |
| `internal/raster` | | 单精度覆盖率栅格化（字形、斜线；与 TS 端逐位一致，见 layout-rules §4.7） |
| `internal/barcode` | | Code128 / Code39 / EAN-13 / EAN-8 / UPC-A / QR |
| `internal/assets` | | 同步进来的 Schema 与内置配置档（`go:embed`） |
| `internal/conformance` | | 一致性测试：`testdata/conformance`（`spec/fixtures` 的副本）→ 与快照逐像素比较 |
| `cmd/labelprint` | | 命令行工具 |

依赖：`github.com/boombuler/barcode`（QR）、`github.com/santhosh-tekuri/jsonschema/v5`（Schema 校验）、`golang.org/x/image`（字体解析、图片解码）。

## 用法

```go
import (
	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
	_ "github.com/yzrzr/LabelPrintingDesigner/go/tspl"     // 注册 "tspl" 编码器
	_ "github.com/yzrzr/LabelPrintingDesigner/go/winprint" // 注册 "winspool-raw" 通道
)

fonts := fontreg.New()
if err := fonts.LoadManifestFile(`C:\app\fonts\manifest.json`); err != nil { ... }

tpl, err := label.LoadTemplate(templateJSON)        // 宿主后端保存的模板
data, err := label.DecodeData(dataJSON)             // 或直接传 map[string]any
res, err := label.Render(tpl, data, label.Options{Fonts: fonts})
// res.Warnings：字体回退、文字溢出等；res.Pages[i].Bitmap：1 = 黑
missing := label.MissingVariables(tpl, data)        // meta.requiredVariables 里数据没有的路径；Render 不因此告警

cat, err := label.LoadCatalog(catalogJSON)          // 校验 template-catalog-1.0.json
_ = fonts.Problems                                  // []fontreg.Problem：Code 为 missing-file / parse / fingerprint

prof, err := profile.Builtin("4barcode-3b-t362u")   // 或 profile.LoadFile("printer.json")
tspl, warnings, err := printer.EncodeJob(prof, res.Job("订单"), printer.EncodeOptions{}) // 不需要发送通道
p, err := printer.Open(prof, printer.Options{
	PrinterName: "",                                 // 空 = 配置档中的打印机名
	Log: func(e printer.LogEntry) { /* 写入打印日志 */ },
})
r, err := p.Print(ctx, res.Job("订单 SO123"))        // r.JobID 为 spooler 作业号
```

- 设计器测试包：`label.LoadBundleFile("x.test-bundle.zip")` / `label.LoadBundle(bytes)` 得到 `Template`、`Data`（没有 data.json 时为 nil）与包内文件（`File(name)`），格式见 `spec/docs/test-bundle.md`。
- 批量上限：`label.Options.Limits`（默认 100 张/作业、200 行/列表，见 `layout-rules.md` §11）与 `printer.Options.MaxLabels`（≤ 0 用默认 100，即 `printer.DefaultMaxLabels`）。`labelprint print --max-labels` 同时作用于渲染和编码，缺省同样是 100。超出时渲染层和打印层都返回包装了 `label.ErrLimitExceeded`（与 `printer.ErrLimitExceeded` 是同一个值）的错误，不截断作业。模板 DPI 与配置档 DPI 不一致时编码报错。
- 错误判断：`errors.Is(err, printer.ErrPrinterNotFound | ErrPrinterOffline | ErrUnavailable)`。
- 新机型：写一份配置档 JSON（`printers/profile.schema.json`）；新指令语言实现 `printer.Encoder` 并 `RegisterEncoder`；新发送方式实现 `printer.Transport` 并 `RegisterTransport`。
- 字体：SDK 不内嵌字体，字体清单路径由调用方传入，加载时按 `font-manifest-1.0.json` 校验。模板中的 family 找不到时按 `fallback` → 默认字体回退并告警，`FontStrict` 模式下报错。清单指纹与文件不一致时记录 `fingerprint` 问题并继续使用该文件，**不**因此触发 `FontStrict`。`FontStrict` 拒绝的是：请求的 family 必须回退，或模板 `fonts` 里记录的 sha256 与实际文件不一致。默认字体是 GB2312 子集（另含一份补充字符清单）后，family 仍是 `SourceHanSansSC`，已经保存的模板只会因 sha256 不同而告警；打开 `FontStrict` 时这种模板会被拒绝。TTC（`ttcf`）和 `collectionIndex ≠ 0` 在 1.0 中拒绝。
- 系统字体：`fontreg.DiscoverSystemFonts(dirs, nil)` 在目录里按候选文件名找静态 TTF/OTF，计算 sha256，得到一份等价于 font-manifest 1.0 的清单；`RegisterSystemFonts` 把它们注册进 `Registry`。`dirs == nil` 时用 `SystemFontDirs()`（Windows 为 `%WINDIR%\Fonts`，并在设置了 `LOCALAPPDATA` 时加上每用户字体目录；macOS / Linux 还会查常见字体目录，方便开发）。传入空切片则不搜索。TTC、WOFF、带 `fvar` 的可变字体、以及超过 32MB 的文件都不会收。`label.Render` 不会自己去翻系统字体；只有 `labelprint` 和 `examples/host-backend` 在下面的查找都失败时才调用它。指定了清单路径时行为与以前相同。
- 外部图片：默认不下载。宿主用 `label.HTTPImageLoader` 时必须给出 `AllowedHosts`；拨号阶段拒绝回环、私网和链路本地地址。`labelprint` 只有带 `--allow-image-host` 才访问 http(s)，本地路径限制在模板目录或测试包内。
- `printer.EncodeJob` 与 `Printer.Encode` 使用同一套标签数上限和打印宽度检查。没有 `lp` / winspool 的机器用 `EncodeJob` 生成指令。直接调用 `tspl.Encode` 不检查这份业务上限：单页份数只要能放进 32 位整数（最大 `math.MaxInt32`）就会写成 `PRINT 1,n`。宿主应使用 `printer.EncodeJob` 或 `Printer.Print`。不把默认的 100 写进 `tspl.Encode`，是因为 `EncodeJob` 允许调用方把 `MaxLabels` 设得更高，而 `Encode` 的签名没有上限参数。

## v1 前已定稿的 API

`go.mod` 仍是 v0，仓库还没有 v1 tag。下面这条对外签名在打 v1 tag 之前定稿，v1 保持这个形态：

- `(*printer.Job).Labels() (int, error)`。它曾经只返回 `int`，这是不兼容的对外变更。份数按 int64 累加，合计放不进 `int` 时返回 `0` 和包装了 `printer.ErrLimitExceeded` 的错误，避免回绕成负数后穿过上限检查。调用方必须处理这个错误。`printer.EncodeJob`、`Printer.Print`、`Printer.Encode` 和 `tspl.Encode` 已经按这个签名调用。

## labelprint

```
labelprint printers [--json]
labelprint render --template t.json [--data d.json] --out out/ [--tspl]
labelprint render --bundle x.test-bundle.zip --out out/
labelprint print  --template t.json [--data d.json] [--printer 名称] [--copies n] [--save-tspl f] [--dry-run]
labelprint print  --bundle x.test-bundle.zip [--printer 名称]
labelprint raw    --file job.tspl [--printer 名称]
labelprint calib  --out dir
```

- Windows 走 `winspool-raw`；macOS/Linux 走 `cups-lp`（`lp -o raw`）。`--printer` 缺省取配置档的打印机名，并在本机打印机/队列中做忽略大小写与标点的匹配（CUPS 队列名如 `_4BARCODE_3B_T362U`）。
- 设计器导出的测试包（`.test-bundle.zip`）可以用 `--bundle` 给出，也可以直接给 `--template`；包内的 `data.json` 作为数据，`--data` 可覆盖；模板中的相对图片路径先在包内查找。
- `--invert`、`--offset-x`、`--offset-y` 临时覆盖配置档的极性与原点偏移（实机校准用）。
- 字体查找顺序：`--fonts` → 环境变量 `LABELKIT_FONTS` → 程序旁的 `fonts/` → 当前目录及上级的 `fonts/` → 内嵌字体（`-tags embedfonts`）→ 本机系统字体。
- 只有前面几项都找不到文件时才会用系统字体。`--fonts` 写了路径但文件不存在时直接报错，不会改去用系统字体。内嵌字体优先于系统字体。用到系统字体时向标准错误打印一行「使用系统字体 …」，括号里是这台电脑上的文件路径。这些文件只存在于运行 `labelprint` 的那台机器上；设计器要和打印用同一份字节，需要由本机后端把文件供出去（见 `examples/host-backend`）。只认单个 TTF/OTF，不认 TTC，也不认 WOFF/WOFF2。常见的 `msyh.ttc`、`simsun.ttc` 不在候选表里。
- 发布构建：仓库根目录运行 `scripts/build-labelprint [版本]`，产物在 `go/dist/`。内嵌的默认字体是 LabelKit 黑体 GB2312（思源黑体的 GB2312 子集，另含补充字符，常规与粗体各一份，合计约 3.2MB），与设计器是同一对文件。内嵌构建不会再用系统字体。

候选文件名（大小写不敏感）。族按表从上到下，先找到的族作为默认字体。同一格里从左到右：当前名字没有合格的静态 TTF/OTF，才试下一个；不按目录里的文件名排序。靠前的字体目录优先于靠后的目录。没有的名字直接跳过：

| 族 | 显示名 | 文件 |
|---|---|---|
| `SimHei` | 黑体 | `simhei.ttf`（400） |
| `DengXian` | 等线 | `Deng.ttf`（400）、`Dengb.ttf`（700）、`Dengl.ttf`（300） |
| `MicrosoftYaHei` | 微软雅黑 | `msyh.ttf` / `msyhbd.ttf` / `msyhl.ttf`。常见的 `msyh.ttc` 不会用 |
| `KaiTi` | 楷体 | `simkai.ttf` |
| `FangSong` | 仿宋 | `simfang.ttf` |
| `NotoSansSC` | Noto Sans SC | `NotoSansSC-Regular.otf` / `.ttf`，`NotoSansSC-Bold.otf` / `.ttf` |
| `SourceHanSansSC` | 思源黑体 | `SourceHanSansCN-Regular.otf`、`SourceHanSansSC-Regular.otf`，然后是仓库内置的 `LabelKitHeiGB2312-Regular.otf`；粗体同序。内置文件是改名后的 GB2312 子集，见 `fonts/README.md` |
| `DroidSansFallback` | Droid Sans Fallback | `DroidSansFallbackFull.ttf`、`DroidSansFallback.ttf` |
| `ArialUnicode` | Arial Unicode MS | `Arial Unicode.ttf`、`Arial Unicode MS.ttf` |
| `Arial` | Arial | `arial.ttf`、`arialbd.ttf`、`ariali.ttf`、`arialbi.ttf`，以及 macOS 的 `Arial Bold.ttf`、`Arial Italic.ttf`、`Arial Bold Italic.ttf` |
| `LiberationSans` | Liberation Sans | `LiberationSans-Regular.ttf`、`LiberationSans-Bold.ttf`、`LiberationSans-Italic.ttf`、`LiberationSans-BoldItalic.ttf` |
| `NotoSans` | Noto Sans | `NotoSans-Regular.ttf`、`NotoSans-Bold.ttf`、`NotoSans-Italic.ttf`、`NotoSans-BoldItalic.ttf` |
| `DejaVuSans` | DejaVu Sans | `DejaVuSans.ttf`、`DejaVuSans-Bold.ttf`、`DejaVuSans-Oblique.ttf`、`DejaVuSans-BoldOblique.ttf` |

默认族不是拉丁字体时，回退链会再指向上面表里实际找到的第一个拉丁族（Arial → Liberation Sans → Noto Sans → DejaVu Sans）。宋体 `simsun.ttc` 之类的字体集合不在表内。

## 测试

```
go test ./...                                   # 单元测试 + 一致性快照（需要字体）
LABELKIT_FONTS=/path/to/fonts go test ./...     # go/ 单独复制出去后指定字体目录
go test ./internal/conformance -update          # 确认渲染变化后重写快照（仓库内同时写 spec/fixtures）
```

找不到字体时依赖字体的测试会跳过而不是失败。`go test ./label` 渲染 `testdata/conformance/bundle/` 中设计器导出的测试包，要求与包内的设计器预览逐像素一致。

与 TS 端逐位一致依赖「不融合乘加」：arm64 上 Go 编译器会把 `x*y + z` 编译成 FMA，排版、栅格化代码中的乘积都显式转换（`float64(a*b)` / `float32(a*b)`）来阻止融合。CI 运行 `scripts/check-fma` 检查 darwin/arm64 与 linux/arm64 的汇编中没有 FMADD/FMSUB 类指令。仓库内 `go test ./internal/assets` 检查 `go/` 中的副本与 `spec/`、`printers/` 一致；修改后运行 `scripts/sync-go-assets`。

## 移植

1. **作为独立模块**：复制 `go/` 目录，修改 `go.mod` 的 module 行，并全局替换导入路径前缀 `github.com/yzrzr/LabelPrintingDesigner/go`。
2. **并入已有 module**：复制除 `go.mod`/`go.sum` 外的文件到目标项目某目录，把导入路径前缀替换为该目录的导入路径，再运行 `go mod tidy`。

`winprint` 只在 Windows 上编译真实实现，其他平台为桩；`cupsprint` 反之。目标项目在 Linux 上也能编译和测试。
