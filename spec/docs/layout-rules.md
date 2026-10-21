# 排版与栅格化规范 v1.0（P0）

> 适用于模板 Schema 1.x。Go SDK（打印输出的唯一来源）与 TypeScript 设计器预览都必须按本规范实现；规则以本文为准，实现与本文不一致时视为实现缺陷。每条规则都由 `spec/fixtures/` 中的样例覆盖（见文末对照表）。

## 1. 单位与取整

- 模板单位为毫米（mm）；目标 DPI 取 `printProfile.dpi`（缺省 203）。
- **mm → 点**：`d(v) = roundHalfAwayFromZero(v × dpi / 25.4)`。所有「取整到整数点」都用这个函数。
- 标签尺寸：`widthDots = d(page.width)`，`heightDots = d(page.height)`。203 DPI 下 60×40mm = 480×320 点，70×100mm = 560×799 点。
- **元素外框**：先求元素左上角的绝对坐标（mm，列表内子元素 = 所在区域原点 + 子元素坐标），四条边分别取整：`x0 = d(x)`，`y0 = d(y)`，`x1 = d(x + width)`，`y1 = d(y + height)`，`w = x1 − x0`，`h = y1 − y0`。相邻元素因此不会出现 1 点缝隙或重叠。
- 线宽、模块宽等「至少 1 点」的量：`max(1, d(v))`。
- 字号：`s = sizePt × dpi / 72`（每 em 的点数，**不取整**）。
- 位图坐标系：原点为标签左上角，x 向右，y 向下；像素 (px, py) 的中心为 (px + 0.5, py + 0.5)。

## 2. 绘制顺序与合成

- `elements` 数组顺序即绘制顺序，后绘制的在上。
- `hidden = true` 或 `printable = false` 的元素不输出；`visibleIf` 为假的元素不输出（见 expression.md §5）；`showOn` 按分页规则过滤（§8）。
- 每个元素先在自己的外框内生成两张掩码：**ink**（黑）与 **cover**（该元素覆盖的像素）。合成规则：`cover` 为真的像素，结果 = `ink`；否则保持下层不变。
  - 一般元素 cover = ink（只画黑，不擦除下层）；
  - 矩形 `fill: white`：cover = 整个形状，ink = 边框；
  - 反白文字：cover = 整个元素框，ink = 框内除字形外的像素；
  - 图片：cover = 图片可见区域（不透明，白色像素会擦除下层）。
- 元素内容一律裁剪到元素外框（条码、二维码溢出时例外：按实际尺寸绘制并给出 `barcode-overflow` 告警，再裁剪到标签边界）。

## 3. 旋转

- `rotation` ∈ {0, 90, 180, 270}，绕元素外框中心**顺时针**旋转；`width/height` 为旋转前尺寸。
- 先在未旋转的 w×h 局部坐标中生成 ink/cover，再整体旋转：
  - 90°：局部 (u, v) → (h − 1 − v, u)，旋转后尺寸 h×w；
  - 180°：(u, v) → (w − 1 − u, h − 1 − v)；
  - 270°：(u, v) → (v, w − 1 − u)，旋转后尺寸 h×w。
- 旋转后外框左上角：90°/270° 为 `(x0 + floor((w − h) / 2), y0 + floor((h − w) / 2))`，180° 不变。`floor` 向负无穷取整。

## 4. 文字

