# 排版与栅格化规范 v1.0（P0）

> 适用于模板 Schema 1.x。Go SDK（打印输出的唯一来源）与 TypeScript 设计器预览都必须按本规范实现；规则以本文为准，实现与本文不一致时视为实现缺陷。每条规则都由 `spec/fixtures/` 中的样例覆盖（见文末对照表）。

## 1. 单位与取整

- 模板单位为毫米（mm）；目标 DPI 取 `printProfile.dpi`（缺省 203）。
- **mm → 点**：`d(v) = round(v × dpi / 25.4)`。所有「取整到整数点」都用这个函数。
- **round** 在本文中一律指四舍五入、0.5 远离 0（Go `math.Round`；JS `Math.sign(v) × Math.round(Math.abs(v))`，非负数时等于 `Math.round`）。`floor` / `ceil` / `trunc` 按字面含义。
- 标签尺寸：`widthDots = d(page.width)`，`heightDots = d(page.height)`。203 DPI 下 60×40mm = 480×320 点，70×100mm = 559×799 点（70 × 203 / 25.4 = 559.45…）。
- **浮点约定**：未特别说明的计算都用 IEEE-754 双精度，按公式书写的顺序逐步求值（`a × b / c` 即 `(a × b) / c`）；不得用融合乘加（FMA）或改变运算顺序的优化。§4.7、§7.1 的覆盖率计算按规定使用单精度。这样 Go 与 JS 能逐位得到同样的中间值。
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
- 元素内容一律裁剪到元素外框（条码、二维码溢出时例外：按实际尺寸绘制并给出 `barcode-overflow` 告警，再裁剪到标签边界）。纵向排列中的外框是 §8A 排好后的外框。

## 3. 旋转

- `rotation` ∈ {0, 90, 180, 270}，绕元素外框中心**顺时针**旋转；`width/height` 为旋转前尺寸。线条（§7.1）与列表区域忽略 rotation。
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
- **行宽** `width(t)`：先去掉 t 的行末空格（U+0020）得到 t'，t' 为空时为 0；否则 = t' 各字符 advance 按顺序累加之和 + ls ×（t' 的字符数 − 1）。本文所有「行宽」都按此计算，所有溢出模式一致。
- 缺字告警 `font-missing-glyph` 对每个缺失字符只报一次；空格不报。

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
3. 贪心排布。「放得下」指 `width(段落中从当前行第一个单元起到候选单元末尾的子串) ≤ innerW + 0.01`（子串含中间的空格，行末空格按 §4.1 不计）。依次处理每个单元 u：
   - **当前行为空**：u 是空格且本段已经输出过行 → 丢弃 u；否则把 u「放到新行」（见下）。段落开头的空格因此保留在首行。
   - **放得下** → 加入当前行。
   - **行首禁则**：u 的**第一个字符**属于 `!),.:;?]}%·、。，．：；？！）］｝」』】〉》〕〗”’…‥～—–` → 仍加入当前行（允许超出 innerW）。
   - 否则断行：
     1. **行尾禁则**：当前行不止一个单元、且最后一个单元是单个字符并属于 `([{（［｛「『【〈《〔〖“‘` 时，把它从当前行移出，作为下一行的前缀；
     2. 输出当前行（从其第一个单元起到最后一个单元末尾）；
     3. u 是空格且没有前缀 → 丢弃 u，下一行为空；否则把「前缀 + u」放到新行。
   - **放到新行**（前缀可为空）：若 u 是词单元且「前缀 + u」放不下，按字符拆分：从前缀起点开始，逐个字符扩展，若当前片段非空且再加一个字符后放不下，就输出当前片段为一行、从这个字符重新开始；最后剩下的片段成为当前行（作为一个词单元，后面还能接其他单元）。拆分时不再做禁则处理。其他情况下当前行 = 前缀 + u（单个 CJK 字符比 innerW 还宽时独占一行）。
   - 段落结束：当前行非空则输出；整段没有输出任何行时（空段落）输出一个空行。
   - 每一行都记住「是否是段落最后一行」，供两端对齐使用（§4.6），截断与省略号不改变这个标记。
4. 输出前每行文本去掉行末空格（IR 的 `lines[].text` 不含行末空格；行首空格保留）。

### 4.4 截断（wrap 以及 shrink 失败时）
对 §4.3 的断行结果依次执行：
1. 设置了 `maxLines` 且行数 > maxLines：保留前 maxLines 行，最后一行按 §4.5 加省略号（不论后面的行是否放得下，都加）；
2. 保留的行数 `rows = max(1, floor((innerH + 0.01) / lh))`；行数 > rows 时丢弃多余的行（**不加**省略号）并给出 `text-overflow` 告警。

