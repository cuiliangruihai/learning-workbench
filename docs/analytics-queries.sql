-- Learning Workbench PostHog HogQL (ClickHouse) 查询库
-- 目标项目：PostHog US Cloud Project 847250
-- 公共范围：properties.app = 'learning-workbench'
-- 提示：每条语句可单独通过 PostHog MCP `execute-sql` 执行；
--       如需严格限定 v2 轨迹数据，可取消注释 `schema_version = 2` 条件。


-- ============================================================================
-- 1. 会话时间线轨迹重放（Chronological Session Trajectory Replay）
-- 用途：按会话还原用户真实操作序列、视图停留时长、业务上下文与摩擦节点。
-- ============================================================================
SELECT
  coalesce(toString(properties.$session_id), 'no_session') AS session_id,
  formatDateTime(
    toTimeZone(timestamp, 'Asia/Shanghai'),
    '%Y-%m-%d %H:%i:%s'
  ) AS ts_shanghai,
  toInt64OrZero(toString(properties.schema_version)) AS schema_version,
  toInt64OrZero(toString(properties.trace_seq)) AS trace_seq,
  event,
  coalesce(toString(properties.viewport_bucket), '') AS viewport_bucket,
  toInt64OrZero(toString(properties.dwell_ms)) AS dwell_ms,
  coalesce(toString(properties.from), '') AS from_state,
  coalesce(toString(properties.to), '') AS to_state,
  coalesce(toString(properties.is_demo_mode), '') AS is_demo_mode,
  coalesce(toString(properties.english_status), '') AS english_status,
  coalesce(toString(properties.english_pending_bucket), '') AS english_pending_bucket,
  coalesce(toString(properties.english_overdue_bucket), '') AS english_overdue_bucket,
  coalesce(toString(properties.cards_due_bucket), '') AS cards_due_bucket,
  toInt64OrZero(toString(properties.todos_open_count)) AS todos_open_count,
  toInt64OrZero(toString(properties.todos_done_count)) AS todos_done_count,
  coalesce(toString(properties.action), '') AS action,
  coalesce(toString(properties.source), '') AS source,
  coalesce(toString(properties.surface), '') AS surface,
  coalesce(toString(properties.outcome), '') AS outcome,
  coalesce(toString(properties.reason), '') AS reason,
  coalesce(toString(properties.error_kind), '') AS error_kind,
  toInt64OrZero(toString(properties.consecutive_count)) AS consecutive_count,
  toInt64OrZero(toString(properties.duration_ms)) AS duration_ms
FROM events
WHERE properties.app = 'learning-workbench'
  -- AND toInt64OrZero(toString(properties.schema_version)) = 2
  AND timestamp >= now() - INTERVAL 7 DAY
ORDER BY
  coalesce(toString(properties.$session_id), 'no_session') ASC,
  timestamp ASC,
  toInt64OrZero(toString(properties.trace_seq)) ASC
LIMIT 500;


