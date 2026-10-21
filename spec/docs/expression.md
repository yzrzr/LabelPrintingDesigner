# 模板字符串与过滤器规范 v1.0（P0 子集）

> 设计器（TS）与 Go 各实现一份，均为自研受限解析器，不使用 `eval` / `new Function`。完整表达式（四则运算、比较、三元、聚合）为 P1。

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
| `substr(start, length?)` | 按码点截取 | `\| substr(0, 10)` |
| `pad(length, char='0')` | 左侧补齐到 length 个码点 | `7 \| pad(4)` → `0007` |
| `mask(keepStart, keepEnd, char='*')` | 保留首尾，中间每个码点替换为 char；总长 ≤ keepStart + keepEnd 时原样 | `13812345678 \| mask(3, 4)` → `138****5678` |
| `replace(from, to)` | 字面量全部替换 | |

### 日期解析与时区
- 接受：RFC 3339（带时区，如 `2026-10-21T09:30:00+08:00`）、`YYYY-MM-DD`、`YYYY-MM-DDTHH:mm[:ss]`、`YYYY-MM-DD HH:mm[:ss]`、数字（Unix 毫秒）。
- 带时区的按原时区格式化；不带时区的与数字时间戳按打印端本地时区（Go SDK 可在 RenderOptions 中指定时区）。

## 5. 条件显示 visibleIf（P0）

- 1.0 只支持 `path` 与 `!path`（可有空白）。真值规则：false、0、空串、null、缺失、空数组为假，其余为真。
- 其他写法渲染端按「显示」处理并给出 `feature-unsupported` 告警（完整表达式为 P1）。

## 6. 份数

- `dataBinding.copies` 是模板字符串，结果解析为整数（≥ 1，空或非法时为 1）；总份数 = 该值 × `printProfile.copies`（打印时可被调用方覆盖）。
