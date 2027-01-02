import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { TimelineNode } from "./timelineLayout";

export interface StoredManualTodo {
  id: string;
  text: string;
  done: boolean;
  createdAt?: number;
}

export interface StoredTimelinePayload {
  version: 1;
  date: string;
  nodes: TimelineNode[];
}

export interface RemoteWorkspaceState {
  version: 1;
  manualTodos: StoredManualTodo[];
  timeline: StoredTimelinePayload;
  subjectChecks: Record<string, string[]>;
  englishCheckedDate: string | null;
  updatedAt: string | null;
  revision: number;
}

export interface WorkspaceStatePatch {
  manualTodos?: StoredManualTodo[];
  timeline?: StoredTimelinePayload;
  subjectChecks?: Record<string, string[]>;
  englishCheckedDate?: string | null;
}

const WORKSPACE_STATE_URL = "/api/practice/workspace/state";

let inflightFetch: Promise<RemoteWorkspaceState | null> | null = null;
let cachedRevision: number | null = null;

function isValidTodo(raw: unknown): raw is StoredManualTodo {
  if (!raw || typeof raw !== "object") return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === "string" && typeof item.text === "string" && typeof item.done === "boolean"
  );
}

function parseRemoteWorkspaceState(raw: unknown): RemoteWorkspaceState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (!Array.isArray(obj.manualTodos)) return null;
  const timelineRaw = obj.timeline as Record<string, unknown> | undefined;
  const timeline: StoredTimelinePayload =
    timelineRaw &&
    timelineRaw.version === 1 &&
    typeof timelineRaw.date === "string" &&
    Array.isArray(timelineRaw.nodes)
      ? {
          version: 1,
          date: timelineRaw.date,
          nodes: timelineRaw.nodes as TimelineNode[],
        }
      : { version: 1, date: "", nodes: [] };
  const subjectChecks: Record<string, string[]> = {};
  if (obj.subjectChecks && typeof obj.subjectChecks === "object") {
    for (const [k, v] of Object.entries(obj.subjectChecks as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        subjectChecks[k] = v.filter((entry): entry is string => typeof entry === "string");
      }
    }
  }
  const revision =
    typeof obj.revision === "number" && Number.isFinite(obj.revision) ? obj.revision : 0;
  const updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt : null;
  const englishCheckedDate =
    typeof obj.englishCheckedDate === "string" ? obj.englishCheckedDate : null;

  return {
    version: 1,
    manualTodos: obj.manualTodos.filter(isValidTodo),
    timeline,
    subjectChecks,
    englishCheckedDate,
    updatedAt,
    revision,
  };
}

export function fetchRemoteWorkspaceState(): Promise<RemoteWorkspaceState | null> {
  if (inflightFetch) return inflightFetch;
  let promise: Promise<RemoteWorkspaceState | null> | null = null;
  promise = (async () => {
    try {
      const res = await fetch(`${serviceOrigin}${WORKSPACE_STATE_URL}`);
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const parsed = parseRemoteWorkspaceState(data);
      if (parsed) cachedRevision = parsed.revision;
      return parsed;
    } catch {
      return null;
    } finally {
      if (inflightFetch === promise) inflightFetch = null;
    }
  })();
  inflightFetch = promise;
  return promise;
}

export async function pushRemoteWorkspaceState(
  patch: WorkspaceStatePatch,
  options?: { keepalive?: boolean },
): Promise<RemoteWorkspaceState | null> {
  try {
    const body: Record<string, unknown> = { ...patch };
    if (cachedRevision !== null && !options?.keepalive) {
      body.expectedRevision = cachedRevision;
    }
    const res = await fetch(`${serviceOrigin}${WORKSPACE_STATE_URL}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: options?.keepalive,
    });
    if (res.status === 409 && !options?.keepalive) {
      // Last-write-wins retry after revision bump from another tab/device.
      const retry = await fetch(`${serviceOrigin}${WORKSPACE_STATE_URL}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!retry.ok) return null;
      const retryData = await retry.json().catch(() => null);
      const parsed = parseRemoteWorkspaceState(retryData);
      if (parsed) cachedRevision = parsed.revision;
      return parsed;
    }
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const parsed = parseRemoteWorkspaceState(data);
    if (parsed) cachedRevision = parsed.revision;
    return parsed;
  } catch {
    return null;
  }
}

export function resetWorkspaceStateSyncForTests(): void {
  inflightFetch = null;
  cachedRevision = null;
}