-- ============================================================================
-- 2. UI 摩擦与中途放弃榜（UI Friction & Abandonment Leaderboard）
-- 覆盖：<10s 短停留跳出、搜索无果/放弃、设置取消/失败、连续刷新 >=2、$rageclick。
-- ============================================================================
SELECT
  multiIf(
    event = 'view_changed', 'short_view_bounce (<10s)',
    event = 'search_ended', 'search_miss_or_dismissed',
    event = 'connection_settings_closed', 'settings_cancelled',
    event = 'connection_settings_failed', 'settings_failed',
    event = 'project_refresh_clicked', 'repeat_refresh (>=2)',
    event = '$rageclick', 'rageclick',
    'other'
  ) AS friction_signal,
  multiIf(
    event = 'view_changed',
      concat(
        coalesce(toString(properties.from), '?'),
        ' -> ',
        coalesce(toString(properties.to), '?')
      ),
    event = 'search_ended',
      concat(
        coalesce(toString(properties.surface), '?'),
        ' | ',
        coalesce(toString(properties.outcome), '?'),
        ' | hits=',
        coalesce(toString(properties.result_count_bucket), '?')
      ),
    event = 'connection_settings_closed',
      concat(
        'edited=',
        toString(toInt64OrZero(toString(properties.edited_fields_count))),
        ' | errors=',
        toString(toInt64OrZero(toString(properties.error_count)))
      ),
    event = 'connection_settings_failed',
      concat(
        coalesce(toString(properties.stage), '?'),
        ':',
        coalesce(toString(properties.error_kind), 'unknown')
      ),
    event = 'project_refresh_clicked',
      concat(
        coalesce(toString(properties.source), '?'),
        ' x',
        toString(toInt64OrZero(toString(properties.consecutive_count)))
      ),
    event = '$rageclick',
      coalesce(toString(properties.viewport_bucket), 'unknown'),
    ''
  ) AS detail,
  count() AS occurrences,
  uniq(properties.$session_id) AS affected_sessions,
  round(
    avgIf(
      toFloat64OrZero(toString(properties.dwell_ms)),
      properties.dwell_ms IS NOT NULL
    )
  ) AS avg_dwell_ms,
  round(
    avgIf(
      toFloat64OrZero(toString(properties.duration_ms)),
      properties.duration_ms IS NOT NULL
    )
  ) AS avg_duration_ms
FROM events
WHERE properties.app = 'learning-workbench'
  -- AND toInt64OrZero(toString(properties.schema_version)) = 2
  AND timestamp >= now() - INTERVAL 14 DAY
  AND (
    (
      event = 'view_changed'
      AND properties.dwell_ms IS NOT NULL
      AND toInt64OrZero(toString(properties.dwell_ms)) > 0
      AND toInt64OrZero(toString(properties.dwell_ms)) < 10000
    )
    OR (
      event = 'search_ended'
      AND (
        toString(properties.outcome) = 'dismissed'
        OR toString(properties.result_count_bucket) = '0'
      )
    )
    OR (
      event = 'connection_settings_closed'
      AND toString(properties.outcome) = 'cancelled'
    )
    OR event = 'connection_settings_failed'
    OR (
      event = 'project_refresh_clicked'
      AND toInt64OrZero(toString(properties.consecutive_count)) >= 2
    )
    OR event = '$rageclick'
  )
GROUP BY friction_signal, detail
ORDER BY occurrences DESC, affected_sessions DESC
LIMIT 50;


-- ============================================================================
-- 3a. 稳定性 SLO：前端异常与卡片评分失败（$exception & review_rate_failed）
-- ============================================================================
SELECT
  event,
  coalesce(
    toString(properties.area),
    toString(properties.error_kind),
    'unclassified'
  ) AS area_or_kind,
  coalesce(toString(properties.$exception_type), '-') AS exception_type,
  coalesce(toString(properties.viewport_bucket), 'unknown') AS viewport_bucket,
  count() AS occurrences,
  uniq(properties.$session_id) AS affected_sessions,
  formatDateTime(
    toTimeZone(max(timestamp), 'Asia/Shanghai'),
    '%Y-%m-%d %H:%i:%s'
  ) AS last_seen_shanghai
FROM events
WHERE properties.app = 'learning-workbench'
  AND timestamp >= now() - INTERVAL 14 DAY
  AND event IN ('$exception', 'review_rate_failed')
GROUP BY event, area_or_kind, exception_type, viewport_bucket
ORDER BY occurrences DESC
LIMIT 50;