### 4.5 其他溢出模式
- **ellipsis**：文本中的 `\n` 替换为空格，作为单行 L（共 n 个码点）。`width(L) ≤ innerW` 时原样；否则二分查找：`lo = 0, hi = n, best = "…"`；`lo ≤ hi` 时 `k = floor((lo + hi) / 2)`，候选 = L 的前 k 个码点去掉行末空格 + `…`，`width(候选) ≤ innerW` 则 `best = 候选, lo = k + 1`，否则 `hi = k − 1`。结果为 best（字间距为负时宽度可能不单调，必须按此二分过程求值）。
- **clip**：文本中的 `\n` 替换为空格，作为单行，不换行；超出部分被外框裁掉。行宽同样不含行末空格。
- **shrink**：第 k 次（k = 0, 1, …）试字号 `size − 0.5 × k`；k > 0 且字号 < minFontSize − 1e-9 时停止（minFontSize 缺省 6）；若 minFontSize > size，只试 k = 0。每个字号按 §4.3 断行（不丢行），满足「行数 × lh ≤ innerH + 0.01、每行行宽 ≤ innerW + 0.01、行数 ≤ maxLines（若设置）」即采用。都不满足时：字号取 `min(size, minFontSize)`，断行后按 §4.4 截断，并且**一定**给出一次 `text-overflow` 告警（即使截断时没有丢行，例如只因 maxLines 不满足）。
- 每个文本元素最多给出一次 `text-overflow` 告警。

### 4.5.1 省略号
- 省略号字符为 U+2026 `…`。给某一行 t 加省略号：令 c = t；循环：候选 = c 去掉行末空格 + `…`；`width(候选) ≤ innerW` 或 c 为空时取候选结束，否则删去 c 的最后一个码点。
- 省略号相关的比较都是 `≤ innerW`，**不加** 0.01 容差（与断行的 `innerW + 0.01` 不同）。

### 4.6 行位置
- 保留下来的行数为 n，`lh = lineHeight × s`，块高 `blockH = n × lh`。块的上边缘 `offY`：top → `p`；middle → `p + (innerH − blockH) / 2`；bottom → `(p + innerH) − blockH`（可以为负）。
- `A = asc × s / unitsPerEm`、`D = desc × s / unitsPerEm`（先乘后除）。第 i 行（从 0 开始）的基线：`baseline_i = round(((offY + i × lh) + (lh − (A + D)) / 2) + A)`，相对文本框上边。
- 行起点 x（相对文本框左边）：left → `p`；center → `round(p + (innerW − width) / 2)`；right → `round((p + innerW) − width)`；justify → `p`。
- **两端对齐**：该行不是段落最后一行（按 §4.3 记录的标记，ellipsis/maxLines 截断后的行沿用原标记）且字符数 c > 1（去掉行末空格后）时，每个字符之后额外增加 `extraSpacing = (innerW − width) / (c − 1)`；否则按左对齐、extraSpacing = 0。

### 4.7 字形栅格化
- 以文本框左上角为原点。画笔 `pen` 从行起点 x 开始（不取整）；对行内每个字符：不是空格时在 (pen, baseline) 画字形，然后 `pen = pen + ((advance + ls) + extraSpacing)`。
- 字形轮廓取自字体的原始轮廓（字体单位，TrueType 二次 / CFF 三次曲线，y 向上），不做 hinting。轮廓点 (x, y) 映射为 `X = pen + x × k`、`Y = baseline − y × k`，`k = s / unitsPerEm`；合成斜体再做 `X = X + 0.2 × (baseline − Y)`。
- **覆盖率栅格化**（与 golang.org/x/image/vector 的浮点路径逐步相同；参考实现 Go `internal/raster`、TS `render/rasterizer.ts`）：
  - 每个字形单独栅格化。网格原点 `(gx, gy) = (floor(minX), floor(minY))`，尺寸 `(ceil(maxX) − gx + 1) × (ceil(maxY) − gy + 1)`，min/max 取映射后所有轮廓点（含控制点）；坐标减去网格原点后转为单精度。
  - 二次 / 三次曲线按 vector 的规则细分为直线：`devsq` ≥ 0.333 时分 `n = 1 + floor(sqrt(sqrt(3 × devsq)))` 段（三次曲线取两组控制点 devsq 的较大者），t 每次加 `1/n`（单精度），用 de Casteljau 插值；直线按 vector 的面积累加算法写入单精度缓冲区；每条轮廓结束时自动闭合。
  - 覆盖率 = 按行优先顺序对缓冲区做前缀和后取绝对值，上限 1（非零环绕近似）；**覆盖率 ≥ 0.5 为黑**。字形之间按「或」合并。
  - 所有单精度运算每一步都舍入到单精度（JS 用 `Math.fround`，Go 每个乘积显式转换为 float32 以免被编译成 FMA）。
