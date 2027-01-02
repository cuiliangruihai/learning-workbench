import React, { useCallback, useEffect, useRef, useState } from "react";
import { loadPanel } from "@/loadPanel";
import { formatPracticeError } from "./api";
import { CreateQuestionModal } from "./components/CreateQuestionModal";
import { Dashboard } from "./components/Dashboard";
import { KnowledgeDrawer } from "./components/KnowledgeDrawer";
import { postStudyContext } from "./components/ProposalInbox";
import type { ActiveSession } from "./components/SessionRunner";
import "./practice.css";
import { buildDeckFsrsQueue, buildStrategyPlans, type LearningStrategyKey } from "./strategies";
import type { PracticeSettings, QuestionItem, QuestionType } from "./types";
import type { Practice } from "./usePractice";
import type { RemoteNavigationCommand } from "./useRemoteNavigation";

const SessionRunner = loadPanel(() =>
  import("./components/SessionRunner").then((module) => module.SessionRunner),
);
const ApproachDrillRunner = loadPanel(() =>
  import("./components/ApproachDrillRunner").then((module) => module.ApproachDrillRunner),
);

export interface InitialStrategyRequest {
  key: LearningStrategyKey | "today";
  token: number;
  deckSourcePath?: string;
  deckLabel?: string;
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
  const [approachQuestions, setApproachQuestions] = useState<QuestionItem[] | null>(null);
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
    if (initialStrategy.key === "fsrs" && initialStrategy.deckSourcePath) {
      const deckQueue = buildDeckFsrsQueue(
        data.questions,
        data.state.progress,
        initialStrategy.deckSourcePath,
      );
      if (deckQueue.length > 0) {
        setActiveSession({
          mode: "fsrs",
          label: initialStrategy.deckLabel || deckQueue[0].deck,
          questions: deckQueue,
          hasFilter: true,
          skipAutoFsrs: false,
        });
      }
      onInitialStrategyHandled?.();
      return;
    }
    if (initialStrategy.key === "today") {
      const configured = new Set(data.state.settings.activeStudyDecks ?? []);
      const configuredQuestions =
        configured.size > 0 ? data.questions.filter((q) => configured.has(q.sourcePath)) : [];
      if (configuredQuestions.length === 0) {
        setActionError("尚未加入「开始」题组，在下方题库菜单中将题组加入「开始」。");
        onInitialStrategyHandled?.();
        return;
      }
      const configuredPlans = buildStrategyPlans(configuredQuestions, data.state);
      const chosen =
        configuredPlans.find((entry) => entry.key === "fsrs" && entry.queue.length > 0) ??
        configuredPlans.find((entry) => entry.key === "once" && entry.queue.length > 0);
      if (chosen && chosen.queue.length > 0) {
        setActionError(null);
        setActiveSession({
          mode: chosen.sessionMode,
          label: chosen.sessionLabel,
          questions: chosen.queue,
          hasFilter: true,
          skipAutoFsrs: chosen.skipAutoFsrs,
        });
      } else {
        setActionError("已加入「开始」的题组暂无待练题目，可直接点选题组重练或加入更多题组。");
      }
      onInitialStrategyHandled?.();
      return;
    }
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
    setApproachQuestions(null);
    setRoadmapNav(navigationRequest);
    onNavigationHandled?.(navigationRequest.id);
  }, [navigationRequest, source, loading, refreshing, data, onNavigationHandled]);

  const handlePrefetchSession = useCallback(() => {
    void SessionRunner.preload();
  }, []);

  const handlePrefetchApproach = useCallback(() => {
    void ApproachDrillRunner.preload();
  }, []);

  useEffect(() => {
    if (approachQuestions && approachQuestions.length > 0) {
      void postStudyContext({
        source,
        view: "practice",
        questionId: approachQuestions[0]?.id ?? null,
        phase: "approach_drill",
      });
    } else if (!activeSession) {
      void postStudyContext({
        source,
        view: "practice",
        questionId: null,
        phase: "idle",
      });
    }
  }, [activeSession, approachQuestions, source]);

  function runAction(action: Promise<void>, fallback: string) {
    setActionError(null);
    void action.catch((err) => setActionError(formatPracticeError(err, fallback)));
  }

  function handleUpdateSettings(patch: Partial<PracticeSettings>) {
    runAction(practice.updateSettings(patch), "无法保存练习设置，重试一次。");
  }

  async function handleDeleteDeck(sourcePath: string) {
    setActionError(null);
    try {
      await practice.deleteDeck(sourcePath);
    } catch (err) {
      setActionError(formatPracticeError(err, "无法将题组移入回收站，重试一次。"));
      throw err;
    }
  }

  return (
    <div className="pw-root" data-testid="practice-view">
      {loading && !data ? (
        <div className="pw-center-state">
          <p className="pw-muted">正在加载题库…</p>
        </div>
      ) : error || !data ? (
        <div className="pw-center-state">
          <h2>无法加载统一练习</h2>
          <p className="pw-muted">{error || "未能连接练习服务，确认工作台服务已启动后重试。"}</p>
          <button
            type="button"
            className="pw-btn pw-btn-primary"
            onClick={() => void practice.reload(true)}
          >
            重新加载
          </button>
        </div>
      ) : (
        <>
          {actionError ? (
            <div className="pw-center-state" style={{ padding: "12px 24px" }} role="alert">
              <p className="pw-error-inline">{actionError}</p>
            </div>
          ) : null}

          {approachQuestions ? (
            <ApproachDrillRunner
              questions={approachQuestions}
              source={source}
              onProgressChange={practice.applyProgress}
              onSessionFinished={(summary) => void practice.recordSession(summary).catch(() => {})}
              onExit={() => {
                setApproachQuestions(null);
                void practice.reload(false);
              }}
            />
          ) : activeSession ? (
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
                  label: `同类变式 · ${question.deck}`,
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
              onStartSession={(mode, label, questions, hasFilter, options) => {
                setApproachQuestions(null);
                setActiveSession({
                  mode,
                  label,
                  questions,
                  hasFilter,
                  skipAutoFsrs: options?.skipAutoFsrs,
                });
              }}
              onStartApproachDrill={(questions) => {
                if (questions.length === 0) return;
                setActiveSession(null);
                setApproachQuestions(questions);
              }}
              onOpenCreate={(kind, subject) => setCreateDefaults({ kind, subject })}
              onDeleteDeck={handleDeleteDeck}
              onOpenKnowledge={(title) => setKnowledgeTitle(title)}
              onUpdateSettings={handleUpdateSettings}
              onPrefetchSession={handlePrefetchSession}
              onPrefetchApproach={handlePrefetchApproach}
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