-- ============================================================================
-- 3b. 稳定性与延迟 SLO：接入项目健康检查异常（project_check_issue）
-- ============================================================================
SELECT
  coalesce(toString(properties.project_id), 'unknown') AS project_id,
  coalesce(toString(properties.status), 'unknown') AS status,
  coalesce(toString(properties.api_status), 'unknown') AS api_status,
  coalesce(toString(properties.trigger), 'unknown') AS trigger,
  count() AS issues,
  countIf(properties.slow = true) AS slow_count,
  round(avg(toFloat64OrZero(toString(properties.latency_ms)))) AS avg_latency_ms,
  round(
    quantile(0.95)(toFloat64OrZero(toString(properties.latency_ms)))
  ) AS p95_latency_ms
FROM events
WHERE properties.app = 'learning-workbench'
  AND timestamp >= now() - INTERVAL 14 DAY
  AND event = 'project_check_issue'
GROUP BY project_id, status, api_status, trigger
ORDER BY issues DESC, p95_latency_ms DESC
LIMIT 50;


-- ============================================================================
-- 3c. 稳定性与延迟 SLO：本地笔记目录打开可靠性（vault_opened）
-- ============================================================================
SELECT
  coalesce(toString(properties.file_count_bucket), 'n/a') AS file_count_bucket,
  coalesce(toString(properties.error_kind), 'none') AS error_kind,
  count() AS attempts,
  countIf(properties.ok = false) AS failures,
  round(countIf(properties.ok = false) * 100.0 / count(), 1) AS failure_rate_pct,
  round(avg(toFloat64OrZero(toString(properties.duration_ms)))) AS avg_duration_ms,
  round(
    quantile(0.95)(toFloat64OrZero(toString(properties.duration_ms)))
  ) AS p95_duration_ms
FROM events
WHERE properties.app = 'learning-workbench'
  AND timestamp >= now() - INTERVAL 30 DAY
  AND event = 'vault_opened'
GROUP BY file_count_bucket, error_kind
ORDER BY failures DESC, attempts DESC;


-- ============================================================================
-- 4a. 业务模型诊断：今日待办生命周期健康度（todo_action）
-- 用途：按来源与存活时长分桶观察待办创建、勾选完成与直接删除比例。
-- ============================================================================
SELECT
  coalesce(toString(properties.source), 'unknown') AS source,
  coalesce(toString(properties.age_bucket), 'n/a') AS age_bucket,
  countIf(toString(properties.action) = 'add') AS add_count,
  countIf(
    toString(properties.action) = 'toggle' AND properties.done = true
  ) AS toggle_done_count,
  countIf(
    toString(properties.action) = 'toggle' AND properties.done = false
  ) AS toggle_undone_count,
  countIf(toString(properties.action) = 'delete') AS delete_count,
  round(
    countIf(toString(properties.action) = 'delete') * 100.0
      / greatest(
        1,
        countIf(toString(properties.action) = 'delete')
          + countIf(
            toString(properties.action) = 'toggle' AND properties.done = true
          )
      ),
    1
  ) AS delete_vs_resolve_pct,
  round(
    avgIf(
      toFloat64OrZero(toString(properties.open_count_after)),
      properties.open_count_after IS NOT NULL
    ),
    1
  ) AS avg_open_after
FROM events
WHERE properties.app = 'learning-workbench'
  -- AND toInt64OrZero(toString(properties.schema_version)) = 2
  AND timestamp >= now() - INTERVAL 30 DAY
  AND event = 'todo_action'
GROUP BY source, age_bucket
ORDER BY source ASC, age_bucket ASC;


