---
status: accepted
---
# ADR-0001：采用 Tauri 2（Rust 核心 + macOS 原生 WKWebView）作为桌面运行时

选用 Tauri 2 + Rust Workspace 核心 + macOS `objc2` AppKit 桥接，而非 Electron 或纯 GPUI/SwiftUI。

## Considered Options

- **Electron**：包体约 250MB、常驻内存 450–800MB，且单线程 JS 主进程成为索引与 Diff 瓶颈，违背“极致高性能”目标。
- **纯 GPUI / SwiftUI**：无法低成本完整承载现有 1MB `Claude Editorial` CSS、绕图 `@container` 布局、KaTeX 公式、主题联动 SVG、交互式 HTML 展品（`window.aiStage`）与 Excalidraw。
- **Tauri 2（Rust + WKWebView）**：复用系统 WebKit 与 Apple Silicon Metal 120Hz 合成，冷启动 `< 150ms`、常驻内存 `< 120MB`；同时借助 Tauri 2 多子 WebView（`window.add_child`）原生解决 DSH 右栏与隔离 `web` 展品需求。

## Consequences

- 出版级双线 PDF/PNG 导出继续沿用本机 Chromium CDP 驱动，避免捆绑浏览器内核。
- macOS 窗口无边框、隐藏红绿灯、原生毛玻璃与跨屏精确坐标通过 `src-tauri` 中的 `objc2-app-kit` 桥接实现。