### 4.1 字体与度量
- 按 family + 字重 + 样式从字体注册表取字体文件（与字体清单的 sha256 一致）。字重匹配采用 CSS 规则：请求 400 时依次试 500、更细、更粗；请求 500 时依次试 400、更细、更粗；请求 < 400 先更细后更粗；请求 > 500 先更粗后更细。没有精确字重时给出 `font-weight-fallback` 告警。
- 请求 italic 而字体没有 italic 字面时，使用合成斜体：字形轮廓按 `x' = x + 0.2 × (baseline − y)` 错切，并给出 `font-style-synthetic` 告警。
- 字形宽度只取 `hmtx` 中的前进宽度（advance）：`advance(ch) = advanceUnits × s / unitsPerEm`；不做字距调整（kerning）、连字、复杂文字整形，一个码点对应 cmap 中的一个字形。
- 某字符在当前字体中缺失（cmap 映射为 0）时：依次在该字体的 `fallback` 列表与默认字体中查找，取第一个含该字形的字体（宽度、绘制都用它），并给出 `font-missing-glyph` 告警；都没有时用主字体的 .notdef。
- 上升/下降高度取 `hhea` 表的 ascender / |descender|（记为 asc、desc，单位为字体单位），不使用 OS/2 typo 值。
- 字间距：`ls = letterSpacing × dpi / 25.4`（点，不取整），加在每个字符之后，行末字符除外。
- 行宽 = 行内各字符 advance 之和 + ls ×（字符数 − 1），行末空格不计入。

### 4.2 文本框
- 内边距 `p = d(padding)`；内框宽 `innerW = w − 2p`，内框高 `innerH = h − 2p`。
- 行高 `lh = lineHeight × s`（点，不取整；lineHeight 缺省 1.2）。
- 换行符：`\r\n` 与 `\r` 统一为 `\n`；制表符替换为空格。

### 4.3 断行（overflow = wrap / shrink）
1. 按 `\n` 切成段落，每段独立断行；空段落产生一个空行。
2. 把段落切成单元：
   - **CJK 单元**：下列范围内的每个字符各自为一个单元：U+1100–11FF、U+2E80–2FDF、U+2FF0–303F（含全角空格与中文标点）、U+3040–31FF、U+3400–4DBF、U+4E00–9FFF、U+A960–A97F、U+AC00–D7FF、U+F900–FAFF、U+FE10–FE1F、U+FE30–FE4F、U+FF00–FFEF、U+20000–3FFFF，以及标点 U+2014 —、U+2018 ‘、U+2019 ’、U+201C “、U+201D ”、U+2026 …；
   - **空格单元**：U+0020；
   - **词单元**：其余字符的最长连续串（英文单词、数字、`SO2026`、`A-12` 等）。
3. 贪心排布：依次把单元加入当前行，若加入后行宽 ≤ innerW + 0.01 则加入；否则在该单元前断行。附加规则：
   - 新行（段落首行除外）开头的空格单元丢弃；
   - **行首禁则**：下列字符不能出现在行首；放不下时仍挂在当前行末尾（允许超出 innerW）：`!),.:;?]}%·、。，．：；？！）］｝」』】〉》〕〗”’…‥～—–`；
   - **行尾禁则**：断行时若当前行最后一个单元是下列字符之一且当前行不止这一个单元，把它移到下一行：`([{（［｛「『【〈《〔〖“‘`；
   - 单个词单元比 innerW 还宽时，在新行上按字符拆分：每行放尽可能多的字符（至少 1 个）。
4. 保留的行数 = `max(1, floor((innerH + 0.01) / lh))`，超出的行丢弃并给出 `text-overflow` 告警；若设置了 `maxLines` 且行数超过 maxLines，保留前 maxLines 行，最后一行按 §4.5 加省略号。

### 4.4 其他溢出模式
- **ellipsis**：段落中的 `\n` 替换为空格，作为单行：行宽 ≤ innerW 时原样；否则取最长的前缀 k（按码点），使「前缀去掉行末空格 + `…`」的行宽 ≤ innerW。
- **clip**：段落中的 `\n` 替换为空格，作为单行，不换行，超出部分被外框裁掉。
- **shrink**：字号从 `size` 开始，每次减 0.5pt，直到 `minFontSize`（缺省 6；若大于 size 则只试 size）。每个字号按 §4.3 断行（不丢行），满足「行数 × lh ≤ innerH + 0.01、每行行宽 ≤ innerW + 0.01、行数 ≤ maxLines（若设置）」即采用；都不满足时用 minFontSize 并按 wrap 处理。

### 4.5 省略号
- 省略号字符为 U+2026 `…`。给某一行加省略号：若「行文本 + …」的行宽 ≤ innerW 则直接追加；否则从行尾逐个删去码点（并去掉行末空格），直到放得下为止。

