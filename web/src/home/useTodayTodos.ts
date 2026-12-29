import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ageBucket, trackEvent } from "@/analytics";
import type { Practice } from "@/practice/usePractice";
import type { Project } from "./projects";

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

  useEffect(() => {
    if (!persist) return;
    try {
      localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(manualTodos));
    } catch {
      // Keep in-memory edits when browser storage is unavailable.
    }
  }, [persist, manualTodos]);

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

  const addManual = useCallback((text: string) => {
    const createdAt = Date.now();
    const id = `todo-${createdAt}-${Math.random().toString(36).slice(2, 6)}`;
    setManualTodos((prev) => [{ id, text, done: false, createdAt }, ...prev]);
    trackEvent("todo_action", {
      action: "add",
      source: "manual",
      open_count_after: remainingManualCountRef.current + 1,
    });
  }, []);

  const changeManual = useCallback((id: string, action: "toggle" | "delete") => {
    const current = manualTodosRef.current;
    const item = current.find((todo) => todo.id === id);
    if (!item) return;
    const done = !item.done;
    const next =
      action === "delete"
        ? current.filter((t) => t.id !== id)
        : current.map((t) => (t.id === id ? { ...t, done } : t));
    setManualTodos(next);
    trackEvent("todo_action", {
      action,
      source: "manual",
      ...(action === "toggle" ? { done } : {}),
      ...(typeof item.createdAt === "number" ? { age_bucket: ageBucket(item.createdAt) } : {}),
      open_count_after: next.filter((t) => !t.done).length,
    });
  }, []);

  const toggleEnglish = useCallback(() => {
    const nextDone = !englishCheckedRef.current;
    setEnglishChecked(nextDone);
    trackEvent("todo_action", { action: "toggle", source: "english", done: nextDone });
  }, []);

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
