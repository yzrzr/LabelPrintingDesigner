# 模板字符串与过滤器规范 v1.0（P0 子集）

> 设计器（TS）与 Go 各实现一份，均为自研受限解析器，不使用 `eval` / `new Function`。条件显示支持比较与 `&&` / `||` / `!`（§5）；四则运算、三元、聚合为 P1。

## 1. 模板字符串

- 不含 `{{` 的字符串即固定值。
- `{{ pipeline }}` 为插值，可与固定文本混排：`订单号：{{order.orderNo}}`。
- 字面量 `{{` 写作 `\{{`；其他反斜杠原样保留。
- 有 `{{` 却没有配对的 `}}`、语法错误、未知过滤器：渲染端报错（不打印）。

## 2. 语法

```
pipeline := operand ( '|' filter )*
operand  := path | literal
path     := name ( '.' name | '.' digits | '[' digits ']' )*
name     := [$A-Za-z_][A-Za-z0-9_]*
filter   := name ( '(' [ literal ( ',' literal )* ] ')' )?
literal  := 'single quoted' | "double quoted" | number | true | false | null
```
- 空白可出现在记号之间。字符串字面量内用 `\'`、`\"`、`\\` 转义。
- 数组下标从 0 开始：`items[0].name` 与 `items.0.name` 等价。

## 3. 取值与转字符串

- 路径从当前作用域查找；作用域依次为：列表行的 `itemAlias`（如 `item`）→ 系统变量 → 数据根对象。
- 系统变量：`$page`、`$pages`（分页，从 1 开始）、`$index`（列表行序号，从 1 开始）、`$count`（列表总条数，仅列表区域内）、`$now`（打印端当前时间，RFC 3339 字符串）。`$copy` 在 1.0 中恒为 1（同一张位图用 `PRINT 1,n` 打多份）。
- 路径不存在 → 值为 null，并给出 `variable-missing` 告警。
- 插值结果转字符串：null → 空串；布尔 → `true` / `false`；数字 → 最短往返十进制表示（如 `99.5`、`1288`、`0.1`），不使用科学计数法；字符串原样；对象/数组 → 空串并告警。

## 4. 过滤器（P0）

参数缺省值写在括号中。数字类过滤器接受数字或可解析为数字的字符串，否则原样返回并告警。

| 过滤器 | 说明 | 例子 |
|---|---|---|
| `number(decimals=0, sep='')` | 固定小数位，十进制四舍五入（0.5 远离 0，基于最短十进制表示，避免二进制误差）；sep 非空时作为千分位分隔符 | `1234.5 \| number(2, ',')` → `1,234.50` |
| `currency(symbol='¥', decimals=2)` | 符号 + number(decimals)；负数写作 `-¥1.00` | `99.5 \| currency('¥', 2)` → `¥99.50` |
| `date(format='YYYY-MM-DD HH:mm:ss')` | 记号：`YYYY YY MM M DD D HH H mm m ss s`，其余字符原样；按最长记号匹配 | `\| date('MM-DD HH:mm')` |
| `default(value)` | 值为 null / 缺失 / 空串时取 value | `\| default('-')` |
| `upper` / `lower` / `trim` | 大写 / 小写 / 去首尾空白 | |
| `substr(start=0, length?)` | 按码点截取；length 缺省取到末尾 | `\| substr(0, 10)` |
| `pad(length, char='0')` | 左侧补齐到 length 个码点 | `7 \| pad(4)` → `0007` |
| `mask(keepStart=3, keepEnd=4, char='*')` | 保留首尾，中间每个码点替换为 char；总长 ≤ keepStart + keepEnd 时原样 | `13812345678 \| mask` → `138****5678` |
| `replace(from, to)` | 字面量全部替换 | |

### 日期解析与时区
- 接受：RFC 3339 / RFC 3339 Nano（时区必须带冒号，如 `2026-10-21T09:30:00+08:00`；`+0800` 拒绝）、`YYYY-MM-DD`、`YYYY-MM-DDTHH:mm[:ss]`、`YYYY-MM-DD HH:mm[:ss]`、JSON 数字（Unix 毫秒，有限值）。
- 日历必须真实存在：`2026-02-30` 拒绝，不进位到 3 月。解析失败时原样返回并告警 `filter-input`。
- 带时区的按原时区格式化；不带时区的与数字时间戳按打印端本地时区（Go SDK 可在 RenderOptions 中指定时区）。

### 参数与扫描
- 插值的结束符是**字符串字面量之外**的第一个 `}}`。`{{ "a}}" }}` 的值是 `a}}`。字面量内的 `\'`、`\"`、`\\` 不结束字符串。
- 整数参数（`number`/`currency` 的小数位、`substr`、`pad`、`mask` 的长度）：缺省用上表的缺省值。模板里的数字字面量按 JSON 数字解析，可以有小数点和指数（`1e300`）。该数字须有限，向 0 截断，且在 ±2³¹−1 内；字符串须整段匹配 `^-?[0-9]+$`（可有首尾空白，不接受小数、指数、`NaN`、`Inf`）。类型不对告警 `filter-type` 并使用缺省值；数字或字符串无法解析、非有限或超出 int32 告警 `filter-input` 并使用缺省值。
- `number` / `currency` 的小数位再夹到 `[0, 20]`，超出告警 `filter-input`。输入不是有限数字（含字符串 `NaN`、`Inf`）时原样返回并告警：字符串与非有限数字用 `filter-input`，布尔值、对象、数组用 `filter-type`。null 不告警，原样（插值后为空串）。
- `substr`：`start`、`length` 为负时按 0。`start` 超过长度则结果为空。`length` 缺省或非法时取到末尾。`start + length` 用 64 位加法，结果夹到 `[start, 码点数]`。
- `pad`：`length` 夹到 `[0, 1000]`，超出告警 `filter-input`。填充字符为空时用 `0`；多于一个码点时只用第一个码点。用一次重复补齐，结果的码点数不超过 `length`。
- `mask`：`keepStart`、`keepEnd` 先按上面的规则取值，再各自夹到 `[0, 码点数]`（负数变成 0，不 panic）。`char` 为空时用 `*`，多于一个码点时只用第一个。

