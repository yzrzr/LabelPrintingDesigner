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
