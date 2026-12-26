---
status: accepted
---
# ADR-0004：以本地 Unix Domain Socket IPC 与原生 MCP Server 取代 `obsidian eval`

放弃通过命令行拉起 Electron 注入脚本的低效方式，由 Rust 核心直接提供 `~/.myworld/ipc.sock`（`0o600`）异步 JSON-RPC 服务，并配独立 `myworld-mcp` 二进制暴露上下文与操作工具，同时兼容旧版 `ai-stage-cli` 与 `text-origin-cli` 调用约定。

## Consequences

- Agent 获取当前笔记/选区/PDF 页码与选区框、推送 AI 展台与提交改动建议的往返延迟从 300–1000ms 降至 `<= 3ms`。
- 桌面端离线时，`myworld-mcp` 可直接通过同一 `mw-core`/`mw-index` Crate 安全读写 SQLite 状态库与 Vault。