- 下划线：`y = baseline + max(1, round(s × 0.1))`，粗细 `t = max(1, round(s × 0.06))`，x 从行起点到 `行起点 + round(width)`（width 为 §4.1 的行宽，**不含** extraSpacing，两端对齐时下划线长度也按此），向下加粗。删除线：`y = baseline − round(asc × s / unitsPerEm × 0.3)`，粗细与 x 范围同下划线。
- 字形、下划线、删除线都裁剪到文本框。
- 反白（reverse）：整个元素框为黑，字形、下划线、删除线像素为白。

## 5. 一维条码

- 模块宽 `m = max(1, d(moduleWidth))`（缺省 0.25mm → 2 点）。所有条/空宽度都是 m 的整数倍（Code39 宽单元见下）。
- 静区：`quietZone = true` 时左右各 10m（计入条码总宽），否则 0。
- 条码总宽 `W = 2 × quiet + Σ bars`。水平位置（相对外框左边）：left → 0；center → `floor((w − W) / 2)`；right → `w − W`。W > w 时给出 `barcode-overflow` 告警，条码仍完整绘制。
- 人眼可读文字（HRI，`humanReadable.show` 缺省 true）：字体缺省为默认字体 8pt；文字区高度 `hriH = round(1.2 × s_hri)`，其中 `s_hri = sizePt × dpi / 72` 先算出（即 `round(1.2 × ((sizePt × dpi) / 72))`，不能写成 `1.2 × sizePt × dpi / 72`），与条的间距 `g = d(gap)`（缺省 0.5mm）。文字框与条码同宽（W，含静区）、单行、居中、clip 模式，按 §4 排版（vAlign = middle）。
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

- 按 ISO/IEC 18004 编码：模式自动选择（纯数字 → 数字模式；仅含字母数字模式字符集 → 字母数字模式；否则 UTF-8 字节模式，不加 ECI）；版本取能容纳内容的最小版本。
- **掩码**：对 8 种掩码分别生成**完整符号**（已写入该掩码对应的格式信息，版本 ≥ 7 时含版本信息），按下列罚分求和，取罚分最小者；并列时取编号小的。选定的掩码写入 IR 的 `mask`。
  - N1：每行、每列中长度 ≥ 5 的同色连续段，每段罚 `3 + (长度 − 5)`；
  - N2：每个同色 2×2 方块（可重叠计数）罚 3；
  - N3：每行、每列中每出现一次 11 模块序列 `10111010000` 或 `00001011101`（1 = 深色，只在符号内部查找，不把静区算进去），罚 40；
  - N4：dark 为深色模块数、total 为模块总数，罚 `10 × floor(|20 × dark − 10 × total| / total)`。
  - 说明：与 Go 端使用的 boombuler/barcode 的结果一致（Go 端另有独立实现的罚分函数做校验）。node-qrcode 的 N4 写成 `10 × |ceil(百分比 / 5) − 10|`，与此不同，会选出不同的掩码；JS 端应按本节自行对 8 个掩码打分（node-qrcode 可用 `maskPattern` 选项生成指定掩码的符号）。
- `version` 指定的值大于自动版本时，1.0 渲染端仍用自动版本，并给出 `feature-unsupported` 告警；`encoding: gbk` 同理按 UTF-8 处理并告警。
- 模块尺寸：给了 `moduleSize` 则 `md = max(1, d(moduleSize))`；否则 `md = max(1, floor(min(w, h) / (size + 2 × quietZone)))`。
- 总边长 `T = (size + 2 × quietZone) × md`，在外框内居中：偏移 `floor((w − T) / 2)`、`floor((h − T) / 2)`；T 大于外框时偏移取 0 并告警 `barcode-overflow`。

## 7. 线条与矩形

### 7.1 线条
- 起点 `(d(x), d(y))`，终点 `(d(x + x2), d(y + y2))`（x、y 为绝对坐标），线宽 `t = max(1, d(thickness))`。
- 水平线（起止 y 相同）：覆盖 x ∈ [min, max)、y ∈ [y0, y0 + t)；竖直线同理向右加粗；长度为 0 时画 t×t 的点。
- 虚线：只有 style 为 dashed 或 dotted 时才有 on/off（IR 的 `dashDots`）；style = solid（缺省）时忽略 `dash`，画实线。`dash`（mm）给定时 on/off = `max(1, d(dash[0]))`、`max(1, d(dash[1]))`；否则 dashed = `[max(2, 3t), max(2, 2t)]`，dotted = `[t, t]`。
- 水平 / 竖直虚线：沿长度方向的第 i 个点（从起点开始，i = 0, 1, …）在 `i mod (on + off) < on` 时画。
- 斜线：`(sx, sy)`、`(ex, ey)` 为起止点，`L = sqrt(dx × dx + dy × dy)`（dx、dy 为整数差；不要用 `hypot`，它的结果可能差 1 ulp），`(ux, uy) = ((ex − sx) / L, (ey − sy) / L)`，法向半宽 `(nx, ny) = ((−uy × t) / 2, (ux × t) / 2)`。
  - 网格：`half = t / 2 + 1`，`bx = floor(min(sx, ex) − half)`、`by = floor(min(sy, ey) − half)`，宽 `ceil(max(sx, ex) + half) − bx`、高 `ceil(max(sy, ey) + half) − by`。
  - 一段 [a, b]（沿中心线的距离）是四边形 `A + n, C + n, C − n, A − n`，其中 `A = (sx + ux × a − bx, sy + uy × a − by)`、`C` 同理取 b；用 §4.7 的覆盖率栅格化（单精度）在上述网格中填充，覆盖率 ≥ 0.5 为黑。
  - 实线为一段 [0, L]；虚线从 a = 0 开始，每段 `[a, min(L, a + on)]`，`a += on + off`，直到 a ≥ L。**每段单独栅格化**再合并（不是一个多边形）。
