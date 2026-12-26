---
name: workbench-evolution
description: 读取 PostHog（project 847250）使用轨迹并交叉核对本地代码，诊断稳定性、UI 摩擦与业务模型瓶颈。当用户要求分析轨迹、复盘使用数据、排查功能冷热或优化工作台 UI 与业务模型时使用。
---

本技能用于把 PostHog 中的真实使用轨迹转化为证据充分、改动最小、可量化复测的工作台迭代方案。

## 参考资料指针

- 字段口径、隐私边界与全部 20 个 v2 事件定义：[`docs/analytics.md`](../../../docs/analytics.md)
- 可直接运行的 ClickHouse/HogQL 标准查询库：[`docs/analytics-queries.sql`](../../../docs/analytics-queries.sql)

## 执行步骤

### 1. 核对数据契约与可用样本

1. 通过只读 PostHog MCP 针对项目 `847250`（`properties.app = 'learning-workbench'`）调用 `read-data-schema`，确认线上已入库事件名与属性字段。
2. 如需核对字段语义或分桶口径，读取 [`docs/analytics.md`](../../../docs/analytics.md)。

**完成标准**：明确本次分析时间窗（默认近 7 天轨迹、近 14 天稳定性/摩擦、近 30 天功能热度），并确认样本覆盖的 `schema_version`。

### 2. 拉取四维轨迹与诊断指标

读取 [`docs/analytics-queries.sql`](../../../docs/analytics-queries.sql)，通过 `posthog:exec`（`execute-sql`，`project_id: 847250`）运行与本次目标相关的查询（全面复盘时跑齐 4 组）：

1. **会话轨迹重放**：按 `$session_id` + `timestamp ASC` + `trace_seq ASC` 还原完整操作序列（东八区时间）、`dwell_ms`、`viewport_bucket` 与业务上下文快照。
2. **UI 摩擦与中途放弃榜**：短停留跳出（`<10s`）、搜索无果或放弃（`search_ended`）、连接设置取消/失败、连续手动刷新（`consecutive_count >= 2`）与 `$rageclick`。
3. **稳定性与延迟 SLO**：`$exception`、`review_rate_failed`、`project_check_issue`（含 `p95_latency_ms`）与 `vault_opened` 失败率/耗时。
4. **业务模型诊断**：待办生命周期（`todo_action` 按 `age_bucket` 删改比）、卡片复习漏斗（`review_session_ended` 完成/退出/切换比、`avg_flip_ms`、`again_count`、`undo_count`、`stuck_count` 与题型结构）、30 天功能热度与低频入口。

样本量偏小时，放宽时间窗至 30 天并在结论中明确标注样本数与置信度。

**完成标准**：已取得具体事件计数、比率/分位耗时和典型会话轨迹片段。

### 3. 交叉核对本地代码根因

将高优先异常和摩擦信号逐一映射到本地实现，定位交互路径、状态逻辑或业务边界原因：

- 主视图、待办、搜索、笔记抽屉与侧栏：`web/src/App.tsx`
- 接入项目检测、刷新与连接设置：`web/src/home/projects.ts`、`web/src/home/ProjectLinks.tsx`、`web/src/home/HomeView.tsx`、`web/src/home/EnglishView.tsx`
- 知识卡片复习与 FSRS 循环：`web/src/review/FlashcardReviewView.tsx`
- 埋点定义与脱敏规则：`web/src/analytics/taxonomy.ts`、`web/src/analytics/privacy.ts`

**完成标准**：每条待优化结论都同时绑定 PostHog 量化证据与本地 `file:line` 根因。

### 4. 三维归类并输出最小高 ROI 实验

按以下三类呈现诊断报告（无触发项显式注明「近 N 天无触发」）：

- **(a) 稳定性缺陷（Stability Bugs）**：报错、失败率、超时与慢检测。
- **(b) UI / 交互摩擦（UI/Interaction Friction）**：短跳出、搜不到、反复刷新、设置流失、狂点与响应式断点问题。
- **(c) 业务模型假设（Business-Model Hypotheses）**：待办长期积压后删除、复习中途退出或高翻面犹豫/卡壳、长期零使用的功能入口、演示模式滞留。

随后提出 **1–3 个最小高 ROI 实验**，每个实验必须列出：

1. **证据与根因**：引用的事件指标、典型轨迹和对应源码位置。
2. **最小改动**：目标文件与精确的 UI/逻辑调整方案。
3. **量化成功指标**：明确复测时间窗、目标 PostHog 事件及通过阈值（如 `search_ended` 中 `dismissed` 占比下降、`view_changed` `<10s` 跳出率下降或 `review_session_ended` 完成率提升）。
4. **治理与验证**：若实验新增或调整埋点，同步更新 `web/src/analytics/taxonomy.ts` 与 `docs/analytics.md`，并执行 `npm run audit:analytics` 与既有测试套件。

**完成标准**：输出完整三维诊断 + 1–3 个可直接排期和量化验证的最小实验方案，且所有结论均有实测数据或代码依据。
