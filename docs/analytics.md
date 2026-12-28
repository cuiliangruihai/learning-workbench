# 使用统计与隐私（PostHog v2）

[学习工作台](../README.md) 无需 PostHog 即可运行。未配置项目令牌时，前端不会向 PostHog 发送事件。即使关闭上报，当前页面仍会在内存中保留最近 200 条清洗后的自定义事件，供 `getRecentTrajectory()` 和测试读取。刷新页面会清空这份记录。

[配置开关](#配置开关) · [上报范围](#上报范围) · [事件词典](#事件词典) · [查询与解读](#查询与解读) · [修改埋点](#修改埋点)

## 配置开关

1. 如果还没有 `web/.env.local`，将 [web/.env.example](../web/.env.example) 复制为该文件。Git 会忽略本地配置。
2. 按下表填写需要的变量。只使用公开项目令牌，前端构建会包含这些值。
3. 重新运行 `npm run dev` 或 `npm start`。打包的桌面版需重新构建。

| 变量                          | 用途                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `VITE_PUBLIC_POSTHOG_KEY`     | 以 `phc_` 开头的项目令牌。留空即关闭上报                                         |
| `VITE_PUBLIC_POSTHOG_ENABLED` | 设为 `false` 可保留令牌并停用上报                                                |
| `VITE_PUBLIC_POSTHOG_HOST`    | 接收地址，默认美区 `https://us.i.posthog.com`，欧区用 `https://eu.i.posthog.com` |
| `VITE_PUBLIC_POSTHOG_UI_HOST` | 可选的控制台地址，默认从接收地址推导                                             |

[初始化逻辑](../web/src/analytics/index.ts) 在 `MODE=test`、`navigator.webdriver === true`（包括 Playwright）或接收地址无效时跳过 PostHog 初始化。接收地址支持 HTTPS，本机回环地址也可用 HTTP，地址不能带账号密码。自托管时需同步更新 [Node 服务](../server/index.mjs) 和 [Tauri 配置](../src-tauri/tauri.conf.json) 中的 `connect-src`。

## 上报范围

- **学习内容**保存在[工作台的本地存储](../README.md#数据保存位置)中。自定义事件不应包含笔记正文、文件名、路径、卡片正反面、卡壳备注、待办文案、搜索原文或项目连接网址。
- **交互记录**在启用后发往配置的接收地址，包含操作类型、状态、计数、耗时和分桶结果。SDK 使用 `localStorage` 持久化状态，发送时保留顶层 `token` 和 `distinct_id`。
- **点击与异常**由 SDK 处理。自动点击采集限于按钮和链接，排除 `.cm-editor` 等区域，并遮蔽文本和元素属性。还启用了连续点击（`$rageclick`）、离开页面（`$pageleave`）、未捕获错误和未处理的 Promise 拒绝（`$exception`）。主动调用 `trackException` 会附加 `area`、版本和视口分组。
- **关闭的功能**包括会话录屏、问卷、热力图、无响应点击采集、功能开关轮询和自动页面浏览统计。视图切换由 `view_changed` 记录。SDK 使用 `posthog-js/no-external` 并禁用外部依赖加载。

[清洗逻辑](../web/src/analytics/privacy.ts) 在自定义事件写入内存前过滤敏感键，在发送前通过 `before_send` 再次检查。当前页和来源页 URL 会去除查询参数与片段，仍可包含主机和路径。点击事件移除 `$el_text` 和元素的 `attr__*` 属性。异常消息、堆栈和自定义字符串中匹配规则的本机路径会替换为 `[local-path]`。新增字段时仍需检查实际取值，避免把学习内容拼进错误消息。

## 事件词典

[事件类型与分桶函数](../web/src/analytics/taxonomy.ts) 定义了 20 个自定义事件。下文用 `?` 标记可选字段。SDK 自动采集的事件另见[上报范围](#上报范围)。

### 公共字段

SDK 注册 `app: "learning-workbench"`、`runtime`（`web` 或 `tauri`）、`app_env` 和 `schema_version: 2`。[轨迹模块](../web/src/analytics/trajectory.ts) 为每条自定义事件写入版本、从 1 开始的页内序号 `trace_seq` 和视口分组 `viewport_bucket`。

| 类型               | 取值                                                                           |
| ------------------ | ------------------------------------------------------------------------------ |
| `ViewportBucket`   | `compact`（小于 768 px）、`tablet`（768–1099 px）、`desktop`（至少 1100 px）   |
| `CountBucket`      | `0`、`1-50`、`51-200`、`201-1000`、`1000+`                                     |
| `SmallCountBucket` | `0`、`1-5`、`6-20`、`21-100`、`101-300`、`300+`                                |
| `QueryLenBucket`   | `0`、`1-2`、`3-8`、`9+`                                                        |
| `AgeBucket`        | `today`、`1-3d`、`4-7d`、`7d+`。按创建后经过的时长计算，`today` 指不足 24 小时 |
| `ErrorKind`        | `validation`、`network`、`timeout`、`permission`、`server`、`unknown`          |

启动和切换视图时的[业务快照](../web/src/App.tsx)包含英语状态 `english_status`、待练与逾期分组 `english_pending_bucket` 和 `english_overdue_bucket`，以及手动待办数 `todos_open_count` 和 `todos_done_count`。`cards_due_bucket` 按当前题库未勾选学科的到期卡数分组，可能包含模拟数据。

**`is_demo_mode` 的含义取决于事件。** 在 `app_opened` 和 `view_changed` 中，它表示编辑器是否使用演示笔记。在 `review_session_started` 中，它表示本轮练习是否使用模拟演练库。两项选择互相独立。

### 导航（navigation）

| 事件                  | 触发时机                     | 字段                                                    |
| --------------------- | ---------------------------- | ------------------------------------------------------- |
| `app_opened`          | 应用启动                     | `is_demo_mode`、`theme`、可选业务快照                   |
| `view_changed`        | 切换主视图                   | `from`、`to`、`dwell_ms?`、`is_demo_mode`、可选业务快照 |
| `viewport_changed`    | 窗口宽度跨越分组边界         | `from`、`to`                                            |
| `note_drawer_toggled` | 开关抽屉、展开或退出全屏     | `open`、`fullscreen`、`has_note`、`dwell_ms?`           |
| `editor_mode_changed` | 切换实时预览、阅读或源码模式 | `from`、`to`、`surface`（`drawer` 或 `fullscreen`）     |
| `sidebar_tab_changed` | 切换或折叠侧栏               | `side`、`tab`、`open`                                   |
| `theme_toggled`       | 切换主题                     | `theme`（`light` 或 `dark`）                            |

### 学习操作（business）

| 事件                        | 触发时机                       | 字段                                                                                     |
| --------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `project_opened`            | 点击项目入口                   | `project_id`、`source`、`status_at_click?`、`english_pending_bucket?`                    |
| `connection_settings_saved` | 成功保存连接，保留以兼容旧查询 | `configured_count`                                                                       |
| `todo_action`               | 添加、勾选或删除待办           | `action`、`source`、`done?`、`age_bucket?`、`open_count_after?`                          |
| `note_action`               | 操作笔记、处理冲突或读写失败   | `action`、`dirty_ms?`、`resolution?`（`disk` 或 `local`）、`error_kind?`                 |
| `review_session_started`    | 开始刷题或记忆卡复习且队列非空 | `has_deck_filter`、`cram`、`queue_size`、`queue_size_bucket?`、`is_demo_mode`            |
| `review_session_ended`      | 完成或退出本轮练习             | `reason`、`cards_rated`、`again_count`、`undo_count`、`cram`、`duration_ms`、`completed` |

- 项目入口的 `source` 可取 `project_link`、`home_card`、`home_skill`、`insights`、`rail`、`external_fallback`。点击后能否打开还取决于项目状态。
- 待办的 `action` 可取 `add`、`toggle`、`delete`。`source` 的 `manual`、`deck`、`english` 分别对应手动待办、练习学科和英语任务。
- 笔记的 `action` 可取 `create`、`save`、`save_failed`、`open_failed`、`rename_failed`、`conflict_detected`、`conflict_resolved`、`wikilink_missing`、`quick_open_used`。
- [统一练习](../web/src/practice/components/SessionRunner.tsx)中，`cram=true` 表示刷题（含错题重做），`false` 表示 FSRS 复习。`reason` 为 `completed` 或 `closed`。`cards_rated` 统计提交成功的次数，同一道题可重复计入。`again_count` 统计答错或 FSRS 评分为 1 的提交，两条件同时满足只计一次。

### 操作受阻（friction）

| 事件                         | 触发时机               | 字段                                                                                                                                   |
| ---------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `project_refresh_clicked`    | 手动刷新项目           | `source`（`home` 或 `english`）、`consecutive_count?`                                                                                  |
| `connection_settings_closed` | 关闭连接设置           | `outcome`（`saved` 或 `cancelled`）、`duration_ms`、`configured_count`、`edited_fields_count`、`error_count`                           |
| `search_ended`               | 结束快速跳转或侧栏搜索 | `surface`（`quick_open` 或 `sidebar`）、`query_len_bucket`、`result_count_bucket`、`outcome`（`opened` 或 `dismissed`）、`duration_ms` |

### 稳定性（stability）

| 事件                         | 触发时机                               | 字段                                                                  |
| ---------------------------- | -------------------------------------- | --------------------------------------------------------------------- |
| `project_check_issue`        | 项目检查耗时较长，或符合下文的异常条件 | `project_id`、`status`、`api_status`、`latency_ms`、`slow`、`trigger` |
| `connection_settings_failed` | 读取或保存设置失败                     | `stage`（`load` 或 `save`）、`error_kind`                             |
| `vault_opened`               | 打开笔记目录成功或失败，取消时不记     | `ok`、`duration_ms`、`file_count_bucket?`、`error_kind?`              |
| `review_rate_failed`         | 提交练习作答失败                       | `error_kind`                                                          |

## 查询与解读

[HogQL 查询库](analytics-queries.sql) 包含会话时间线、操作受阻、稳定性和学习行为四组查询。可通过只读 PostHog MCP 在美区项目 `847250` 中逐条执行。筛选 `properties.app = 'learning-workbench'`，只分析 v2 时再限定 `schema_version = 2`。完整复盘步骤见 [workbench-evolution](../.agents/skills/workbench-evolution/SKILL.md)。

- 按会话和时间排序，同一页面内可用 `trace_seq` 辅助判断先后。刷新后序号重新开始。
- 查询 4b 保留了旧复习页的字段。统一练习的结束事件固定发送 `undo_count=0`，不再发送翻面耗时、卡壳、切换卡组、学习阶段和题型明细。查询将部分缺失值转成零，不能据此判断这些行为的发生次数。结束事件也不含 `is_demo_mode`，结果会混合模拟库和真实库。
- [项目检查逻辑](../web/src/home/projects.ts) 对耗时至少 1500 ms 的请求记录 `project_check_issue`。更快的请求只在本次状态为 `offline`、`mismatch` 或 `error`，且属于首次检查、状态改变、手动刷新或保存设置后检查时记录。
- **该事件的延迟分位数只代表记录到的检查。** 常规快速成功的轮询不会上报。英语网页正常但 API 单独失败时，也可能没有事件。不能用这组记录直接计算全部请求的失败率。

## 修改埋点

更新 [AnalyticsEventMap 和 EVENT_CATALOG](../web/src/analytics/taxonomy.ts)、调用点及本文的事件词典。业务代码中的 `trackEvent` 使用字面量事件名。在根目录执行以下命令。

```sh
npm run audit:analytics
npm run test:web -- src/analytics/analytics.test.ts
```

[审计脚本](../scripts/analytics-audit.mjs) 已纳入 `npm run check`，检查事件声明、敏感属性键、文档中的事件名和两处 CSP 的 `script-src`。还检查 `disable_session_recording`、`disable_external_dependency_loading`、`mask_all_text`、`mask_all_element_attributes` 四项开关。字段含义、触发时机和查询口径仍需对照实现核查。