-- ============================================================================
-- 4b. 业务模型诊断：卡片复习漏斗与 FSRS 摩擦（review_session_ended）
-- 用途：对比完成 / 中途退出 / 切换卡组比例、翻面犹豫耗时、重来/撤销/卡壳与题型结构。
-- ============================================================================
SELECT
  coalesce(toString(properties.reason), 'unknown') AS reason,
  coalesce(toString(properties.cram), 'false') AS is_cram,
  count() AS sessions,
  countIf(properties.completed = true) AS completed_sessions,
  round(
    avg(toFloat64OrZero(toString(properties.cards_rated))),
    1
  ) AS avg_cards_rated,
  round(
    avg(toFloat64OrZero(toString(properties.duration_ms))) / 1000.0,
    1
  ) AS avg_duration_sec,
  round(
    avgIf(
      toFloat64OrZero(toString(properties.avg_flip_ms)),
      properties.avg_flip_ms IS NOT NULL
    )
  ) AS avg_flip_ms,
  sum(toInt64OrZero(toString(properties.again_count))) AS total_again,
  sum(toInt64OrZero(toString(properties.undo_count))) AS total_undo,
  sum(toInt64OrZero(toString(properties.stuck_count))) AS total_stuck,
  sum(
    toInt64OrZero(toString(properties.deck_switched_count))
  ) AS total_deck_switches,
  sum(toInt64OrZero(toString(properties.new_rated))) AS new_rated,
  sum(toInt64OrZero(toString(properties.due_rated))) AS due_rated,
  sum(toInt64OrZero(toString(properties.learning_rated))) AS learning_rated,
  sum(toInt64OrZero(toString(properties.basic_rated))) AS basic_rated,
  sum(toInt64OrZero(toString(properties.reversed_rated))) AS reversed_rated,
  sum(toInt64OrZero(toString(properties.cloze_rated))) AS cloze_rated
FROM events
WHERE properties.app = 'learning-workbench'
  -- AND toInt64OrZero(toString(properties.schema_version)) = 2
  AND timestamp >= now() - INTERVAL 30 DAY
  AND event = 'review_session_ended'
GROUP BY reason, is_cram
ORDER BY sessions DESC;


-- ============================================================================
-- 4c. 业务模型诊断：30 天功能使用热度与低频/死 UI 入口盘点
-- 覆盖：主视图、编辑器模式、全屏侧栏标签、笔记抽屉 vs 全屏、项目入口与笔记动作。
-- ============================================================================
SELECT
  multiIf(
    event = 'view_changed', '1_view',
    event = 'note_drawer_toggled', '2_note_surface',
    event = 'editor_mode_changed', '3_editor_mode',
    event = 'sidebar_tab_changed', '4_sidebar_tab',
    event = 'project_opened', '5_project_entry',
    event = 'note_action', '6_note_action',
    'other'
  ) AS feature_area,
  multiIf(
    event = 'view_changed',
      coalesce(toString(properties.to), 'unknown'),
    event = 'note_drawer_toggled',
      concat(
        'open=',
        coalesce(toString(properties.open), '?'),
        ' | fullscreen=',
        coalesce(toString(properties.fullscreen), '?')
      ),
    event = 'editor_mode_changed',
      concat(
        coalesce(toString(properties.surface), '?'),
        ':',
        coalesce(toString(properties.to), '?')
      ),
    event = 'sidebar_tab_changed',
      concat(
        coalesce(toString(properties.side), '?'),
        ':',
        coalesce(toString(properties.tab), '?'),
        ' (open=',
        coalesce(toString(properties.open), '?'),
        ')'
      ),
    event = 'project_opened',
      concat(
        coalesce(toString(properties.project_id), '?'),
        ' via ',
        coalesce(toString(properties.source), '?')
      ),
    event = 'note_action',
      coalesce(toString(properties.action), 'unknown'),
    event
  ) AS feature_detail,
  count() AS events_30d,
  uniq(properties.$session_id) AS sessions_30d,
  uniq(toDate(toTimeZone(timestamp, 'Asia/Shanghai'))) AS active_days_30d
FROM events
WHERE properties.app = 'learning-workbench'
  AND timestamp >= now() - INTERVAL 30 DAY
  AND event IN (
    'view_changed',
    'note_drawer_toggled',
    'editor_mode_changed',
    'sidebar_tab_changed',
    'project_opened',
    'note_action'
  )
GROUP BY feature_area, feature_detail
ORDER BY feature_area ASC, events_30d DESC;
