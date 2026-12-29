// @vitest-environment node
import type { CaptureResult } from "posthog-js";
import posthog from "posthog-js/no-external";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_SCHEMA_VERSION,
  EVENT_CATALOG,
  EVENT_CATALOG_LIST,
  FORBIDDEN_PROPERTY_KEYS,
  TRAJECTORY_BUFFER_LIMIT,
  ageBucket,
  classifyErrorKind,
  clearTrajectoryForTest,
  countBucket,
  deriveUiHost,
  getRecentTrajectory,
  getViewportBucket,
  initAnalytics,
  isAnalyticsEnabled,
  isForbiddenPropertyKey,
  queryLenBucket,
  redactLocalPaths,
  resetAnalyticsForTest,
  resolveAnalyticsConfig,
  sanitizeCustomProperties,
  sanitizeEvent,
  sanitizeUrl,
  smallCountBucket,
  trackEvent,
  trackException,
  type AnalyticsEventCategory,
  type AnalyticsEventName,
} from "./index";

afterEach(() => {
  resetAnalyticsForTest();
  vi.restoreAllMocks();
});

describe("resolveAnalyticsConfig", () => {
  it("disables analytics when key is missing or blank", () => {
    expect(resolveAnalyticsConfig({ MODE: "production", VITE_PUBLIC_POSTHOG_KEY: "" })).toBeNull();
    expect(
      resolveAnalyticsConfig({ MODE: "production", VITE_PUBLIC_POSTHOG_KEY: "   " }),
    ).toBeNull();
    expect(resolveAnalyticsConfig({ MODE: "production" })).toBeNull();
  });

  it("disables analytics in test mode, webdriver sessions, or when explicitly turned off", () => {
    const base = { MODE: "production", VITE_PUBLIC_POSTHOG_KEY: "phc_test_key" };
    expect(resolveAnalyticsConfig({ ...base, MODE: "test" })).toBeNull();
    expect(resolveAnalyticsConfig(base, { isWebdriver: true })).toBeNull();
    expect(resolveAnalyticsConfig({ ...base, VITE_PUBLIC_POSTHOG_ENABLED: "false" })).toBeNull();
    expect(resolveAnalyticsConfig({ ...base, VITE_PUBLIC_POSTHOG_ENABLED: " FALSE " })).toBeNull();
  });

  it("defaults to US Cloud and derives EU/self-hosted UI hosts", () => {
    expect(
      resolveAnalyticsConfig({
        MODE: "production",
        VITE_PUBLIC_POSTHOG_KEY: " phc_us ",
      }),
    ).toEqual({
      apiKey: "phc_us",
      apiHost: "https://us.i.posthog.com",
      uiHost: "https://us.posthog.com",
    });

    expect(
      resolveAnalyticsConfig({
        MODE: "production",
        VITE_PUBLIC_POSTHOG_KEY: "phc_eu",
        VITE_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com/",
      }),
    ).toEqual({
      apiKey: "phc_eu",
      apiHost: "https://eu.i.posthog.com",
      uiHost: "https://eu.posthog.com",
    });

    expect(
      resolveAnalyticsConfig({
        MODE: "production",
        VITE_PUBLIC_POSTHOG_KEY: "phc_self",
        VITE_PUBLIC_POSTHOG_HOST: "https://analytics.example.com/ingest",
      }),
    ).toEqual({
      apiKey: "phc_self",
      apiHost: "https://analytics.example.com",
      uiHost: "https://analytics.example.com",
    });

    expect(deriveUiHost("https://eu.i.posthog.com")).toBe("https://eu.posthog.com");
  });

  it("allows loopback http hosts for local testing and rejects unsafe hosts", () => {
    expect(
      resolveAnalyticsConfig({
        MODE: "development",
        VITE_PUBLIC_POSTHOG_KEY: "phc_local",
        VITE_PUBLIC_POSTHOG_HOST: "http://127.0.0.1:8000",
      }),
    ).toEqual({
      apiKey: "phc_local",
      apiHost: "http://127.0.0.1:8000",
      uiHost: "http://127.0.0.1:8000",
    });

    expect(
      resolveAnalyticsConfig({
        MODE: "production",
        VITE_PUBLIC_POSTHOG_KEY: "phc_bad",
        VITE_PUBLIC_POSTHOG_HOST: "http://example.com",
      }),
    ).toBeNull();

    expect(
      resolveAnalyticsConfig({
        MODE: "production",
        VITE_PUBLIC_POSTHOG_KEY: "phc_bad",
        VITE_PUBLIC_POSTHOG_HOST: "https://user:pass@us.i.posthog.com",
      }),
    ).toBeNull();
  });
});

