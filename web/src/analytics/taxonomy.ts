export const ANALYTICS_SCHEMA_VERSION = 2 as const;

export type AnalyticsProjectId = "english" | "math" | "computer";
export type ProjectCheckTrigger = "initial" | "auto" | "manual" | "view_switch" | "settings_saved";
export type EnglishProjectStatus =
  "available" | "unconfigured" | "offline" | "mismatch" | "error" | "loading";
export type ViewportBucket = "compact" | "tablet" | "desktop";
export type CountBucket = "0" | "1-50" | "51-200" | "201-1000" | "1000+";
export type SmallCountBucket = "0" | "1-5" | "6-20" | "21-100" | "101-300" | "300+";
export type QueryLenBucket = "0" | "1-2" | "3-8" | "9+";
export type AgeBucket = "today" | "1-3d" | "4-7d" | "7d+";
export type ErrorKind = "validation" | "network" | "timeout" | "permission" | "server" | "unknown";
export type EditorMode = "live" | "reading" | "source";
export type AnalyticsEventCategory = "navigation" | "friction" | "business" | "stability";

export interface BusinessContextSnapshot {
  is_demo_mode: boolean;
  english_status: EnglishProjectStatus;
  english_pending_bucket: SmallCountBucket;
  english_overdue_bucket: SmallCountBucket;
  cards_due_bucket: SmallCountBucket;
  todos_open_count: number;
  todos_done_count: number;
}

export interface AnalyticsEventMap {
  app_opened: {
    is_demo_mode: boolean;
    theme: "light" | "dark" | "system";
    viewport_bucket?: ViewportBucket;
  } & Partial<BusinessContextSnapshot>;
  view_changed: {
    from: string;
    to: string;
    dwell_ms?: number;
    viewport_bucket?: ViewportBucket;
    is_demo_mode: boolean;
  } & Partial<BusinessContextSnapshot>;
  viewport_changed: {
    from: ViewportBucket;
    to: ViewportBucket;
  };
  project_opened: {
    project_id: AnalyticsProjectId;
    source: "project_link" | "home_card" | "home_skill" | "insights" | "rail" | "external_fallback";
    status_at_click?: string;
    english_pending_bucket?: SmallCountBucket;
  };
  project_check_issue: {
    project_id: AnalyticsProjectId;
    status: "available" | "unconfigured" | "offline" | "mismatch" | "error";
    api_status: "available" | "unavailable" | "none";
    latency_ms: number;
    slow: boolean;
    trigger: ProjectCheckTrigger;
  };
  project_refresh_clicked: {
    source: "home" | "english";
    consecutive_count?: number;
  };
  connection_settings_closed: {
    outcome: "saved" | "cancelled";
    duration_ms: number;
    configured_count: number;
    edited_fields_count: number;
    error_count: number;
  };
  connection_settings_saved: {
    configured_count: number;
  };
  connection_settings_failed: {
    stage: "load" | "save";
    error_kind: ErrorKind;
  };
  todo_action: {
    action: "add" | "toggle" | "delete";
    source: "manual" | "deck" | "english";
    done?: boolean;
    age_bucket?: AgeBucket;
    open_count_after?: number;
  };
  vault_opened: {
    ok: boolean;
    duration_ms: number;
    file_count_bucket?: CountBucket;
    error_kind?: ErrorKind;
  };
  note_drawer_toggled: {
    open: boolean;
    fullscreen: boolean;
    has_note: boolean;
    dwell_ms?: number;
  };
  editor_mode_changed: {
    from: EditorMode;
    to: EditorMode;
    surface: "drawer" | "fullscreen";
  };
  sidebar_tab_changed: {
    side: "left" | "right";
    tab: string;
    open: boolean;
  };
  search_ended: {
    surface: "quick_open" | "sidebar";
    query_len_bucket: QueryLenBucket;
    result_count_bucket: SmallCountBucket;
    outcome: "opened" | "dismissed";
    duration_ms: number;
  };
  note_action: {
    action:
      | "create"
      | "save"
      | "save_failed"
      | "open_failed"
      | "rename_failed"
      | "conflict_detected"
      | "conflict_resolved"
      | "wikilink_missing"
      | "quick_open_used";
    dirty_ms?: number;
    resolution?: "disk" | "local";
    error_kind?: ErrorKind;
  };
  review_session_started: {
    has_deck_filter: boolean;
    cram: boolean;
    queue_size: number;
    queue_size_bucket?: SmallCountBucket;
    is_demo_mode: boolean;
  };
  review_session_ended: {
    reason: "completed" | "closed" | "deck_switched";
    cards_rated: number;
    again_count: number;
    undo_count: number;
    stuck_count?: number;
    deck_switched_count?: number;
    avg_flip_ms?: number | null;
    new_rated?: number;
    due_rated?: number;
    learning_rated?: number;
    basic_rated?: number;
    reversed_rated?: number;
    cloze_rated?: number;
    cram: boolean;
    duration_ms: number;
    completed: boolean;
  };
  review_rate_failed: {
    error_kind: ErrorKind;
  };
  theme_toggled: {
    theme: "light" | "dark";
  };
}

