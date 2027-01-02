import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import {
  getViewportBucket,
  queryLenBucket,
  smallCountBucket,
  trackEvent,
  type BusinessContextSnapshot,
  type ViewportBucket,
} from "@/analytics";
import type { SearchHit } from "@/contracts/types";
import type { ThemeMode } from "@/design-system";
import type { Project } from "@/home/projects";

export interface UseWorkbenchAnalyticsOptions<
  TMainView extends string = string,
  TLeftTab extends string = string,
> {
  isDemoMode: boolean;
  english: Project | undefined;
  remainingDueFsrs: number;
  remainingManualCount: number;
  manualDone: number;
  theme: ThemeMode;
  mainView: TMainView;
  leftOpenRef: RefObject<boolean>;
  leftTabRef: RefObject<TLeftTab>;
  searchTextRef: RefObject<string>;
  searchHitsRef: RefObject<SearchHit[]>;
}

export function useWorkbenchAnalytics<
  TMainView extends string = string,
  TLeftTab extends string = string,
>({
  isDemoMode,
  english,
  remainingDueFsrs,
  remainingManualCount,
  manualDone,
  theme,
  mainView,
  leftOpenRef,
  leftTabRef,
  searchTextRef,
  searchHitsRef,
}: UseWorkbenchAnalyticsOptions<TMainView, TLeftTab>) {
  const prevViewRef = useRef<TMainView>(mainView);
  const viewEnteredAtRef = useRef<number>(performance.now());
  const viewportBucketRef = useRef<ViewportBucket>(getViewportBucket());
  const drawerOpenedAtRef = useRef<number | null>(null);
  const sidebarSearchSessionRef = useRef<{ startedAt: number; interacted: boolean } | null>(null);
  const appOpenedRef = useRef(false);

  const businessContext = useMemo<BusinessContextSnapshot>(
    () => ({
      is_demo_mode: isDemoMode,
      english_status: english?.availability.status ?? "loading",
      english_pending_bucket: smallCountBucket(english?.today?.data?.pending ?? 0),
      english_overdue_bucket: smallCountBucket(english?.today?.data?.overdue ?? 0),
      cards_due_bucket: smallCountBucket(remainingDueFsrs),
      todos_open_count: remainingManualCount,
      todos_done_count: manualDone,
    }),
    [english, isDemoMode, remainingDueFsrs, remainingManualCount, manualDone],
  );

  const markDrawerOpened = useCallback(() => {
    if (drawerOpenedAtRef.current === null) {
      drawerOpenedAtRef.current = performance.now();
    }
  }, []);

  const consumeDrawerDwellMs = useCallback((): number | undefined => {
    if (drawerOpenedAtRef.current === null) return undefined;
    const dwellMs = Math.max(0, Math.round(performance.now() - drawerOpenedAtRef.current));
    drawerOpenedAtRef.current = null;
    return dwellMs;
  }, []);

  const flushSidebarSearch = useCallback(
    (outcome: "opened" | "dismissed") => {
      const session = sidebarSearchSessionRef.current;
      if (!session) return;
      sidebarSearchSessionRef.current = null;
      const trimmedLen = searchTextRef.current.trim().length;
      if (!session.interacted && trimmedLen === 0 && outcome === "dismissed") return;
      trackEvent("search_ended", {
        surface: "sidebar",
        query_len_bucket: queryLenBucket(trimmedLen),
        result_count_bucket: smallCountBucket(searchHitsRef.current.length),
        outcome,
        duration_ms: Math.max(0, Math.round(performance.now() - session.startedAt)),
      });
    },
    [searchHitsRef, searchTextRef],
  );

  const trackEnglishOpened = useCallback(
    (source: "rail" | "insights" | "home_card" | "home_skill") => {
      const pending = english?.today?.data?.pending;
      trackEvent("project_opened", {
        project_id: "english",
        source,
        status_at_click: english?.availability.status ?? "loading",
        ...(pending !== undefined ? { english_pending_bucket: smallCountBucket(pending) } : {}),
      });
    },
    [english],
  );

  useEffect(() => {
    if (appOpenedRef.current) return;
    appOpenedRef.current = true;
    trackEvent("app_opened", {
      ...businessContext,
      theme,
      viewport_bucket: getViewportBucket(),
    });
  }, [businessContext, theme]);

  useEffect(() => {
    if (prevViewRef.current === mainView) return;
    const now = performance.now();
    const dwellMs = Math.max(0, Math.round(now - viewEnteredAtRef.current));
    if (prevViewRef.current === "editor") {
      flushSidebarSearch("dismissed");
    }
    if (mainView === "editor" && leftOpenRef.current && leftTabRef.current === "search") {
      sidebarSearchSessionRef.current = { startedAt: performance.now(), interacted: false };
    }
    trackEvent("view_changed", {
      ...businessContext,
      from: prevViewRef.current,
      to: mainView,
      dwell_ms: dwellMs,
      viewport_bucket: getViewportBucket(),
    });
    prevViewRef.current = mainView;
    viewEnteredAtRef.current = now;
  }, [businessContext, flushSidebarSearch, leftOpenRef, leftTabRef, mainView]);

  useEffect(() => {
    let timer: number | undefined;
    const handleResize = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        const next = getViewportBucket();
        if (next !== viewportBucketRef.current) {
          trackEvent("viewport_changed", { from: viewportBucketRef.current, to: next });
          viewportBucketRef.current = next;
        }
      }, 300);
    };
    window.addEventListener("resize", handleResize);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  return {
    drawerOpenedAtRef,
    sidebarSearchSessionRef,
    markDrawerOpened,
    consumeDrawerDwellMs,
    flushSidebarSearch,
    trackEnglishOpened,
  };
}