describe("taxonomy helpers", () => {
  it("buckets viewport widths into compact, tablet, and desktop", () => {
    expect(getViewportBucket(0)).toBe("compact");
    expect(getViewportBucket(390)).toBe("compact");
    expect(getViewportBucket(767)).toBe("compact");
    expect(getViewportBucket(768)).toBe("tablet");
    expect(getViewportBucket(1099)).toBe("tablet");
    expect(getViewportBucket(1100)).toBe("desktop");
    expect(getViewportBucket(1440)).toBe("desktop");
    expect(getViewportBucket(Number.NaN)).toBe("desktop");
  });

  it("buckets file counts without exposing exact vault size", () => {
    expect(countBucket(-5)).toBe("0");
    expect(countBucket(0)).toBe("0");
    expect(countBucket(1)).toBe("1-50");
    expect(countBucket(50)).toBe("1-50");
    expect(countBucket(51)).toBe("51-200");
    expect(countBucket(200)).toBe("51-200");
    expect(countBucket(201)).toBe("201-1000");
    expect(countBucket(1000)).toBe("201-1000");
    expect(countBucket(1001)).toBe("1000+");
    expect(countBucket(Number.NaN)).toBe("0");
  });

  it("buckets small counts for queues, pending items, and search results", () => {
    expect(smallCountBucket(-1)).toBe("0");
    expect(smallCountBucket(0)).toBe("0");
    expect(smallCountBucket(1)).toBe("1-5");
    expect(smallCountBucket(5)).toBe("1-5");
    expect(smallCountBucket(6)).toBe("6-20");
    expect(smallCountBucket(20)).toBe("6-20");
    expect(smallCountBucket(21)).toBe("21-100");
    expect(smallCountBucket(100)).toBe("21-100");
    expect(smallCountBucket(101)).toBe("101-300");
    expect(smallCountBucket(300)).toBe("101-300");
    expect(smallCountBucket(301)).toBe("300+");
    expect(smallCountBucket(Number.POSITIVE_INFINITY)).toBe("0");
  });

  it("buckets search query lengths", () => {
    expect(queryLenBucket(-1)).toBe("0");
    expect(queryLenBucket(0)).toBe("0");
    expect(queryLenBucket(1)).toBe("1-2");
    expect(queryLenBucket(2)).toBe("1-2");
    expect(queryLenBucket(3)).toBe("3-8");
    expect(queryLenBucket(8)).toBe("3-8");
    expect(queryLenBucket(9)).toBe("9+");
    expect(queryLenBucket(25)).toBe("9+");
  });

  it("buckets item age cleanly across day boundaries", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = 1_700_000_000_000;
    expect(ageBucket(now + 10_000, now)).toBe("today");
    expect(ageBucket(now, now)).toBe("today");
    expect(ageBucket(now - (DAY - 1), now)).toBe("today");
    expect(ageBucket(now - DAY, now)).toBe("1-3d");
    expect(ageBucket(now - 3 * DAY, now)).toBe("1-3d");
    expect(ageBucket(now - 4 * DAY, now)).toBe("4-7d");
    expect(ageBucket(now - 7 * DAY, now)).toBe("4-7d");
    expect(ageBucket(now - (7 * DAY + 1), now)).toBe("7d+");
    expect(ageBucket(now - 30 * DAY, now)).toBe("7d+");
    expect(ageBucket(Number.NaN, now)).toBe("today");
  });

  it("classifies errors into coarse categories including HTTP server errors", () => {
    expect(classifyErrorKind(new DOMException("aborted", "AbortError"))).toBe("timeout");
    expect(classifyErrorKind(new Error("Request timed out"))).toBe("timeout");
    expect(classifyErrorKind({ status: 408 })).toBe("timeout");
    expect(classifyErrorKind(new Error("Permission denied"))).toBe("permission");
    expect(classifyErrorKind({ status: 403 })).toBe("permission");
    expect(classifyErrorKind(new Error("HTTP 502 Bad Gateway"))).toBe("server");
    expect(classifyErrorKind(new Error("服务器内部错误"))).toBe("server");
    expect(classifyErrorKind({ status: 500 })).toBe("server");
    expect(classifyErrorKind(new Error("Failed to fetch"))).toBe("network");
    expect(classifyErrorKind(new Error("请启动工作台服务后重试"))).toBe("network");
    expect(classifyErrorKind(new Error("网址无效"))).toBe("validation");
    expect(classifyErrorKind({ status: 422 })).toBe("validation");
    expect(classifyErrorKind(new Error("boom"))).toBe("unknown");
  });
});

