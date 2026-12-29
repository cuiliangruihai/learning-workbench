import type { PostHog } from "posthog-js";
import { redactLocalPaths, sanitizeEvent } from "./privacy";
import {
  ANALYTICS_SCHEMA_VERSION,
  getViewportBucket,
  type AnalyticsEventMap,
  type AnalyticsEventName,
} from "./taxonomy";
import { clearTrajectoryForTest, recordTrajectoryEvent } from "./trajectory";

export * from "./taxonomy";
export * from "./privacy";
export * from "./trajectory";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export interface AnalyticsEnvInput {
  MODE?: string;
  VITE_PUBLIC_POSTHOG_KEY?: string;
  VITE_PUBLIC_POSTHOG_HOST?: string;
  VITE_PUBLIC_POSTHOG_UI_HOST?: string;
  VITE_PUBLIC_POSTHOG_ENABLED?: string;
}

export interface ResolvedAnalyticsConfig {
  apiKey: string;
  apiHost: string;
  uiHost: string;
}

export interface InitAnalyticsOptions {
  defer?: boolean;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

let client: PostHog | undefined;
let initializing: Promise<boolean> | undefined;
let initGeneration = 0;

function waitForIdle(): Promise<void> {
  return new Promise((resolve) => {
    const scheduleIdle = () => {
      if (typeof requestIdleCallback === "function") {
        requestIdleCallback(() => resolve(), { timeout: 1500 });
      } else {
        setTimeout(resolve, 0);
      }
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(scheduleIdle);
    } else {
      scheduleIdle();
    }
  });
}

function parseAllowedHost(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === "https:") return parsed.origin;
    if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function deriveUiHost(apiHost: string): string {
  if (apiHost === "https://eu.i.posthog.com") return "https://eu.posthog.com";
  if (apiHost === "https://us.i.posthog.com") return "https://us.posthog.com";
  return apiHost;
}

export function resolveAnalyticsConfig(
  env: AnalyticsEnvInput,
  options: { isWebdriver?: boolean } = {},
): ResolvedAnalyticsConfig | null {
  if (env.MODE === "test") return null;
  if (options.isWebdriver) return null;
  if (env.VITE_PUBLIC_POSTHOG_ENABLED?.trim().toLowerCase() === "false") return null;

  const apiKey = env.VITE_PUBLIC_POSTHOG_KEY?.trim() ?? "";
  if (!apiKey) return null;

  const rawHost = env.VITE_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;
  const apiHost = parseAllowedHost(rawHost);
  if (!apiHost) return null;

  const rawUiHost = env.VITE_PUBLIC_POSTHOG_UI_HOST?.trim();
  const uiHost = rawUiHost
    ? (parseAllowedHost(rawUiHost) ?? deriveUiHost(apiHost))
    : deriveUiHost(apiHost);

  return { apiKey, apiHost, uiHost };
}

function isTauriRuntime(): boolean {
  return typeof location !== "undefined" && location.protocol === "tauri:";
}

export function isAnalyticsEnabled(): boolean {
  return client !== undefined;
}

export function resetAnalyticsForTest(): void {
  initGeneration += 1;
  client = undefined;
  initializing = undefined;
  clearTrajectoryForTest();
}

export async function initAnalytics(
  env: AnalyticsEnvInput = import.meta.env,
  options: InitAnalyticsOptions = {},
): Promise<boolean> {
  if (client) return true;
  if (initializing) return initializing;
  const config = resolveAnalyticsConfig(env, {
    isWebdriver: typeof navigator !== "undefined" && navigator.webdriver === true,
  });
  if (!config) return false;

  const generation = initGeneration;
  const start = async () => {
    if (options.defer) {
      await waitForIdle();
      if (generation !== initGeneration) return false;
    }
    return loadAnalytics(config, env.MODE, generation);
  };

  initializing = start();
  try {
    return await initializing;
  } finally {
    if (generation === initGeneration) {
      initializing = undefined;
    }
  }
}

async function loadAnalytics(
  config: ResolvedAnalyticsConfig,
  mode: string | undefined,
  generation: number,
): Promise<boolean> {
  try {
    const { default: posthog } = await import("posthog-js/no-external");
    if (generation !== initGeneration) return false;
    posthog.init(config.apiKey, {
      api_host: config.apiHost,
      ui_host: config.uiHost,
      defaults: "2026-08-30",
      // Strict CSP / desktop app safety: never fetch remote scripts.
      disable_external_dependency_loading: true,
      // Personal learning notes privacy: replay & surveys stay off.
      disable_session_recording: true,
      disable_surveys: true,
      disable_surveys_automatic_display: true,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      enable_heatmaps: false,
      // Single-user workbench: skip /flags background polling.
      advanced_disable_flags: true,
      advanced_disable_feature_flags: true,
      advanced_disable_feature_flags_on_first_load: true,
      advanced_disable_toolbar_metrics: true,
      remote_config_refresh_interval_ms: 0,
      person_profiles: "identified_only",
      persistence: "localStorage",
      // View navigation is tab-based on "/"; emit explicit view_changed instead.
      capture_pageview: false,
      capture_pageleave: true,
      capture_exceptions: {
        capture_unhandled_errors: true,
        capture_unhandled_rejections: true,
        capture_console_errors: false,
      },
      // Keep click-only masked autocapture active solely for $rageclick & dead-button signals.
      autocapture: {
        dom_event_allowlist: ["click"],
        element_allowlist: ["button", "a"],
        css_selector_ignorelist: [
          ".ph-no-autocapture",
          "[data-ph-no-autocapture]",
          ".ph-no-capture",
          ".cm-editor",
        ],
      },
      mask_all_text: true,
      mask_all_element_attributes: true,
      rageclick: true,
      before_send: sanitizeEvent,
    });
    posthog.register({
      app: "learning-workbench",
      runtime: isTauriRuntime() ? "tauri" : "web",
      app_env: mode ?? "unknown",
      schema_version: ANALYTICS_SCHEMA_VERSION,
    });
    client = posthog;
    return true;
  } catch {
    return false;
  }
}

// Keep startup events in order while the optional SDK loads, without delaying React.
async function sendWhenReady(send: (posthog: PostHog) => void): Promise<void> {
  try {
    if (!client && initializing) await initializing;
    if (client) send(client);
  } catch {
    // Analytics must never interrupt user workflows.
  }
}

export function trackEvent<E extends AnalyticsEventName>(
  event: E,
  properties: AnalyticsEventMap[E],
): void {
  try {
    const record = recordTrajectoryEvent(event, properties);
    if (client || initializing) {
      void sendWhenReady((posthog) => posthog.capture(event, record.properties));
    }
  } catch {
    // Analytics must never interrupt user workflows.
  }
}

export function trackException(error: unknown, context: { area: string }): void {
  if (!client && !initializing) return;
  void sendWhenReady((posthog) => {
    const normalized =
      error instanceof Error
        ? error
        : new Error(redactLocalPaths(String(error ?? "Unknown error")));
    posthog.captureException(normalized, {
      area: redactLocalPaths(context.area),
      schema_version: ANALYTICS_SCHEMA_VERSION,
      viewport_bucket: getViewportBucket(),
    });
  });
}