### 4.6 行位置
- 保留下来的行数为 n，块高 `blockH = n × lh`。块的上边缘 `offY`：top → `p`；middle → `p + (innerH − blockH) / 2`；bottom → `p + innerH − blockH`（可以为负）。
- 第 i 行（从 0 开始）的基线：`baseline_i = round(offY + i × lh + (lh − (asc + desc) × s / unitsPerEm) / 2 + asc × s / unitsPerEm)`，相对文本框上边。
- 行起点 x（相对文本框左边）：left → `p`；center → `round(p + (innerW − width) / 2)`；right → `round(p + innerW − width)`；justify → `p`。
- **两端对齐**：除段落最后一行外，若该行字符数 c > 1，每个字符之后额外增加 `extraSpacing = (innerW − width) / (c − 1)`；段落最后一行按左对齐。
- `round` 为四舍五入（0.5 远离 0）。

### 4.7 字形栅格化
- 画笔从 (行起点 x, baseline) 开始，x 不取整；每画一个字形，画笔前进 advance + ls (+ extraSpacing)。
- 字形轮廓（TrueType 二次 / CFF 三次曲线）按非零环绕规则填充，计算每像素覆盖率；**覆盖率 ≥ 0.5 为黑**。不做 hinting。
- 下划线：`y = baseline + max(1, round(s × 0.1))`，粗细 `t = max(1, round(s × 0.06))`，从行起点画到行起点 + 行宽，向下加粗。删除线：`y = baseline − round(asc × s / unitsPerEm × 0.3)`，粗细同下划线。
- 反白（reverse）：整个元素框为黑，字形、下划线、删除线像素为白。

## 5. 一维条码

- 模块宽 `m = max(1, d(moduleWidth))`（缺省 0.25mm → 2 点）。所有条/空宽度都是 m 的整数倍（Code39 宽单元见下）。
- 静区：`quietZone = true` 时左右各 10m（计入条码总宽），否则 0。
- 条码总宽 `W = 2 × quiet + Σ bars`。水平位置（相对外框左边）：left → 0；center → `floor((w − W) / 2)`；right → `w − W`。W > w 时给出 `barcode-overflow` 告警，条码仍完整绘制。
- 人眼可读文字（HRI，`humanReadable.show` 缺省 true）：字体缺省为默认字体 8pt；文字区高度 `hriH = round(1.2 × s_hri)`，与条的间距 `g = d(gap)`（缺省 0.5mm）。文字框与条码同宽（W，含静区）、单行、居中、clip 模式，按 §4 排版（vAlign = middle）。
  - position = bottom：条在上（从外框上边开始），文字框 y = 条底 + g；
  - position = top：文字框在外框上边，条从 `hriH + g` 开始。
- 条高：给了 `barHeight` 则为 `max(1, d(barHeight))`；否则为 `h − (hriH + g)`（无 HRI 时为 h），至少 1 点。
- HRI 文本：code128 / code39 为原始内容（不含 `*`）；ean13 为 13 位、ean8 为 8 位、upca 为 12 位（含校验位）。1.0 不画加长护线。

### 5.1 Code128
- 只接受 ASCII 0–127（1.0 不支持 FNC 与扩展字符），否则报错。
- **最短编码**：以「符号字符个数」为代价做动态规划，状态 = (位置 i, 当前子集 S ∈ {A, B, C})：
  - C 子集：i、i+1 都是数字时，可消耗 2 个字符，代价 +1；
  - A 子集：字符 0–95 可消耗 1 个，代价 +1；B 子集：字符 32–127 可消耗 1 个，代价 +1；
  - 切换子集（Code A/B/C 码字）代价 +1；不使用 SHIFT。
  - 起始码字计入代价 1，可直接选任一子集。
- **确定的选择顺序**（保证双端输出一致）：先倒序求出每个状态到结尾的最小剩余代价；正向生成时，起始子集按 C、B、A 的顺序取第一个达到最小代价者；之后每一步，若「在当前子集消耗字符」能保持最优则消耗，否则按 C、B、A 的顺序切换到第一个能保持最优的子集。
- 校验字符 = (起始值 + Σ 位置 × 码值) mod 103，位置从 1 开始。终止符 2331112。