describe("EVENT_CATALOG completeness", () => {
  const EXPECTED_EVENTS: AnalyticsEventName[] = [
    "app_opened",
    "view_changed",
    "viewport_changed",
    "project_opened",
    "project_check_issue",
    "project_refresh_clicked",
    "connection_settings_closed",
    "connection_settings_saved",
    "connection_settings_failed",
    "todo_action",
    "vault_opened",
    "note_drawer_toggled",
    "editor_mode_changed",
    "sidebar_tab_changed",
    "search_ended",
    "note_action",
    "review_session_started",
    "review_session_ended",
    "review_rate_failed",
    "theme_toggled",
  ];

  const VALID_CATEGORIES = new Set<AnalyticsEventCategory>([
    "navigation",
    "friction",
    "business",
    "stability",
  ]);

  it("covers every v2 event with matching metadata and valid category", () => {
    expect([...ANALYTICS_EVENT_NAMES].sort()).toEqual([...EXPECTED_EVENTS].sort());
    expect(EVENT_CATALOG_LIST).toHaveLength(EXPECTED_EVENTS.length);

    for (const name of EXPECTED_EVENTS) {
      const entry = EVENT_CATALOG[name];
      expect(entry).toBeDefined();
      expect(entry.event).toBe(name);
      expect(VALID_CATEGORIES.has(entry.category)).toBe(true);
      expect(entry.description.trim().length).toBeGreaterThan(0);
    }
  });

  it("does not block legitimate telemetry property keys", () => {
    const safeKeys = [
      "schema_version",
      "trace_seq",
      "viewport_bucket",
      "query_len_bucket",
      "result_count_bucket",
      "age_bucket",
      "avg_flip_ms",
      "status_at_click",
      "configured_count",
      "$current_url",
    ];
    for (const key of safeKeys) {
      expect(isForbiddenPropertyKey(key)).toBe(false);
    }
    expect(FORBIDDEN_PROPERTY_KEYS).toContain("note_path");
    expect(FORBIDDEN_PROPERTY_KEYS).toContain("deck_name");
    expect(FORBIDDEN_PROPERTY_KEYS).toContain("query");
  });
});

