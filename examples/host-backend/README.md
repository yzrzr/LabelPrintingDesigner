# host-backend

设计器的示例宿主后端：保存模板、提供共享模板库和已注册字体，并用 Go SDK 渲染、编码 TSPL。HTTP 路径写在 [`main.go`](main.go) 文件头。这是演示服务，不是设计器规定的接口。嵌入方式见 [`web/embed.md`](../../web/embed.md)。

## 本地启动

```bash
go run . -addr 127.0.0.1:8090 -data ./data
```

监听回环地址（`127.0.0.1`、`localhost`、`::1`，以及 `127.0.0.0/8`）且没有 `-token` / `HOST_TOKEN` 时，bearer 默认 `dev-token`。在回环地址上显式传入 `dev-token`，或短于 32 字节的其他 token，进程也会启动。`host-demo` 和 e2e 用的就是这条：`-addr 127.0.0.1:8090`，token 为 `dev-token`。未设置 token 时，日志会写明当前用的是示例值，并且只在回环地址上接受。

## 非回环地址

监听 `0.0.0.0`、`::` 或其他非回环地址时，进程在绑定端口之前检查 token。不合格就以非零状态退出，错误写到日志，服务不会起来：

- 没有 `-token`，也没有 `HOST_TOKEN`
- 选中的值正好是 `dev-token`（`-token` 优先于 `HOST_TOKEN`）
- 长度短于 32 字节（按 Go 的字符串字节数，不是字符数）

至少 32 字节、且不是 `dev-token` 的 `-token` 或 `HOST_TOKEN` 才能在非回环地址上启动。回环上的默认 `dev-token` 不能原样拿到非回环地址上继续用。

## 字体

未传 `-fonts` 时：

1. 从工作目录的**上级**往上，找到的第一份 `fonts/manifest.json`。在仓库里这是根目录的 LabelKit 黑体 GB2312（思源黑体的 GB2312 子集，与设计器同一对文件，说明见 [`fonts/README.md`](../../fonts/README.md)）。当前目录自己的 `fonts/` 不算这一步。
2. 若当前目录还有 `fonts/manifest.json`，再追加一份。本目录的 JetBrains Mono 就是这样叠在默认字体后面的。
3. 第 1、2 步都没有时，才看环境变量 `LABELKIT_FONTS`（清单文件或目录），然后是程序旁边的 `fonts/manifest.json`。
4. 还是没有，才用本机系统字体，并在日志里写一行「使用系统字体 …」。

只用单个 TTF/OTF。WOFF/WOFF2、可变字体，以及 TTC 都不会加载。常见的微软雅黑 `msyh.ttc`、宋体 `simsun.ttc` 不在候选表内。Windows 查 `%WINDIR%\Fonts`（以及每用户字体目录）；macOS 和 Linux 还会查各自常见的字体目录，方便在开发机上跑起来。候选文件名见 [`go/README.md`](../../go/README.md)。发现和下发都跳过非普通文件，以及超过 32MB 的文件。

这些系统字体仍走原来的 `GET /api/fonts/manifest.json` 和 `GET /api/fonts/{套}/{sha256}/{文件}`。设计器预览和这份后端的打印读同一份字节。文件只在运行后端的那台电脑上，不会写进模板；换一台没有同款字体的机器，排版会不同。

`-fonts` 可以重复。一旦传入，就只加载这些清单，不会改用系统字体。第一个清单决定默认字体族。任一份路径打不开，或清单不是合法 JSON，进程退出。第一份清单一个脸都没加载成功时也退出。从第二份起，清单能打开但加载失败只记一条问题，进程继续。清单在、其中某个字体文件缺失时，只要还有别的脸能加载，启动成功。
