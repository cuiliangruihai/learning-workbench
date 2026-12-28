# ADR-0002 合并 MyWorld 与学习工作台

状态：已接受

下文记录合并 MyWorld 时的实现。[ADR-0003](0003-merge-practice-workbench.md) 将统一练习进度改由工作台服务持久化。[ADR-0006](0006-native-english-practice-and-tablet-spelling.md) 允许内置英语练习向英语项目提交答案，数学和计算机项目仍只提供入口。

## 决策

以 learning-workbench 为主仓库，保留本机服务、连接设置与三个项目的身份检查。引入 MyWorld 的 React 前端、Tauri 桌面壳、笔记索引和卡片复习模块。首页、项目状态、英语练习和笔记抽屉使用同一个应用状态。

[ADR-0001](0001-local-read-only-learning-hub.md) 对外部项目的只读边界继续生效。工作台可以编辑用户主动选择的笔记目录，并在自己的存储范围内维护待办和卡片数据。外部项目仍自行启动，工作台不迁移其数据或代为安排计划。

## 合并范围

合并基于 MyWorld 的 `redesign/requirements` 工作区，含未提交的首页、学习概览和精简后的桌面功能。原仓库的两条分支已迁入本仓库的 `archive/myworld/main` 和 `archive/myworld/redesign/requirements`。迁移前包括未跟踪文件在内的完整源码保存在 `archive/myworld/worktree`，可用 `git show archive/myworld/worktree:路径` 读取。原工作区已移除的模块、失去调用入口的 Bases 和 Dataview 查询引擎及其相关契约不纳入合并版。旧文档归档在 `docs/history/myworld/`。

## 数据与运行

Web 与桌面版共用前端。项目页和 API 分开检查，真实任务不可用时不补模拟值。工作台保留原 `5188` 地址和 `work/connections.json`。MyWorld 的 `1420` 开发来源与主入口分别保存浏览器待办。笔记在原目录就地使用。桌面端复习数据由 Rust 管理，Web 端复习状态仅限当前会话。