### 5.2 Code39
- 字符集 `0-9 A-Z - . 空格 $ / + %`；小写字母先转大写；其他字符报错。首尾自动加 `*`。
- 窄单元 = m，宽单元 = `max(m + 1, round(ratio × m))`（ratio 缺省 2.5）；字符之间用一个窄空分隔。
- `checksum = true` 时附加 Mod43 校验字符。

### 5.3 EAN-13 / EAN-8 / UPC-A
- EAN-13：12 位时补校验位，13 位时校验（错误即报错）；EAN-8：7/8 位；UPC-A：11/12 位，按「前导 0 的 EAN-13」编码。只允许数字。
- 校验位：从右往左（不含校验位）奇数位权重 3、偶数位权重 1，`(10 − sum mod 10) mod 10`。
- 编码表与左手奇偶表按 ISO/IEC 15420。

## 6. 二维码（QR）

- 按 ISO/IEC 18004 编码：模式自动选择（纯数字 → 数字模式；仅含字母数字模式字符集 → 字母数字模式；否则 UTF-8 字节模式，不加 ECI）；版本取能容纳内容的最小版本；掩码按标准罚分规则选最小者。
- `version` 指定的值大于自动版本时，1.0 渲染端仍用自动版本，并给出 `feature-unsupported` 告警；`encoding: gbk` 同理按 UTF-8 处理并告警。
- 模块尺寸：给了 `moduleSize` 则 `md = max(1, d(moduleSize))`；否则 `md = max(1, floor(min(w, h) / (size + 2 × quietZone)))`。
- 总边长 `T = (size + 2 × quietZone) × md`，在外框内居中：偏移 `floor((w − T) / 2)`、`floor((h − T) / 2)`；T 大于外框时偏移取 0 并告警 `barcode-overflow`。

## 7. 线条与矩形

### 7.1 线条
- 起点 `(d(x), d(y))`，终点 `(d(x + x2), d(y + y2))`（x、y 为绝对坐标），线宽 `t = max(1, d(thickness))`。
- 水平线（起止 y 相同）：覆盖 x ∈ [min, max)、y ∈ [y0, y0 + t)；竖直线同理向右加粗；长度为 0 时画 t×t 的点。
- 斜线：以起止点连线为中心线、宽 t 的四边形，按覆盖率 ≥ 0.5 填充。
- 虚线：`dash`（mm）给定时 on/off = `max(1, d(dash[0]))`、`max(1, d(dash[1]))`；缺省 dashed = `[max(2, 3t), max(2, 2t)]`，dotted = `[t, t]`。从起点开始先画 on 段，沿长度方向循环。
- 线条元素的外框（width/height）只用于设计器选择，渲染以 x2/y2 为准，不做外框裁剪。

### 7.2 矩形
- 边框宽 `b = borderWidth > 0 ? max(1, d(borderWidth)) : 0`（缺省 0.25mm），画在外框内侧；圆角半径 `r = d(radius)`。
- 像素判定用像素中心点：在「外框 + 半径 r 的圆角矩形」内且不在「向内缩 b、半径 max(0, r − b) 的圆角矩形」内 → 边框。
- fill：black → 整个圆角矩形为黑；white → 整个圆角矩形 cover 为白，再画边框；none → 只有边框。

## 8. 列表区域与分页

