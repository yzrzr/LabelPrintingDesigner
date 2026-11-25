# 默认字体：LabelKit 黑体 GBK

`LabelKitHeiGBK-Regular.otf` 与 `LabelKitHeiGBK-Bold.otf` 是 **Source Han Sans CN 2.005**（思源黑体 / 源ノ角ゴシック）常规、粗体的子集。设计器和 Go 打印端读取同一对文件，清单是 [`manifest.json`](manifest.json)。

## 许可

上游字体使用 [SIL Open Font License 1.1](LICENSE-SourceHanSans.txt)。许可证把 **Source** 登记为 Reserved Font Name：未经版权方书面许可，修改版不能再用这个名字作为字体名称。

子集属于修改版，因此字体内部名称已改为：

| 位置 | 名称 |
| --- | --- |
| 英文家族名 | LabelKit Hei GBK |
| 中文家族名 | LabelKit 黑体 GBK |
| PostScript | `LabelKitHeiGBK-Regular` / `LabelKitHeiGBK-Bold` |
| 清单里的 family | `SourceHanSansSC`（给已保存模板用的稳定 id，不是字体文件里的名字） |
| 清单显示名 | 思源黑体 GBK |

版权、商标和许可证声明（nameID 0、7、13、14，以及 CFF 里的 Notice）仍保留 “Source” 字样，用来说明保留字体名。除此之外，字体文件里不再出现 `Source`、`Source Han` 或 `SourceHan`。

未修改的上游字体仍然可以使用 Source 这个名字。本目录里的子集不可以。

## 覆盖范围

保留的字符：

- GBK（Windows 代码页 936，含 ASCII 与欧元符号 U+20AC）
- 标签上常见的标点与符号：U+00A0–00BF、U+2000–206F、U+20A0–20CF、U+2190–2199（校准标签用到 ←）、U+2E00–2E7F、U+3000–303F、U+FE10–FE1F、U+FE30–FE4F、U+FF00–FFEF
- 仓库模板和测试里已经出现、且上游字体里有的其他字符（例如字形表里的 À、Å 和 ™）

每个保留字符的水平字宽和轮廓都与上游文件逐条核对，必须一致。没有收录的字符（例如只在 GB18030 里、不在 GBK 里的 ㎡ U+33A1）会画成 `.notdef`。需要这些字时，由宿主另行注册字体。

## 完整字体不放进仓库

子集已经是默认字体，Go 和设计器都用它。`scripts/build-labelprint` 会把 `fonts/*.otf` 全部打进发布包，所以完整文件不能作为“可选字体”留在这个目录里，否则每次发布都会再带上约 17MB，而且和子集不是同一份字节。

未修改的 Source Han Sans CN 2.005 仍可从 Adobe 获取。本仓库原先内置的那两份文件的 sha256 是：

- Regular `e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4`
- Bold `62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6`

宿主可以把它们注册成别的 family。不要把未改名的完整字体和这个子集写成同一个 family 的两个来源：同一 family 只能有一份字节，模板里记录的 sha256 才对得上。

## 已保存模板

family 仍是 `SourceHanSansSC`，所以旧模板不会因为“找不到字体”而改走回退。模板里记录的 sha256 与现在的文件不同，打开时给出指纹告警，排版继续用本目录的文件。`FontStrict` 会拒绝这种不一致，不生成标签。

## 重新生成

需要本机安装 `fonttools`。上游文件用上面的 sha256 核对，不一致时脚本拒绝继续（`--allow-different-upstream` 可以跳过这道检查）。

```bash
python3 scripts/subset-gbk-font.py \
  --regular /path/to/SourceHanSansCN-Regular.otf \
  --bold /path/to/SourceHanSansCN-Bold.otf \
  --out fonts
```

生成后把 `manifest.json` 里的 sha256 改成脚本打印的值，并同步模板与一致性快照里记录的指纹。
