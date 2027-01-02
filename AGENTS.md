# 工作台导航

## 按任务查阅

- 帮助理解学习内容时，按[互动图解指南](docs/agents/illustrations.md)直接更新首页或本题核对区。
- 确定产品方向、评估需求或权衡架构时，先读[使命与设计原则](VISION.md)。
- 改领域边界时，核对[领域术语](CONTEXT.md)和[相关决策](docs/adr/)。
- 改统一练习、记忆策略或学习流程时，先核对[合并决策](docs/adr/0003-merge-practice-workbench.md)、[策略提议](docs/adr/0005-practice-orchestration-and-memory-strategy.md)和[流程思路](docs/adr/0007-learning-flow-and-signal-tool-chain.md)，再[按模块验证](docs/testing.md#验证统一练习)。
- 改内置英语练习或手写拼写时，先核对[英语边界](docs/adr/0006-native-english-practice-and-tablet-spelling.md)，再按[英语测试](docs/testing.md#验证英语练习)与[数位板自验](docs/testing.md#数位板真机前自验)验证。
- 改数位板映射、手写或侧键时，按[数位板真机前自验](docs/testing.md#数位板真机前自验)复现并回归。
- 改 QuickInk 或共享手写包（`packages/ink-kit/`）时，按[QuickInk 验证](docs/testing.md#验证-quickink)检查打包与跨应用回归。
- 改项目接入或端口前，完成三个项目的[接入核对](README.md#接入核对)。
- 改首页计数或时间轴时，对照[今日完成数](README.md#今日完成数)与[今日时间轴](README.md#今日时间轴)。改题库、待办或笔记持久化时，核对[数据保存位置](README.md#数据保存位置)。
- 设计、编写或审查前端页面、动效与文案时，按[审查规范](CODING_STANDARDS.md)逐项核对。
- 截图失败时，按[截图排查流程](docs/agents/browser-capture.md)处理。
- 改埋点时，按[统计与隐私约定](docs/analytics.md#修改埋点)核对事件和字段。
- 改桌面命令时，按[桌面端测试](docs/testing.md#桌面端测试)同步请求样例和两端断言。
- 改工作台前端（`web/`）、桌面壳（`src-tauri/` / `crates/`）或[桌面打包脚本](scripts/build-desktop.mjs)并通过验证后，在 macOS 上无需询问，直接运行 `npm run install:desktop` 重新打包更新 `/Applications/MyWorld.app`，保证 Web 版与桌面版保持一致（桌面版保留 `tauri://localhost` 原生 IPC，同时连接 `http://127.0.0.1:5188` 练习与实时服务）；若旧版 `MyWorld.app` 仍在运行，直接退出并重开。
- 改 QuickInk（`apps/quick-ink/`）、共享手写包（`packages/ink-kit/`）、共享 WebView 模块（`packages/mac-webview/`）或[QuickInk 打包脚本](scripts/build-quick-ink.mjs) / [WebView 打包脚本](scripts/build-webview-app.mjs)并通过验证后，在 macOS 上无需询问，直接运行 `npm run install:quick-ink` 重新打包更新 `/Applications/QuickInk.app`。
- 改后端（`server/`）或启动脚本（`scripts/start-workbench.mjs`）并通过验证后，若本机 `127.0.0.1:5188` 已在运行旧进程（早于本次改动或未启用 `--watch-path`），直接重启 `npm start` 并请求 `/api/health` 与受影响接口确认新代码生效。
- 改文档、导航或项目技能时，按[文档维护指南](docs/agents/documentation.md)选择更新位置，运行 `npm run check:docs`。
- 同步本地改动到云端、处理依赖 PR 或排查 CI 时，按[云端维护流程](docs/agents/cloud-maintenance.md)执行。

## 验证改动

- 工作区混有其他改动时，编辑前用 `npm run --silent test:changed -- --snapshot` 记下编号。编辑后用 `npm run --silent test:changed -- --since 编号 --report --dry-run` 核对文件、文档引用和选测命令。去掉 `--dry-run` 执行，按[自验报告](docs/testing.md#任务快照与自验报告)检查结果。
- 已经开始编辑或同时有人改动时，用 `npm run test:changed -- --dry-run --file 路径` [按文件选测](docs/testing.md#按变更选择测试)。多个文件重复传 `--file`。删除或重命名时，用任务快照或 Git 比较保留旧路径。
- 按[测试指南](docs/testing.md#选择检查范围)选择检查，命令以 [package.json](package.json) 为准。提交前的检查由 [pre-commit](.husky/pre-commit) 执行。

## 同步云端

- 完成本地代码或文档改动并通过上述验证后，除非用户明确要求暂不提交或仅保留本地，否则无需停下询问，直接按[本地改动同步云端](docs/agents/cloud-maintenance.md#本地改动同步云端)运行 `npm run sync:cloud` 提交并推送到 `origin/main`。
- 若工作区存在快照前同文件混改或依赖的未提交项目文件，先核对 `git status` 与 `git diff`，排除敏感文件与无关杂项文件后直接用 `--allow-mixed` 或显式 `--file` 清单同步。
- 同步完成后在回复中附上已推送的短提交哈希、同步文件范围与云端检查链接；仅在遇到敏感文件、无法判断归属的杂项文件、检查失败或变基冲突时停下汇报原因与后续动作。