- **线条忽略 rotation**：方向完全由 x2/y2 决定；IR 的 line op 不带 rotation / frame。
- 线条元素的外框（width/height）只用于设计器选择，渲染以 x2/y2 为准，不做外框裁剪。

### 7.2 矩形
- 边框宽 `b = borderWidth > 0 ? max(1, d(borderWidth)) : 0`（缺省 0.25mm），画在外框内侧；圆角半径 `r = max(0, min(d(radius), floor(min(w, h) / 2)))`（w、h 为外框点数），IR 的 `radiusDots` 记录的就是这个限制后的 r。
- 圆角矩形判定：点 (px, py) 在 [x0, x1] × [y0, y1] 内；r > 0 时把它夹到四角圆心所在的内矩形 `[x0 + r, x1 − r] × [y0 + r, y1 − r]` 得 (cx, cy)，要求 `(px − cx)² + (py − cy)² ≤ r²`。
- 像素判定用像素中心点：在「外框 + 半径 r 的圆角矩形」内且不在「向内缩 b、半径 max(0, r − b) 的圆角矩形」内 → 边框。
- fill：black → 整个圆角矩形为黑；white → 整个圆角矩形 cover 为白，再画边框；none → 只有边框。

## 8. 列表区域与分页

- 区域原点 (x, y)；表头高 `hh`、表尾高 `fh`（缺省 0），行高 `rh`。每页可容纳的行数 `rows = floor((height − hh − fh) / rh + 1e-9)`，为 0 时报错。
- 第 k 行（页内序号，从 0 开始）的原点：`(x, y + hh + k × rh)`（mm），行内子元素坐标相对行原点；表头子元素相对 (x, y)；表尾子元素相对 `(x, y + height − fh)`。
- 行内可用 `{{item.xxx}}`（item 为 itemAlias）与 `$index`（在整个列表中的序号，从 1 开始）；整个区域内可用 `$count`（列表总条数）。
- 分隔线（rowSeparator）：画在页内每个已显示的数据行的底部，但页内最后一个可见行（有截断提示时为提示行）的下面不画。线宽 `t = max(1, d(thickness ?? 0.125))`，从 `d(区域左边)` 到 `d(区域左边 + width)`，`y = d(行底) − t`，向下加粗 t 点；行底 = `(y + hh + k × rh) + rh`（mm）。style / dashDots 按 §7.1。
- **truncate**：只显示前 `rows` 行；若列表条数大于 rows 且设置了 `truncateIndicator`，只显示前 rows − 1 行，最后一行位置显示提示文字（外框 = 该行、区域宽度；vAlign middle；ellipsis；IR text op 的 `role = "truncate-indicator"`，字体信息与普通文本 op 相同，含 `sha256`）。
- **IR 顺序**：表头的 op → 依次每一行「该行子元素的 op，紧接着该行的分隔线」→ 截断提示 → 表尾的 op。
- **paginate**：总页数 `pages = max(1, ceil(n / rows))`；多个 paginate 列表时取最大值；第 p 页显示第 (p − 1) × rows 起的 rows 条。表尾只在最后一页显示。
- 非列表元素每页重复；`showOn: firstPage` 只在第 1 页、`lastPage` 只在最后一页输出。`$page`（从 1 开始）、`$pages` 在整张标签中可用。

## 8A. 纵向排列（stack）

单位：除特别说明外都是**点**（整数），由 §1 的取整得到。整个算法只做整数平移和文本行数计算，保证 Go 与 TS 逐位一致。

### 8A.1 容器
- 容器外框 `S = (x0, y0, x1, y1)` 按 §1 由容器的 x/y/width/height 计算；`S.y1` 是底线。
- 容器本身不输出任何 op。容器的 `hidden`、`printable`、`visibleIf`、`showOn` 作用于整个容器。
- 容器忽略 `rotation`，非 0 时给出 `feature-unsupported` 告警（与列表区域相同）。
- 每页独立计算（`showOn`、`$page`、`$pages` 会影响子元素是否显示）。

