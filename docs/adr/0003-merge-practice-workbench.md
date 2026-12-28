# ADR-0003 并入统一练习平台

状态：已接受

下文记录并入时的实现。后续[练习策略提议及试行范围](0005-practice-orchestration-and-memory-strategy.md)说明了学习概览和笔记抽屉的入口变化。[ADR-0006](0006-native-english-practice-and-tablet-spelling.md) 更新了英语项目的只读边界，数学和计算机项目的边界保持不变。

## 决策

将 `practice-workbench` 并入 `learning-workbench`，与首页、英语入口、学习概览和笔记抽屉共用前端和本机服务。统一练习取代独立的卡片复习页（`FlashcardReviewView` 和 `ReviewScratchpad`）。

[ADR-0001](0001-local-read-only-learning-hub.md) 对三个外部接入项目的只读边界保持不变。统一练习由工作台自行管理，取代 [ADR-0002](0002-unified-workbench.md) 中仅在 Web 会话内保存复习状态的方式。Web 与桌面版通过同一套服务接口保存练习进度，刷新页面后仍可继续。

## 合并范围

- [练习服务](../../server/practice/)负责 Markdown 题目解析、FSRS 调度、练习状态和矢量墨迹存储。接口挂载在 `/api/practice/*`，题库资源通过 `/vault-assets/*` 提供。默认仅监听 `127.0.0.1:5188`，[局域网访问](../../README.md#局域网访问)需显式开启。
- [练习页面](../../web/src/practice/)与首页共用题库选择和学科进度。编辑器保留[卡片预览和行内预览](../../web/src/review/)，桌面端保留 [Rust 模块](../../crates/)和 [Tauri 命令](../../src-tauri/)。
- 数学选择、填空和问答题都可使用 [MathInkBoard](../../web/src/practice/components/MathInkBoard.tsx)。浏览器在 IndexedDB 缓存草稿。服务按题目保存草稿，提交含笔迹的作答时另存不可变快照。

## 数据保存

服务启动时确定[题库根目录](../../README.md#使用真实题库)。练习服务读取其中的 `check/`，录入新题时也写入这里。前端在编辑器中选择目录只会改变笔记读写范围。保留的 Rust 调度命令继续管理笔记卡片的记录。

真实题库和模拟演练库分别保存进度与墨迹。后续新增的路线图也按题库隔离。具体路径见[数据保存位置](../../README.md#数据保存位置)，当前重置范围见[统一练习](../../README.md#统一练习)。

macOS 打包版通过[固定的本机地址](../../web/src/contracts/serviceOrigin.ts)访问练习服务。[HTTP 处理器](../../server/index.mjs)允许 `tauri://localhost` 跨域访问练习接口和题库资源，并处理 `/api/practice/*` 的预检请求。连接设置仍须从工作台网页保存。