## 5. 条件显示 visibleIf

`visibleIf` 是一个条件表达式，**不用** `{{ }}` 包起来；空串或只有空白时显示。

```
cond     := or
or       := and ( '||' and )*
and      := compare ( '&&' compare )*
compare  := unary ( cmpop unary )?
unary    := '!' unary | primary
primary  := '(' cond ')' | path | literal | '{{' pipeline '}}'
cmpop    := '==' | '!=' | '>' | '>=' | '<' | '<='
literal  := 'single quoted' | "double quoted" | number | true | false | null
number   := '-'? ( digits ( '.' digits )? | '.' digits ) ( [eE] [+-]? digits )?
```
- `path` 与 §2 相同。`{{ pipeline }}` 与 §2 相同，可以带过滤器，例如 `{{order.status | upper}} == 'PAID'`。
- 字符串字面量内 `\'`、`\"`、`\\` 是转义。数字后面不能紧跟字母、数字、`_`、`$` 或 `.`。空白（空格、制表、换行）可出现在记号之间。
- 优先级从高到低：`!`、比较、`&&`、`||`。比较不结合：`a == b == c` 是语法错误。`!a == b` 是 `(!a) == b`。
- `&&`、`||`、`!` 的结果是布尔；单独的值按真值规则：false、0、空串、null、缺失、空数组为假，其余为真。

### 取值
- 路径不存在时值为 null，**不**告警 `variable-missing`；`{{ }}` 里的路径与过滤器也不告警（条件不产生告警，语法错误除外）。
- 作用域与 §3 相同（列表行别名 → 系统变量 → 数据根）。`{{ }}` 里的 `date` 过滤器用渲染时区。

### 比较
1. 有一边是布尔：两边都按真值规则转成布尔再比。`order.vip == false` 等于 `!order.vip`。
2. 否则有一边是 null（含缺失）：`==` 只在两边都是 null 时成立；`>`、`>=`、`<`、`<=` 不成立。空串不等于 null。
3. `==`、`!=`：有一边是数字时，另一边须是数字或**数字串**，按数值比，否则不相等；两边都是字符串时逐码点比较，区分大小写；其他组合（对象、数组）不相等。
4. `>`、`>=`、`<`、`<=`：两边都是数字或数字串时按数值比；两边都是字符串时按 Unicode 码点字典序比（`order.date >= '2026-12-01'`）；其他组合不成立。
- 数字串：整段匹配 `^[ \t\n\r]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r]*$` 且值有限，例如 `"18.50"`、`"007"`。
- 两个数字串用 `==` 比较时仍按字符串比：`'18.50' == '18.5'` 不成立。

### 错误
- 语法错误（例如把 `==` 写成 `=`、括号不配对、未知过滤器、`{{` 没有配对的 `}}`）：渲染端按「显示」处理并告警 `feature-unsupported`。设计器在输入框下提示错误位置。
- 1.0 的 `path`、`!path` 写法含义不变。

## 6. 份数

- `dataBinding.copies` 是模板字符串。去掉首尾空白后，空串为 1（不告警）；否则必须整段匹配 `^[0-9]+$` 且值 ≥ 1。`3abc`、`1e3`、`1.5`、`-1`、`0` 都非法：按 1 并告警 `copies-invalid`。
- 合法份数**不夹取**。它先与 `printProfile.copies`（打印时可被调用方覆盖，本身也 ≥ 1）相乘，再乘以这份绑定要重复的标签张数（记录数、perItem 条数、分页页数都计入作业总张数）。作业总张数超过 MaxLabels（见 layout-rules §11）时报错 `limit-labels`，不渲染该作业。全是数字、但值大于 MaxLabels 的串——包括超出 int64、无法用 64 位整数表示的数字串——同样直接报 `limit-labels`，不降成 1 份，也不夹到 MaxLabels。禁止用浮点截断、先夹取或整数溢出绕过上限。

## 7. perItem 的序号

- `dataBinding.mode = perItem` 时，`source` 必须是数组。缺失或不是数组：告警 `list-source`，该记录产生 0 张标签。
- 每一条提供 `$index`（从 1 开始）和 `$count`（数组长度）。列表元素区域内的 `$index` / `$count` 见 layout-rules §8，规则相同。

## 8. 共享用例

`spec/fixtures/expr-cases.json` 是两端共用的表达式一致性表。Go 与 TS 的测试都读这一份，比较 `output` 和 `warnings`（告警码数组，顺序一致）。`kind` 缺省为 `expr`。份数超限用例比较 `error`，并且必须经过版面排版（Go `Layout` / TS `renderLabel`）校验，不能只测解析函数。

| kind | 含义 |
|---|---|
| `expr` | `template` 在 `data` 上求值，`$now` 固定为 `2026-10-21T10:00:00+08:00`，时区 `Asia/Shanghai` |
| `copies` | `input` 是 `dataBinding.copies` 的插值结果。成功时 `copies` 是解析后的份数（尚未乘 `printProfile.copies` 与记录数）。超限时没有页，`error` 为 `limit-labels` |
| `perItem` | `template` 对 `items` 逐条求值，`outputs` 是每条的结果 |
| `visibleIf` | `template` 是 visibleIf 条件，在 `data` 上求值，`visible` 是结果。语法错误时 `visible` 为 true，`warnings` 为 `["feature-unsupported"]` |