describe("privacy & sanitizeEvent", () => {
  it("strips query strings and hashes from URL properties and handles local URLs safely", () => {
    const input: CaptureResult = {
      uuid: "1",
      event: "view_changed",
      properties: {
        $current_url: "http://127.0.0.1:5188/path?secret=123#frag",
        $referrer: "http://127.0.0.1:5188/?note=private",
        $initial_current_url: "file:///Users/reha/notes/secret.md?token=abc",
        to: "cards",
      },
    };
    const out = sanitizeEvent(input);
    expect(out.properties.$current_url).toBe("http://127.0.0.1:5188/path");
    expect(out.properties.$referrer).toBe("http://127.0.0.1:5188/");
    expect(out.properties.$initial_current_url).toBe("file://[local-path]");
    expect(out.properties.to).toBe("cards");
    expect(sanitizeUrl("tauri://localhost/home?secret=1#hash")).toBe("tauri://localhost/home");
  });

  it("removes clicked text and element attributes from autocapture and rageclick", () => {
    const input: CaptureResult = {
      uuid: "2",
      event: "$rageclick",
      properties: {
        $el_text: "My private note title",
        $elements: [
          {
            tag_name: "button",
            $el_text: "Delete secret todo",
            attr__title: "secret",
            attr__class: "mw-todo-delete",
          },
        ],
      },
    };
    const out = sanitizeEvent(input);
    expect(out.properties.$el_text).toBeUndefined();
    expect(out.properties.$elements).toEqual([{ tag_name: "button" }]);
  });

  it("redacts local filesystem paths from exceptions, stack frames, and custom string properties", () => {
    const input: CaptureResult = {
      uuid: "3",
      event: "$exception",
      properties: {
        $exception_message: "ENOENT: /Users/reha/notes/secret.md",
        $exception_list: [
          {
            type: "Error",
            value: "Failed at /home/alice/vault/a.md",
            stacktrace: {
              frames: [
                {
                  filename: "/private/var/app/secret.ts",
                  abs_path: "C:\\Users\\alice\\vault\\note.md",
                  lineno: 12,
                },
              ],
            },
          },
        ],
        area: "open /Users/reha/vault/note.md",
        nested: { hint: "read C:/Users/me/doc.md from https://us.i.posthog.com" },
      },
    };
    const out = sanitizeEvent(input);
    expect(out.properties.$exception_message).toBe("ENOENT: [local-path]");
    expect(out.properties.$exception_list).toEqual([
      {
        type: "Error",
        value: "Failed at [local-path]",
        stacktrace: {
          frames: [{ filename: "[local-path]", abs_path: "[local-path]", lineno: 12 }],
        },
      },
    ]);
    expect(out.properties.area).toBe("open [local-path]");
    expect(out.properties.nested).toEqual({
      hint: "read [local-path] from https://us.i.posthog.com",
    });
    expect(redactLocalPaths("open C:\\Users\\me\\notes.md failed")).toBe(
      "open [local-path] failed",
    );
    expect(redactLocalPaths("https://example.com/a/b")).toBe("https://example.com/a/b");
  });

  it("preserves PostHog ingestion keys (token, distinct_id) while stripping nested/custom tokens", () => {
    const input: CaptureResult = {
      uuid: "5",
      event: "app_opened",
      properties: {
        token: "phc_project_api_key",
        distinct_id: "0195-user-id",
        is_demo_mode: false,
        nested: {
          ok: true,
          token: "secret_nested_token",
        },
      },
    };
    const out = sanitizeEvent(input);
    expect(out.properties).toEqual({
      token: "phc_project_api_key",
      distinct_id: "0195-user-id",
      is_demo_mode: false,
      nested: { ok: true },
    });

    expect(
      sanitizeCustomProperties({
        is_demo_mode: false,
        token: "caller_supplied_secret_token",
      }),
    ).toEqual({
      is_demo_mode: false,
    });
  });

  it("strips forbidden PII property keys top-level and inside nested objects", () => {
    const input: CaptureResult = {
      uuid: "4",
      event: "todo_action",
      properties: {
        action: "add",
        source: "manual",
        text: "buy milk",
        content: "# Private markdown",
        body: "secret body",
        title: "Diary",
        filename: "diary.md",
        note_path: "/Users/reha/diary.md",
        vault_root: "/Users/reha/vault",
        deck_name: "Personal",
        deck_path: "decks/personal.md",
        query: "secret search",
        raw_url: "http://127.0.0.1:4173/?key=1",
        email: "user@example.com",
        nested: {
          ok: true,
          notePath: "/Users/reha/x.md",
          TITLE: "Upper case forbidden key",
        },
      },
    };
    const out = sanitizeEvent(input);
    expect(out.properties).toEqual({
      action: "add",
      source: "manual",
      nested: { ok: true },
    });

    expect(
      sanitizeCustomProperties({
        ok: true,
        avg_flip_ms: null,
        unused: undefined,
        text: "drop me",
        deckName: "drop me too",
      }),
    ).toEqual({
      ok: true,
      avg_flip_ms: null,
    });
  });
});

