import { LiveIllustration } from "@/illustration/LiveIllustration";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Flame,
  History,
  Lock,
  Maximize2,
  Minimize2,
  PenTool,
  RotateCcw,
  Sparkles,
  Star,
  XCircle,
} from "lucide-react";
import { classifyErrorKind, smallCountBucket, trackEvent, trackException } from "@/analytics";
import { isInteractiveTarget } from "@/design-system";
import { getFrontendAdapter } from "../adapters";
import { ChoiceRenderer, JudgeRenderer } from "../adapters/ChoiceJudgeRenderers";
import { FillRenderer } from "../adapters/FillRenderer";
import { QaMainRenderer, QaWorkspaceRenderer } from "../adapters/QaRenderer";
import type { AdapterRenderProps } from "../adapters/types";
import { formatPracticeError, practiceApi } from "../api";
import { formatDuration, formatRelativeTime, KIND_LABELS } from "../labels";
import {
  clampSplitRatio,
  findBestTransferVariant,
  isAntiPeekLocked,
  shouldDefaultSplitInk,
} from "../math/domain";
import { hasCommandModifier, isEditing, usePracticeKeyDown } from "../shortcuts";
import type {
  AttemptRecord,
  DataSourceMode,
  FsrsRating,
  GradeResult,
  MistakeReason,
  Outcome,
  PracticeSettings,
  PracticeStrategy,
  QuestionItem,
  QuestionProgress,
  QuestionType,
  SessionSummary,
} from "../types";
import type { ProgressUpdate } from "../usePractice";
import { MISTAKE_REASONS } from "../types";
import { InkSnapshotPreview } from "./InkSnapshotPreview";
import { MathInkBoard, type MathInkBoardHandle } from "./MathInkBoard";
import { postStudyContext } from "./ProposalInbox";
import { RichText } from "./RichText";
import { useHandwrittenChoice } from "./useHandwrittenChoice";

