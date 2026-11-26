# 默认字体：LabelKit 黑体 GB2312

`LabelKitHeiGB2312-Regular.otf` 与 `LabelKitHeiGB2312-Bold.otf` 是 **Source Han Sans CN 2.005**（思源黑体 / 源ノ角ゴシック）常规、粗体的子集。设计器和 Go 打印端读取同一对文件，清单是 [`manifest.json`](manifest.json)。

## 许可

上游字体使用 [SIL Open Font License 1.1](LICENSE-SourceHanSans.txt)。许可证把 **Source** 登记为 Reserved Font Name：未经版权方书面许可，修改版不能再用这个名字作为字体名称。

子集属于修改版，因此字体内部名称已改为：

| 位置 | 名称 |
| --- | --- |
| 英文家族名 | LabelKit Hei GB2312 |
| 中文家族名 | LabelKit 黑体 GB2312 |
| PostScript | `LabelKitHeiGB2312-Regular` / `LabelKitHeiGB2312-Bold` |
| 清单里的 family | `SourceHanSansSC`（给已保存模板用的稳定 id，不是字体文件里的名字） |
| 清单显示名 | 思源黑体 GB2312 |

版权、商标和许可证声明仍保留 “Source” 字样，用来说明保留字体名。这些记录是 name ID 0、7、13（OFL 声明）、14（OFL 网址），以及 CFF 里的 Notice。name ID 5 保留上游的版本记录。除此之外，字体文件里不再出现 `Source`、`Source Han` 或 `SourceHan`。

未修改的上游字体仍然可以使用 Source 这个名字。本目录里的子集不可以。

## 覆盖范围

保留的字符：

- GB2312-80（6763 个汉字 + 682 个符号）和可打印 ASCII（U+0020–007E）
- 标签上常见的标点与符号：U+00A0–00BF、U+2000–206F、U+20A0–20CF、U+2190–2199（校准标签用到 ←）、U+2E00–2E7F、U+3000–303F、U+FE10–FE1F、U+FE30–FE4F、U+FF00–FFEF
- 仓库模板和测试里已经出现、且上游字体里有的其他字符（例如字形表里的 À、Å 和 ™）
- [`extra-characters.txt`](extra-characters.txt) 里列出的单位符号、姓名用字，以及意大利文、西班牙文、法文、德文常用字母。这份清单可以以后再追加。㎡（U+33A1）在这份清单里，也在上游字体里

西欧字母收的是 Latin-1 Supplement 的全部字母（U+00C0–U+00FF），再加 Œ（U+0152）、œ（U+0153）和 Ÿ（U+0178）。乘号 ×（U+00D7）和除号 ÷（U+00F7）不是字母，而且已经在 GB2312 里，没有重复列入。意大利文大写 È Ì Í Ò Ó Ù Ú 在补这一列之前不在子集里；小写和 À、É、Î 当时已经因仓库正文被收进来，现在也写进清单，避免正文改掉以后丢掉。

每个保留字符的水平字宽和轮廓都与上游文件逐条核对，必须一致。CFF hint 已去掉：Go 取的是未加 hint 的轮廓，设计器读的是 opentype.js 的轮廓命令，hint 不参与光栅。

上游字体没有的字不会收进子集，画出来是 `.notdef`。需要这些字时，由宿主另行注册字体。清单里写了、但 Source Han Sans CN 2.005 没有的是 Ÿ（U+0178，拉丁大写 Y 分音符）；小写 ÿ（U+00FF）上游有，已经收进子集。没有写入清单正文、上游也没有的例子是 ‱（U+2031）。

当前子集（cmap 各 7929 项，与 [`manifest.json`](manifest.json) 里的 sha256 相同）：

| 文件 | 字节 | sha256 |
| --- | ---: | --- |
| `LabelKitHeiGB2312-Regular.otf` | 1585144 | `4ecfa5d78e40028b3bad63a206ae088e3d9f8557e8983944ff7ecf374127dc43` |
| `LabelKitHeiGB2312-Bold.otf` | 1574044 | `4c29e07ccaefe51a2906f9ff2bd047702d9c8e72d2c6ce8b9f24bb4d1c300012` |

## 完整字体不放进仓库

子集已经是默认字体，Go 和设计器都用它。`scripts/build-labelprint` 会把 `fonts/*.otf` 全部打进发布包，所以完整文件不能作为“可选字体”留在这个目录里，否则每次发布都会再带上约 17MB，而且和子集不是同一份字节。

未修改的 Source Han Sans CN 2.005 仍可从 Adobe 获取。本仓库原先内置的那两份文件的 sha256 是：

- Regular `e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4`
- Bold `62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6`

宿主可以把它们注册成别的 family。不要把未改名的完整字体和这个子集写成同一个 family 的两个来源：同一 family 只能有一份字节，模板里记录的 sha256 才对得上。

## 已保存模板

family 仍是 `SourceHanSansSC`，所以旧模板不会因为“找不到字体”而改走回退。模板里记录的 sha256 与现在的文件不同，打开时给出指纹告警，排版继续用本目录的文件。`FontStrict` 会拒绝这种不一致，不生成标签。

## 重新生成

需要 fontTools **4.68.0**。别的版本脚本会直接退出：同一份输入在不同版本上不保证得到相同的字节。脚本打开上游文件时关闭 `recalcTimestamp`，`head.modified` 保持上游的值，所以对同一棵仓库、同一对上游文件重跑，sha256 不变。仓库正文里新出现一个上游有的字符时，下一次生成会把这个字收进来，那时 sha256 会变。

```bash
python3 scripts/subset-gb2312-font.py \
  --regular /path/to/SourceHanSansCN-Regular.otf \
  --bold /path/to/SourceHanSansCN-Bold.otf \
  --out fonts
```

生成后把 `manifest.json` 里的 sha256 改成脚本打印的值，并同步模板与一致性快照里记录的指纹。
