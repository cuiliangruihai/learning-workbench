import { useEffect, useRef } from "react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { DataSourceMode } from "./types";

export type RemoteView = "home" | "practice" | "english" | "insights" | "editor" | "illustration";

export interface RemoteNavigationCommand {
  id: string;
  view: RemoteView;
  source?: DataSourceMode;
  refresh?: boolean;
  roadmapId?: string;
  milestoneId?: string;
  startDeck?: string;
  pageId?: string;
}

const VALID_VIEWS = new Set<RemoteView>([
  "home",
  "practice",
  "english",
  "insights",
  "editor",
  "illustration",
]);
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function parseCommand(raw: string): RemoteNavigationCommand | null {
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteNavigationCommand> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.id !== "string" || !parsed.id) return null;
    if (!parsed.view || !VALID_VIEWS.has(parsed.view)) return null;
    if (parsed.source !== undefined && parsed.source !== "mock" && parsed.source !== "vault") {
      return null;
    }
    if (parsed.roadmapId !== undefined && !SAFE_ID_RE.test(parsed.roadmapId)) return null;
    if (parsed.milestoneId !== undefined && !SAFE_ID_RE.test(parsed.milestoneId)) return null;
    if (parsed.startDeck !== undefined && typeof parsed.startDeck !== "string") return null;
    if (parsed.pageId !== undefined && !SAFE_ID_RE.test(parsed.pageId)) return null;
    if (parsed.view === "illustration" && !parsed.pageId) return null;
    return {
      id: parsed.id,
      view: parsed.view,
      source: parsed.source,
      refresh: Boolean(parsed.refresh),
      roadmapId: parsed.roadmapId,
      milestoneId: parsed.milestoneId,
      startDeck: parsed.startDeck?.trim() || undefined,
      pageId: parsed.pageId,
    };
  } catch {
    return null;
  }
}

/**
 * Keeps an SSE subscription alive even when the window is on a background macOS desktop,
 * so external agents can prepare the target screen before switching the user's viewport.
 */
export function useRemoteNavigation(
  enabled: boolean,
  onNavigate: (cmd: RemoteNavigationCommand) => void,
) {
  const handlerRef = useRef(onNavigate);
  handlerRef.current = onNavigate;

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    const events = new EventSource(`${serviceOrigin}/api/practice/navigation`);
    events.onmessage = (event) => {
      const cmd = parseCommand(event.data);
      if (cmd) handlerRef.current(cmd);
    };
    return () => {
      events.close();
    };
  }, [enabled]);
}