### 8A.2 子元素的设计外框
- 子元素 i 的设计外框 `F_i` = 按 §1 对（容器原点 + 子元素 x/y，width，height）取整。
- `rotation` 为 90 或 270 的子元素，`F_i` 取 §3 旋转后的外框；180 不变。
- 线条的元素外框只用于设计器选择（§7.1），与实际画出的位置可能不同（向上画的线、零高度线），所以线条的纵向范围按 §7.1 **实际覆盖**计算：
  - 水平线与长度为 0 的点：`[Y, Y + t)`，Y 为起点纵坐标；
  - 竖直线：`[min(Y1, Y2), max(Y1, Y2))`；
  - 斜线：§7.1 网格的 `[by, by + 高)`。
  横向范围不参与排列。这样贴在底线上的线条也能正确判为越线。

### 8A.3 分带（处理并排的子元素）
- 子元素按 `F_i.top` 升序排列，相同时按 `elements` 数组顺序。
- 依次扫描：当前带的设计范围为 `[bt, bb]`。下一个子元素若 `F.top < bb`，并入当前带，`bb = max(bb, F.bottom)`；否则开新带。
- 带 k 的前导间距 `lead_k = bt_k − bb_{k−1}`，第一带为 `lead_0 = bt_0 − S.y0`。新带的条件保证 `lead_k ≥ 0`（k ≥ 1）；`lead_0` 可以为负（子元素放在容器上边之外），照算即可。
- 分带只依赖设计坐标，与数据无关。

### 8A.4 收起
子元素满足任一条件即"收起"（不输出、不占位置）：
- `hidden = true`；
- `visibleIf` 为假（无法解析时按现有规则视为显示并告警）；
- `showOn` 与当前页不符；
- 内容为空：
  - text：绑定后的文本去掉空格、制表符、换行（U+0020、U+0009、U+000A、U+000D）后为空串；
  - image：绑定后的 `src` 为空串；
  - barcode / qrcode：绑定后的内容为空串（在容器内收起，不报 `barcode-invalid`）；
  - line、rect 不按内容收起。

`printable = false` 的子元素**不收起**：照常占位、参与排列，只是不输出 op，这样设计器画布与打印版面一致。

一个带内全部子元素都收起时，整带连同它的 `lead_k` 一起移除。

### 8A.5 放置
```
cursor = S.y0
对每个未被移除的带 k（按顺序）：
  top_k = cursor + lead_k
  dy_k  = top_k − bt_k                     // 本带的整体下移量（点，可为负：前面有带收起时）
  对带内每个未收起的子元素 i：
    childTop = F_i.top + dy_k
    h_i      = 实际高度（§8A.6、§8A.7）
    childBottom = childTop + h_i
  bb'_k  = 带内未收起子元素 childBottom 的最大值
  cursor = bb'_k
```
- 带的底边取未收起子元素的实际底边，所以带里最高的子元素收起后，带会变矮。
- 子元素的 x 坐标不变。

### 8A.6 文本长高
满足以下全部条件的 text 子元素会长高，其他子元素的高度 = 设计高度 `F_i.h`：
- `overflow` 为 `wrap` 或 `shrink`（`ellipsis`、`clip` 本来就是单行）；
- `rotation = 0`。

长高的原则：**框按"超出设计容量的行数 × 行高"整行长高**。这样不论垂直对齐是 top、middle 还是 bottom，首行位置都基本不变，后面的元素每多一行就下移一个行高。

计算：
1. 用声明字号按 §4.3 断行（不截断），得到行数 n；设置了 `maxLines` 时 `n = min(n, maxLines)`。
2. `lh = lineHeight × s`，`p = d(padding)`，`rows(h) = max(1, floor(((h − 2p) + 0.01) / lh))`（§4.4 的公式）；设计容量 `r0 = rows(F_i.h)`。
3. `n ≤ r0` 时 `h = F_i.h`，不长高。
4. 否则：
   - `h1 = F_i.h + ceil((n − r0) × lh)`（整行长高）；
   - `need = ceil(((n × lh) − 0.01) + 2 × p)`，若 `rows(need) < n` 则 `need = need + 1`（保证放得下，主要用于设计高度不足一行的框）；
   - `h = max(h1, need)`。

