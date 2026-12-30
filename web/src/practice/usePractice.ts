import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { practiceApi } from "./api";
import type {
  BootstrapPayload,
  CreateQuestionInput,
  DataSourceMode,
  PracticeOverview,
  PracticeSettings,
  QuestionProgress,
  SessionSummary,
  SubjectSummary,
} from "./types";

const SOURCE_KEY = "practice-workbench-source";

function storedSource(): DataSourceMode {
  try {
    return localStorage.getItem(SOURCE_KEY) === "vault" ? "vault" : "mock";
  } catch {
    return "mock";
  }
}

interface PracticeSnapshot {
  source: DataSourceMode;
  payload: PracticeOverview | BootstrapPayload | null;
  summaryOnly: boolean;
  status: "loading" | "refreshing" | "idle";
  error: string | null;
  scopeId: number;
  requestId: number;
}

export interface ProgressUpdate {
  progress: QuestionProgress;
  subjects?: SubjectSummary[];
}

export function usePractice(active = true) {
  const [initial] = useState(() => ({ source: storedSource(), summaryOnly: !active }));
  const [snapshot, setSnapshot] = useState<PracticeSnapshot>({
    ...initial,
    payload: null,
    status: "loading",
    error: null,
    scopeId: 0,
    requestId: 0,
  });
  const latest = useRef(0);
  const { source, payload, summaryOnly, status, error, scopeId, requestId } = snapshot;
  const data = payload && "questions" in payload ? payload : null;
  const api = practiceApi[source];

  const load = useCallback(
    async (
      target: DataSourceMode,
      action: "load" | "refresh" | "reset",
      overview = false,
      previous?: BootstrapPayload | null,
    ) => {
      const id = ++latest.current;
      setSnapshot((prev) => {
        const sameSource = prev.source === target;
        return {
          source: target,
          payload: sameSource ? prev.payload : null,
          summaryOnly: overview,
          scopeId: sameSource ? prev.scopeId : id,
          status: sameSource && prev.payload && action !== "load" ? "refreshing" : "loading",
          error: null,
          requestId: id,
        };
      });

      try {
        const result =
          action === "reset"
            ? await practiceApi.resetMock()
            : overview
              ? await practiceApi[target].overview(action === "refresh")
              : await practiceApi[target].bootstrap(action === "refresh", previous);
        if (id !== latest.current) return;
        if (result.source !== target) throw new Error("题库来源不匹配，请重试。");
        setSnapshot((prev) => ({
          ...prev,
          payload: result,
          summaryOnly: overview && !("questions" in result),
          status: "idle",
          scopeId: action === "reset" ? id : prev.scopeId,
        }));
        try {
          localStorage.setItem(SOURCE_KEY, target);
        } catch {
          // The selected source remains usable when browser storage is unavailable.
        }
      } catch (err) {
        if (id !== latest.current) return;
        const fallback = action === "reset" ? "重置模拟数据失败" : "加载练习数据失败";
        setSnapshot((prev) => ({
          ...prev,
          status: "idle",
          error: err instanceof Error ? err.message : fallback,
        }));
      }
    },
    [],
  );

  useEffect(() => {
    void load(initial.source, "load", initial.summaryOnly);
    return () => {
      latest.current++;
    };
  }, [initial, load]);

  // Start the full request alongside the practice panel import, even if the overview is pending.
  useEffect(() => {
    if (active && summaryOnly) void load(source, "load");
  }, [active, summaryOnly, source, load]);

  // A refresh keeps the current session. Switching libraries or resetting mock data
  // invalidates callbacks from the old session, even if we switch back to the same source.
  const updateData = useCallback(
    (update: (current: BootstrapPayload) => BootstrapPayload) => {
      setSnapshot((prev) =>
        prev.scopeId === scopeId && prev.payload && "questions" in prev.payload
          ? { ...prev, payload: update(prev.payload) }
          : prev,
      );
    },
    [scopeId],
  );

  const applyProgress = useCallback(
    (questionId: string, { progress, subjects }: ProgressUpdate) => {
      updateData((current) => ({
        ...current,
        subjects: subjects ?? current.subjects,
        state: {
          ...current.state,
          progress: { ...current.state.progress, [questionId]: progress },
        },
      }));
    },
    [updateData],
  );

  const reload = useCallback(
    (refresh = false, forceFull = false) => {
      if (requestId === latest.current)
        return load(source, refresh ? "refresh" : "load", !active && !data && !forceFull, data);
    },
    [active, data, load, requestId, source],
  );

  const recordSession = useCallback(
    async (summary: Omit<SessionSummary, "id" | "timestamp">) => {
      const { session } = await api.recordSession(summary);
      // Exiting the runner refreshes the library. It may finish before this POST returns.
      updateData((current) => {
        const { sessions } = current.state;
        if (sessions.some((entry) => entry.id === session.id)) return current;
        return {
          ...current,
          state: { ...current.state, sessions: [session, ...sessions].slice(0, 100) },
        };
      });
    },
    [api, updateData],
  );

  const updateSettings = useCallback(
    async (patch: Partial<PracticeSettings>) => {
      const { settings } = await api.updateSettings(patch);
      updateData((current) => ({ ...current, state: { ...current.state, settings } }));
    },
    [api, updateData],
  );

  const createQuestion = useCallback(
    async (input: CreateQuestionInput) => {
      if (source !== "vault") throw new Error("请切换到真实题库后录入新题。");
      const { questionsVersion, questions, subjects, state } =
        await practiceApi.createQuestion(input);
      updateData((current) => ({ ...current, questionsVersion, questions, subjects, state }));
    },
    [source, updateData],
  );

  const switchSource = useCallback(
    (next: DataSourceMode, refresh = false, forceFull = false) =>
      load(next, refresh ? "refresh" : "load", !active && !forceFull),
    [active, load],
  );
  const resetMock = useCallback(() => load("mock", "reset"), [load]);
  const resolveMistake = useCallback(
    async (id: string, resolved: boolean) => {
      applyProgress(id, await api.resolveMistake(id, resolved));
    },
    [api, applyProgress],
  );
  const toggleFsrs = useCallback(
    async (id: string, enabled: boolean) => {
      applyProgress(id, await api.toggleFsrs(id, enabled));
    },
    [api, applyProgress],
  );

  const subjects = payload?.subjects;
  const loading = status === "loading" || (active && summaryOnly);
  const refreshing = status === "refreshing";

  return useMemo(
    () => ({
      source,
      data,
      subjects,
      error,
      scopeId,
      loading,
      refreshing,
      switchSource,
      resetMock,
      reload,
      applyProgress,
      recordSession,
      updateSettings,
      createQuestion,
      resolveMistake,
      toggleFsrs,
    }),
    [
      applyProgress,
      createQuestion,
      data,
      error,
      loading,
      recordSession,
      refreshing,
      reload,
      resetMock,
      resolveMistake,
      scopeId,
      source,
      subjects,
      switchSource,
      toggleFsrs,
      updateSettings,
    ],
  );
}

export type Practice = ReturnType<typeof usePractice>;
