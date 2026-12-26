---
status: accepted
---
# ADR-0003：Vault 内自包含持久数据（`.myworld/`）+ 独立可重建检索缓存

所有不可重建的个人与工作台持久数据必须完整保存在 `my_world` 目录内部，确保 `my_world` 单目录复制、备份或迁移至新设备后数据 100% 完整。

## 存储分层

1. **权威源与持久业务数据（全部位于 `<vault_root>/` 内）**：
   - 笔记与媒体资产：`knowledge/`、`check/`、`think/`、`What I Own/`、`每日待办/`、`book/`、`tmp/`。
   - FSRS-7 间隔复习进度：`Spaced Repetition/schedule-data.sr.md`（字节级双向兼容）。
   - 自研工作台持久数据：`<vault_root>/.myworld/`，统一采用 **原子临时文件 + `rename` 的 JSON / JSONL**（避免云盘/Syncthing 同步损坏 SQLite `-wal`/`-shm`）：
     - `.myworld/state.json`（主题层级 `topicParents`、动态账本、演讲补标与段落笔记、标签别名/访问统计、保留 `extraKeys`）
     - `.myworld/external-diff-state.json` & `.myworld/external-diff-baselines.json`（M2）
     - `.myworld/text-origin.json`（M2）
     - `.myworld/ai-stage.json` & `.myworld/stage-assets/`（M2）
     - `.myworld/learning/`（阅读位置、旁注、作答与隔天重试队列，M2/M3）
2. **纯派生可重建索引缓存（位于 `~/Library/Caches/myworld/<vault-hash>/index.sqlite`）**：
   - 仅存储 SQLite WAL + FTS5 全文与属性倒排缓存，不包含任何唯一用户状态；删除后重新打开 `my_world` 可自动无损重建。

## Consequences

- `my_world` 具备完全自包含性与零锁定：不污染 `knowledge/` YAML，也不依赖任何外部隐蔽状态目录。
- 即使 `my_world` 处于 Google Drive / Syncthing 同步目录，也不会发生 SQLite WAL 同步损坏。
