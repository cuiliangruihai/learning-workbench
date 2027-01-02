# 测试指南

从[仓库根目录](../README.md#启动)运行命令。首次使用或依赖变化后先执行 `npm ci`。脚本定义见 [package.json](../package.json)，持续集成配置见 [ci.yml](../.github/workflows/ci.yml)。

[检查日志与排错](#检查日志与排错) · [按变更选测](#按变更选择测试) · [统一练习与路线图](#验证统一练习) · [英语](#验证英语练习) · [Markdown](#验证-markdown-编辑器) · [QuickInk](#验证-quickink) · [数位板](#数位板真机前自验) · [浏览器](#浏览器测试) · [桌面端](#桌面端测试) · [覆盖率与报告](#覆盖率与报告)

## 选择检查范围

| 目标                    | 命令                                | 范围                                                                                                                                          |
| ----------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 检查全仓格式            | `npm run format:check`              | Prettier 检查，排除[忽略列表](../.prettierignore)中的历史文档等文件                                                                           |
| 检查文档与项目技能      | `npm run check:docs`                | [检查入口与示例](agents/documentation.md#检查入口与示例)，已包含在 `npm run test:infra` 中                                                    |
| 修改统计文档或埋点      | `npm run audit:analytics`           | 事件名、敏感字段、隐私开关、文档与 CSP                                                                                                        |
| 只运行 Node 和前端测试  | `npm test`                          | 服务端测试、Web 和 QuickInk 的 Vitest                                                                                                         |
| 按本地改动选测          | `npm run test:changed -- --dry-run` | 预览命令，去掉 `--dry-run` 执行                                                                                                               |
| 提交前自检              | `npm run check`                     | 并行运行语法、ESLint、Prettier、全工作区 TypeScript、埋点、测试工具自检、服务端、Web 和 QuickInk 测试                                         |
| 检查整体覆盖率          | `npm run check -- --coverage`       | 将常规检查中的服务端和 Web 测试替换为带覆盖率的版本                                                                                           |
| 工作台完整检查          | `npm run check:all`                 | 带覆盖率的常规检查，再依次运行浏览器、Rust 和变异测试。需先配置 [Chromium](#浏览器测试) 和 [Rust](#桌面端测试)                                |
| QuickInk 或共享手写引擎 | `npm run test:quick-ink`            | QuickInk 的 Vitest 测试，已纳入 `npm test`、`npm run check`、`npm run check:all` 和 CI。原生打包和跨应用回归见[验证 QuickInk](#验证-quickink) |

[提交钩子](../.husky/pre-commit)先运行 lint-staged，通过后再运行 `npm run check`。如果提交在 lint-staged 阶段中断，直接查看终端中对应文件的报错。

[检查脚本](../scripts/check-all.mjs)默认按可用 CPU 核数的一半并行运行全部 9 项检查（上限 4 项，即同时运行 2 至 4 项），避免嵌套的多线程测试互相争抢资源。机器负载较高时，用 `npm run check -- --jobs 2` 限制并发。用 `npm run check -- --coverage --jobs 1` 可串行检查并生成覆盖率报告。`--jobs` 只控制顶层检查，各测试工具内部的并发设置保持不变。

三个工作区共用 [TypeScript 编译选项](../tsconfig.base.json)，各自保存增量检查结果，由[并行类型检查脚本](../scripts/typecheck.mjs)直接调用原生 `tsc` 并行核验。工作台和 QuickInk 构建时会复用各自的类型检查缓存。ESLint、[快速格式检查](../scripts/format-check.mjs)、[E2E 前端产物](../scripts/run-e2e.mjs)、macOS 离线回放、手写样例、QuickInk/Markdown 整包以及 MyWorld 桌面构建均按内容指纹缓存（设置 `WORKBENCH_FORCE_BUILD=1` 可强制跳过缓存）。缓存放在 `node_modules/.cache/workbench/`，删除该目录或重新执行 `npm ci` 后会重新生成。每次常规检查仍会运行全部服务端、Web 和 QuickInk 测试。

`npm run build` 和 `npm start` 共用[构建入口](../scripts/start-workbench.mjs)。`npm run build` 每次都[并行执行类型检查和 Vite 打包](../scripts/build-frontend.mjs)，类型检查失败时保留上次的产物。`npm start` 与 `npm run start:lan` 通过 Node 的 `--watch-path` 监听 `server/` 与 [start-workbench.mjs](../scripts/start-workbench.mjs)，改动后端时自动重启，不重启无关的静态前端构建。在构建输入和 `web/dist/` 文件内容均未变化时直接启动服务。首页、编辑器、终端或按需加载的资源缺失时会重新构建。需要强制重建并启动时运行 `npm start -- --rebuild`。

### 检查日志与排错

`npm run check` 默认只显示通过项的名称和耗时。某项失败后，其余检查会继续运行，最后汇总所有失败项并返回非零退出码。

1. **先看末尾汇总。** 找到失败项对应的复现命令。例如，看到 `[test:web] 失败`，就运行 `npm run test:web` 单独复现。
2. **找不到最早的报错时，打开汇总里的「完整日志」。** 本地终端最多显示每个失败项最后 8192 字节的输出，以及检查进程退出码或信号。完整日志合并了标准输出和错误输出，保存在 `work/agent/check-*/` 下。通过项的日志会自动删除。CI 会显示完整的失败输出。
3. **需要观察检查进度时，运行 `npm run check -- --verbose`。** 每行开头标明检查项。若多项输出交错，可追加 `--jobs 1`。详细模式和 `--coverage` 中的两项覆盖率检查会实时输出，不另存日志。

如果只有 `format:check` 失败，可用 `npx prettier --write README.md` 直接修复指定文件，将示例路径换成报错文件。需要批量格式化时运行 `npm run format`。

使用[任务快照与自验报告](#任务快照与自验报告)时，报告中的 `log` 指向 `work/agent/run-*/` 下的命令输出。若该命令是 `npm run check`，可从文件末尾的汇总找到各失败项的完整日志。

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

`--json` 只预览。配合 npm 的 `--silent` 可直接解析标准输出。结果包含比较基准 `base`（指定文件或任务快照时为 `null`）、去重后的 `files`、按执行顺序排列的命令参数数组 `commands` 和回退原因 `fallback`（正常时为 `null`）。需要同时定位相关说明或收集执行结果时，见[任务快照与自验报告](#任务快照与自验报告)。

| 变更                                                                                                                                                             | 自动选择                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 根目录、`docs/` 和 `.agents/skills/` 的 Markdown                                                                                                                 | 运行 `check:docs`，跳过 `docs/history/` 归档。已选 `test:infra` 或 `check` 时无需重复运行                      |
| `docs/analytics.md` 或埋点审计脚本                                                                                                                               | 运行 `audit:analytics`。统计文档同时触发文档检查                                                               |
| `scripts/check.mjs`、`scripts/test-markdown.mjs`、`scripts/test-tablet.mjs` 或 `scripts/check-all.mjs`                                                           | 前三者运行 `check:syntax`，后者运行 `check`。同时改动源码时保留额外的浏览器、Rust 和变异测试，跳过已包含的检查 |
| `scripts/typecheck.mjs`、`scripts/format-check.mjs`、`scripts/run-e2e.mjs`、`scripts/run-mutation.mjs`、`scripts/test-ipc.mjs`、`scripts/vite-lucide-direct.mjs` | 分别触发对应检查与 `test:infra`（`vite-lucide-direct.mjs` 另跑前端、QuickInk 与浏览器测试）                    |
| `scripts/` 和 `server/` 顶层的常规 `*.test.mjs` 文件                                                                                                             | 用一次 `node --test` 运行指定文件。已选整组检查时，跳过该组的单文件命令                                        |
| 文档检查、选测、CI 范围、覆盖率、变异结果校验、云端同步、依赖合并或打包构建脚本                                                                                  | 运行 `test:infra`                                                                                              |
| `packages/ink-kit/src/` 或 `apps/quick-ink/` 前端源码与配置                                                                                                      | `ink-kit` 按 Vitest 依赖图选测前端并加跑 `test:quick-ink` 与浏览器测试；`quick-ink` 运行 `test:quick-ink`      |
| `packages/ink-kit/native/` 共享 Swift 模块或 `apps/quick-ink/tests/` 原生测试                                                                                    | 运行 `test:server`（macOS 下覆盖蓝牙离线回放、QuickInk 锁区与 Apple Vision 手写识别）                          |
| 前端源码或测试                                                                                                                                                   | 只改前端测试时直接运行这些文件。源码按 Vitest 依赖图选测并加跑浏览器测试。改公共初始化或无匹配时跑全部前端测试 |
| [Web 测试配置](../web/vitest.config.ts)或[覆盖率报告脚本](../scripts/web-coverage.mjs)                                                                           | 运行 `coverage:web`，改报告脚本时加跑 `test:infra`。已选 `check` 时合并为 `check -- --coverage`                |
| 服务端实现或共享夹具                                                                                                                                             | 运行全部接口测试和浏览器测试，命中 [Stryker 范围](../stryker.config.json) 时加跑变异测试                       |
| E2E、Playwright 配置、前端入口或静态资源                                                                                                                         | 只改 `e2e/` 顶层常规 `*.spec.mjs` 时只运行对应文件。改共享夹具、配置、入口或资源时跑全部浏览器测试             |
| Rust 工作区或桌面端                                                                                                                                              | 运行 Rust 测试。修改桌面命令样例时同时运行前端相关测试                                                         |
| 删除或重命名代码、共享配置改动、未知文件、找不到基准                                                                                                             | 回退到 `npm run check:all`                                                                                     |

选中多项互相独立的命令时，`test:changed` 与 `--report` 会按最多 3 路并发执行（含 `check` 或 `check:all` 时仍串行独占），并保持结果数组与日志编号按计划顺序排列。

### 任务快照与自验报告

运行 `npm run --silent test:changed -- --help` 查看参数。在已有改动的工作区接手任务时，编辑前记录一次快照。下面三条命令在同一终端中分步运行。各次命令使用独立终端时，直接运行 `npm run --silent test:changed -- --snapshot`，用输出的编号替换后续命令中的 `"$snapshot"`。

```sh
snapshot=$(npm run --silent test:changed -- --snapshot)
# 完成编辑后，先核对选测范围和回退原因
npm run --silent test:changed -- --since "$snapshot" --report --dry-run
# 确认范围后执行
npm run --silent test:changed -- --since "$snapshot" --report
```

[快照](../scripts/changes.mjs)只在 `work/agent/snapshots/` 保存路径、可执行权限和内容指纹，不写 Git 索引。比较覆盖工作区中的已跟踪文件和 Git 未忽略的新文件。原本就有改动的文件再次编辑也会出现，恢复到快照内容后消失。报告的 `changes` 按 `added`、`modified`、`deleted` 分组，重命名会保留新旧路径。

快照按文件比较，无法区分同一时间其他人的编辑。发现无关改动时，用重复的 `--file` 限定范围。`--since`、`--file` 和 `--base` 三选一。快照缺失或损坏会停止选测，此时可指定文件，涉及删除时改用 Git 比较。

[自验报告](../scripts/test-report.mjs)使用 `--report`，可配合任一选测方式。它和 `--json` 互斥。预览和执行都会返回 `references`，列出引用相关文件或上级目录的现行文档和项目技能行号。文档扫描失败时，报告会附上 `referenceError`，选测照常进行。比如，定位练习存储的说明与测试可运行以下命令。

```sh
npm run --silent test:changed -- --file server/practice/store.mjs --report --dry-run
```

| `status`  | 如何处理                                                                                     |
| --------- | -------------------------------------------------------------------------------------------- |
| `planned` | 加了 `--dry-run`，只生成计划。查看 `files`、`commands` 和 `fallback`。                       |
| `skipped` | 没有选中检查。核对快照和文件范围。                                                           |
| `passed`  | 所选命令已全部通过。                                                                         |
| `failed`  | 至少一项失败。查看 `results` 中的 `exitCode`、`tail` 和 `log`，用 `command` 的参数数组复现。 |
| `stale`   | 命令都通过，但检查前后文件有变化。核对 `changedDuringRun` 后重新选测。                       |

报告模式依次执行全部选中命令，记录每项耗时和完整日志路径。失败时附上最多 4096 字节的末尾输出。`failed` 和 `stale` 返回非零退出码。执行期间的变更检测在 `--file` 模式下只比较指定文件，其他模式比较整个工作区。快照和日志均在 Git 忽略的 `work/agent/` 下，任务结束后可删除。

## 服务端和前端测试

- `npm run test:server` 检查本机 HTTP 接口、连接设置、项目身份、英语任务和统一练习。并发保存用例同时提交六份配置，检查每次响应和重启后的最终版本。
- `npm run test:web` 运行 Vitest。可按文件和用例名筛选，例如 `npm run test:web -- tests/App.integration.test.tsx -t 数学项目`。默认使用 jsdom。只测计算逻辑或命令参数的文件可在首行标注 `// @vitest-environment node`，跳过浏览器环境初始化。

Web 和 QuickInk 使用 Vitest `vmThreads` 池，严格保留每文件独立上下文隔离（`isolate: true`）。每条用例至少要执行一次 `expect` 断言。Web 默认使用可用并行数减一，最少 1 个线程，本地上限为 6，CI 上限为 4。排查并发问题时可用 `npm run test:web -- --maxWorkers=1` 串行运行。

### 验证统一练习

| 改动                                                                                            | 在根目录运行                                                       |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [题目解析、FSRS、进度与墨迹存储、练习接口](../server/practice.test.mjs)                         | `node --test server/practice.test.mjs`                             |
| [首页练习摘要、错题状态与复习到期边界](../server/practice-summary.test.mjs)                     | `node --test server/practice-summary.test.mjs`                     |
| [今日完成数和切换题库](../web/tests/App.integration.test.tsx)                                   | `npm run test:web -- tests/App.integration.test.tsx -t 题库`       |
| [FSRS 与只练一次的选题、上限和计数](../web/src/practice/__tests__/strategies.test.ts)           | `npm run test:web -- src/practice/__tests__/strategies.test.ts`    |
| [路线图导入、关口依赖、题组匹配与资料编辑](../web/src/practice/__tests__/RoadmapPanel.test.tsx) | `npm run test:web -- src/practice/__tests__/RoadmapPanel.test.tsx` |
| [路线图接口、跨库隔离、保存与重置](../server/roadmaps.test.mjs)                                 | `node --test server/roadmaps.test.mjs`                             |
| [练习流程、题型和墨迹](../web/src/practice/)及[数学手写工作区](../web/tests/practice/)          | `npm run test:web -- src/practice tests/practice`                  |

统一练习的 FSRS 由 [Node 服务](../server/practice/fsrs.mjs)执行。笔记卡片的解析和调度另见[桌面端测试](#桌面端测试)。

### 验证英语练习

| 检查范围                                                                                   | 在根目录运行                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------- |
| [代理](../server/english-proxy.test.mjs)转发任务、提交答案、处理错误和音频请求             | `node --test server/english-proxy.test.mjs` |
| [英语前端测试](../web/src/english/__tests__/)覆盖技能入口、阅读核对、拼写重写与 OCR 状态机 | `npm run test:web -- src/english/__tests__` |
| [首页英语进度、连接恢复与内置练习入口](../e2e/home.spec.mjs)                               | `npm run test:e2e -- e2e/home.spec.mjs`     |

以上测试使用模拟英语接口。手写识别与数位板映射另按[数位板真机前自验](#数位板真机前自验)检查。

### 验证 Markdown 编辑器

1. 运行 `npm run test:web -- src/editor src/shell/QuickOpenModal.test.tsx tests/webVault.test.ts tests/App.integration.test.tsx`。在[快速切换](../web/src/shell/QuickOpenModal.test.tsx)中改词后立即回车，应只打开新结果。将笔记移到废纸篓时，[Web 版](../web/tests/webVault.test.ts)应先复制文件，复制失败时保留原件。[独立编辑器测试](../web/src/editor/__tests__/StandaloneEditor.test.tsx)覆盖取消打开、延迟保存、失焦保存、保存期间继续输入及冲突另存。[写作测试](../web/src/editor/__tests__/writing.test.tsx)覆盖选区、格式、查找替换、任务框、目录定位及 YAML 属性编辑。
2. 运行 `npm run test:e2e -- e2e/markdown.spec.mjs e2e/home.spec.mjs`。[浏览器用例](../e2e/markdown.spec.mjs)分别验证两个入口。直接打开独立网页时，文件操作只显示「新建」「打开」。检查文内查找、替换与撤销、任务勾选和窄屏目录跳转。核对笔记抽屉关闭查找后可继续对选区加粗。从工作台拔出笔记再插回时，源码草稿和选区应保留。若先关闭来源工作台，弹窗仍可另存副本。[首页用例](../e2e/home.spec.mjs)检查编辑器按需加载和预览加载失败后的源码编辑。
3. 在 macOS 运行 `npm run test:markdown`。脚本并行构建并按内容缓存 [Markdown.app](../README.md#单独编辑文件)（含前端与整包缓存）和 `MarkdownSmoke` 测试程序，签名并验证后由 [WKWebView 测试程序](../apps/markdown/tests/main.swift)用临时文件检查 Finder 打开请求和自动保存。原生窗口内没有文件栏和格式工具。新建时只显示正文，有标题和属性的长文显示目录、进度和已有属性。缩窄窗口后侧栏收起，恢复宽度后重新出现。外部改写文件后再编辑，应出现冲突提示和「另存副本」，磁盘内容应保留外部版本。若修改了[共用打包流程](../scripts/build-webview-app.mjs)或[本地资源加载器](../packages/mac-webview/LocalBundleSchemeHandler.swift)，另运行 `npm run build:quick-ink`。
4. 手动检查 Markdown.app 的系统文件对话框时，新建一篇临时草稿。输入后系统关闭按钮应显示未保存标记，且不会自动弹出保存面板。按 `⌘S` 后取消，确认草稿和标记仍在。再次按 `⌘S` 选定新文件，确认标记消失。继续编辑并切换窗口，用另一款编辑器打开该文件核对内容。

排查[原生文件接口](../web/src/editor/files.ts)时，用 `{"action":"open"}` 请求系统选文件，用 `{"action":"save","content":"# 笔记"}` 保存当前文件。冲突后「另存副本」发送 `{"action":"saveAs","content":"# 笔记"}`，取消时返回空值，选择另一文件并写入成功后返回新文件名。网页不传本机路径。

### 验证 QuickInk

`npm run test:quick-ink` 与工作区类型检查已纳入 `npm run check`、`npm run check:all` 和 CI。修改共享引擎、圆环或 Swift 模块时，再运行 `npm run test:tablet` 回归工作台的数学手写和英语拼写。

1. 运行 `npm run test:quick-ink`。[测试](../apps/quick-ink/src/__tests__/quickInk.test.tsx)与[原生桥测试](../apps/quick-ink/src/__tests__/nativeBridge.test.ts)覆盖圆环方向与槽位配置、模拟落笔、图片裁剪、复制/OCR/保存调用和 WebKit 桥超时及降级。Canvas 和剪贴板使用模拟实现。
2. 只调前端时，运行 `npm run dev:quick-ink`，在 <http://127.0.0.1:5192/> 画几笔，轻按 `Tab` 打开圆环，检查切换画笔和撤销。浏览器预览使用独立的 `localStorage`，保存 PNG 时触发下载。
3. 在 macOS 上运行 `npm run build:quick-ink`。[打包脚本](../scripts/build-quick-ink.mjs)在前端源码、测试、配置、依赖锁和构建环境未变时复用上次校验过的前端，压缩资源损坏或缺失时会重建；Swift 默认本地采用增量开发编译（`-incremental -Onone`），传入 `--release` 或设置 `WORKBENCH_RELEASE=1`/`CI=1` 时启用 `-O -whole-module-optimization -dead_strip`。整包输入与签名结果均未变化时跳过重复打包与签名，安装时已安装应用与新包完全一致则跳过替换与重启。可用 `WORKBENCH_FORCE_BUILD=1 npm run build:quick-ink` 强制重建（仅强编 Swift 时可用 `WORKBENCH_FORCE_SWIFT=1`）。新包通过 `Info.plist` 检查、签名和验证后才会替换上次的构建产物。用 `codesign --verify --deep --strict work/quick-ink/QuickInk.app` 可单独核对签名。
4. 按[画板使用步骤](../README.md#quickink-画板)打开构建产物，无需安装。用临时内容验证全局唤出、粘贴图片、识别中英文并粘贴文字。连接数位板后检查唤出时锁区、移动和缩放后映射跟随、收起后恢复原映射。

[签名检查](../scripts/build-webview-app.mjs)默认选择唯一有效的 Apple Development 证书。有多个时，用 `security find-identity -v -p codesigning` 查看列表，将对应的证书指纹设为环境变量 `QUICK_INK_SIGNING_IDENTITY` 后重跑。没有开发证书的环境可用临时签名构建，内容变化后录屏授权可能失效。

已有开发签名的 `/Applications/QuickInk.app` 时，新包必须通过已安装版的身份校验。若校验失败，检查原证书是否可用。用 `codesign -d -r- /Applications/QuickInk.app` 查看身份要求，临时签名绑定单次构建的 `cdhash`，开发签名则包含应用标识和证书条件。更新后重新打开「屏幕批注」，确认能截取当前屏幕。

### 数位板真机前自验

在仓库根目录运行 `npm run test:tablet`。首次运行前安装 Playwright 的 Chromium。虚拟驱动在临时目录记录校准，浏览器使用模拟题库和合成笔迹。macOS 还需要 `swiftc`，回放程序只记录事件，不接管设备或移动系统光标。其他平台会列出跳过的原生检查。

| 观察到的问题                                       | 单独复现                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| 旋转、裁剪、心跳过期、部分写入失败或重启后校准丢失 | `node --test server/tablet.test.mjs`                                       |
| 蓝牙映射越界、圆变椭圆、压感或侧键离板后未释放     | `node --test server/tablet-native.test.mjs`                                |
| 笔迹、翻页、工具切换、侧键圆环、锁板与撤销         | `npm run test:web -- src/practice/ink src/tablet/__tests__ tests/practice` |
| 数学纸面偏移、缩放、断线、存储或失败后重试         | `npm run test:e2e -- e2e/math-practice.spec.mjs -g OTD`                    |
| 英语单线手写锁板、二键圆环与切回键盘               | `npm run test:e2e -- e2e/tablet-spelling.spec.mjs`                         |
| 识别服务与 macOS Vision 样例                       | `node --test server/handwriting-ocr.test.mjs`                              |

给 AI 排查时运行 `npm run --silent test:tablet -- --json`。每轮保留独立的 `work/tablet/run-*/report.json`。

1. 看 `status` 和 `results`。失败时按 `stage` 查 `tail`、完整 `log` 和 `artifacts`。即使前一组失败，后续组仍会执行。
2. 对照 `tablet.json` 的纸面测量、请求、驱动命令与前后状态。压感用例还记录输入采样、像素范围、轻重笔宽、断列和存储回读。检查 `pressure.png` 或 `ocr.png`，浏览器失败时可用 `npx playwright show-trace 路径/trace.zip` 回放。
3. 用失败组的 `rerun` 复现，补回归用例，修复后重跑整轮。排查偶发问题时在浏览器命令后追加 `--repeat-each=3 --workers=3 --retries=0`。若为 `stale`，按 `changedDuringRun` 核对运行中变动的文件并重跑。

浏览器拼写用例固定识别返回值，Vision 单独用合成图片验证。真机仍要检查蓝牙配对、系统权限、实际 HID 上报、落笔手感和端到端延迟。

### 验证外部 Agent 与互动图解

在仓库根目录执行以下命令。服务测试使用临时目录，浏览器测试启动独立服务，通过实际命令行客户端更新已打开的页面。

```sh
node --test scripts/workbench-mcp.test.mjs server/illustrations.test.mjs
npm run test:web -- src/illustration
npm run test:e2e -- e2e/agent.spec.mjs
```

[只读工具评测集](../scripts/fixtures/learning-tools.xml)使用全新的模拟库，供检查外部 Agent 查题和理解题目结构的能力。使用隔离的临时服务，不要重置个人练习进度。人工核对[两个图解示例](../README.md#互动图解)时，检查手机宽度下的可读性、键盘操作、更新前后草稿是否保留，以及切题后旧图是否消失。

### 复现连接设置失败

`npm run test:model` 默认用 fast-check 的种子 42 生成 24 组编辑序列，每组在独立临时目录中检查连续保存、拒绝无效输入和重启后的配置。CI 额外使用工作流运行编号作为种子，生成 500 组。同一次工作流重跑时种子不变。

失败日志中的 `Counterexample` 是自动缩减后的输入。用相同代码和锁定依赖复现时，将第一行的种子替换为 CI 运行编号。若要直接回放失败样例，把第二行的 `FC_SEED` 和 `FC_PATH` 换成日志中的 `seed` 和 `path`。

```sh
FC_SEED=123 FC_RUNS=500 npm run test:model
FC_SEED=42 FC_PATH='0:0:0:5:1:1:1:2' npm run test:model
```

### 检查测试能否发现行为变化

`npm run test:mutation` 通过[变异测试入口](../scripts/run-mutation.mjs)调用 Stryker，在隔离副本中逐处改写 `server/connections.mjs`、`server/http-json.mjs`、`server/media-type.mjs` 和 `server/projects.mjs`。脚本按可用 CPU 核数动态设置并发，并将增量状态保存在 `node_modules/.cache/workbench/stryker-incremental.json`；任何非变异服务端源码、测试、配置、锁文件或 Node 版本变化（或设置 `WORKBENCH_FORCE_BUILD=1`）时自动追加 `--force` 全量重跑。先看 `work/mutation/index.html` 中标为 `Survived` 的改动，再针对用户能观察到的行为补用例。

每个变异依次运行[JSON 编解码与限流](../server/http-json.test.mjs)、[项目检测与英语任务](../server/projects.test.mjs)、[连接设置与工作台接口](../server/workbench.test.mjs)，最后运行其余 `server/*.test.mjs`。某组失败后，该变异已被识别，后续组就不再运行。原始代码和所有存活的变异都要通过全部四组测试。前三组各用一个独立的 Node 进程，省去单文件测试的额外子进程。

[Stryker 配置](../stryker.config.json) 要求总分至少 95%。[结果校验脚本](../scripts/verify-mutation.mjs) 还要求每个文件至少 95% 的变异被测试识别。缺少结果、超时或运行出错也会失败。每个变异最多额外预留 20 秒。仅在变异测试中使用 `--test-force-exit`，每组测试结束后退出，避免被变异删除的清理逻辑拖住进程。请求是否按时中止和清理仍由模拟时钟断言。原始结果在 `work/mutation/report.json`。

## 浏览器测试

首次运行前安装 Chromium。测试使用临时端口、独立配置和模拟英语服务，无需启动三个学习项目。

```sh
npx playwright install --only-shell chromium
npm run test:e2e
```

[测试环境](../e2e/fixtures.mjs)为每条用例指定独立的题库目录、临时端口和模拟进度文件，并自动拦截未声明的 `pageerror` 与 `console.error`，[Playwright 配置](../playwright.config.mjs)默认开启 `fullyParallel: true` 全并行执行。可用 `npm run test:e2e -- e2e/learning.spec.mjs` 单独运行学习用例。

- [首页](../e2e/home.spec.mjs)覆盖连接保存、英语进度、超时恢复、乱序响应、布局、今日时间轴拖拽排程与支线持久化，以及首页按需加载边界。
- [学习流程](../e2e/learning.spec.mjs)覆盖手动待办、笔记保存与重读、右侧反链面板、真实库录题、「只练一次」答题保留进度、做题页按需加载和练习面板精简校验。笔记测试以 Chromium 的来源私有文件系统代替目录选择弹窗，仍通过真实文件句柄读写。
- [手写拼写](../e2e/tablet-spelling.spec.mjs)覆盖单线书写、锁区失败与恢复、笔侧键圆环和键盘切换。[互动图解](../e2e/agent.spec.mjs)的专项检查见[验证外部 Agent 与互动图解](#验证外部-agent-与互动图解)。
- [数学练习](../e2e/math-practice.spec.mjs)覆盖手写、矢量快照、悬停翻题、选择题识别、迁移变式和 OpenTabletDriver 自动锁板。手写工作区截图保存在 `work/playwright/` 下各用例的输出目录中，重试和重复运行各有独立目录。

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

构建输出在 `work/e2e-dist/`，由[浏览器测试入口](../scripts/run-e2e.mjs)按内容指纹缓存（若同指纹的 `web/dist/` 已校验通过则直接复制复用，`WORKBENCH_FORCE_BUILD=1` 强制重建）。JUnit 报告在 `work/reports/playwright.xml`。CI 失败后会重试一次，重试才通过仍判失败，详见 [Playwright 配置](../playwright.config.mjs)。

### 首页视觉回归

`npm run test:visual` 在 1280 和 390 像素宽的窗口中检查「学习项目」和「英语单词待刷」区域是否横向溢出。仅 macOS 对比[基准图](../e2e/home.spec.mjs-snapshots/)，允许最多 0.5% 的像素差异。GitHub 托管的 macOS 机器与本机的文字渲染有差异，Actions 使用带 `-github` 的基准图。

先在 `work/playwright/` 查看实际截图和差异图。确认变化符合设计后，在 macOS 上执行以下命令，检查基准图变化并复测。常规检查不会自动更新基准图。

```sh
npm run test:e2e -- --grep @visual --update-snapshots=changed
npm run test:visual
```

## 桌面端测试

### 打包与更新 MyWorld

在 macOS 上准备好 Rust、Xcode 命令行工具和[工作区依赖](../README.md#启动)。**先检查「应用程序」里是否已有 MyWorld。** [更新脚本](../scripts/build-desktop.mjs)在应用副本中更新主程序和图标，保留 `myworld-mcp` 等辅助程序，签名校验通过后再替换原包。

首次安装或遇到「未找到现有 /Applications/MyWorld.app」时，在仓库根目录运行以下命令。npm 会按需下载 Tauri 2 命令行工具。

```sh
npm exec --package=@tauri-apps/cli@2 -- tauri build --bundles app
```

构建成功后，将 `target/release/bundle/macos/MyWorld.app` 复制到「应用程序」。已有应用时，按目的选择下表中的命令。

**默认更新会重启正在运行的 MyWorld，请先保存草稿和终端输出。** 内嵌终端还有任务时，可用 `npm run install:desktop -- --keep-running` 保留当前会话，下次启动时使用新版本。

| 目的           | 在仓库根目录运行                       | 结果                                                                    |
| -------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| 只验证编译     | `node scripts/build-desktop.mjs`       | 生成 `target/desktop/myworld-workbench`，保留已安装的应用和运行中的会话 |
| 更新现有应用   | `npm run install:desktop`              | 替换主程序并重新签名。原来未运行时保持关闭，追加 `-- --open` 可主动打开 |
| 减小主程序体积 | `npm run install:desktop -- --release` | 使用 `target/release/` 下的产物更新，沿用 release 构建缓存              |

以上三条命令都会检查前端类型（前端缓存命中时直接复用原生 TS7 检查），复用与 `npm start` 相同的[前端缓存](#选择检查范围)。要强制重建前端与原生程序，在命令前加 `WORKBENCH_FORCE_BUILD=1`。默认的 [desktop 配置](../Cargo.toml)在 `target/desktop/` 为工作区启用 `opt-level = 1`、增量编译和并行依赖编译，并在开发与测试配置中以 `-Os` 编译 `libsqlite3-sys`；内部 crate 关闭空 doctest，`src-tauri` 仅编译 `rlib`。

默认安装时，Rust 和前端并行构建。前端随应用签名，保存在应用包的 `Contents/Resources/web/` 下。只改前端时按内容指纹复用 Rust 主程序（`desktop-rust-*.stamp.json`）；若已安装的 `/Applications/MyWorld.app` 与当前构建产物一致且通过签名校验（`desktop-install.stamp.json`），则跳过重复拷贝、重签和重启。[应用启动时](../src-tauri/src/bundle_assets.rs)一次性读入资源，因此用 `--keep-running` 更新后，旧窗口仍能按需加载原版本的页面。直接运行编译脚本和使用 `--release` 时，前端仍嵌入主程序。

MyWorld 和 QuickInk 在安装前都通过 AppKit 请求旧进程正常退出（未运行时先由 `lsappinfo` 快速跳过）。进程退出后立即替换应用，等待超过 12 秒会中止安装并保留旧包。

看到「已更新并校验」后，按 [MyWorld 桌面版](../README.md#myworld-桌面版)检查本机服务。验证构建缓存、Cargo 参数和幂等安装可运行 `node --test scripts/start-workbench.test.mjs scripts/build-desktop.test.mjs`。[这组测试](../scripts/build-desktop.test.mjs)与[启动测试](../scripts/start-workbench.test.mjs)使用临时目录并模拟 Cargo 调用，不会替换已安装的应用。

### 更新 macOS 应用图标

修改 [MyWorld](../src-tauri/icons/icon.svg)、[QuickInk](../apps/quick-ink/macos/AppIcon.svg) 或 [Markdown](../apps/markdown/macos/AppIcon.svg) 的 SVG 后，在装有 librsvg 的 Mac 上运行 `node scripts/build-app-icons.mjs`（并行处理各尺寸并按 SVG 内容缓存，`--force` 或 `WORKBENCH_FORCE_BUILD=1` 强制重生成）。把生成的 ICNS 和 MyWorld 的 PNG 与源图一起提交。日常打包直接使用这些资源，无需安装 librsvg。

重新打包对应应用后，在 Finder 核对图标。若仍显示占位图，检查应用包中 `Contents/Info.plist` 的 `CFBundleIconFile` 是否与 `Contents/Resources` 中的 ICNS 文件同名。

### 验证 Rust 模块与桌面命令

只改 Rust 笔记卡片解析或复习算法时，可先在仓库根目录运行 `cargo test --locked -p mw-learn`，跳过桌面壳和 SQLite 索引的编译。只检查类型时用 `cargo check --locked -p mw-learn --tests`。修改其他模块时，把包名换成 `mw-core`、`mw-vault` 或 `mw-index`。单包测试不会验证依赖它的上层模块，提交前再运行完整的 Rust 测试。

开发和测试构建为工作区代码保留完整调试信息，第三方依赖只保留源码行号。需要在调试器里查看依赖的局部变量时，可用 `cargo test --locked -p mw-learn --config 'profile.dev.package."*".debug=2'` 临时恢复，首次切换会重新编译依赖。

`npm run test:rust` 需要 Rust 和 Tauri 构建环境，覆盖 Rust 工作区和桌面端。以下两项可单独运行。

- **桌面命令**用 `npm run test:ipc` 通过[并行 IPC 测试脚本](../scripts/test-ipc.mjs)同时核对前后端。修改命令时同步更新[请求样例](../web/tests/desktop-commands.json)、[前端调用](../web/tests/desktop.test.ts)和[桌面端断言](../src-tauri/src/ipc_tests.rs)。前端检查命令名和参数。Rust 通过 Tauri 模拟运行时调用生产处理器，在临时目录和独立索引中检查响应、落盘、检索、评分与撤销。原生窗口和系统废纸篓操作不在测试范围内。
- **真实笔记库**有 3 项只读测试，默认忽略。使用 `WORKBENCH_TEST_VAULT="/参考库的绝对路径" npm run test:rust:vault` 运行。参考库需包含预期的 `knowledge/`、`check/` 和调度记录，缺少目录或数据会报错。

## 覆盖率与报告

`npm run coverage` 依次生成 Node 和 Web 报告。Rust 覆盖率单独运行，`npm run test:rust` 和 `npm run check:all` 均无需安装 LLVM 覆盖率工具。

| 命令                                                 |  行 | 分支 | 函数 | LCOV 报告                     |
| ---------------------------------------------------- | --: | ---: | ---: | ----------------------------- |
| `npm run coverage:server` 核心服务                   | 90% |  90% |  85% | `work/coverage/server.info`   |
| `npm run coverage:server` 统一练习                   | 90% |  75% |  85% | `work/coverage/server.info`   |
| `npm run coverage:web`（含 `packages/ink-kit/src/`） | 80% |  75% |  65% | `work/coverage/web/lcov.info` |
| `npm run coverage:rust`                              | 80% |    — |    — | `work/coverage/rust.info`     |

服务端测试只运行一次。[覆盖率校验脚本](../scripts/verify-server-coverage.mjs)分别检查 `server/practice/` 和其余服务端源码。两组独立达标才通过。脚本会核对所有 `server/**/*.mjs`，排除 `*.test.mjs` 和 `server/testing/`。报告缺少源码时，先检查测试是否加载了该模块。增量报告仍按 Node 整体汇总。

多轮 `npm run coverage:web` 可以同时运行。每轮单独收集数据，生成 LCOV 和 JSON 摘要后才替换 `work/coverage/web/`。如果用例失败且没有生成报告，目录中可能仍是上次的结果。先核对本轮退出码，再查看增量覆盖率。

首次生成 Rust 覆盖率时运行以下命令。

```sh
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --version 0.9.4 --locked
npm run coverage:rust
```

[增量覆盖率脚本](../scripts/coverage-changed.mjs) 读取已有报告。**改完代码先重新生成对应报告**，再运行 `npm run coverage:changed` 查看 Node 和 Web，或 `npm run coverage:changed -- --rust` 查看 Rust。默认比较 HEAD，可用 `npm run coverage:changed -- --rust --base origin/main` 指定目标分支，去掉 `--rust` 即可比较 Node 和 Web。

增量统计只计入 LCOV 中有执行计数的新增和修改行，包括未跟踪源码，忽略删除行。LLVM 汇总行数与逐行记录可能略有差异。PR 摘要以目标分支的共同祖先为基准，增量结果仅供审查，CI 按上表检查整体门槛。

### CI 按变更选择检查

[Checks](../.github/workflows/ci.yml) 在 PR 进入待审、更新或重新打开时运行。草稿不启动作业。推送到 `main` 时，从上一次成功的主分支推送算起，覆盖中途取消或失败的推送。PR 则比较目标分支基准与本次预合并结果。需要全量重查时，在 Actions 中选择 Checks → Run workflow。

Linux 的 `scope` 先运行[选测脚本](../scripts/ci-scope.mjs)，合并所有变更路径的检查范围，重命名同时计算新旧路径。随后 `check` 与选中的 `contracts`、`desktop` 并行运行。选测作业不安装项目依赖。

| 变更范围                                                            | 运行内容                                                                                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 仅根目录、`docs/` 或项目技能中的 Markdown                           | 格式、测试工具自检（含文档检查）和埋点审计                                                                                    |
| Rust 工作区或 Tauri                                                 | 上述基础检查，加 Rust 测试和覆盖率                                                                                            |
| 前端测试或 QuickInk 前端源码与配置                                  | 带覆盖率的常规检查（含 `test:quick-ink`）。桌面命令样例还会触发 Rust 测试和覆盖率                                             |
| `packages/ink-kit/native/` 或 `apps/quick-ink/macos/`               | macOS 原生蓝牙回放、Apple Vision 识别、QuickInk 和 Markdown 打包与签名验证、WKWebView 测试。`ink-kit/native` 同时运行常规检查 |
| 前端源码、`packages/ink-kit/src/`、静态资源、E2E 或 Playwright 配置 | 带覆盖率的常规检查、Linux 浏览器测试、macOS 原生检查和首页视觉回归                                                            |
| 服务端                                                              | 带覆盖率的常规检查、连接配置随机测试和变异测试。改实现时加跑两端浏览器测试；改原生包装器或测试时触发 macOS 原生检查           |
| npm 依赖、工作流、其他未识别路径或基准不可用                        | 全部检查                                                                                                                      |

### CI 构建缓存

- `check` 缓存 `node_modules/.cache/workbench/`（TypeScript、ESLint、Prettier 缓存），并按 Playwright 版本缓存 Chromium（Linux `~/.cache/ms-playwright`，macOS `~/Library/Caches/ms-playwright`）。
- `contracts` 缓存 Stryker 增量状态与环境指纹，并并行运行 `test:model` 与 `test:mutation`。
- Rust 测试和覆盖率各自复用已编译的第三方依赖。保存缓存前用 `cargo clean --workspace` 移除工作区产物。架构、系统、工具链、Cargo 清单或锁文件变化后重新编译依赖。每次仍运行工作区测试并生成新的覆盖率报告。
- macOS 在 `npm ci` 后恢复 Swift 缓存，包括数位板回放程序、手写识别样例、QuickInk 原生程序和 Markdown 测试程序。缓存按架构、系统、SDK、Swift 版本和相关源码区分。命中后仍运行原生测试，验证签名并运行 [Markdown 原生测试](#验证-markdown-编辑器)。

### 在 CI 中找报告

GitHub Actions 将实际运行的检查产物保留 5 天。

| 作业                 | 运行内容                                                                                                 | 产物                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `check`（Linux）     | 带覆盖率的常规检查和浏览器测试                                                                           | `web-server-reports`，失败时另有 `playwright-failures` |
| `contracts`（Linux） | 连接配置随机测试和变异测试                                                                               | `mutation-report`                                      |
| `desktop`（macOS）   | Rust 测试与覆盖率、蓝牙和 Vision 测试、QuickInk 和 Markdown 打包与签名验证、WKWebView 测试、首页视觉回归 | `rust-coverage`，失败时可查看 `visual-diffs-macos`     |
