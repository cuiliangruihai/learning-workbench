# 测试指南

从[仓库根目录](../README.md#启动)运行命令。首次使用或依赖变化后先执行 `npm ci`。脚本定义见 [package.json](../package.json)，持续集成配置见 [ci.yml](../.github/workflows/ci.yml)。

[按变更选测](#按变更选择测试) · [服务端和前端](#服务端和前端测试) · [浏览器](#浏览器测试) · [桌面端](#桌面端测试) · [覆盖率与报告](#覆盖率与报告)

## 选择检查范围

| 目标                   | 命令                                | 范围                                                                                                           |
| ---------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 只查文档格式           | `npm run format:check`              | Prettier 检查，排除[忽略列表](../.prettierignore)中的历史文档等文件                                            |
| 修改统计文档或埋点     | `npm run audit:analytics`           | 事件名、敏感字段、隐私开关、文档与 CSP                                                                         |
| 只运行 Node 和前端测试 | `npm test`                          | 服务端测试和 Vitest                                                                                            |
| 按本地改动选测         | `npm run test:changed -- --dry-run` | 预览命令，去掉 `--dry-run` 执行                                                                                |
| 提交前自检             | `npm run check`                     | 并行运行语法、ESLint、Prettier、TypeScript、埋点、测试工具自检、服务端和前端测试                               |
| 检查整体覆盖率         | `npm run check -- --coverage`       | 将常规检查中的服务端和前端测试替换为带覆盖率的版本                                                             |
| 完整检查               | `npm run check:all`                 | 带覆盖率的常规检查，再依次运行浏览器、Rust 和变异测试。需先配置 [Chromium](#浏览器测试) 和 [Rust](#桌面端测试) |

[提交钩子](../.husky/pre-commit) 先运行 lint-staged，再运行 `npm run check`。并行检查失败时，按终端提示单独复现。格式问题可用 `npm run format` 批量写回，若只需处理某个文件，可用 `npx prettier --write README.md`。

### 按变更选择测试

[选测脚本](../scripts/test-changed.mjs) 默认相对 HEAD 统计暂存、未暂存和未跟踪文件。跨分支比较时，把下方的 `origin/main` 替换成已有的目标分支，脚本将从共同祖先算起。

```sh
npm run test:changed -- --base origin/main --dry-run
```

工作区混有其他任务的改动时，用 `--file` 逐个指定本次任务的文件。路径相对仓库根目录，文件可以尚未修改。预览后去掉 `--dry-run` 即可执行。选测只限定命令范围，测试仍读取当前工作区的内容。涉及删除或重命名时，用默认的 Git 比较保留旧路径。`--file` 与 `--base` 互斥。

```sh
npm run test:changed -- --dry-run --file AGENTS.md --file scripts/test-changed.mjs
npm run --silent test:changed -- --json --file web/src/home/projects.ts
```

`--json` 只预览。配合 npm 的 `--silent` 可直接解析标准输出。结果包含比较基准 `base`（指定文件时为 `null`）、去重后的 `files`、按执行顺序排列的命令参数数组 `commands` 和回退原因 `fallback`（正常时为 `null`）。

| 变更                                                             | 自动选择                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `AGENTS.md`、`docs/agents/` 下的 Markdown、项目技能的 `SKILL.md` | 运行 `test:infra` 检查导航和技能中的本地引用与 npm 命令                                                |
| `docs/analytics.md` 或埋点审计脚本                               | 运行 `audit:analytics`                                                                                 |
| 其他根目录或 `docs/` 的 Markdown 文件                            | 跳过测试。提交钩子与 CI 仍执行固定检查                                                                 |
| 选测、增量覆盖率、变异结果校验脚本或工具测试                     | 运行 `test:infra`                                                                                      |
| 前端源码或测试                                                   | 根据 Vitest 依赖图选测。修改应用源码时加跑浏览器测试。改动公共初始化文件或没有匹配用例时跑全部前端测试 |
| 服务端                                                           | 运行接口测试。修改实现时加跑浏览器测试，命中 [Stryker 范围](../stryker.config.json) 时加跑变异测试     |
| E2E、Playwright 配置、前端入口或静态资源                         | 运行浏览器测试                                                                                         |
| Rust 工作区或桌面端                                              | 运行 Rust 测试。修改桌面命令样例时同时运行前端相关测试                                                 |
| 删除或重命名代码、共享配置改动、未知文件、找不到基准             | 回退到 `npm run check:all`                                                                             |

## 服务端和前端测试

- `npm run test:server` 检查本机 HTTP 接口、连接设置、项目身份和英语任务。并发保存用例同时提交六份配置，检查每次响应和重启后的最终版本。
- `npm run test:web` 运行 Vitest。可按文件和用例名筛选，例如 `npm run test:web -- tests/App.integration.test.tsx -t 数学项目`。

### 复现连接设置失败

`npm run test:model` 默认用 fast-check 的种子 42 生成 24 组编辑序列，每组在独立临时目录中检查连续保存、拒绝无效输入和重启后的配置。CI 额外使用工作流运行编号作为种子，生成 500 组。同一次工作流重跑时种子不变。

失败日志中的 `Counterexample` 是自动缩减后的输入。用相同代码和锁定依赖复现时，将第一行的种子替换为 CI 运行编号。若要直接回放失败样例，把第二行的 `FC_SEED` 和 `FC_PATH` 换成日志中的 `seed` 和 `path`。

```sh
FC_SEED=123 FC_RUNS=500 npm run test:model
FC_SEED=42 FC_PATH='0:0:0:5:1:1:1:2' npm run test:model
```

### 检查测试能否发现行为变化

`npm run test:mutation` 让 Stryker 在隔离副本中逐处改写 `server/connections.mjs`、`server/media-type.mjs` 和 `server/projects.mjs`，每次重跑服务测试。先看 `work/mutation/index.html` 中标为 `Survived` 的改动，再针对用户能观察到的行为补用例。

[Stryker 配置](../stryker.config.json) 要求总分至少 95%。[结果校验脚本](../scripts/verify-mutation.mjs) 还要求每个文件至少 95% 的变异被测试识别。缺少结果、超时或运行出错也会失败。每个变异最多额外预留 20 秒。仅在变异测试中使用 `--test-force-exit`，全部测试结束后退出，避免被变异删除的清理逻辑拖住进程。请求是否按时中止和清理仍由模拟时钟断言。原始结果在 `work/mutation/report.json`。

## 浏览器测试

首次运行前安装 Chromium。测试使用临时端口、独立配置和模拟英语服务，无需启动三个学习项目。

```sh
npx playwright install --only-shell chromium
npm run test:e2e
```

[首页用例](../e2e/home.spec.mjs) 覆盖连接保存、英语进度、超时恢复、乱序响应、布局和编辑器按需加载。[学习用例](../e2e/learning.spec.mjs) 覆盖待办持久化、笔记保存与重读、刷卡评分和撤销。笔记测试以 Chromium 的来源私有文件系统代替目录选择弹窗，仍通过真实文件句柄读写。

| 排查目标             | 操作                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 查看失败现场         | 在 `work/playwright/` 找到截图和轨迹，用 `npx playwright show-trace <trace.zip 的路径>` 打开轨迹                                     |
| 复现首页超时         | `npm run test:e2e -- -g 无响应 --repeat-each=10`。该用例挂起一次数学请求，其他项目响应后将虚拟时钟推进 23 秒，核对英语进度和重试结果 |
| 排查设置被旧响应覆盖 | `npm run test:e2e -- -g 旧响应`。用例取消并重开弹窗，开始编辑后才放行第一次读取结果                                                  |
| 排查偶发失败         | `npm run test:stability` 用两个 worker 重复三轮，关闭重试                                                                            |

如果笔记用例在保存后读取 `words.md` 时出现 `NotReadableError` 或 `NotFoundError`，可单独复现。对照轨迹中保存操作和 `page.evaluate` 读取文件的时间，区分测试读取失败和刷新后内容不符。

```sh
npm run test:e2e -- -g 从目录打开笔记 --workers=1 --repeat-each=5 --retries=0
```

构建输出在 `work/e2e-dist/`，JUnit 报告在 `work/reports/playwright.xml`。CI 失败后会重试一次，重试才通过仍判失败，详见 [Playwright 配置](../playwright.config.mjs)。

### 首页视觉回归

`npm run test:visual` 在 1280 和 390 像素宽的窗口中检查「学习项目」和「英语单词待刷」区域是否横向溢出。仅 macOS 对比[基准图](../e2e/home.spec.mjs-snapshots/)，允许最多 0.5% 的像素差异。GitHub 托管的 macOS 机器渲染「学习项目」文字与本机有差异，该区域在 Actions 使用带 `-github` 的基准图。

先在 `work/playwright/` 查看实际截图和差异图。确认变化符合设计后，在 macOS 上执行以下命令，检查基准图变化并复测。常规检查不会自动更新基准图。

```sh
npm run test:e2e -- --grep @visual --update-snapshots=changed
npm run test:visual
```

## 桌面端测试

只改卡片解析或复习算法时，可先在仓库根目录运行 `cargo test --locked -p mw-learn`，跳过桌面壳和 SQLite 索引的编译。只检查类型时用 `cargo check --locked -p mw-learn --tests`。修改其他模块时，把包名换成 `mw-core`、`mw-vault` 或 `mw-index`。单包测试不会验证依赖它的上层模块，提交前再运行完整的 Rust 测试。

开发和测试构建为工作区代码保留完整调试信息，第三方依赖只保留源码行号。需要在调试器里查看依赖的局部变量时，可用 `cargo test --locked -p mw-learn --config 'profile.dev.package."*".debug=2'` 临时恢复，首次切换会重新编译依赖。

`npm run test:rust` 需要 Rust 和 Tauri 构建环境，覆盖 Rust 工作区和桌面端。以下两项可单独运行。

- **桌面命令**用 `npm run test:ipc` 核对。修改命令时同步更新[请求样例](../web/tests/desktop-commands.json)、[前端调用](../web/tests/desktop.test.ts)和[桌面端断言](../src-tauri/src/ipc_tests.rs)。前端检查命令名和参数。Rust 通过 Tauri 模拟运行时调用生产处理器，在临时目录和独立索引中检查响应、落盘、检索、评分与撤销。原生窗口和系统废纸篓操作不在测试范围内。
- **真实笔记库**有 3 项只读测试，默认忽略。使用 `WORKBENCH_TEST_VAULT="/参考库的绝对路径" npm run test:rust:vault` 运行。参考库需包含预期的 `knowledge/`、`check/` 和调度记录，缺少目录或数据会报错。

## 覆盖率与报告

`npm run coverage` 依次生成 Node 和 Web 报告。Rust 覆盖率单独运行，`npm run test:rust` 和 `npm run check:all` 均无需安装 LLVM 覆盖率工具。

| 命令                      |  行 | 分支 | 函数 | LCOV 报告                     |
| ------------------------- | --: | ---: | ---: | ----------------------------- |
| `npm run coverage:server` | 90% |  90% |  85% | `work/coverage/server.info`   |
| `npm run coverage:web`    | 80% |  75% |  65% | `work/coverage/web/lcov.info` |
| `npm run coverage:rust`   | 80% |    — |    — | `work/coverage/rust.info`     |

首次生成 Rust 覆盖率时运行以下命令。

```sh
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --version 0.9.4 --locked
npm run coverage:rust
```

[增量覆盖率脚本](../scripts/coverage-changed.mjs) 读取已有报告。**改完代码先重新生成对应报告**，再运行 `npm run coverage:changed` 查看 Node 和 Web，或 `npm run coverage:changed -- --rust` 查看 Rust。默认比较 HEAD，可用 `npm run coverage:changed -- --rust --base origin/main` 指定目标分支，去掉 `--rust` 即可比较 Node 和 Web。

增量统计只计入 LCOV 中有执行计数的新增和修改行，包括未跟踪源码，忽略删除行。LLVM 汇总行数与逐行记录可能略有差异。PR 摘要以目标分支的共同祖先为基准，增量结果仅供审查，CI 按上表检查整体门槛。

### 在 CI 中找报告

GitHub Actions 将以下产物保留 5 天。

| 作业                 | 运行内容                             | 产物                                                   |
| -------------------- | ------------------------------------ | ------------------------------------------------------ |
| `check`（Linux）     | 带覆盖率的常规检查和浏览器测试       | `web-server-reports`，失败时另有 `playwright-failures` |
| `contracts`（Linux） | 连接配置随机测试和变异测试           | `mutation-report`                                      |
| `desktop`（macOS）   | Rust 测试、Rust 覆盖率和首页视觉回归 | `rust-coverage`，失败时可查看 `visual-diffs-macos`     |