export type AnalyticsEventName = keyof AnalyticsEventMap;

export interface EventCatalogEntry {
  event: AnalyticsEventName;
  category: AnalyticsEventCategory;
  description: string;
}

export const EVENT_CATALOG: Readonly<Record<AnalyticsEventName, EventCatalogEntry>> = {
  app_opened: {
    event: "app_opened",
    category: "navigation",
    description: "应用启动，记录初始主题、视口分桶与业务上下文快照",
  },
  view_changed: {
    event: "view_changed",
    category: "navigation",
    description: "主视图切换，记录上一视图停留时长、视口分桶与业务快照",
  },
  viewport_changed: {
    event: "viewport_changed",
    category: "navigation",
    description: "窗口宽度跨越 compact / tablet / desktop 断点时触发",
  },
  project_opened: {
    event: "project_opened",
    category: "business",
    description: "点击打开学习项目入口，记录来源、当时状态与英语待学分桶",
  },
  project_check_issue: {
    event: "project_check_issue",
    category: "stability",
    description: "项目不可用、状态变化、手动复检或检测耗时过长时上报",
  },
  project_refresh_clicked: {
    event: "project_refresh_clicked",
    category: "friction",
    description: "手动点击刷新项目状态，记录短时间内连续重试次数",
  },
  connection_settings_closed: {
    event: "connection_settings_closed",
    category: "friction",
    description: "关闭连接设置弹窗，记录保存或取消、停留耗时、修改字段数与错误数",
  },
  connection_settings_saved: {
    event: "connection_settings_saved",
    category: "business",
    description: "成功保存项目连接设置，记录已配置项目数量",
  },
  connection_settings_failed: {
    event: "connection_settings_failed",
    category: "stability",
    description: "读取或保存连接设置失败，记录阶段与粗粒度错误类型",
  },
  todo_action: {
    event: "todo_action",
    category: "business",
    description: "待办新增、勾选或删除，记录来源、存活时长分桶与剩余未完成数",
  },
  vault_opened: {
    event: "vault_opened",
    category: "stability",
    description: "打开本地笔记目录成功或失败，记录耗时、文件数分桶或错误类型",
  },
  note_drawer_toggled: {
    event: "note_drawer_toggled",
    category: "navigation",
    description: "开关笔记抽屉或全屏展开/收起，关闭或展开时记录抽屉停留时长",
  },
  editor_mode_changed: {
    event: "editor_mode_changed",
    category: "navigation",
    description: "切换笔记编辑器的实时预览、阅读或源码模式",
  },
  sidebar_tab_changed: {
    event: "sidebar_tab_changed",
    category: "navigation",
    description: "全屏编辑器切换左右侧边栏标签或展开/折叠侧栏",
  },
  search_ended: {
    event: "search_ended",
    category: "friction",
    description: "结束快速跳转或侧栏搜索，记录查询长度分桶、命中分桶、结果与耗时",
  },
  note_action: {
    event: "note_action",
    category: "business",
    description: "笔记新建、保存、冲突检测与解决、缺失双链、快速跳转或读写失败",
  },
  review_session_started: {
    event: "review_session_started",
    category: "business",
    description: "开始一轮知识卡片复习，记录筛选状态、加练模式与队列大小分桶",
  },
  review_session_ended: {
    event: "review_session_ended",
    category: "business",
    description: "结束一轮卡片复习，记录完成原因、题型/状态分布、翻面犹豫耗时与卡壳次数",
  },
  review_rate_failed: {
    event: "review_rate_failed",
    category: "stability",
    description: "卡片评分持久化失败，记录粗粒度错误类型",
  },
  theme_toggled: {
    event: "theme_toggled",
    category: "navigation",
    description: "切换浅色或深色界面主题",
  },
};

