# 上下文地图（MyWorld Workbench）

本仓库是脱离 Obsidian 后的自研高性能个人知识与 AI 学习工作台，直接兼容读写 `my_world` 纯文件知识库。

## 限界上下文

- **Vault 存储（`crates/mw-vault`）**：负责本地目录监听（FSEvents）、原子读写、APFS 大小写不敏感路径校验、安全回收站与内部写归属登记。
- **知识索引与查询（`crates/mw-index`）**：负责并行解析 Markdown/YAML/双链/标题/标签/结构表/多栏/闪卡，并在 SQLite WAL + FTS5 中维护毫秒级检索引擎。
- **图谱与空间布局（`crates/mw-graph`）**：负责主题层级树、`未规划` 归集、12 色确定性标签映射、JSON Canvas（`x-opc`）模型、蜂巢六边形紧凑布局与拖拽落点几何。
- **业务领域与历史继承（`crates/mw-domain`）**：负责每日待办（BOM 安全）、笔记动态账本、个人物品、学习日程、演讲回看以及 `.obsidian/plugins/note-activity/data.json` 只读无损导入。
- **协作与 AI 展台（`crates/mw-collab`，M2）**：负责行内外部改动审查（External Diff）、文字来源追踪（Text Origin）与 AI 展台会话状态。
- **学习与间隔复习（`crates/mw-learn`，M3）**：负责 FSRS-7 调度内核、`schedule-data.sr.md` 无损读写、阅读位置、旁注、作答与隔天重试队列。
- **导出与发布（`crates/mw-export`，M5）**：负责双线边框出版级 PDF/PNG（Rust CDP 驱动）与 Astro 博客规范 SHA-256 发布。
- **编辑器与窗口壳层（`src-tauri/` + `web/`）**：负责 macOS 原生极简多窗口/分栏、Claude Editorial 视觉与 CodeMirror 6 热路径编辑体验、蜂巢导航与 15 动词统一启动面板。

## 核心不变量与关系

- **`mw-vault` → `mw-index`**：文件变更事件驱动单篇增量重索引（目标 `<= 2ms`）；`mw-vault` 在执行应用内写入时先登记内部写归属，供 `mw-collab` 零误报区分外部 AI 改动。
- **`mw-index` ↔ `mw-graph`**：共享 `VaultPath`、`NoteRecord` 与标签集合；`mw-graph` 纯计算输出主题层级、局部地图与蜂巢布局，不直接触碰磁盘。
- **零侵入与单目录完整不变量**：所有不可重建的工作台持久数据（主题层级、动态账本、External Diff 基线、文字来源、阅读位置、旁注、作答与重试记录）均以原子 JSON/JSONL 保存在 `<vault_root>/.myworld/` 内，确保 `my_world` 本地单目录数据 100% 完整且不污染 `knowledge/` YAML；仅纯派生可重建的 SQLite FTS5 检索缓存位于 `~/Library/Caches/myworld/<hash>/index.sqlite`。