### 8A.7 底线
对每个未收起的子元素，`avail = S.y1 − childTop`：
- `rotation = 0` 的 text（无论是否长高）：`h' = min(h, avail)`。`h' < h` 时记一次越线。`avail < 1` 时该子元素不输出，记一次越线。之后按 §4 用外框 `(F_i.x0, childTop, F_i.w, h')` 排版，由它自己的 `overflow` 处理放不下的内容（wrap 按 §4.4 丢行并告警 `text-overflow`，shrink 先在 h' 内缩字号，ellipsis / clip 照常）。
- 其他类型，以及 `rotation ≠ 0` 的 text：`childTop + F_i.h > S.y1` 时该子元素**不输出**，记一次越线（条码、二维码只剩半截没有意义，所以整个不打）。旋转的文字是先在未旋转的框里排版再绕中心转（§3），把可见高度截短会改变断行和旋转中心，所以也按整体处理。
- 参与 §8A.5 带底边计算的高度：输出的 text 用 `h'`；越线不输出的子元素用 `max(0, min(h, avail))`（h 为它本来的高度）。这样一旦有子元素越线，带底边就到达底线，后面的带也都越线、不输出。同一带内没越线的其他子元素照常输出。
- 因越线而不输出的子元素（printable 不为 false）仍要绑定其内容：绑定出错时与顶层元素相同处理（Go 返回错误，设计器记为该元素的错误）；printable = false 的子元素不报绑定错误，绑定失败时按设计高度。

### 8A.8 输出
- 子元素按容器 `elements` 的**数组顺序**输出 op（绘制顺序与排列顺序无关），整体位于容器在顶层 `elements` 中的位置。
- 每个子元素先按设计位置生成 op（text 的外框高度替换为 h'），再把 op 的所有纵坐标整体加 `dy_k`（含 `frame`、线条的 y1/y2、bitmap 的 y、cover 的 `clip`）。旋转子元素的 `frame` 同样平移。
- op 的 `elementId` 为子元素 id。IR Schema 不变。
- 一个容器在一页上发生过越线时，给出**一次**告警 `stack-overflow`（`elementId` = 容器 id），消息列出越线的子元素 id。子元素自身的告警（如 `text-overflow`）照常给出。

## 9. 图片

- 源：`asset:<id>`（取 `assets[id].data` 或 `.url`）、`data:` URL、http(s) URL（由打印端下载，受超时、大小与域名限制）。`data:` 只接受 `image/png`、`image/jpeg`、`image/webp`、`image/gif` 的 base64；SVG 与其他类型拒绝。加载失败给出 `image-load-failed` 告警并跳过该元素（严格模式下报错）。
- **解码**：忽略 ICC、gAMA、sRGB、cHRM 等色彩管理块，按文件中的原始分量解码（不预乘、不做伽马）。PNG 必须与此逐像素一致，包括隔行扫描（Adam7）。1/2/4 位灰度按 `sample × 255 / (2^d − 1)` 展开到 8 位，tRNS 与展开后的值比较；同样位深的调色板 PNG 用 PLTE 和 tRNS。真彩色（色彩类型 2 和 6）上的 PLTE 只是建议调色板，解码时忽略，不参与像素。PLTE 长度为 0、不是 3 的倍数、超过 256 项，或该块 CRC 错误时仍然报错，不能靠丢掉这块再解码。JPEG 以 Go `image/jpeg` 对基线 JPEG（SOF0）的解码为权威实现。设计器在用户上传 JPEG 时先按本节的灰度公式转成 8 位灰度 PNG 再存入资产，预览和打印都读这份 PNG，两端逐像素一致。外部导入的模板如果已经带有 JPEG，设计器预览只作近似；打印与 `expected*.png` 仍以 Go `image/jpeg` 为准。浏览器 canvas 不是一致性路径。GIF 以 Go `image/gif` 的 `Decode` 为准，只解第一帧：读完第一帧的图像数据就停止，后面的帧、截断和无法识别的块都不再读。输出尺寸是第一帧的宽和高，不是逻辑屏幕，帧相对屏幕的偏移不留边。帧必须完全落在逻辑屏幕内。LZW 码大于下一个待分配的码、未知扩展标签、图形控制块的块长度不是 4 或结尾字节不是 0，都是解码错误。连续的图形控制块里，后一块的透明标志为 0 时保留上一块记下的透明索引。透明索引超出调色板且小于 256 时，从调色板末尾到该索引的下标都当作透明；更远的下标是错误。没有调色板也是错误。这两种情况都不读取调色板以外的字节。注释（0xFE）按 GIF 的子块规则跳过。纯文本（0x01）先固定读 13 字节（含长度字节），再按子块跳过；长度不是 12 不能当成这块已经结束。应用程序扩展（0xFF）先读一个长度字节（0 不是子块结束），读完这段标识后再按子块跳过。
- 解码后先合成到白底。16 位取高 8 位，再按非预乘 8 位公式合成（分量 c 与 alpha a）：`c' = (c × a + 255 × (255 − a) + 127) / 255`（整除），再转灰度：`Y = (299 R' + 587 G' + 114 B' + 500) / 1000`（8 位整数，整除）。不把 16 位样本先做预乘再还原。`invert = true` 时在**缩放之前**对源图做 `Y = 255 − Y`。
- 源图像素数 `iw × ih` 用 64 位计算。超过 §11 的像素上限或单边超过 16384 时报错 `image-too-large`，不解码。缩放后的 `dw`、`dh` 也用 64 位计算；任一维度非有限或不小于 2³¹ 时报错 `image-too-large`。**只计算可见区域的像素**（公式按目标像素独立），不得按 `dw × dh` 分配缓冲区。
- 适配（目标尺寸 dw×dh，在外框内居中，偏移 `floor((w − dw) / 2)`、`floor((h − dh) / 2)`）：
  - contain：`k = min(w / iw, h / ih)`，`dw = max(1, round(iw × k))`，`dh = max(1, round(ih × k))`；
  - cover：`k = max(w / iw, h / ih)`，同上，再裁剪到外框；
  - fill：dw = w，dh = h；
  - none：dw = iw，dh = ih（1 像素 = 1 点），超出部分裁掉。
