---
name: workbench-evolution
description: 分析工作台 PostHog 使用轨迹、复盘功能热度，或依据使用数据优化稳定性、界面与业务模型时使用。用只读查询和本地代码验证假设。
---

## 1. 确认样本

先读[查询与解读](../../../docs/analytics.md#查询与解读)。通过只读 PostHog MCP 在项目 `847250` 调用 `read-data-schema`，核对线上事件和属性。用 `properties.app = 'learning-workbench'` 限定范围，记录时间窗、样本数和 `schema_version`。字段含义见[事件词典](../../../docs/analytics.md#事件词典)。

没有访问权限或查询失败时，说明缺少的证据。仍可核对本地实现和查询，列出待验证的假设。只有成功查询且计数为零时，才报告该时间窗内无记录。

## 2. 按问题查询

用 `execute-sql` 在同一项目逐条执行 [HogQL 查询](../../../docs/analytics-queries.sql)。专项分析只跑相关组，全面复盘覆盖四组。样本少时可扩至 30 天，注明实际窗口和不确定性。

| 问题     | 查询  | 解读                                                                                                          |
| -------- | ----- | ------------------------------------------------------------------------------------------------------------- |
| 操作顺序 | 1     | 近 7 天按会话和时间还原轨迹，页内用 `trace_seq` 辅助排序。注明查询截断的片段                                  |
| 交互受阻 | 2     | 近 14 天的短停留、搜索无果或放弃、设置取消或失败、重复刷新和连续点击。计算占比时另查同范围的总次数            |
| 稳定性   | 3a–3c | 近 14 天的异常、答题提交失败和项目检测问题，近 30 天的笔记目录打开失败率与耗时。项目检测的 p95 仅代表上报样本 |
| 学习行为 | 4a–4c | 近 30 天按来源和时长看待办删除与完成，按 `cram` 分开看刷题和 FSRS 复习，再核对功能使用频次                    |

**统一练习**用 `review_session_ended` 的完成和退出次数、提交数、`again_count` 与耗时。查询 4b 中旧复习页的翻面、卡壳、撤销和题型统计无法衡量当前行为。结束事件混合真实库与模拟库，不能直接得出真实库完成率。

## 3. 对照实现

逐项核对高优先级信号的触发条件和状态变化。

- 主视图、搜索、笔记抽屉和侧栏见 `web/src/App.tsx`。待办计数和操作见 `web/src/home/useTodayTodos.ts`。
- 项目检测、刷新和连接设置见 `web/src/home/projects.ts`、`web/src/home/ProjectLinks.tsx`、`web/src/home/HomeView.tsx` 和 `web/src/english/EnglishWorkspaceView.tsx`。
- 统一练习与 FSRS 复习见 `web/src/practice/PracticeView.tsx` 和 `web/src/practice/components/SessionRunner.tsx`。
- 事件定义和脱敏规则见 `web/src/analytics/taxonomy.ts` 和 `web/src/analytics/privacy.ts`。

每条结论附事件计数、分母或耗时分位数、典型轨迹和本地 `file:line`。区分可复现的原因和仍需验证的推测。

## 4. 提出可复测的改进

按稳定性、交互受阻和业务模型假设整理发现。对有证据的问题提出 1–3 个最小实验，每个写明目标文件、具体改动、基线、复测窗口、目标事件和通过阈值。若调整埋点，按[修改埋点](../../../docs/analytics.md#修改埋点)同步实现、文档和测试。
