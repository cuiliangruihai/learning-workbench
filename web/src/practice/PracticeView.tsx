import React, { useCallback, useEffect, useRef, useState } from "react";
import { loadPanel } from "@/loadPanel";
import { CreateQuestionModal } from "./components/CreateQuestionModal";
import { Dashboard } from "./components/Dashboard";
import { KnowledgeDrawer } from "./components/KnowledgeDrawer";
import type { ActiveSession } from "./components/SessionRunner";
import "./practice.css";
import { buildStrategyPlans, type LearningStrategyKey } from "./strategies";
import type { PracticeSettings, QuestionType } from "./types";
import type { Practice } from "./usePractice";
import type { RemoteNavigationCommand } from "./useRemoteNavigation";

const SessionRunner = loadPanel(() =>
  import("./components/SessionRunner").then((module) => module.SessionRunner),
);

export interface InitialStrategyRequest {
  key: LearningStrategyKey;
  token: number;
}

export interface PracticeViewProps {
  practice: Practice;
  initialSubject?: string | null;
  initialStrategy?: InitialStrategyRequest | null;
  navigationRequest?: RemoteNavigationCommand | null;
  onInitialStrategyHandled?: () => void;
  onNavigationHandled?: (id: string) => void;
  onOpenWorkbenchNote?: (path: string, title: string) => void;
}

export const PracticeView: React.FC<PracticeViewProps> = ({
  practice,
  initialSubject,
  initialStrategy,
  navigationRequest,
  onInitialStrategyHandled,
  onNavigationHandled,
  onOpenWorkbenchNote,
}) => {
  const { source, data, loading, refreshing, error } = practice;
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [knowledgeTitle, setKnowledgeTitle] = useState<string | null>(null);
  const [createDefaults, setCreateDefaults] = useState<{
    kind?: QuestionType;
    subject?: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const handledStrategyToken = useRef<number | null>(null);
  const [roadmapNav, setRoadmapNav] = useState<RemoteNavigationCommand | null>(null);

  useEffect(() => {
    if (!initialStrategy || !data) return;
    if (handledStrategyToken.current === initialStrategy.token) return;
    handledStrategyToken.current = initialStrategy.token;
    const plan = buildStrategyPlans(data.questions, data.state).find(
      (entry) => entry.key === initialStrategy.key,
    );
    if (plan && plan.queue.length > 0) {
      setActiveSession({
        mode: plan.sessionMode,
        label: plan.sessionLabel,
        questions: plan.queue,
        hasFilter: plan.key !== "fsrs",
        skipAutoFsrs: plan.skipAutoFsrs,
      });
    }
    onInitialStrategyHandled?.();
  }, [initialStrategy, data, onInitialStrategyHandled]);

  useEffect(() => {
    if (!navigationRequest) return;
    if (loading || refreshing || !data) return;
    if (navigationRequest.source && source !== navigationRequest.source) return;

    if (navigationRequest.startDeck) {
      const target = navigationRequest.startDeck.trim().toLowerCase();
      const matched = data.questions.filter((q) =>
        [q.deck, q.subject, q.sourceTitle].some((f) => f.trim().toLowerCase() === target),
      );
      if (matched.length > 0) {
        setActiveSession({
          mode: "drill",
          label: navigationRequest.startDeck,
          questions: matched,
          hasFilter: true,
        });
      }
      onNavigationHandled?.(navigationRequest.id);
      return;
    }

    setActiveSession(null);
    setRoadmapNav(navigationRequest);
    onNavigationHandled?.(navigationRequest.id);
  }, [navigationRequest, source, loading, refreshing, data, onNavigationHandled]);

  const handlePrefetchSession = useCallback(() => {
    void SessionRunner.preload();
  }, []);

  function runAction(action: Promise<void>, fallback: string) {
    setActionError(null);
    void action.catch((err) => setActionError(err instanceof Error ? err.message : fallback));
  }

  function handleUpdateSettings(patch: Partial<PracticeSettings>) {
    runAction(practice.updateSettings(patch), "保存练习设置失败。");
  }

  return (
    <div className="pw-root" data-testid="practice-view">
      {loading && !data ? (
        <div className="pw-center-state">
          <p className="pw-muted">正在加载题库与练习状态…</p>
        </div>
      ) : error || !data ? (
        <div className="pw-center-state">
          <h2>无法加载统一练习器</h2>
          <p className="pw-muted">{error || "未知错误"}</p>
          <button
            type="button"
            className="pw-btn pw-btn-primary"
            onClick={() => void practice.reload(true)}
          >
            重试连接
          </button>
        </div>
      ) : (
        <>
          {actionError ? (
            <div className="pw-center-state" style={{ padding: "12px 24px" }} role="alert">
              <p className="pw-error-inline">{actionError}</p>
            </div>
          ) : null}

          {activeSession ? (
            <SessionRunner
              session={activeSession}
              source={source}
              allQuestions={Array.isArray(data.questions) ? data.questions : []}
              progressMap={data.state.progress}
              settings={data.state.settings}
              onProgressChange={practice.applyProgress}
              onUpdateSettings={handleUpdateSettings}
              onSessionFinished={(summary) => void practice.recordSession(summary).catch(() => {})}
              onExit={() => {
                setActiveSession(null);
                void practice.reload(false);
              }}
              onStartRetryMistakes={(questions, label) =>
                setActiveSession({ mode: "drill", label, questions, hasFilter: true })
              }
              onStartTransferVariant={(question) =>
                setActiveSession({
                  mode: "drill",
                  label: `迁移检验 / ${question.deck}`,
                  questions: [question],
                  hasFilter: true,
                })
              }
              onOpenKnowledge={(title) => setKnowledgeTitle(title)}
            />
          ) : (
            <Dashboard
              data={data}
              source={source}
              refreshing={refreshing}
              roadmapResetKey={practice.scopeId}
              initialSubject={initialSubject}
              roadmapNavigation={roadmapNav}
              onRoadmapNavigationHandled={(id) =>
                setRoadmapNav((prev) => (prev?.id === id ? null : prev))
              }
              onSwitchSource={practice.switchSource}
              onResetMock={practice.resetMock}
              onRefresh={() => void practice.reload(true)}
              onStartSession={(mode, label, questions, hasFilter, options) =>
                setActiveSession({
                  mode,
                  label,
                  questions,
                  hasFilter,
                  skipAutoFsrs: options?.skipAutoFsrs,
                })
              }
              onOpenCreate={(kind, subject) => setCreateDefaults({ kind, subject })}
              onOpenKnowledge={(title) => setKnowledgeTitle(title)}
              onUpdateSettings={handleUpdateSettings}
              onPrefetchSession={handlePrefetchSession}
            />
          )}

          <KnowledgeDrawer
            title={knowledgeTitle}
            onClose={() => setKnowledgeTitle(null)}
            onSelectTitle={(t) => setKnowledgeTitle(t)}
            onOpenInWorkbench={
              onOpenWorkbenchNote
                ? (filePath, title) => {
                    setKnowledgeTitle(null);
                    onOpenWorkbenchNote(filePath, title);
                  }
                : undefined
            }
          />

          <CreateQuestionModal
            open={Boolean(createDefaults)}
            initialKind={createDefaults?.kind}
            initialSubject={createDefaults?.subject}
            existingSubjects={
              Array.isArray(data.subjects) ? data.subjects.map((s) => s.subject) : []
            }
            onClose={() => setCreateDefaults(null)}
            onSubmit={practice.createQuestion}
          />
        </>
      )}
    </div>
  );
};