- **双线性缩放**（dw×dh 与 iw×ih 不同时；相同时不缩放）：对目标像素 (x, y)：
  - `sx = (x + 0.5) × (iw / dw) − 0.5`，夹到 [0, iw − 1]；`x0 = floor(sx)`，`x1 = min(x0 + 1, iw − 1)`，`fx = sx − x0`；y 方向同理（`sy`、`y0`、`y1`、`fy`）；
  - `top = g(x0, y0) × (1 − fx) + g(x1, y0) × fx`，`bot = g(x0, y1) × (1 − fx) + g(x1, y1) × fx`；
  - 结果 `round(top × (1 − fy) + bot × fy)`（双精度，round 见 §1）。
- **可见区域**：缩放后的图放在偏移 (ox, oy) 处，与外框求交得到可见区域；只有可见区域参与二值化，抖动的坐标原点（Floyd–Steinberg 的扫描起点、Bayer 的 x、y）是**可见区域的左上角**。IR 的 bitmap op 的 x/y/w/h 就是可见区域（页面坐标）；cover 模式另带 `clip` = 元素外框。
- 二值化（阈值 T = `props.threshold` ?? `printProfile.threshold` ?? 128；dither 缺省 floyd-steinberg）：
  - none：`Y < T` → 黑；
  - floyd-steinberg：从上到下、每行从左到右；`old = Y + 累积误差`，`new = old < T ? 0 : 255`，`err = old − new`，向右、左下、下、右下分别加 `trunc(err × 7 / 16)`、`trunc(err × 3 / 16)`、`trunc(err × 5 / 16)`、`trunc(err × 1 / 16)`（整数运算，向 0 取整）；
  - ordered：8×8 Bayer 矩阵 M（0–63），`Y < M[y mod 8][x mod 8] × 4 + 2 + (T − 128)` → 黑。

## 10. 输出

- 渲染结果为每张标签一张 widthDots × heightDots 的 1-bit 位图（内部 1 = 黑），以及 IR（`spec/schema/ir-1.0.json`）。
- 输出只依赖 DPI 与标签尺寸，不包含任何打印机信息；位图极性、原点偏移等由打印机配置档在编码阶段处理。
- IR 中的小数（`font.sizeDots`、`letterSpacingDots`、`lineHeightDots`、`lines[].width`、`lines[].extraSpacing`）输出计算得到的双精度原值，**不做取整**；JSON 序列化用最短往返表示（Go `encoding/json` 与 JS `JSON.stringify` 结果相同）。
- 一致性判定（M6）：按本文实现时，两端的 IR 应**完全相同**（op 顺序、外框、文字 lines 的换行结果 / 行起点 / 基线 / 行宽、条码 / 二维码参数含 `mask`、bitmap 数据），位图应逐像素相同。比较时省略值为 0 / false / 空串 / 空数组的字段视同缺省。验收门槛仍为：IR 外框与文字 lines 完全一致、位图像素差异 < 0.5%；超过 0 的差异都应当作缺陷排查。
- 基准：`spec/fixtures/*/expected*.ir.json` / `expected*.png` 由 Go 端生成（`$now = 2026-10-21T10:00:00+08:00`，字体为 `fonts/manifest.json` 中的字体文件），供 TS 端比对；见 `spec/README.md`。

## 11. 限额与告警

超限是**错误**（不渲染该作业），不是截断后继续。`dataBinding.copies` 的数字串不先夹到 MaxLabels：大于上限，或超出 int64 而无法用 64 位整数表示，都是 `limit-labels`（见 expression.md §6）。两端使用下表的默认值和告警码。Go 的错误变量是 `label.ErrLimitExceeded`（与 `printer.ErrLimitExceeded` 是同一个值），渲染层和打印层都用 `%w` 包装。

