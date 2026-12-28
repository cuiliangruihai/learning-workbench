import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clampMinute,
  snapMinute,
  timelineItemId,
  type TimelineItemRef,
  type TimelineNode,
} from "./timelineLayout";

const TIMELINE_STORAGE_KEY = "mw_home_timeline_v1";

interface StoredTimelineState {
  version: 1;
  date: string;
  nodes: TimelineNode[];
}

export function localDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function isValidRef(ref: unknown): ref is TimelineItemRef {
  if (!ref || typeof ref !== "object") return false;
  const r = ref as Record<string, unknown>;
  if (r.kind === "manual") return typeof r.todoId === "string" && r.todoId.length > 0;
  if (r.kind === "subject")
    return (
      typeof r.scopeId === "string" &&
      r.scopeId.length > 0 &&
      typeof r.subject === "string" &&
      r.subject.length > 0
    );
  if (r.kind === "english") return true;
  if (r.kind === "english-skill") return typeof r.skillKey === "string" && r.skillKey.length > 0;
  return false;
}

function loadStoredNodes(todayKey: string): TimelineNode[] {
  try {
    const raw = localStorage.getItem(TIMELINE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredTimelineState>;
    if (parsed?.version !== 1 || parsed.date !== todayKey || !Array.isArray(parsed.nodes)) {
      return [];
    }
    return parsed.nodes
      .filter(
        (item): item is TimelineNode =>
          Boolean(item) &&
          typeof item.id === "string" &&
          isValidRef(item.ref) &&
          (item.parentId === null || typeof item.parentId === "string") &&
          typeof item.minuteOfDay === "number" &&
          Number.isFinite(item.minuteOfDay) &&
          typeof item.branchOrder === "number" &&
          Number.isFinite(item.branchOrder),
      )
      .map((item) => ({
        ...item,
        minuteOfDay: clampMinute(item.minuteOfDay),
        branchOrder: Math.max(0, Math.round(item.branchOrder)),
      }));
  } catch {
    return [];
  }
}

function normalizeBranchOrders(nodes: TimelineNode[]): TimelineNode[] {
  const mainIds = new Set(nodes.filter((n) => n.parentId === null).map((n) => n.id));
  const grouped = new Map<string, TimelineNode[]>();
  const out: TimelineNode[] = [];

  for (const node of nodes) {
    if (node.parentId === null || !mainIds.has(node.parentId)) {
      out.push(node.parentId === null ? node : { ...node, parentId: null, branchOrder: 0 });
    } else {
      const list = grouped.get(node.parentId) ?? [];
      list.push(node);
      grouped.set(node.parentId, list);
    }
  }

  for (const list of grouped.values()) {
    list.sort((a, b) => a.branchOrder - b.branchOrder || a.id.localeCompare(b.id));
    list.forEach((item, index) => {
      out.push({ ...item, branchOrder: index });
    });
  }

  return out;
}

export function defaultPlacementMinute(
  existingNodes: readonly TimelineNode[],
  now = new Date(),
): number {
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const base = snapMinute(Math.max(8 * 60, Math.min(22 * 60, nowMinutes + 15)), 30);
  const taken = new Set(existingNodes.filter((n) => n.parentId === null).map((n) => n.minuteOfDay));
  if (!taken.has(base)) return base;
  for (let delta = 60; delta <= 12 * 60; delta += 60) {
    const forward = clampMinute(base + delta);
    if (!taken.has(forward)) return forward;
    const backward = clampMinute(base - delta);
    if (!taken.has(backward)) return backward;
  }
  return base;
}

export function useTimelinePlan(persist: boolean) {
  const todayKey = useMemo(() => localDateKey(), []);
  const [nodes, setNodes] = useState<TimelineNode[]>(() =>
    persist ? loadStoredNodes(todayKey) : [],
  );

  useEffect(() => {
    if (!persist) return;
    try {
      const payload: StoredTimelineState = { version: 1, date: todayKey, nodes };
      localStorage.setItem(TIMELINE_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }, [persist, todayKey, nodes]);

  const placeOnMain = useCallback((ref: TimelineItemRef, minuteOfDay: number) => {
    const id = timelineItemId(ref);
    const snapped = clampMinute(minuteOfDay);
    setNodes((prev) => {
      const existing = prev.find((n) => n.id === id);
      const nextNode: TimelineNode = {
        id,
        ref,
        parentId: null,
        minuteOfDay: snapped,
        branchOrder: 0,
      };
      const updated = existing
        ? prev.map((n) => (n.id === id ? nextNode : n))
        : [...prev, nextNode];
      return normalizeBranchOrders(updated);
    });
  }, []);

  const placeAsBranch = useCallback(
    (ref: TimelineItemRef, parentId: string, branchOrder: number) => {
      const id = timelineItemId(ref);
      if (id === parentId) return;
      setNodes((prev) => {
        const parent = prev.find((n) => n.id === parentId && n.parentId === null);
        if (!parent) return prev;
        // Prevent nesting a node that already owns children under another node.
        if (prev.some((n) => n.parentId === id)) return prev;

        const withoutSelf = prev.filter((n) => n.id !== id);
        const siblings = withoutSelf
          .filter((n) => n.parentId === parentId)
          .sort((a, b) => a.branchOrder - b.branchOrder || a.id.localeCompare(b.id));
        const clampedOrder = Math.max(0, Math.min(siblings.length, branchOrder));
        const nextNode: TimelineNode = {
          id,
          ref,
          parentId,
          minuteOfDay: parent.minuteOfDay,
          branchOrder: clampedOrder,
        };
        siblings.splice(clampedOrder, 0, nextNode);
        const reorderedSiblings = siblings.map((item, idx) => ({ ...item, branchOrder: idx }));
        const others = withoutSelf.filter((n) => n.parentId !== parentId);
        return normalizeBranchOrders([...others, ...reorderedSiblings]);
      });
    },
    [],
  );

  const quickSchedule = useCallback((ref: TimelineItemRef) => {
    const id = timelineItemId(ref);
    setNodes((prev) => {
      if (prev.some((n) => n.id === id)) return prev;
      const minuteOfDay = defaultPlacementMinute(prev);
      return normalizeBranchOrders([
        ...prev,
        { id, ref, parentId: null, minuteOfDay, branchOrder: 0 },
      ]);
    });
  }, []);

  const removeNode = useCallback((id: string) => {
    setNodes((prev) => {
      const target = prev.find((n) => n.id === id);
      if (!target) return prev;
      // Promote any child branches of a removed main node onto the main track cleanly
      const remaining = prev
        .filter((n) => n.id !== id)
        .map((n) =>
          n.parentId === id
            ? { ...n, parentId: null, minuteOfDay: target.minuteOfDay, branchOrder: 0 }
            : n,
        );
      return normalizeBranchOrders(remaining);
    });
  }, []);

  const pruneInvalid = useCallback((isValid: (node: TimelineNode) => boolean) => {
    setNodes((prev) => {
      const next = prev.filter(isValid);
      return next.length === prev.length ? prev : normalizeBranchOrders(next);
    });
  }, []);

  const clearAll = useCallback(() => {
    setNodes([]);
  }, []);

  const nodeById = useMemo(() => {
    const map = new Map<string, TimelineNode>();
    for (const node of nodes) map.set(node.id, node);
    return map;
  }, [nodes]);

  return {
    nodes,
    nodeById,
    placeOnMain,
    placeAsBranch,
    quickSchedule,
    removeNode,
    pruneInvalid,
    clearAll,
  };
}

export type TimelinePlan = ReturnType<typeof useTimelinePlan>;
