import { serviceOrigin } from "@/contracts/serviceOrigin";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trackEvent, type ProjectCheckTrigger } from "@/analytics";
import { watchVisibleMinute } from "./visibleMinute";

export const projectNames = { english: "英语", math: "数学", computer: "计算机" };
export type ProjectId = keyof typeof projectNames;
export const projectIds = Object.keys(projectNames) as ProjectId[];
export interface Connections {
  version: 1;
  projects: Record<ProjectId, { url: string }> & { english: { apiUrl: string } };
}

export interface Project {
  id: ProjectId;
  url: string;
  availability: {
    status: "available" | "unconfigured" | "offline" | "mismatch" | "error";
    message: string;
  };
  today: null | {
    message: string;
    data: null | {
      pending: number;
      completed: number;
      total: number;
      percent: number;
      reviewCount: number;
      newCount: number;
      overdue: number;
      nextAction: string;
      skills: { key: string; label: string; count: number }[];
    };
  };
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const timeout = new AbortController();
  const timer = window.setTimeout(() => timeout.abort(), 22000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout.signal])
    : timeout.signal;
  try {
    const response = await fetch(serviceOrigin + path, { ...options, signal });
    const data = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(data.error || "请求未成功，重试一次。"), {
        status: response.status,
      });
    }
    return data;
  } finally {
    window.clearTimeout(timer);
  }
}

const SLOW_CHECK_MS = 1500;
const MANUAL_REFRESH_WINDOW_MS = 30_000;

export function useProjects(view: "home" | "english" | null) {
  const [states, setStates] = useState<Partial<Record<ProjectId, Project>>>({});
  const [checking, setChecking] = useState(false);
  const active = useRef<AbortController | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const checkedOnce = useRef(false);
  const lastStatus = useRef<Partial<Record<ProjectId, string>>>({});
  const lastManualRefreshAtRef = useRef<number | null>(null);
  const consecutiveRefreshCountRef = useRef(0);
  const recordManualRefresh = useCallback((source: "home" | "english") => {
    const now = performance.now();
    const consecutive =
      lastManualRefreshAtRef.current !== null &&
      now - lastManualRefreshAtRef.current <= MANUAL_REFRESH_WINDOW_MS
        ? consecutiveRefreshCountRef.current + 1
        : 1;
    lastManualRefreshAtRef.current = now;
    consecutiveRefreshCountRef.current = consecutive;
    trackEvent("project_refresh_clicked", {
      source,
      consecutive_count: consecutive,
    });
    return consecutive;
  }, []);
  const refresh = useCallback(async (reset = false, trigger: ProjectCheckTrigger = "auto") => {
    const current = viewRef.current;
    if (!current || document.hidden || (active.current && trigger === "auto")) return;
    const ids: ProjectId[] = current === "home" ? projectIds : ["english"];
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    if (reset) {
      setStates({});
      lastStatus.current = {};
    }
    if (current === "home" && trigger !== "auto") setChecking(true);
    await Promise.all(
      ids.map(async (id) => {
        const startedAt = performance.now();
        let project: Project;
        try {
          // checkedAt changes on every probe, even when the UI data is identical.
          const { url, availability, today } = await request<Project>("/api/projects/" + id, {
            signal,
          });
          project = { id, url, availability, today };
        } catch {
          if (signal.aborted) return;
          project = {
            id,
            url: "",
            availability: { status: "error", message: "无法连接工作台服务，启动服务后重试。" },
            today: null,
          };
        }
        if (signal.aborted) return;
        const latencyMs = Math.round(performance.now() - startedAt);
        const status = project.availability.status;
        const prevStatus = lastStatus.current[id];
        lastStatus.current[id] = status;
        const isIssue = status === "offline" || status === "mismatch" || status === "error";
        const slow = latencyMs >= SLOW_CHECK_MS;
        const statusChanged = prevStatus !== undefined && prevStatus !== status;
        const shouldReport =
          slow ||
          (isIssue &&
            (prevStatus === undefined ||
              statusChanged ||
              trigger === "manual" ||
              trigger === "settings_saved"));
        if (shouldReport) {
          trackEvent("project_check_issue", {
            project_id: id,
            status,
            api_status: project.today ? (project.today.data ? "available" : "unavailable") : "none",
            latency_ms: latencyMs,
            slow,
            trigger,
          });
        }
        setStates((prev) => {
          const existing = prev[id];
          if (existing && JSON.stringify(existing) === JSON.stringify(project)) {
            return prev;
          }
          return { ...prev, [id]: project };
        });
      }),
    );
    if (!signal.aborted) {
      active.current = null;
      setChecking(false);
    }
  }, []);
  useEffect(() => {
    if (!view) return;
    let trigger: ProjectCheckTrigger = checkedOnce.current ? "view_switch" : "initial";
    return watchVisibleMinute(
      () => {
        void refresh(false, trigger);
        checkedOnce.current = true;
        trigger = "auto";
      },
      () => {
        active.current?.abort();
        active.current = null;
        setChecking(false);
      },
    );
  }, [refresh, view]);
  return useMemo(
    () => ({ states, checking, refresh, recordManualRefresh }),
    [states, checking, refresh, recordManualRefresh],
  );
}
export type Projects = ReturnType<typeof useProjects>;