export const ANALYTICS_EVENT_NAMES: readonly AnalyticsEventName[] = Object.keys(
  EVENT_CATALOG,
) as AnalyticsEventName[];

export const EVENT_CATALOG_LIST: readonly EventCatalogEntry[] = Object.values(EVENT_CATALOG);

const DAY_MS = 24 * 60 * 60 * 1000;
const SERVER_ERROR_PATTERN =
  /(?:http|status|code|错误|响应)\s*[:=]?\s*5\d\d\b|\b50[023]\b|internal server error|bad gateway|service unavailable|server error|服务器(?:错误|异常|内部)/;

export function getViewportBucket(width?: number): ViewportBucket {
  const resolved =
    width !== undefined
      ? width
      : typeof window !== "undefined" && typeof window.innerWidth === "number"
        ? window.innerWidth
        : 1280;
  if (!Number.isFinite(resolved)) return "desktop";
  if (resolved < 768) return "compact";
  if (resolved < 1100) return "tablet";
  return "desktop";
}

export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n <= 50) return "1-50";
  if (n <= 200) return "51-200";
  if (n <= 1000) return "201-1000";
  return "1000+";
}

export function smallCountBucket(n: number): SmallCountBucket {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n <= 5) return "1-5";
  if (n <= 20) return "6-20";
  if (n <= 100) return "21-100";
  if (n <= 300) return "101-300";
  return "300+";
}

export function queryLenBucket(len: number): QueryLenBucket {
  if (!Number.isFinite(len) || len <= 0) return "0";
  if (len <= 2) return "1-2";
  if (len <= 8) return "3-8";
  return "9+";
}

export function ageBucket(createdAtMs: number, nowMs: number = Date.now()): AgeBucket {
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs)) return "today";
  const ageMs = Math.max(0, nowMs - createdAtMs);
  if (ageMs < DAY_MS) return "today";
  if (ageMs <= 3 * DAY_MS) return "1-3d";
  if (ageMs <= 7 * DAY_MS) return "4-7d";
  return "7d+";
}

export function classifyErrorKind(error: unknown): ErrorKind {
  if (error instanceof DOMException && error.name === "AbortError") return "timeout";

  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === "number") {
      if (status === 408 || status === 504) return "timeout";
      if (status === 401 || status === 403) return "permission";
      if (status === 400 || status === 422) return "validation";
      if (status >= 500) return "server";
    }
  }

  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (
    message.includes("abort") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("超时")
  ) {
    return "timeout";
  }
  if (
    message.includes("permission") ||
    message.includes("denied") ||
    message.includes("forbidden") ||
    message.includes("unauthorized") ||
    message.includes("权限")
  ) {
    return "permission";
  }
  if (SERVER_ERROR_PATTERN.test(message)) {
    return "server";
  }
  if (
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("econnrefused") ||
    message.includes("offline") ||
    message.includes("连接") ||
    message.includes("服务")
  ) {
    return "network";
  }
  if (
    message.includes("无效") ||
    message.includes("格式") ||
    message.includes("过长") ||
    message.includes("须为") ||
    message.includes("validation")
  ) {
    return "validation";
  }
  return "unknown";
}