- 区域原点 (x, y)；表头高 `hh`、表尾高 `fh`（缺省 0），行高 `rh`。每页可容纳的行数 `rows = floor((height − hh − fh) / rh + 1e-9)`，为 0 时报错。
- 第 k 行（页内序号，从 0 开始）的原点：`(x, y + hh + k × rh)`（mm），行内子元素坐标相对行原点；表头子元素相对 (x, y)；表尾子元素相对 `(x, y + height − fh)`。
- 行内可用 `{{item.xxx}}`（item 为 itemAlias）与 `$index`（在整个列表中的序号，从 1 开始）；整个区域内可用 `$count`（列表总条数）。
- 分隔线（rowSeparator）：画在页内每一行（最后一行除外）的底部：从区域左边到右边，`y = d(行底) − t`，向下加粗 t 点。
- **truncate**：只显示前 `rows` 行；若列表条数大于 rows 且设置了 `truncateIndicator`，只显示前 rows − 1 行，最后一行位置显示提示文字（外框 = 该行、区域宽度；vAlign middle；ellipsis）。
- **paginate**：总页数 `pages = max(1, ceil(n / rows))`；多个 paginate 列表时取最大值；第 p 页显示第 (p − 1) × rows 起的 rows 条。表尾只在最后一页显示。
- 非列表元素每页重复；`showOn: firstPage` 只在第 1 页、`lastPage` 只在最后一页输出。`$page`（从 1 开始）、`$pages` 在整张标签中可用。

## 9. 图片

- 源：`asset:<id>`（取 `assets[id].data` 或 `.url`）、`data:` URL、http(s) URL（由打印端下载，受超时、大小与域名限制）。加载失败给出 `image-load-failed` 告警并跳过该元素（严格模式下报错）。
- 解码后先合成到白底（非预乘 8 位分量 c 与 alpha a）：`c' = (c × a + 255 × (255 − a) + 127) / 255`（整除），再转灰度：`Y = (299 R' + 587 G' + 114 B' + 500) / 1000`（8 位整数，整除）。`invert = true` 时 `Y = 255 − Y`。
- 适配（目标尺寸 dw×dh，在外框内居中，偏移 `floor((w − dw) / 2)`、`floor((h − dh) / 2)`）：
  - contain：`k = min(w / iw, h / ih)`，`dw = max(1, round(iw × k))`，`dh = max(1, round(ih × k))`；
  - cover：`k = max(w / iw, h / ih)`，同上，再裁剪到外框；
  - fill：dw = w，dh = h；
  - none：dw = iw，dh = ih（1 像素 = 1 点），超出部分裁掉。
- 缩放用双线性插值。缩放并裁剪到可见区域后再二值化（阈值 T = `props.threshold` ?? `printProfile.threshold` ?? 128）：
  - none：`Y < T` → 黑；
  - floyd-steinberg：从上到下、每行从左到右；`old = Y + 累积误差`，`new = old < T ? 0 : 255`，`err = old − new`，向右、左下、下、右下分别加 `trunc(err × 7 / 16)`、`trunc(err × 3 / 16)`、`trunc(err × 5 / 16)`、`trunc(err × 1 / 16)`（整数运算，向 0 取整）；
  - ordered：8×8 Bayer 矩阵 M（0–63），`Y < M[y mod 8][x mod 8] × 4 + 2 + (T − 128)` → 黑。

## 10. 输出

- 渲染结果为每张标签一张 widthDots × heightDots 的 1-bit 位图（内部 1 = 黑），以及 IR（`spec/schema/ir-1.0.json`）。
- 输出只依赖 DPI 与标签尺寸，不包含任何打印机信息；位图极性、原点偏移等由打印机配置档在编码阶段处理。
- 一致性判定（M6）：IR 中文字的 `lines`（换行结果、行起点、基线）与各 op 的外框必须完全一致；位图像素差异 < 0.5%。

## 附：规则与样例对照
| 规则 | 样例 |
|---|---|
| §1 取整、§7 线条矩形、§3 旋转 | `elements-60x40`、`calib-60x40` |
| §4 文字（断行、禁则、省略号、缩字号、clip、对齐、字间距、装饰线、显式换行、小字） | `text-60x40`、`order-60x40`、`product-60x40` |
| §5 一维条码、§6 QR | `barcodes-60x40`、`order-60x40`、`product-60x40` |
| §8 列表与分页 | `order-70x100`（2 / 7 / 20 条数据 → 1 / 1 / 3 张）、`order-60x40`（`data-multi.json` 截断提示） |
| §9 图片三种二值化 | `elements-60x40`、`product-60x40` |