MaxLabels 可以按作业覆盖，但不能关掉。Go 的渲染限额、`printer.Options.MaxLabels` 和 `EncodeOptions.MaxLabels` 小于 1（0 或负数）时用默认 100。Web 的 `maxLabels` 在省略、小于 1，或不是安全整数（包括 0、负数、NaN、Infinity 和小数）时同样用默认 100。大于等于 1 的整数（Web 上为安全整数）按调用方给出的值比较，可以高于或低于 100。超过则整单 `limit-labels`，不留下已经排好的页。

| 限制 | 默认 | 超过时 |
|---|---|---|
| 作业标签数 MaxLabels（含每页份数，份数不先夹取） | 100 | 错误 `limit-labels` |
| 每个列表的行数 MaxRowsPerList | 200 | 错误 `limit-rows` |
| 单张位图像素数 widthDots × heightDots | 16 777 216 | 错误 `limit-bitmap` |
| 源图像素数 | 4 000 000，且单边 ≤ 16384 | 错误 `image-too-large` |
| data URL 字符数 | 6 000 000 | 错误 `image-too-large` |
| 打印数据 JSON | 16 MiB | 错误 |
| 图片缓存 | 32 MiB（按灰度字节 LRU） | 挤掉最旧的图，不报错 |
| 测试包 | 1000 个条目、解压后 64 MiB、预览 PNG ≤ 20 张；条目名含 `..` 段或重复则拒绝整个包 | 错误 |

告警码（warning，除非上表写明是错误）：

| 码 | 何时 |
|---|---|
| `variable-missing` | 路径不存在；列表 `source` 缺失 |
| `filter-type` | 过滤器的值或参数类型不对（布尔、对象、数组） |
| `filter-input` | 字符串或数字无法按规则解析、非有限、或超出该参数的范围 |
| `copies-invalid` | `dataBinding.copies` 不是十进制整数字符串 |
| `list-source` | perItem 的 `source` 缺失或不是数组（0 张）。列表元素的 `source` 不是数组则是**错误** `list-source` |
| `image-load-failed` | 图片加载或解码失败（严格模式上升为错误） |
| `image-too-large` | 见上表（错误） |
| `font-fallback` | 请求的字体缺失，已回退（`FontStrict` 时为错误） |
| `font-fingerprint-mismatch` | 模板记录的 sha256 与实际文件不同（`FontStrict` 时为错误）。清单加载时的指纹不一致只记入字体注册表的 `fingerprint` 问题，不因此拒绝渲染 |
| `font-missing-glyph` / `font-weight-fallback` / `font-style-unsupported` | 缺字、字重回退、不支持的样式 |
| `text-overflow` | 文本被省略或截断 |
| `barcode-overflow` | 条码超出外框 |
| `stack-overflow` | 纵向排列内有子元素越过容器下边（每个容器一次） |
| `feature-unsupported` | 1.0 未实现的写法（按已定义的回退继续） |
| `limit-labels` / `limit-rows` / `limit-bitmap` | 见上表（错误） |

模板 DPI 与打印机配置档 DPI 都非 0 且不相等时，编码阶段报错，不发送。位图只按模板 DPI 栅格化，不在编码时缩放。

## 附：规则与样例对照
| 规则 | 样例 |
|---|---|
| §1 取整、§7 线条矩形、§3 旋转 | `elements-60x40`、`calib-60x40` |
| §4 文字（断行、禁则、省略号、缩字号、clip、对齐、字间距、装饰线、显式换行、小字） | `text-60x40`、`order-60x40`、`product-60x40` |
| §5 一维条码、§6 QR | `barcodes-60x40`、`order-60x40`、`product-60x40` |
| §8A 纵向排列 | `stack-60x40`、`stack-mixed-60x45`（下移的斜线、图片与旋转子元素） |
| §8 列表与分页 | `order-70x100`（2 / 7 / 20 条数据 → 1 / 1 / 3 张）、`order-60x40`（`data-multi.json` 截断提示） |
| §9 图片三种二值化 | `elements-60x40`、`product-60x40` |
| 边界情况：行末空格（clip / ellipsis）、长文本省略号、两端对齐 + 下划线、maxLines、行尾禁则前缀拆词、行首空格、合成斜体、缩字号失败、圆角上限、带 rotation 的线条、斜虚线、solid + dash、带 alpha 的图片（cover + invert + ordered、contain + FS 缩放） | `edge-60x40` |
| 设计器测试包（`docs/test-bundle.md`） | `bundle/*.test-bundle.zip` |
| §9 图片解码（alpha、gAMA、JPEG、隔行 1/2/4 位 PNG、8 位灰度、16 位半透明、建议调色板、不合法 PLTE、GIF 首帧与透明索引） | `image-decode` |
| Code128 校验符 102 | `barcodes-60x40` 的 `AB` |
| 表达式边界 | `expr-cases.json`（不产生位图） |
