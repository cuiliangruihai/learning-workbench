import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ageBucket, trackEvent } from "@/analytics";
import type { Practice } from "@/practice/usePractice";
import type { Project } from "./projects";
import { fetchRemoteWorkspaceState, pushRemoteWorkspaceState } from "./workspaceStateSync";

export interface ManualTodoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt?: number;
}

const TODOS_STORAGE_KEY = "mw_home_manual_todos_v1";
const EMPTY_CHECKS: readonly string[] = [];

function loadStoredManualTodos(): ManualTodoItem[] {
  try {
    const raw = localStorage.getItem(TODOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ManualTodoItem =>
        item &&
        typeof item.id === "string" &&
        typeof item.text === "string" &&
        typeof item.done === "boolean",
    );
  } catch {
    return [];
  }
}

function saveStoredManualTodos(items: ManualTodoItem[]): void {
  try {
    localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Keep in-memory edits when browser storage is unavailable.
  }
}

function todayKeyLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function useTodayTodos(
  { source, scopeId, subjects }: Pick<Practice, "source" | "scopeId" | "subjects">,
  english: Project | undefined,
  persist: boolean,
) {
  const [manualTodos, setManualTodos] = useState<ManualTodoItem[]>(() =>
    persist ? loadStoredManualTodos() : [],
  );
  const [englishChecked, setEnglishChecked] = useState(false);
  const [checks, setChecks] = useState({ scopeId, subjects: EMPTY_CHECKS });
  const checked = checks.scopeId === scopeId ? checks.subjects : EMPTY_CHECKS;

  const manualDone = useMemo(() => manualTodos.filter((t) => t.done).length, [manualTodos]);
  const remainingManualCount = manualTodos.length - manualDone;
  const manualTodosRef = useRef(manualTodos);
  manualTodosRef.current = manualTodos;
  const remainingManualCountRef = useRef(remainingManualCount);
  remainingManualCountRef.current = remainingManualCount;
  const englishCheckedRef = useRef(englishChecked);
  englishCheckedRef.current = englishChecked;
  const checkedRef = useRef(checked);
  checkedRef.current = checked;
  const localMutatedRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<{
    manualTodos?: ManualTodoItem[];
    englishCheckedDate?: string | null;
  } | null>(null);

  useEffect(() => {
    if (!persist) return;
    saveStoredManualTodos(manualTodos);
  }, [persist, manualTodos]);

  const scheduleRemoteSync = useCallback(
    (patch: { manualTodos?: ManualTodoItem[]; englishCheckedDate?: string | null }) => {
      if (!persist) return;
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        const payload = pendingPatchRef.current;
        pendingPatchRef.current = null;
        if (payload) void pushRemoteWorkspaceState(payload);
      }, 250);
    },
    [persist],
  );

  // Pull server-synced todos & migrate existing localStorage todos once when server is empty.
  useEffect(() => {
    if (!persist) return;
    let cancelled = false;
    const today = todayKeyLocal();
    void fetchRemoteWorkspaceState().then((remote) => {
      if (cancelled || !remote) return;
      const isFreshServer = remote.revision === 0 && remote.updatedAt === null;
      if (isFreshServer) {
        if (manualTodosRef.current.length > 0) {
          void pushRemoteWorkspaceState({ manualTodos: manualTodosRef.current });
        }
        return;
      }
      if (!localMutatedRef.current) {
        manualTodosRef.current = remote.manualTodos;
        setManualTodos(remote.manualTodos);
        saveStoredManualTodos(remote.manualTodos);
        if (remote.englishCheckedDate === today) {
          setEnglishChecked(true);
        }
      }
    });

    const flushOnLeave = () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      const payload = pendingPatchRef.current;
      pendingPatchRef.current = null;
      if (payload) void pushRemoteWorkspaceState(payload, { keepalive: true });
    };
    window.addEventListener("pagehide", flushOnLeave);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", flushOnLeave);
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, [persist]);

  const addManual = useCallback(
    (text: string) => {
      const createdAt = Date.now();
      const id = `todo-${createdAt}-${Math.random().toString(36).slice(2, 6)}`;
      localMutatedRef.current = true;
      const next = [{ id, text, done: false, createdAt }, ...manualTodosRef.current];
      manualTodosRef.current = next;
      setManualTodos(next);
      scheduleRemoteSync({ manualTodos: next });
      trackEvent("todo_action", {
        action: "add",
        source: "manual",
        open_count_after: remainingManualCountRef.current + 1,
      });
    },
    [scheduleRemoteSync],
  );

  const changeManual = useCallback(
    (id: string, action: "toggle" | "delete") => {
      const current = manualTodosRef.current;
      const item = current.find((todo) => todo.id === id);
      if (!item) return;
      const done = !item.done;
      const next =
        action === "delete"
          ? current.filter((t) => t.id !== id)
          : current.map((t) => (t.id === id ? { ...t, done } : t));
      localMutatedRef.current = true;
      manualTodosRef.current = next;
      setManualTodos(next);
      scheduleRemoteSync({ manualTodos: next });
      trackEvent("todo_action", {
        action,
        source: "manual",
        ...(action === "toggle" ? { done } : {}),
        ...(typeof item.createdAt === "number" ? { age_bucket: ageBucket(item.createdAt) } : {}),
        open_count_after: next.filter((t) => !t.done).length,
      });
    },
    [scheduleRemoteSync],
  );

  const toggleEnglish = useCallback(() => {
    const nextDone = !englishCheckedRef.current;
    localMutatedRef.current = true;
    setEnglishChecked(nextDone);
    scheduleRemoteSync({ englishCheckedDate: nextDone ? todayKeyLocal() : null });
    trackEvent("todo_action", { action: "toggle", source: "english", done: nextDone });
  }, [scheduleRemoteSync]);

  const toggleSubject = useCallback(
    (subject: string) => {
      const currentChecked = checkedRef.current;
      const done = !currentChecked.includes(subject);
      setChecks({
        scopeId,
        subjects: done ? [...currentChecked, subject] : currentChecked.filter((s) => s !== subject),
      });
      trackEvent("todo_action", { action: "toggle", source: "deck", done });
    },
    [scopeId],
  );

  const practice = useMemo(() => {
    const marked = new Set(checked);
    let remainingDueFsrs = 0;
    let remainingMistakes = 0;
    let completed = 0;
    const subjectItems = (subjects ?? []).map((subject) => {
      const done = subject.dueFsrs + subject.mistakes === 0 || marked.has(subject.subject);
      if (done) completed++;
      else {
        remainingDueFsrs += subject.dueFsrs;
        remainingMistakes += subject.mistakes;
      }
      const deckCount = "decks" in subject ? subject.decks.length : subject.deckCount;
      return { ...subject, deckCount, done };
    });
    return { subjectItems, remainingDueFsrs, remainingMistakes, completed };
  }, [subjects, checked]);

  const summary = english?.today?.data;
  const englishDone =
    englishChecked ||
    (summary?.pending === 0 && !summary.skills.some((skill) => skill.key === "course"));
  const progress = useMemo(
    () => ({
      total:
        manualTodos.length +
        (source === "vault" ? practice.subjectItems.length : 0) +
        (summary ? 1 : 0),
      done:
        manualDone +
        (source === "vault" ? practice.completed : 0) +
        (summary && englishDone ? 1 : 0),
    }),
    [
      englishDone,
      manualDone,
      manualTodos.length,
      practice.completed,
      practice.subjectItems.length,
      source,
      summary,
    ],
  );

  return useMemo(
    () => ({
      manualTodos,
      manualDone,
      remainingManualCount,
      addManual,
      changeManual,
      englishDone,
      toggleEnglish,
      toggleSubject,
      progress,
      subjectItems: practice.subjectItems,
      remainingDueFsrs: practice.remainingDueFsrs,
      remainingMistakes: practice.remainingMistakes,
    }),
    [
      addManual,
      changeManual,
      englishDone,
      manualDone,
      manualTodos,
      practice.remainingDueFsrs,
      practice.remainingMistakes,
      practice.subjectItems,
      progress,
      remainingManualCount,
      toggleEnglish,
      toggleSubject,
    ],
  );
}

export type TodayTodos = ReturnType<typeof useTodayTodos>;