function renderPaperQuestionContent(
  question: QuestionItem,
  interactiveChoiceSlot: boolean,
): React.ReactNode {
  return (
    <>
      <div className="pw-sheet-question-meta">
        <span className="pw-sheet-kind">{KIND_LABELS[question.kind]}</span>
        <span>{question.deck}</span>
      </div>
      {question.kind === "fill" && question.payload.variant === "inline" ? (
        (() => {
          const segments = question.stem.split(/`?_{4,}`?/g);
          if (segments.length <= 1) {
            return <RichText plainLinks text={question.stem} />;
          }
          return (
            <div className="pw-sheet-fill-stem">
              {segments.map((seg, idx) => (
                <React.Fragment key={idx}>
                  {seg ? <RichText inline plainLinks text={seg} /> : null}
                  {idx < segments.length - 1 ? (
                    <span className="pw-sheet-blank">{idx + 1}</span>
                  ) : null}
                </React.Fragment>
              ))}
            </div>
          );
        })()
      ) : question.kind === "choice" && !question.payload.multiSelect ? (
        (() => {
          const matches = [...question.stem.matchAll(/[（(][ \u3000\t]*[）)]/g)];
          const slotNode = (
            <span
              className={`pw-sheet-answer-slot ${interactiveChoiceSlot ? "" : "is-preview"}`}
              data-testid={interactiveChoiceSlot ? "ink-choice-answer-slot" : undefined}
            />
          );
          if (matches.length === 0) {
            return (
              <>
                <RichText plainLinks text={question.stem} />
                <div className="pw-sheet-answer-row">
                  <span>作答</span>
                  {slotNode}
                </div>
              </>
            );
          }
          const lastMatch = matches[matches.length - 1];
          const startIdx = lastMatch.index ?? 0;
          const endIdx = startIdx + lastMatch[0].length;
          const before = question.stem.slice(0, startIdx);
          const after = question.stem.slice(endIdx);
          return (
            <div className="pw-sheet-choice-stem">
              {before ? <RichText inline plainLinks text={before} /> : null}
              {slotNode}
              {after ? <RichText inline plainLinks text={after} /> : null}
            </div>
          );
        })()
      ) : (
        <RichText plainLinks text={question.stem} />
      )}
      {question.kind === "choice" && question.payload.options.length > 0 ? (
        <div className="pw-sheet-options">
          {question.payload.options.map((opt) => (
            <div key={opt.key} className="pw-sheet-option">
              <span className="pw-sheet-option-key">{opt.key}.</span>
              <RichText inline plainLinks text={opt.text} />
            </div>
          ))}
        </div>
      ) : null}
      {question.kind === "qa" && question.payload.subQuestions?.length ? (
        <ol className="pw-sheet-subq-list">
          {question.payload.subQuestions.map((sq, i) => (
            <li key={sq.id}>
              <span className="pw-sheet-subq-idx">({i + 1})</span>
              <RichText inline plainLinks text={sq.prompt} />
            </li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

const OUTCOME_BADGE_LABELS: Record<Outcome, string> = {
  correct: "已答对",
  partial: "部分掌握",
  wrong: "待巩固",
};

export interface ActiveSession {
  mode: PracticeStrategy;
  label: string;
  questions: QuestionItem[];
  hasFilter?: boolean;
  skipAutoFsrs?: boolean;
}

interface SessionRunnerProps {
  session: ActiveSession;
  source: DataSourceMode;
  allQuestions?: QuestionItem[];
  progressMap: Record<string, QuestionProgress>;
  settings: PracticeSettings;
  onProgressChange: (questionId: string, update: ProgressUpdate) => void;
  onUpdateSettings?: (patch: Partial<PracticeSettings>) => void;
  onSessionFinished: (summary: Omit<SessionSummary, "id" | "timestamp">) => void;
  onExit: () => void;
  onStartRetryMistakes: (questions: QuestionItem[], label: string) => void;
  onStartTransferVariant?: (question: QuestionItem) => void;
  onOpenKnowledge: (title: string) => void;
}

interface SessionOutcomeEntry {
  question: QuestionItem;
  outcome: Outcome;
  attemptId?: string;
  reasons?: MistakeReason[];
}

type CommonAdapterProps = Omit<AdapterRenderProps<QuestionType>, "question">;

function renderMainAdapter(question: QuestionItem, common: CommonAdapterProps): React.ReactNode {
  switch (question.kind) {
    case "choice":
      return <ChoiceRenderer {...common} question={question} />;
    case "judge":
      return <JudgeRenderer {...common} question={question} />;
    case "fill":
      return <FillRenderer {...common} question={question} />;
    case "qa":
      return <QaMainRenderer {...common} question={question} />;
  }
}

function renderWorkspaceAdapter(
  question: QuestionItem,
  common: CommonAdapterProps,
): React.ReactNode {
  if (question.kind !== "qa" || question.payload.compact) return null;
  return <QaWorkspaceRenderer {...common} question={question} />;
}

export const SessionRunner: React.FC<SessionRunnerProps> = ({
  session,
  source,
  allQuestions = [],
  progressMap,
  settings,
  onProgressChange,
  onUpdateSettings,
  onSessionFinished,
  onExit,
  onStartRetryMistakes,
  onStartTransferVariant,
  onOpenKnowledge,
}) => {
  const api = practiceApi[source];
  const [queue, setQueue] = useState<QuestionItem[]>(session.questions);
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<Record<string, SessionOutcomeEntry>>({});
  const [finished, setFinished] = useState(false);

  const [draftText, setDraftText] = useState("");
  const [draftSketch, setDraftSketch] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [gradedOutcome, setGradedOutcome] = useState<Outcome | null>(null);
  const [gradeResult, setGradeResult] = useState<GradeResult | null>(null);
  const [lastAttemptId, setLastAttemptId] = useState<string | null>(null);
  const [showReference, setShowReference] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedReasons, setSelectedReasons] = useState<MistakeReason[]>([]);
  const [reflectionNote, setReflectionNote] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [bulkEnqueued, setBulkEnqueued] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);

  const [inkOverride, setInkOverride] = useState<boolean | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [stemCollapsed, setStemCollapsed] = useState(false);
  const [focusStemPeek, setFocusStemPeek] = useState(false);
  const [reviewDrawerCollapsed, setReviewDrawerCollapsed] = useState(false);
  const [inkHasStrokes, setInkHasStrokes] = useState(false);
  const [hasAttemptDraft, setHasAttemptDraft] = useState(false);
  const [peekOverride, setPeekOverride] = useState(false);
  const [handedness, setHandedness] = useState<"right" | "left">(settings.handedness ?? "right");
  const [sheetMode, setSheetMode] = useState<"fit" | "physical">(settings.inkSheetMode ?? "fit");
  const [tabletPxPerMm, setTabletPxPerMm] = useState<number>(settings.tabletPxPerMm ?? 0);
  const [tabletOrientation, setTabletOrientation] = useState<"portrait" | "landscape">(
    settings.tabletOrientation ?? "landscape",
  );
  const [tabletPortraitRotation, setTabletPortraitRotation] = useState<90 | 270>(
    settings.tabletPortraitRotation ?? 90,
  );
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const [sheetMetrics, setSheetMetrics] = useState<{
    width: number;
    height: number;
    targetWidth: number;
    targetHeight: number;
    orientation: "portrait" | "landscape";
  } | null>(null);
  const [otdAutoLock, setOtdAutoLock] = useState<boolean>(settings.otdAutoLock ?? true);
  const [otdOffsetY, setOtdOffsetY] = useState<number>(settings.otdOffsetY ?? 0);
  const [inkStemOnPaper, setInkStemOnPaper] = useState<boolean>(settings.inkStemOnPaper ?? true);
  const [inkOnFirstPage, setInkOnFirstPage] = useState<boolean>(true);
  const [choiceSideOpen, setChoiceSideOpen] = useState<boolean>(false);
  const [sheetTransition, setSheetTransition] = useState<{
    key: string;
    dir: -1 | 1;
    exitingNode: React.ReactNode | null;
    exitingCompleted: boolean;
    exitingOutcome?: Outcome;
  } | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const transitionSeqRef = useRef(0);
  const [splitRatio, setSplitRatio] = useState<number>(() => clampSplitRatio(settings.splitRatio));
  const [draggingDivider, setDraggingDivider] = useState(false);

  const inkBoardRef = useRef<MathInkBoardHandle | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const dividerStageRectRef = useRef<{ left: number; width: number } | null>(null);
  const enteredNativeFullscreenRef = useRef(false);
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;

  const sessionStartRef = useRef(Date.now());
  const questionStartRef = useRef(Date.now());
  const draftTimerRef = useRef<number | null>(null);
  const pendingTextDraftRef = useRef<{ questionId: string; draftText: string } | null>(null);
  const metricsRef = useRef({
    cardsRated: 0,
    againCount: 0,
    endedReported: false,
    mode: session.mode,
    hasQuestions: session.questions.length > 0,
  });

  useEffect(() => {
    setHandedness(settings.handedness ?? "right");
  }, [settings.handedness]);

  useEffect(() => {
    setSheetMode(settings.inkSheetMode ?? "fit");
  }, [settings.inkSheetMode]);

  useEffect(() => {
    if (typeof settings.tabletPxPerMm === "number" && Number.isFinite(settings.tabletPxPerMm)) {
      setTabletPxPerMm(settings.tabletPxPerMm);
    }
  }, [settings.tabletPxPerMm]);

  useEffect(() => {
    if (settings.tabletOrientation === "portrait" || settings.tabletOrientation === "landscape") {
      setTabletOrientation(settings.tabletOrientation);
    }
  }, [settings.tabletOrientation]);

  useEffect(() => {
    if (settings.tabletPortraitRotation === 90 || settings.tabletPortraitRotation === 270) {
      setTabletPortraitRotation(settings.tabletPortraitRotation);
    }
  }, [settings.tabletPortraitRotation]);

  useEffect(() => {
    setOtdAutoLock(settings.otdAutoLock ?? true);
  }, [settings.otdAutoLock]);

  useEffect(() => {
    if (typeof settings.otdOffsetY === "number" && Number.isFinite(settings.otdOffsetY)) {
      setOtdOffsetY(settings.otdOffsetY);
    }
  }, [settings.otdOffsetY]);

  useEffect(() => {
    setInkStemOnPaper(settings.inkStemOnPaper ?? true);
  }, [settings.inkStemOnPaper]);

  useEffect(() => {
    setSplitRatio(clampSplitRatio(settings.splitRatio));
  }, [settings.splitRatio]);

  useEffect(() => {
    if (revealed || gradedOutcome) {
      setReviewDrawerCollapsed(false);
    }
  }, [revealed, gradedOutcome]);

  const enterFocusMode = useCallback(() => {
    setFocusMode(true);
    setFocusStemPeek(false);
    try {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.()?.catch?.(() => {});
      }
    } catch {
      // Fullscreen may be unavailable in embedded/headless environments.
    }
  }, []);

  const exitFocusMode = useCallback(() => {
    setFocusMode(false);
    setFocusStemPeek(false);
    enteredNativeFullscreenRef.current = false;
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.()?.catch?.(() => {});
      }
    } catch {
      // Ignore fullscreen exit failures.
    }
  }, []);

  const toggleFocusMode = useCallback(() => {
    if (focusMode) exitFocusMode();
    else enterFocusMode();
  }, [focusMode, enterFocusMode, exitFocusMode]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        enteredNativeFullscreenRef.current = true;
      } else if (enteredNativeFullscreenRef.current) {
        enteredNativeFullscreenRef.current = false;
        setFocusMode(false);
        setFocusStemPeek(false);
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const current = queue[index];
  const currentProgress = current ? progressMap[current.id] : undefined;
  const fsrsEnabled = current
    ? currentProgress?.fsrs
      ? currentProgress.fsrs.enabled
      : current.defaultInFsrs
    : false;
  const isStarred = Boolean(currentProgress?.starred);

  const defaultInkSplit = current ? shouldDefaultSplitInk(current) : false;
  const showInkBoard = Boolean(current && (inkOverride !== null ? inkOverride : defaultInkSplit));
  const hasNonInkWorkspace = Boolean(
    current && current.kind === "qa" && !current.payload.compact && !showInkBoard,
  );
  const isSplit = showInkBoard || hasNonInkWorkspace;

  const flushPendingTextDraft = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const pending = pendingTextDraftRef.current;
    pendingTextDraftRef.current = null;
    if (!pending) return;
    void api
      .saveDraft(pending)
      .then((update) => onProgressChange(pending.questionId, update))
      .catch(() => {});
  }, [api, onProgressChange]);

  useEffect(() => {
    return () => {
      flushPendingTextDraft();
    };
  }, [flushPendingTextDraft]);

  const flushSessionEnded = useCallback((completed: boolean) => {
    const m = metricsRef.current;
    if (!m.hasQuestions || m.endedReported) return;
    m.endedReported = true;
    trackEvent("review_session_ended", {
      reason: completed ? "completed" : "closed",
      cards_rated: m.cardsRated,
      again_count: m.againCount,
      undo_count: 0,
      cram: m.mode === "drill",
      duration_ms: Math.max(0, Math.round(Date.now() - sessionStartRef.current)),
      completed,
    });
  }, []);

  useEffect(() => {
    setQueue(session.questions);
    setIndex(0);
    setResults({});
    setFinished(false);
    setBulkEnqueued(false);
    setCommitError(null);
    sessionStartRef.current = Date.now();
    metricsRef.current = {
      cardsRated: 0,
      againCount: 0,
      endedReported: false,
      mode: session.mode,
      hasQuestions: session.questions.length > 0,
    };

    if (session.questions.length > 0) {
      trackEvent("review_session_started", {
        has_deck_filter: Boolean(session.hasFilter),
        cram: session.mode === "drill",
        queue_size: session.questions.length,
        queue_size_bucket: smallCountBucket(session.questions.length),
        is_demo_mode: source === "mock",
      });
    }

    return () => {
      flushSessionEnded(false);
    };
  }, [session, source, flushSessionEnded]);

  useEffect(() => {
    flushPendingTextDraft();
    if (!current) return;
    questionStartRef.current = Date.now();
    document.querySelector(".pw-root")?.scrollTo?.({ top: 0 });
    setRevealed(false);
    setGradedOutcome(null);
    setGradeResult(null);
    setLastAttemptId(null);
    setShowReference(false);
    setShowHistory(false);
    setSelectedReasons([]);
    setReflectionNote("");
    setCommitError(null);
    setInkOverride(null);
    setStemCollapsed(false);
    setFocusStemPeek(false);
    setReviewDrawerCollapsed(false);
    setInkHasStrokes(false);
    setInkOnFirstPage(true);
    setChoiceSideOpen(false);
    setHasAttemptDraft(false);
    setPeekOverride(false);
    const prog = progressMap[current.id];
    setDraftText(prog?.draftText || "");
    setDraftSketch(prog?.draftSketch || "");
  }, [current?.id, index, flushPendingTextDraft]);

  useEffect(() => {
    if (finished || !current) return;
    void postStudyContext({
      source,
      view: "practice",
      questionId: current.id,
      phase: revealed || gradedOutcome ? "reviewing" : "answering",
    });
  }, [current, finished, gradedOutcome, revealed, source]);

  const handleDraftTextChange = useCallback(
    (nextText: string) => {
      setDraftText(nextText);
      if (!current) return;
      const qId = current.id;
      pendingTextDraftRef.current = { questionId: qId, draftText: nextText };
      if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = window.setTimeout(() => {
        draftTimerRef.current = null;
        pendingTextDraftRef.current = null;
        void api
          .saveDraft({ questionId: qId, draftText: nextText })
          .then((update) => onProgressChange(qId, update))
          .catch(() => {});
      }, 450);
    },
    [api, current, onProgressChange],
  );

  const handleDraftSketchChange = useCallback(
    (dataUrl: string) => {
      setDraftSketch(dataUrl);
      if (!current) return;
      void api
        .saveDraft({ questionId: current.id, draftSketch: dataUrl })
        .then((update) => onProgressChange(current.id, update))
        .catch(() => {});
    },
    [api, current, onProgressChange],
  );

  const finishSession = useCallback(
    (overrideResults?: Record<string, SessionOutcomeEntry>) => {
      flushPendingTextDraft();
      void inkBoardRef.current?.flushDraft();
      const entries = Object.values(overrideResults || results);
      const correct = entries.filter((e) => e.outcome === "correct").length;
      const partial = entries.filter((e) => e.outcome === "partial").length;
      const wrong = entries.filter((e) => e.outcome === "wrong").length;
      const durationMs = Date.now() - sessionStartRef.current;
      flushSessionEnded(true);
      setFinished(true);
      onSessionFinished({
        mode: session.mode,
        label: session.label,
        total: entries.length,
        correct,
        partial,
        wrong,
        durationMs,
      });
    },
    [
      results,
      session.mode,
      session.label,
      onSessionFinished,
      flushSessionEnded,
      flushPendingTextDraft,
    ],
  );

  const handleExit = useCallback(() => {
    flushPendingTextDraft();
    void inkBoardRef.current?.flushDraft();
    flushSessionEnded(false);
    onExit();
  }, [flushPendingTextDraft, flushSessionEnded, onExit]);

  const switchToIndex = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= queue.length || nextIdx === index) return;
      const outgoing = queue[index];
      if (outgoing) {
        const outEntry = results[outgoing.id];
        transitionSeqRef.current += 1;
        setSheetTransition({
          key: `tr-${transitionSeqRef.current}-${outgoing.id}`,
          dir: nextIdx > index ? 1 : -1,
          exitingNode: renderPaperQuestionContent(outgoing, false),
          exitingCompleted: Boolean(outEntry),
          exitingOutcome: outEntry?.outcome,
        });
        if (transitionTimerRef.current !== null) {
          window.clearTimeout(transitionTimerRef.current);
        }
        transitionTimerRef.current = window.setTimeout(() => {
          transitionTimerRef.current = null;
          setSheetTransition(null);
        }, 280);
      }
      setIndex(nextIdx);
    },
    [queue, index, results],
  );

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  const goNext = useCallback(() => {
    if (index + 1 < queue.length) {
      switchToIndex(index + 1);
    } else {
      finishSession();
    }
  }, [index, queue.length, switchToIndex, finishSession]);

  const submittingAttemptRef = useRef(false);
  const bulkEnqueuingRef = useRef(false);

  const commitAttempt = useCallback(
    async (params: {
      outcome: Outcome;
      userAnswer?: string;
      fsrsRating?: FsrsRating;
      grade?: GradeResult;
      autoAdvance?: boolean;
    }) => {
      if (!current || submittingAttemptRef.current) return;
      submittingAttemptRef.current = true;
      setCommitError(null);
      const durationMs = Date.now() - questionStartRef.current;
      const inkDocument = inkBoardRef.current?.getInkDocument() ?? undefined;
      void inkBoardRef.current?.flushDraft();

      let res;
      try {
        res = await api.recordAttempt({
          questionId: current.id,
          mode: session.mode,
          outcome: params.outcome,
          userAnswer: params.userAnswer,
          sketchDataUrl: draftSketch || undefined,
          inkDocument,
          mistakeReasons: selectedReasons.length ? selectedReasons : undefined,
          note: reflectionNote.trim() || undefined,
          durationMs,
          fsrsRating: session.skipAutoFsrs ? undefined : params.fsrsRating,
          skipAutoFsrs: session.skipAutoFsrs || undefined,
        });
      } catch (err) {
        trackEvent("review_rate_failed", { error_kind: classifyErrorKind(err) });
        trackException(err, { area: "review_rate" });
        setCommitError(formatPracticeError(err, "无法提交作答，重试一次。"));
        return;
      } finally {
        submittingAttemptRef.current = false;
      }

      metricsRef.current.cardsRated += 1;
      if (params.outcome === "wrong" || params.fsrsRating === 1) {
        metricsRef.current.againCount += 1;
      }

      onProgressChange(current.id, res);
      const latestAttempt = res.progress.attempts[res.progress.attempts.length - 1];
      setLastAttemptId(latestAttempt?.id || null);
      setGradedOutcome(params.outcome);
      if (params.grade) setGradeResult(params.grade);
      setRevealed(true);

      const nextResults: Record<string, SessionOutcomeEntry> = {
        ...results,
        [current.id]: {
          question: current,
          outcome: params.outcome,
          attemptId: latestAttempt?.id,
          reasons: selectedReasons.length ? selectedReasons : undefined,
        },
      };
      setResults(nextResults);

      const reQueued = session.mode === "fsrs" && params.fsrsRating === 1;
      if (reQueued) {
        setQueue((prev) => {
          const next = [...prev];
          const insertAt = Math.min(next.length, index + 4);
          next.splice(insertAt, 0, current);
          return next;
        });
      }

      if (params.autoAdvance) {
        const nextTotal = queue.length + (reQueued ? 1 : 0);
        if (index + 1 < nextTotal) {
          setTimeout(() => setIndex((i) => i + 1), 120);
        } else {
          finishSession(nextResults);
        }
      }
    },
    [
      api,
      current,
      session.mode,
      draftSketch,
      selectedReasons,
      reflectionNote,
      onProgressChange,
      results,
      index,
      queue.length,
      finishSession,
    ],
  );

  const handleOverrideOutcome = async (nextOutcome: Outcome) => {
    if (!current || !lastAttemptId || savingMeta) return;
    setSavingMeta(true);
    try {
      const res = await api.updateAttemptMeta({
        questionId: current.id,
        attemptId: lastAttemptId,
        outcome: nextOutcome,
        mistakeReasons: nextOutcome === "correct" ? [] : selectedReasons,
        note: reflectionNote,
      });
      onProgressChange(current.id, res);
      setGradedOutcome(nextOutcome);
      setResults((prev) => ({
        ...prev,
        [current.id]: {
          question: current,
          outcome: nextOutcome,
          attemptId: lastAttemptId,
          reasons: nextOutcome === "correct" ? undefined : selectedReasons,
        },
      }));
    } catch (err) {
      setCommitError(formatPracticeError(err, "无法更新判分，重试一次。"));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleToggleReason = async (reason: MistakeReason) => {
    const next = selectedReasons.includes(reason)
      ? selectedReasons.filter((r) => r !== reason)
      : [...selectedReasons, reason];
    setSelectedReasons(next);
    if (current && lastAttemptId) {
      try {
        const res = await api.updateAttemptMeta({
          questionId: current.id,
          attemptId: lastAttemptId,
          mistakeReasons: next,
          note: reflectionNote,
        });
        onProgressChange(current.id, res);
        setResults((prev) => ({
          ...prev,
          [current.id]: {
            ...prev[current.id],
            question: current,
            outcome: gradedOutcome || "wrong",
            reasons: next,
          },
        }));
      } catch (err) {
        setCommitError(formatPracticeError(err, "无法保存错因，重试一次。"));
      }
    }
  };

  const handleSaveReflection = async () => {
    if (!current || !lastAttemptId) return;
    setSavingMeta(true);
    try {
      const res = await api.updateAttemptMeta({
        questionId: current.id,
        attemptId: lastAttemptId,
        mistakeReasons: selectedReasons,
        note: reflectionNote,
      });
      onProgressChange(current.id, res);
    } catch (err) {
      setCommitError(formatPracticeError(err, "无法保存备注，重试一次。"));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleToggleHandedness = useCallback(() => {
    const next = handedness === "left" ? "right" : "left";
    setHandedness(next);
    onUpdateSettings?.({ handedness: next });
  }, [handedness, onUpdateSettings]);

  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic or ended pointers can reject pointer capture.
    }
    if (stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      dividerStageRectRef.current = rect.width > 0 ? { left: rect.left, width: rect.width } : null;
    } else {
      dividerStageRectRef.current = null;
    }
    setDraggingDivider(true);
  };

  const handleDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingDivider || !stageRef.current) return;
    const cached = dividerStageRectRef.current;
    const rect = cached && cached.width > 0 ? cached : stageRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = (e.clientX - rect.left) / rect.width;
    const nextStemRatio = clampSplitRatio(handedness === "left" ? 1 - relX : relX);
    splitRatioRef.current = nextStemRatio;
    const nextStemPct = Math.round(nextStemRatio * 100);
    const nextInkPct = 100 - nextStemPct;
    stageRef.current.style.gridTemplateColumns =
      handedness === "left"
        ? `minmax(0, ${nextInkPct}%) 10px minmax(0, ${nextStemPct}%)`
        : `minmax(0, ${nextStemPct}%) 10px minmax(0, ${nextInkPct}%)`;
  };

  const handleDividerPointerUp = () => {
    if (!draggingDivider) return;
    dividerStageRectRef.current = null;
    setDraggingDivider(false);
    setSplitRatio(splitRatioRef.current);
    onUpdateSettings?.({ splitRatio: splitRatioRef.current });
  };

  const priorAttempts: AttemptRecord[] = useMemo(() => {
    if (!currentProgress?.attempts?.length) return [];
    return lastAttemptId
      ? currentProgress.attempts.filter((a) => a.id !== lastAttemptId)
      : currentProgress.attempts;
  }, [currentProgress, lastAttemptId]);

  // The previous grade can survive one render while the question changes.
  const passedQuestion =
    !finished &&
    current &&
    gradedOutcome === "correct" &&
    results[current.id]?.outcome === "correct"
      ? current
      : null;
  const transferVariant = useMemo(
    () => passedQuestion && findBestTransferVariant(passedQuestion, allQuestions, progressMap),
    [passedQuestion, allQuestions, progressMap],
  );

  const hasReviewContent = Boolean(revealed || gradedOutcome);
  const isStemPrintedOnPaper = showInkBoard && inkStemOnPaper && inkOnFirstPage;
  const answeringOnPaper = isStemPrintedOnPaper && !hasReviewContent && !finished;
  const paperChoice =
    answeringOnPaper && current?.kind === "choice" && !current.payload.multiSelect
      ? current
      : undefined;
  const isPurePaperQa = Boolean(
    answeringOnPaper &&
    current?.kind === "qa" &&
    !current.payload.compact &&
    !current.payload.subQuestions?.length &&
    !isAntiPeekLocked(current, currentProgress, revealed),
  );
  const autoHideSide = Boolean(paperChoice || isPurePaperQa);
  const showTopStrip = showInkBoard && (focusMode ? focusStemPeek : !stemCollapsed);
  const showSideColumn = showTopStrip && (!autoHideSide || choiceSideOpen);

  function toggleStem() {
    if (focusMode) setFocusStemPeek((v) => !v);
    else if (autoHideSide && !stemCollapsed) setChoiceSideOpen((v) => !v);
    else setStemCollapsed((v) => !v);
  }

  function revealAnswer() {
    setRevealed(true);
    setReviewDrawerCollapsed(false);
  }

  function revealWithStem() {
    revealAnswer();
    if (focusMode) setFocusStemPeek(true);
    else setStemCollapsed(false);
  }

  const submitGraded: CommonAdapterProps["onAutoGradeSubmit"] = ({
    gradeResult: grade,
    userAnswer,
    fsrsRating,
  }) => {
    void commitAttempt({ outcome: grade.outcome, grade, userAnswer, fsrsRating });
  };

  const handwriting = useHandwrittenChoice({
    question: paperChoice,
    sideOpen: showSideColumn,
    onSubmit: submitGraded,
    onRewrite: () => inkBoardRef.current?.clearAnswerSlot(),
  });

  usePracticeKeyDown((event) => {
    if (finished || !current) return;
    const key = event.key.toLowerCase();
    // 只有显式核对快捷键可以在编辑草稿时触发。
    if ((event.metaKey || event.ctrlKey) && key === "enter" && !revealed) {
      event.preventDefault();
      revealAnswer();
      return;
    }
    if (isEditing(event.target)) return;

    const plain = !hasCommandModifier(event);
    const previous =
      (event.altKey && key === "arrowleft") || (plain && showInkBoard && key === "k");
    const next = (event.altKey && key === "arrowright") || (plain && showInkBoard && key === "j");
    if ((previous && index > 0) || (next && index + 1 < queue.length)) {
      event.preventDefault();
      switchToIndex(index + (previous ? -1 : 1));
      return;
    }
    if (!plain) return;

    if (key === "enter" && gradedOutcome && !isInteractiveTarget(event.target)) {
      event.preventDefault();
      goNext();
      return;
    }
    if (!showInkBoard) {
      if (
        (event.code === "Space" || key === " ") &&
        !revealed &&
        !isInteractiveTarget(event.target) &&
        current.kind === "qa" &&
        !current.payload.subQuestions?.length
      ) {
        event.preventDefault();
        revealAnswer();
      }
      return;
    }

    if (key === "q") toggleStem();
    else if (key === "tab" && !event.shiftKey && !revealed) revealWithStem();
    else if (key === "f") toggleFocusMode();
    else if (key === "t" && focusMode) inkBoardRef.current?.toggleFocusTools();
    else if (key === "escape" && focusMode) exitFocusMode();
    else return;
    event.preventDefault();
  });

  const paperQuestionNode: React.ReactNode = useMemo(
    () => (!finished && showInkBoard && current ? renderPaperQuestionContent(current, true) : null),
    [finished, showInkBoard, current],
  );

  const showCarouselWings = !finished && showInkBoard && !showSideColumn && inkStemOnPaper;
  const prevQueueItem = showCarouselWings && index > 0 ? queue[index - 1] : null;
  const nextQueueItem = showCarouselWings && index + 1 < queue.length ? queue[index + 1] : null;
  const prevEntry = prevQueueItem ? results[prevQueueItem.id] : undefined;
  const nextEntry = nextQueueItem ? results[nextQueueItem.id] : undefined;

  const leftDeskWing: React.ReactNode = useMemo(
    () =>
      prevQueueItem ? (
        <button
          type="button"
          className={`pw-carousel-card is-left ${prevEntry ? `is-completed is-${prevEntry.outcome}` : ""}`}
          data-testid="carousel-prev-card"
          data-card-state={prevEntry ? "completed" : "pending"}
          onClick={() => switchToIndex(index - 1)}
          aria-label={`切换到上一题：第 ${index} 题`}
        >
          {prevEntry ? (
            <span className={`pw-carousel-status is-${prevEntry.outcome}`}>
              {OUTCOME_BADGE_LABELS[prevEntry.outcome]}
            </span>
          ) : null}
          <div className="pw-ink-sheet-question is-preview">
            {renderPaperQuestionContent(prevQueueItem, false)}
          </div>
        </button>
      ) : null,
    [prevQueueItem, prevEntry, switchToIndex, index],
  );

  const rightDeskWing: React.ReactNode = useMemo(
    () =>
      nextQueueItem ? (
        <button
          type="button"
          className={`pw-carousel-card is-right ${nextEntry ? `is-completed is-${nextEntry.outcome}` : ""}`}
          data-testid="carousel-next-card"
          data-card-state={nextEntry ? "completed" : "pending"}
          onClick={() => switchToIndex(index + 1)}
          aria-label={`切换到下一题：第 ${index + 2} 题`}
        >
          {nextEntry ? (
            <span className={`pw-carousel-status is-${nextEntry.outcome}`}>
              {OUTCOME_BADGE_LABELS[nextEntry.outcome]}
            </span>
          ) : null}
          <div className="pw-ink-sheet-question is-preview">
            {renderPaperQuestionContent(nextQueueItem, false)}
          </div>
        </button>
      ) : null,
    [nextQueueItem, nextEntry, switchToIndex, index],
  );

  if (finished) {
    const entries = Object.values(results);
    const correct = entries.filter((e) => e.outcome === "correct").length;
    const partial = entries.filter((e) => e.outcome === "partial").length;
    const wrong = entries.filter((e) => e.outcome === "wrong").length;
    const accuracy = entries.length ? Math.round((correct / entries.length) * 100) : 0;
    const mistakeEntries = entries.filter((e) => e.outcome !== "correct");

    const reasonCounts = new Map<MistakeReason, number>();
    for (const e of mistakeEntries) {
      for (const r of e.reasons || []) {
        reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
      }
    }

    const handleBulkEnqueue = async () => {
      if (bulkEnqueued || bulkEnqueuingRef.current) return;
      bulkEnqueuingRef.current = true;
      let okCount = 0;
      let failCount = 0;
      try {
        for (const e of mistakeEntries) {
          try {
            const res = await api.toggleFsrs(e.question.id, true);
            onProgressChange(e.question.id, res);
            okCount += 1;
          } catch (err) {
            console.warn("[SessionRunner] toggleFsrs failed:", err);
            failCount += 1;
          }
        }
        if (failCount === 0) {
          setCommitError(null);
          setBulkEnqueued(true);
        } else if (okCount > 0) {
          setCommitError(`已加入 ${okCount} 题，${failCount} 题未成功，重试以加入剩余题目。`);
        } else {
          setCommitError("无法加入 FSRS，检查工作台服务后重试。");
        }
      } finally {
        bulkEnqueuingRef.current = false;
      }
    };

    return (
      <div className="pw-summary-shell">
        <div className="pw-summary-card">
          <div className="pw-summary-head">
            <div>
              <span className="pw-mode-tag">
                {session.skipAutoFsrs
                  ? "只练一次 · 已接受"
                  : session.mode === "fsrs"
                    ? "FSRS 复习完成"
                    : "本轮练习完成"}
              </span>
              <h2>{session.label}</h2>
            </div>
            <div className="pw-summary-time">
              <Clock size={15} />
              <span>{formatDuration(Date.now() - sessionStartRef.current)}</span>
            </div>
          </div>

          <div className="pw-summary-metrics">
            <div className="pw-metric-box">
              <strong>{accuracy}%</strong>
              <span>正确率</span>
            </div>
            <div className="pw-metric-box">
              <strong className="is-good">{correct}</strong>
              <span>答对</span>
            </div>
            <div className="pw-metric-box">
              <strong className="is-warn">{partial}</strong>
              <span>部分掌握</span>
            </div>
            <div className="pw-metric-box">
              <strong className="is-bad">{wrong}</strong>
              <span>待巩固</span>
            </div>
          </div>

          {reasonCounts.size > 0 ? (
            <div className="pw-summary-reasons">
              <h4>本次错因分布</h4>
              <div className="pw-pill-row">
                {Array.from(reasonCounts.entries()).map(([r, c]) => (
                  <span key={r} className="pw-reason-pill">
                    {r} × {c}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {mistakeEntries.length > 0 ? (
            <div className="pw-summary-mistakes">
              <div className="pw-summary-mistakes-head">
                <h4>
                  {session.skipAutoFsrs
                    ? `本次未完全答对（${mistakeEntries.length}）· 已接受`
                    : `待巩固题目（${mistakeEntries.length}）`}
                </h4>
                {!session.skipAutoFsrs ? (
                  <div className="pw-btn-row">
                    <button
                      type="button"
                      className="pw-btn pw-btn-ghost pw-btn-sm"
                      aria-disabled={bulkEnqueued || undefined}
                      onClick={() => void handleBulkEnqueue()}
                    >
                      <Flame size={14} aria-hidden="true" />
                      <span>{bulkEnqueued ? "已全部加入 FSRS" : "全部加入 FSRS"}</span>
                    </button>
                    <button
                      type="button"
                      className="pw-btn pw-btn-primary pw-btn-sm"
                      onClick={() =>
                        onStartRetryMistakes(
                          mistakeEntries.map((e) => e.question),
                          `${session.label} · 错题重练`,
                        )
                      }
                    >
                      <RotateCcw size={14} />
                      <span>重练错题</span>
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="pw-summary-list">
                {mistakeEntries.map(({ question, outcome, reasons }) => (
                  <div key={question.id} className="pw-summary-item">
                    <div className="pw-summary-item-main">
                      <span className={`pw-dot is-${outcome}`} />
                      <span className={`pw-kind-badge is-${question.kind}`}>
                        {KIND_LABELS[question.kind]}
                      </span>
                      <span className="pw-summary-stem">
                        <RichText
                          inline
                          text={question.stem.split(/\n{2,}/)[0].slice(0, 120)}
                          onWikiClick={onOpenKnowledge}
                        />
                      </span>
                    </div>
                    <div className="pw-summary-item-meta">
                      {reasons?.map((r) => (
                        <span key={r} className="pw-pill-subtle">
                          {r}
                        </span>
                      ))}
                      {question.knowledgeLinks.slice(0, 2).map((link) => (
                        <button
                          key={link}
                          type="button"
                          className="pw-wiki-link"
                          onClick={() => onOpenKnowledge(link)}
                        >
                          {link}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="pw-all-clear">
              <CheckCircle2 size={22} />
              <span>{entries.length === 0 ? "本轮未作答" : "本轮全部答对"}</span>
            </div>
          )}

          {commitError ? (
            <p className="pw-error-inline" role="alert">
              {commitError}
            </p>
          ) : null}

          <div className="pw-summary-footer">
            <button type="button" className="pw-btn pw-btn-primary" onClick={onExit}>
              返回题库
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="pw-summary-shell">
        <div className="pw-empty-box">
          <p>当前队列没有可练习的题目。</p>
          <button type="button" className="pw-btn pw-btn-primary" onClick={onExit}>
            返回题库
          </button>
        </div>
      </div>
    );
  }

  const adapterUI = getFrontendAdapter(current.kind);
  const ownsStem =
    current.kind === "fill"
      ? adapterUI.ownsStem?.(current)
      : current.kind === "qa"
        ? getFrontendAdapter("qa").ownsStem?.(current)
        : false;
  const ownsAnswerBox =
    current.kind === "qa" ? getFrontendAdapter("qa").ownsAnswerBox?.(current) : false;

  const hasPriorHistory = priorAttempts.length > 0 || Boolean(current.priorRecord);
  const antiPeekLocked = isAntiPeekLocked(current, currentProgress, revealed) && !peekOverride;
  const hasTriedCurrent =
    inkHasStrokes || hasAttemptDraft || draftText.trim().length > 0 || Boolean(gradedOutcome);

  const commonAdapterProps: CommonAdapterProps = {
    mode: session.mode,
    revealed,
    gradedOutcome,
    gradeResult,
    draftText,
    draftSketch,
    settings,
    inkActive: showInkBoard,
    source,
    antiPeekLocked,
    onHasAttemptDraftChange: setHasAttemptDraft,
    onDraftTextChange: handleDraftTextChange,
    onDraftSketchChange: handleDraftSketchChange,
    onReveal: revealAnswer,
    onAutoGradeSubmit: (answer) => {
      handwriting.cancel();
      submitGraded(answer);
    },
    onSelfGrade: ({ outcome, userAnswer, fsrsRating }) => {
      const shouldAutoAdvance =
        session.mode === "fsrs" && current.kind === "qa" && Boolean(current.payload.compact);
      void commitAttempt({
        outcome,
        userAnswer,
        fsrsRating,
        autoAdvance: shouldAutoAdvance,
      });
    },
    onOpenKnowledge,
  };

  const showGenericAnswerBox = revealed && !ownsAnswerBox;
  const showPostGradeMeta =
    !antiPeekLocked && (Boolean(gradedOutcome) || (revealed && current.kind === "qa"));
  const showCanonicalCodeLine =
    current.kind === "choice" ||
    current.kind === "judge" ||
    (current.kind === "fill" && current.payload.variant === "output");

  const showReviewDrawer = showInkBoard && hasReviewContent && !reviewDrawerCollapsed;

  const showSideStem =
    !isStemPrintedOnPaper &&
    (!ownsStem ||
      Boolean(current.kind === "qa" && revealed && current.payload.subQuestions?.length));
  const tightPaneWidth = sheetMetrics
    ? Math.max(240, sheetMetrics.width)
    : tabletOrientation === "portrait"
      ? 506
      : 809;
  const inkPaneStyle: React.CSSProperties | undefined = showSideColumn
    ? sheetMode === "physical"
      ? { width: `${tightPaneWidth}px`, maxWidth: "min(62vw, 100%)", flex: "none" }
      : { flex: "1.35 1 0%" }
    : undefined;
  const stemPct = Math.round(splitRatio * 100);
  const inkPct = 100 - stemPct;
  const splitStyle: React.CSSProperties | undefined =
    isSplit && !showInkBoard
      ? {
          gridTemplateColumns:
            handedness === "left"
              ? `minmax(0, ${inkPct}%) 10px minmax(0, ${stemPct}%)`
              : `minmax(0, ${stemPct}%) 10px minmax(0, ${inkPct}%)`,
        }
      : undefined;

  const compactStemPreview = current.stem
    .replace(/\$\$[\s\S]+?\$\$/g, " [公式] ")
    .replace(/\$([^$\n]+)\$/g, (_m, expr: string) =>
      expr.includes("\\") ? " [公式] " : expr.trim(),
    )
    .replace(/\s+/g, " ")
    .trim();

  const renderNavDots = (compact = false) =>
    session.mode === "drill" && queue.length <= (compact ? 15 : 45) ? (
      <div className={`pw-nav-dots ${compact ? "is-inline" : ""}`} aria-label="题目导航">
        {queue.map((q, i) => {
          const entry = results[q.id];
          const cls = [
            "pw-nav-dot",
            i === index ? "is-current" : "",
            entry ? `is-${entry.outcome}` : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={`${q.id}-${i}`}
              type="button"
              className={cls}
              aria-current={i === index ? "step" : undefined}
              onClick={() => switchToIndex(i)}
              title={`第 ${i + 1} 题 · ${KIND_LABELS[q.kind]}`}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    ) : null;

  const reviewFeedbackContent = (
    <>
      {showGenericAnswerBox ? (
        <div className={`pw-answer-box ${gradedOutcome ? `is-${gradedOutcome}` : ""}`}>
          <div className="pw-answer-head">
            <div className="pw-answer-status">
              {gradedOutcome === "correct" ? (
                <>
                  <CheckCircle2 size={17} />
                  <span>{gradeResult?.summary || "答对了"}</span>
                </>
              ) : gradedOutcome === "partial" ? (
                <>
                  <Sparkles size={17} />
                  <span>{gradeResult?.summary || "部分掌握"}</span>
                </>
              ) : gradedOutcome === "wrong" ? (
                <>
                  <XCircle size={17} />
                  <span>{gradeResult?.summary || "需要巩固"}</span>
                </>
              ) : (
                <>
                  <Eye size={17} />
                  <span>参考解答</span>
                </>
              )}
            </div>

            {current.kind === "fill" && gradedOutcome ? (
              <div className="pw-btn-row">
                {gradedOutcome !== "correct" ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    aria-disabled={savingMeta || undefined}
                    onClick={() => void handleOverrideOutcome("correct")}
                  >
                    <Check size={13} aria-hidden="true" />
                    <span>标为答对</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    aria-disabled={savingMeta || undefined}
                    onClick={() => void handleOverrideOutcome("wrong")}
                  >
                    标为错题
                  </button>
                )}
              </div>
            ) : null}
          </div>

          <div className="pw-answer-body">
            {showCanonicalCodeLine ? (
              <p className="pw-canonical-line">
                <strong>参考答案：</strong>
                <code>{current.correctAnswer}</code>
              </p>
            ) : (
              <RichText text={current.correctAnswer} onWikiClick={onOpenKnowledge} />
            )}
            {current.explanation ? (
              <div className="pw-explanation">
                <strong>解析：</strong>
                <RichText text={current.explanation} onWikiClick={onOpenKnowledge} />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasReviewContent ? <LiveIllustration question={{ source, questionId: current.id }} /> : null}

      {transferVariant ? (
        <div className="pw-transfer-banner">
          <div>
            <strong>同类变式</strong>
          </div>
          <button
            type="button"
            className="pw-btn pw-btn-primary pw-btn-sm"
            data-testid="transfer-variant-btn"
            onClick={() => {
              flushPendingTextDraft();
              void inkBoardRef.current?.flushDraft();
              if (onStartTransferVariant) {
                onStartTransferVariant(transferVariant);
              } else {
                onStartRetryMistakes([transferVariant], `同类变式 · ${transferVariant.deck}`);
              }
            }}
          >
            练同类变式 →
          </button>
        </div>
      ) : null}

      {showPostGradeMeta ? (
        <div className="pw-post-meta">
          {gradedOutcome && gradedOutcome !== "correct" ? (
            <div className="pw-mistake-tagger">
              <div className="pw-mistake-tagger-head">
                <span>错因</span>
                {!session.skipAutoFsrs && settings.autoEnqueueMistakes && fsrsEnabled ? (
                  <span className="pw-fsrs-auto-tag">已加入 FSRS</span>
                ) : session.skipAutoFsrs ? (
                  <span className="pw-pill-subtle">只练一次</span>
                ) : null}
              </div>
              <div className="pw-pill-row">
                {MISTAKE_REASONS.map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    className={`pw-chip ${selectedReasons.includes(reason) ? "is-active" : ""}`}
                    aria-pressed={selectedReasons.includes(reason)}
                    onClick={() => void handleToggleReason(reason)}
                  >
                    {reason}
                  </button>
                ))}
              </div>
              <form
                className="pw-note-input-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveReflection();
                }}
              >
                <input
                  type="text"
                  aria-label="卡点备注"
                  value={reflectionNote}
                  onChange={(e) => setReflectionNote(e.target.value)}
                  onBlur={() => void handleSaveReflection()}
                  placeholder="卡点备注"
                />
              </form>
            </div>
          ) : null}

          {current.referenceNote ? (
            <div className="pw-collapse">
              <button
                type="button"
                className="pw-collapse-toggle"
                aria-expanded={showReference}
                onClick={() => setShowReference((v) => !v)}
              >
                <span>提纲与核对依据</span>
                {showReference ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {showReference ? (
                <div className="pw-collapse-body">
                  <RichText text={current.referenceNote} onWikiClick={onOpenKnowledge} />
                </div>
              ) : null}
            </div>
          ) : null}

          {hasPriorHistory ? (
            <div className="pw-collapse">
              <button
                type="button"
                className="pw-collapse-toggle"
                aria-expanded={showHistory}
                onClick={() => setShowHistory((v) => !v)}
              >
                <span>
                  <History size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
                  历史作答与留存（
                  {priorAttempts.length + (current.priorRecord ? 1 : 0)}）
                </span>
                {showHistory ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {showHistory ? (
                <div className="pw-collapse-body pw-history-list">
                  {priorAttempts
                    .slice()
                    .reverse()
                    .slice(0, 6)
                    .map((att) => (
                      <div key={att.id} className="pw-history-entry">
                        <div className="pw-history-meta">
                          <span className={`pw-dot is-${att.outcome}`} />
                          <span>{formatRelativeTime(att.timestamp)}</span>
                          {att.usedHint ? <span className="pw-pill-subtle">看过提示</span> : null}
                          {att.mistakeReasons?.map((r) => (
                            <span key={r} className="pw-pill-subtle">
                              {r}
                            </span>
                          ))}
                        </div>
                        {att.note ? <p className="pw-history-note">卡点备注：{att.note}</p> : null}
                        {att.userAnswer ? (
                          <pre className="pw-history-answer">{att.userAnswer}</pre>
                        ) : null}
                        {att.inkSnapshotId ? (
                          <InkSnapshotPreview source={source} snapshotId={att.inkSnapshotId} />
                        ) : att.sketchDataUrl ? (
                          <img
                            src={att.sketchDataUrl}
                            alt="演草快照"
                            className="pw-history-sketch"
                          />
                        ) : null}
                      </div>
                    ))}
                  {current.priorRecord ? (
                    <div className="pw-history-entry">
                      <span className="pw-pill-subtle">原笔记留存</span>
                      <RichText text={current.priorRecord} onWikiClick={onOpenKnowledge} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {gradedOutcome ? (
        <div className="pw-next-bar">
          <button type="button" className="pw-btn pw-btn-primary pw-btn-lg" onClick={goNext}>
            <span>{index + 1 < queue.length ? "下一题（Enter）" : "结算本轮（Enter）"}</span>
            <ArrowRight size={16} />
          </button>
        </div>
      ) : null}
    </>
  );

  const inkTopCenterSlot =
    paperChoice && !focusMode && handwriting.controls ? (
      <div className="pw-ink-hud-pill pw-choice-recog-pill" data-testid="choice-recognition-bar">
        {handwriting.controls}
      </div>
    ) : showInkBoard && (focusMode || stemCollapsed) ? (
      <div className="pw-ink-hud-pill pw-focus-stem-pill">
        <span className="pw-focus-stem-text">{compactStemPreview}</span>
        <button
          type="button"
          className="pw-ink-hud-btn is-compact"
          onClick={toggleStem}
          title={showTopStrip ? "收起题干（Q）" : "展开题干（Q）"}
        >
          <span>{showTopStrip ? "收起题干（Q）" : "展开题干（Q）"}</span>
        </button>
        {!revealed ? (
          <button
            type="button"
            className="pw-ink-hud-btn is-compact"
            onClick={revealWithStem}
            title="查看参考解答（Tab）"
          >
            <span>参考解答（Tab）</span>
          </button>
        ) : reviewDrawerCollapsed ? (
          <button type="button" className="pw-ink-hud-btn is-compact" onClick={revealWithStem}>
            <span>展开核对区</span>
          </button>
        ) : null}
        {focusMode ? (
          <>
            <button
              type="button"
              className="pw-ink-hud-btn is-compact"
              data-testid="focus-tools-toggle"
              onClick={() => inkBoardRef.current?.toggleFocusTools()}
              title="切换悬浮工具栏（T）"
            >
              <span>工具（T）</span>
            </button>
            <button
              type="button"
              className="pw-ink-hud-btn is-compact is-active"
              onClick={exitFocusMode}
            >
              <Minimize2 size={13} />
              <span>退出专注（F）</span>
            </button>
          </>
        ) : null}
      </div>
    ) : undefined;

  const runnerHeader = !(showInkBoard && focusMode && !focusStemPeek) ? (
    <header className="pw-runner-bar">
      <div className="pw-runner-left">
        <button type="button" className="pw-btn pw-btn-ghost pw-btn-sm" onClick={handleExit}>
          <ArrowLeft size={15} />
          <span>退出练习</span>
        </button>
        {!focusMode ? (
          <div className="pw-runner-title">
            <span className={`pw-mode-tag is-${session.mode}`}>
              {session.skipAutoFsrs ? "只练一次" : session.mode === "fsrs" ? "FSRS" : "练习"}
            </span>
            <strong>{session.label}</strong>
          </div>
        ) : null}
      </div>

      {showInkBoard ? (
        <div className="pw-runner-center">
          {renderNavDots(true)}
          <span className="pw-runner-count">
            {index + 1} / {queue.length}
          </span>
        </div>
      ) : (
        <div className="pw-runner-progress">
          <span>
            {index + 1} / {queue.length}
          </span>
          <div className="pw-progress-track">
            <div
              className="pw-progress-fill"
              style={{ transform: `scaleX(${Math.min(1, (index + 1) / queue.length)})` }}
            />
          </div>
        </div>
      )}

      <div className="pw-runner-actions">
        {showInkBoard ? (
          <button
            type="button"
            className="pw-btn pw-btn-ghost pw-btn-sm"
            data-testid="toggle-stem-btn"
            aria-expanded={showSideColumn}
            onClick={toggleStem}
            title={showSideColumn ? "收起侧栏（Q）" : "展开侧栏（Q）"}
          >
            {showSideColumn ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{showSideColumn ? "收起侧栏（Q）" : "展开侧栏（Q）"}</span>
          </button>
        ) : null}
        {showInkBoard && hasReviewContent ? (
          <button
            type="button"
            className="pw-btn pw-btn-ghost pw-btn-sm"
            data-testid="toggle-review-drawer"
            aria-expanded={!reviewDrawerCollapsed}
            onClick={() => setReviewDrawerCollapsed((v) => !v)}
          >
            <Eye size={14} />
            <span>{reviewDrawerCollapsed ? "展开核对区" : "收起核对区"}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`pw-btn pw-btn-ghost pw-btn-sm ${showInkBoard ? "is-active-tool" : ""}`}
          aria-pressed={showInkBoard}
          onClick={() => setInkOverride(!showInkBoard)}
          title={showInkBoard ? "关闭演草纸" : "开启演草纸"}
        >
          <PenTool size={14} />
          <span>演草纸</span>
        </button>
        {!focusMode ? (
          <>
            <button
              type="button"
              className={`pw-icon-btn ${isStarred ? "is-starred" : ""}`}
              aria-pressed={isStarred}
              onClick={async () => {
                try {
                  const res = await api.toggleStar(current.id, !isStarred);
                  onProgressChange(current.id, res);
                } catch (err) {
                  setCommitError(formatPracticeError(err, "无法更新收藏状态，重试一次。"));
                }
              }}
              title={isStarred ? "取消收藏" : "收藏重点题"}
              aria-label={isStarred ? "取消收藏" : "收藏重点题"}
            >
              <Star size={16} fill={isStarred ? "currentColor" : "none"} />
            </button>
            <button
              type="button"
              className="pw-btn pw-btn-ghost pw-btn-sm pw-runner-finish-btn"
              onClick={() => finishSession()}
              title="结算本轮"
              aria-label="结算本轮"
            >
              <CheckCircle2 size={14} className="pw-runner-finish-icon" />
              <span className="pw-runner-action-text">结算本轮</span>
            </button>
          </>
        ) : null}
        {showInkBoard ? (
          <button
            type="button"
            className="pw-icon-btn"
            aria-pressed={focusMode}
            onClick={toggleFocusMode}
            title={focusMode ? "退出专注模式（F）" : "进入专注模式（F）"}
            aria-label={focusMode ? "退出专注模式" : "进入专注模式"}
          >
            {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        ) : null}
      </div>
    </header>
  ) : null;

  return (
    <div
      className={`pw-runner ${showInkBoard ? "is-ink-mode" : ""} ${focusMode ? "is-focus-mode" : ""}`}
      data-focus-mode={focusMode ? "true" : "false"}
    >
      {!showInkBoard || !showSideColumn ? runnerHeader : null}

      {!showInkBoard && !focusMode ? renderNavDots(false) : null}

      {showInkBoard ? (
        <main
          ref={stageRef}
          className={`pw-stage is-split is-ink-workspace ${
            handedness === "left" ? "is-left-handed" : ""
          }`}
          data-handedness={handedness}
        >
          <div className={`pw-ink-split-shell ${handedness === "left" ? "is-left-handed" : ""}`}>
            {showSideColumn ? (
              <div className="pw-ink-side-column">
                {runnerHeader}
                <div className="pw-ink-side-scroll">
                  <section className="pw-card pw-question-pane is-side-panel">
                    {commitError ? (
                      <p className="pw-error-inline" role="alert">
                        {commitError}
                      </p>
                    ) : null}

                    <div className="pw-strip-meta">
                      <div className="pw-card-meta">
                        <span className={`pw-kind-badge is-${current.kind}`}>
                          {KIND_LABELS[current.kind]}
                        </span>
                        <span className="pw-meta-sep">{current.subject}</span>
                        <span className="pw-meta-sep">·</span>
                        <span className="pw-meta-sep">{current.deck}</span>
                        {settings.showSourceBadge && current.sourceBadge ? (
                          <span className="pw-source-badge">{current.sourceBadge}</span>
                        ) : null}
                        {current.knowledgeLinks.length > 0 ? (
                          <span className="pw-strip-links">
                            <BookOpen size={12} />
                            {current.knowledgeLinks.map((title) => (
                              <button
                                key={title}
                                type="button"
                                className="pw-wiki-link"
                                onClick={() => onOpenKnowledge(title)}
                              >
                                {title}
                              </button>
                            ))}
                          </span>
                        ) : null}
                      </div>

                      {antiPeekLocked ? (
                        <div className="pw-strip-actions">
                          <div
                            className="pw-prior-notice is-compact"
                            data-testid="anti-peek-banner"
                          >
                            <Lock size={12} />
                            <span>先独立重试</span>
                            {hasTriedCurrent ? (
                              <button
                                type="button"
                                className="pw-btn pw-btn-ghost pw-btn-xs"
                                onClick={() => setPeekOverride(true)}
                              >
                                解锁上次记录
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {showSideStem ? (
                      <div className="pw-stem">
                        <RichText text={current.stem} onWikiClick={onOpenKnowledge} />
                      </div>
                    ) : null}

                    {current.kind !== "qa" || !revealed
                      ? renderMainAdapter(current, {
                          ...commonAdapterProps,
                          stemOnPaper: isStemPrintedOnPaper,
                        })
                      : null}
                  </section>

                  {showReviewDrawer ? (
                    <aside
                      className={`pw-review-drawer is-inline-side ${
                        handedness === "left" ? "is-right" : "is-left"
                      }`}
                      aria-label="核对与自评"
                    >
                      <div className="pw-review-drawer-head">
                        <strong>核对与自评</strong>
                        <button
                          type="button"
                          className="pw-btn pw-btn-ghost pw-btn-xs"
                          onClick={() => setReviewDrawerCollapsed(true)}
                        >
                          <span>收起</span>
                        </button>
                      </div>
                      <div className="pw-review-drawer-body">
                        {current.kind === "qa" && revealed
                          ? renderMainAdapter(current, commonAdapterProps)
                          : null}
                        {reviewFeedbackContent}
                      </div>
                    </aside>
                  ) : null}
                </div>
                <div ref={setControlsHost} className="pw-ink-side-controls" />
              </div>
            ) : null}

            <section className="pw-workspace-pane pw-ink-pane" style={inkPaneStyle}>
              <MathInkBoard
                ref={inkBoardRef}
                shortcutsEnabled
                source={source}
                questionId={current.id}
                penOnlyMode={settings.penOnlyMode ?? "auto"}
                barrelAction={settings.barrelAction ?? "eraser"}
                defaultPaper={settings.defaultPaper ?? "dot"}
                stabilizer={settings.inkStabilizer ?? "smooth"}
                sheetMode={sheetMode}
                tabletPxPerMm={tabletPxPerMm}
                orientation={tabletOrientation}
                portraitRotation={tabletPortraitRotation}
                otdAutoLock={otdAutoLock}
                otdOffsetY={otdOffsetY}
                handedness={handedness}
                focusMode={focusMode}
                controlsHost={showSideColumn && !focusMode ? controlsHost : null}
                topCenterSlot={inkTopCenterSlot}
                paperQuestion={paperQuestionNode}
                stemOnPaper={inkStemOnPaper}
                onAnswerSlotChange={handwriting.onSlotChange}
                canGoPrev={index > 0}
                canGoNext={index + 1 < queue.length}
                onEdgeNavigate={(dir) => switchToIndex(index + dir)}
                leftDeskWing={leftDeskWing}
                rightDeskWing={rightDeskWing}
                sheetTransition={sheetTransition}
                onStemOnPaperChange={(enabled) => {
                  setInkStemOnPaper(enabled);
                  onUpdateSettings?.({ inkStemOnPaper: enabled });
                }}
                onActivePageChange={setInkOnFirstPage}
                onToggleHandedness={handleToggleHandedness}
                onToggleFocus={toggleFocusMode}
                onPenOnlyModeChange={(mode) => onUpdateSettings?.({ penOnlyMode: mode })}
                onDefaultPaperChange={(paper) => onUpdateSettings?.({ defaultPaper: paper })}
                onStabilizerChange={(level) => onUpdateSettings?.({ inkStabilizer: level })}
                onSheetModeChange={(mode) => {
                  setSheetMode(mode);
                  onUpdateSettings?.({ inkSheetMode: mode });
                }}
                onTabletPxPerMmChange={(px) => {
                  setTabletPxPerMm(px);
                  onUpdateSettings?.({ tabletPxPerMm: px });
                }}
                onOrientationChange={(next) => {
                  setTabletOrientation(next);
                  onUpdateSettings?.({ tabletOrientation: next });
                }}
                onPortraitRotationChange={(rot) => {
                  setTabletPortraitRotation(rot);
                  onUpdateSettings?.({ tabletPortraitRotation: rot });
                }}
                onOtdAutoLockChange={(enabled) => {
                  setOtdAutoLock(enabled);
                  onUpdateSettings?.({ otdAutoLock: enabled });
                }}
                onOtdOffsetYChange={(offsetY) => {
                  setOtdOffsetY(offsetY);
                  onUpdateSettings?.({ otdOffsetY: offsetY });
                }}
                onSheetMetricsChange={setSheetMetrics}
                onHasInkChange={setInkHasStrokes}
                onInsertOcrText={(recognized) => {
                  const next = draftText.trim()
                    ? `${draftText.trimEnd()}\n${recognized}`
                    : recognized;
                  handleDraftTextChange(next);
                  setHasAttemptDraft(true);
                }}
              />
            </section>
          </div>
        </main>
      ) : (
        <main
          ref={stageRef}
          className={`pw-stage ${isSplit ? "is-split" : "is-centered"} ${
            isSplit && handedness === "left" ? "is-left-handed" : ""
          }`}
          data-handedness={handedness}
          style={splitStyle}
        >
          <section className="pw-card pw-question-pane">
            {commitError ? (
              <p className="pw-error-inline" role="alert">
                {commitError}
              </p>
            ) : null}

            <div className="pw-card-meta">
              <span className={`pw-kind-badge is-${current.kind}`}>
                {KIND_LABELS[current.kind]}
              </span>
              <span className="pw-meta-sep">{current.subject}</span>
              <span className="pw-meta-sep">·</span>
              <span className="pw-meta-sep">{current.deck}</span>
              {settings.showSourceBadge && current.sourceBadge ? (
                <span className="pw-source-badge">{current.sourceBadge}</span>
              ) : null}
            </div>

            {current.knowledgeLinks.length > 0 ? (
              <div className="pw-knowledge-strip">
                <BookOpen size={13} />
                {current.knowledgeLinks.map((title) => (
                  <button
                    key={title}
                    type="button"
                    className="pw-wiki-link"
                    onClick={() => onOpenKnowledge(title)}
                  >
                    {title}
                  </button>
                ))}
              </div>
            ) : null}

            {!ownsStem ? (
              <div className="pw-stem">
                <RichText text={current.stem} onWikiClick={onOpenKnowledge} />
              </div>
            ) : null}

            {antiPeekLocked ? (
              <div className="pw-prior-notice" data-testid="anti-peek-banner">
                <Lock size={14} />
                <span>先独立重试</span>
                {hasTriedCurrent ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => setPeekOverride(true)}
                  >
                    解锁上次记录
                  </button>
                ) : null}
              </div>
            ) : null}

            {renderMainAdapter(current, commonAdapterProps)}
            {reviewFeedbackContent}
          </section>

          {isSplit ? (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="调整题干与工作区比例"
              aria-valuemin={22}
              aria-valuemax={60}
              aria-valuenow={stemPct}
              tabIndex={0}
              className={`pw-split-divider ${draggingDivider ? "is-dragging" : ""}`}
              onPointerDown={handleDividerPointerDown}
              onPointerMove={handleDividerPointerMove}
              onPointerUp={handleDividerPointerUp}
              onPointerCancel={handleDividerPointerUp}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const delta = e.key === "ArrowLeft" ? -0.03 : 0.03;
                  const next = clampSplitRatio(
                    splitRatio + (handedness === "left" ? -delta : delta),
                  );
                  setSplitRatio(next);
                  onUpdateSettings?.({ splitRatio: next });
                }
              }}
            />
          ) : null}

          {hasNonInkWorkspace ? renderWorkspaceAdapter(current, commonAdapterProps) : null}
        </main>
      )}
    </div>
  );
};