describe("trajectory trace_seq & ring buffer", () => {
  it("injects schema_version=2, monotonic trace_seq, and viewport_bucket into trackEvent payloads", () => {
    clearTrajectoryForTest();
    trackEvent("app_opened", { is_demo_mode: true, theme: "light" });
    trackEvent("view_changed", {
      from: "home",
      to: "cards",
      dwell_ms: 4200,
      viewport_bucket: "compact",
      is_demo_mode: true,
    });
    trackEvent("review_session_ended", {
      reason: "completed",
      cards_rated: 3,
      again_count: 1,
      undo_count: 0,
      avg_flip_ms: null,
      cram: false,
      duration_ms: 9500,
      completed: true,
    });

    const events = getRecentTrajectory();
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[0].properties).toMatchObject({
      schema_version: ANALYTICS_SCHEMA_VERSION,
      trace_seq: 1,
      is_demo_mode: true,
      theme: "light",
    });
    expect(["compact", "tablet", "desktop"]).toContain(events[0].properties.viewport_bucket);
    expect(events[1].properties).toMatchObject({
      schema_version: 2,
      trace_seq: 2,
      viewport_bucket: "compact",
      dwell_ms: 4200,
    });
    expect(events[2].properties.avg_flip_ms).toBeNull();
  });

  it("scrubs forbidden keys and local paths before storing in trajectory ring buffer", () => {
    trackEvent("note_action", {
      action: "save",
      dirty_ms: 1200,
      text: "private note body",
      note_path: "/Users/reha/notes/diary.md",
      resolution: "local",
    } as never);

    const [entry] = getRecentTrajectory();
    expect(entry.properties).toMatchObject({
      action: "save",
      dirty_ms: 1200,
      resolution: "local",
      schema_version: 2,
      trace_seq: 1,
    });
    expect(entry.properties.text).toBeUndefined();
    expect(entry.properties.note_path).toBeUndefined();
  });

  it("bounds ring buffer to TRAJECTORY_BUFFER_LIMIT, returns defensive copies, and resets cleanly", () => {
    const total = TRAJECTORY_BUFFER_LIMIT + 35;
    for (let i = 0; i < total; i += 1) {
      trackEvent("theme_toggled", { theme: i % 2 === 0 ? "dark" : "light" });
    }

    const all = getRecentTrajectory();
    expect(all).toHaveLength(TRAJECTORY_BUFFER_LIMIT);
    expect(all[0].seq).toBe(36);
    expect(all[all.length - 1].seq).toBe(total);

    const recent5 = getRecentTrajectory(5);
    expect(recent5.map((e) => e.seq)).toEqual([total - 4, total - 3, total - 2, total - 1, total]);
    expect(getRecentTrajectory(0)).toEqual([]);

    // Mutating returned snapshot must not affect internal buffer.
    recent5[0].properties.theme = "mutated";
    expect(getRecentTrajectory(5)[0].properties.theme).not.toBe("mutated");

    clearTrajectoryForTest();
    expect(getRecentTrajectory()).toEqual([]);
    trackEvent("theme_toggled", { theme: "dark" });
    expect(getRecentTrajectory()[0].seq).toBe(1);
  });

  it("loads the SDK once and forwards only events recorded during or after initialization", async () => {
    const init = vi.spyOn(posthog, "init").mockImplementation(() => posthog);
    vi.spyOn(posthog, "register").mockImplementation(() => {});
    const capture = vi.spyOn(posthog, "capture").mockImplementation(() => undefined);
    const env = { MODE: "production", VITE_PUBLIC_POSTHOG_KEY: "phc_unit_test" };

    expect(await initAnalytics({ MODE: "production" })).toBe(false);
    trackEvent("theme_toggled", { theme: "light" });
    const started = initAnalytics(env);
    const duplicate = initAnalytics(env);
    trackEvent("theme_toggled", { theme: "dark" });
    expect(isAnalyticsEnabled()).toBe(false);
    expect(await Promise.all([started, duplicate])).toEqual([true, true]);
    expect(init).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      "theme_toggled",
      expect.objectContaining({ theme: "dark" }),
    );
  });

  it("defers SDK loading until idle while preserving startup events in order", async () => {
    vi.useFakeTimers();
    try {
      const init = vi.spyOn(posthog, "init").mockImplementation(() => posthog);
      vi.spyOn(posthog, "register").mockImplementation(() => {});
      const capture = vi.spyOn(posthog, "capture").mockImplementation(() => undefined);
      const env = { MODE: "production", VITE_PUBLIC_POSTHOG_KEY: "phc_unit_test" };

      const started = initAnalytics(env, { defer: true });
      trackEvent("app_opened", { is_demo_mode: true, theme: "light" });
      trackEvent("theme_toggled", { theme: "dark" });
      expect(init).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();

      await vi.runAllTimersAsync();
      expect(await started).toBe(true);
      expect(init).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls.map(([name]) => name)).toEqual(["app_opened", "theme_toggled"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("initializes posthog with strict privacy flags and forwards enriched events & exceptions", async () => {
    const initSpy = vi.spyOn(posthog, "init").mockImplementation(() => posthog);
    const registerSpy = vi.spyOn(posthog, "register").mockImplementation(() => {});
    const captureSpy = vi.spyOn(posthog, "capture").mockImplementation(() => undefined);
    const exceptionSpy = vi.spyOn(posthog, "captureException").mockImplementation(() => undefined);

    const ok = await initAnalytics({
      MODE: "production",
      VITE_PUBLIC_POSTHOG_KEY: "phc_unit_test",
    });

    expect(ok).toBe(true);
    expect(isAnalyticsEnabled()).toBe(true);
    expect(initSpy).toHaveBeenCalledWith(
      "phc_unit_test",
      expect.objectContaining({
        api_host: "https://us.i.posthog.com",
        ui_host: "https://us.posthog.com",
        disable_external_dependency_loading: true,
        disable_session_recording: true,
        disable_surveys: true,
        advanced_disable_flags: true,
        mask_all_text: true,
        mask_all_element_attributes: true,
        rageclick: true,
        before_send: sanitizeEvent,
      }),
    );
    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        app: "learning-workbench",
        schema_version: 2,
      }),
    );

    trackEvent("viewport_changed", { from: "desktop", to: "compact" });
    expect(captureSpy).toHaveBeenCalledWith(
      "viewport_changed",
      expect.objectContaining({
        from: "desktop",
        to: "compact",
        schema_version: 2,
        trace_seq: 1,
      }),
    );

    trackException("boom at /Users/reha/notes/a.md", {
      area: "note_open /Users/reha/notes/a.md",
    });
    expect(exceptionSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: "boom at [local-path]" }),
      expect.objectContaining({
        area: "note_open [local-path]",
        schema_version: 2,
      }),
    );
  });
});
