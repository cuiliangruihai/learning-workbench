import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Keyboard,
  PenTool,
  RefreshCw,
  RotateCcw,
  Volume2,
  X,
} from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { smallCountBucket, trackEvent } from "@/analytics";
import type { Project } from "@/home/projects";
import {
  fetchEnglishItem,
  fetchEnglishPracticeTasks,
  fetchEnglishTodaySummary,
  getCachedEnglishPronunciation,
  lookupEnglishPronunciation,
  playEnglishAudioUrl,
  prefetchSavedEnglishPronunciation,
  stopEnglishAudio,
  submitEnglishTask,
} from "./api";
import { InlineWordCard } from "./InlineWordCard";
import {
  TabletSpellingPad,
  type SpellingAnswer,
  type SpellingInputMode,
  type SpellingSubmission,
} from "./TabletSpellingPad";
import {
  isCoreEnglishSkill,
  SKILL_LABELS,
  type EnglishItem,
  type EnglishModeKey,
  type EnglishPracticeResult,
  type EnglishPracticeTask,
  type EnglishPronunciationAudio,
  type EnglishSkillKey,
  type EnglishTodayResponse,
} from "./types";
import "./english.css";

export interface EnglishWorkspaceViewProps {
  project?: Project;
  initialSkill?: string | null;
  onInitialSkillHandled?: () => void;
  onBackHome: () => void;
  onRefreshSummary: () => void;
  onTrackRefresh?: () => void;
}

type ActiveStage =
  { kind: "hub" } | { kind: "practice"; mode: EnglishModeKey; tasks: EnglishPracticeTask[] };

type TaskAnswer =
  | SpellingAnswer
  | { userAnswer: string; selfRating?: "success" | "almost" | "failed" }
  | { userAnswer?: never; selfRating: "success" | "failed" };

interface TaskOutcomeState {
  result: EnglishPracticeResult;
  selectedOption?: string;
  spellingSubmission?: SpellingSubmission;
  rewriteCompleted: boolean;
}

const CORE_SKILLS: EnglishSkillKey[] = ["reading", "listening", "spelling", "speaking"];
const MANUAL_REFRESH_WINDOW_MS = 30_000;
const UNKNOWN_ANSWER = "__unknown__";
const USAGE_RATINGS = [
  { value: "success", label: "用得自然" },
  { value: "almost", label: "基本可用" },
  { value: "failed", label: "不会" },
] as const;

function isChoiceTask(task: EnglishPracticeTask) {
  return task.task_type === "reading_choice" || task.task_type === "listening_choice";
}

function ChoiceOptions({
  options,
  outcome,
  submitting,
  onSelect,
}: {
  options?: string[];
  outcome: TaskOutcomeState | null;
  submitting: boolean;
  onSelect: (option: string) => void;
}) {
  return (
    <>
      <div className="eng-options" role="group" aria-label="中文释义选项">
        {options?.map((option, index) => {
          const correct = option === outcome?.result.correct_answer;
          const wrong = outcome && !outcome.result.is_correct && outcome.selectedOption === option;
          const muted = outcome && !correct && !wrong;
          return (
            <button
              key={option}
              type="button"
              disabled={Boolean(outcome) || submitting}
              className={`eng-option ${correct ? "is-correct" : ""} ${wrong ? "is-wrong" : ""} ${muted ? "is-muted" : ""}`}
              onClick={() => onSelect(option)}
            >
              <span className="eng-opt-num">{index + 1}</span>
              <span className="eng-option-text">{option}</span>
              {correct && <Check size={15} className="eng-opt-mark" />}
              {wrong && <X size={15} className="eng-opt-mark" />}
            </button>
          );
        })}
      </div>
      {!outcome && (
        <div className="eng-unknown-row">
          <button
            type="button"
            className="eng-link-muted"
            disabled={submitting}
            onClick={() => onSelect(UNKNOWN_ANSWER)}
          >
            不知道
          </button>
        </div>
      )}
    </>
  );
}

function SkillIcon({ mode }: { mode: EnglishModeKey }) {
  switch (mode) {
    case "reading":
      return (
        <svg viewBox="0 0 36 30" fill="none" className="eng-skill-svg" aria-hidden="true">
          <path
            d="M3.5 7C8 5.6 13.2 6.2 18 8.8C22.8 6.2 28 5.6 32.5 7V24.5C28 23 22.8 23.5 18 26.2C13.2 23.5 8 23 3.5 24.5V7Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
          <path d="M18 8.8V26.2" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M25.5 6.4V13.8L27.5 12.2L29.5 13.8V6.6"
            fill="var(--eng-accent)"
            stroke="var(--eng-accent)"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "listening":
      return (
        <svg viewBox="0 0 36 30" fill="none" className="eng-skill-svg" aria-hidden="true">
          <path
            d="M7 17.5V15.5C7 9.5 11.8 4.8 18 4.8C24.2 4.8 29 9.5 29 15.5V17.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <rect x="4.8" y="16" width="4.6" height="9" rx="2.3" fill="currentColor" />
          <rect x="26.6" y="16" width="4.6" height="9" rx="2.3" fill="currentColor" />
          <path
            d="M14 20V15M18 22.5V12M22 20V15.5"
            stroke="var(--eng-accent)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );
    case "spelling":
      return (
        <svg viewBox="0 0 36 30" fill="none" className="eng-skill-svg" aria-hidden="true">
          <path
            d="M4 13.5H32"
            stroke="currentColor"
            strokeWidth="1.1"
            strokeDasharray="2.5 2.5"
            opacity="0.4"
          />
          <path d="M4 19.5H32" stroke="var(--eng-accent)" strokeWidth="1.35" opacity="0.82" />
          <path
            d="M8.5 19C10.2 14 12.5 14 13.6 19M15.8 16.6C17 14.2 19.2 14.6 19.4 18"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M23 17.5L30.2 6.8L32.6 8.5L25.4 19.2L22.2 20.2L23 17.5Z"
            fill="var(--eng-bg)"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "speaking":
      return (
        <svg viewBox="0 0 36 30" fill="none" className="eng-skill-svg" aria-hidden="true">
          <rect
            x="14.2"
            y="4.5"
            width="7.6"
            height="13"
            rx="3.8"
            stroke="currentColor"
            strokeWidth="1.65"
          />
          <path
            d="M10.5 14.8C10.5 19 13.8 22 18 22C22.2 22 25.5 19 25.5 14.8M18 22V26.2M14.2 26.2H21.8"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
          <path
            d="M8.2 9.8C6.8 11.5 6.8 14.8 8.2 16.5M27.8 9.8C29.2 11.5 29.2 14.8 27.8 16.5"
            stroke="var(--eng-accent)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "mixed":
      return (
        <svg viewBox="0 0 24 24" fill="none" className="eng-mixed-svg" aria-hidden="true">
          <rect
            x="3"
            y="3"
            width="7.5"
            height="7.5"
            rx="1.8"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <rect
            x="13.5"
            y="3"
            width="7.5"
            height="7.5"
            rx="1.8"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <rect
            x="3"
            y="13.5"
            width="7.5"
            height="7.5"
            rx="1.8"
            stroke="var(--eng-accent)"
            strokeWidth="1.6"
          />
          <rect
            x="13.5"
            y="13.5"
            width="7.5"
            height="7.5"
            rx="1.8"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </svg>
      );
  }
}

function taskTerm(task: EnglishPracticeTask, item: EnglishItem | null): string {
  const term = task.item_text?.trim() || task.word_card_item?.text?.trim() || item?.text?.trim();
  if (term) return term;
  if (task.task_type === "reading_choice") return task.prompt.trim();
  if (task.task_type === "spelling_input" || task.task_type === "speaking_self_check") {
    return task.correct_answer.trim();
  }
  return "";
}

function buildDisplayWordCard(
  task: EnglishPracticeTask,
  fetchedItem: EnglishItem | null,
): EnglishItem {
  const base =
    fetchedItem && fetchedItem.id === task.item_id
      ? fetchedItem
      : task.word_card_item && task.word_card_item.id === task.item_id
        ? task.word_card_item
        : null;
  const text = taskTerm(task, base);
  const meaning =
    task.item_meaning_zh ||
    base?.meaning_zh ||
    (isChoiceTask(task) ? task.correct_answer : task.prompt);
  return {
    id: task.item_id,
    text,
    meaning_zh: meaning,
    phonetic: base?.phonetic ?? null,
    phonetic_parts: base?.phonetic_parts ?? null,
    example_sentence: task.example_sentence ?? base?.example_sentence ?? null,
    example_translation: task.example_translation ?? base?.example_translation ?? null,
    skills: base?.skills,
  };
}

function seedSummaryFromProject(project?: Project): EnglishTodayResponse | null {
  const data = project?.today?.data;
  if (!data) return null;
  const counts: Partial<Record<EnglishSkillKey, number>> = {
    reading: 0,
    listening: 0,
    spelling: 0,
    speaking: 0,
  };
  for (const s of data.skills) {
    if (isCoreEnglishSkill(s.key)) {
      counts[s.key] = s.count;
    }
  }
  return {
    review_count: data.pending,
    weak_skill: null,
    skill_counts: counts,
    tasks: [],
  };
}

export const EnglishWorkspaceView: React.FC<EnglishWorkspaceViewProps> = ({
  project,
  initialSkill,
  onInitialSkillHandled,
  onBackHome,
  onRefreshSummary,
  onTrackRefresh,
}) => {
  const [today, setToday] = useState<EnglishTodayResponse | null>(() =>
    seedSummaryFromProject(project),
  );
  const [loadingHub, setLoadingHub] = useState(() => !project?.today?.data);
  const [hubError, setHubError] = useState<string | null>(null);
  const [startingMode, setStartingMode] = useState<EnglishModeKey | null>(null);

  const [stage, setStage] = useState<ActiveStage>({ kind: "hub" });
  const [taskIndex, setTaskIndex] = useState(0);
  const [outcomes, setOutcomes] = useState<Record<string, TaskOutcomeState>>({});
  const [autoAdvancePaused, setAutoAdvancePaused] = useState(false);
  const [speakingRevealed, setSpeakingRevealed] = useState(false);
  const [spellingInputMode, setSpellingInputMode] = useState<SpellingInputMode>("tablet");
  const [usageDraft, setUsageDraft] = useState("");
  const [usageRevealed, setUsageRevealed] = useState(false);
  const [practiceDone, setPracticeDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [taskItem, setTaskItem] = useState<EnglishItem | null>(null);

  // Pronunciation audio state
  const [taskAudio, setTaskAudio] = useState<EnglishPronunciationAudio | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const outcomesRef = useRef(outcomes);
  outcomesRef.current = outcomes;
  const autoAdvanceReadyAtRef = useRef<{ taskId: string; at: number } | null>(null);
  const submittedItemIdsRef = useRef<Set<string>>(new Set());
  const audioAbortRef = useRef<AbortController | null>(null);
  const audioSeqRef = useRef(0);
  const sourceAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastSubmissionRef = useRef<{ taskId: string; answer: TaskAnswer } | null>(null);
  const lastRefreshAtRef = useRef<number | null>(null);
  const consecutiveRefreshRef = useRef(0);

  const externalUrl = project?.availability.status === "available" ? project.url : null;

  const loadHub = useCallback(async (signal?: AbortSignal) => {
    setLoadingHub(true);
    setHubError(null);
    try {
      const data = await fetchEnglishTodaySummary(signal);
      if (signal?.aborted) return;
      setToday(data);
    } catch (error) {
      if (signal?.aborted) return;
      setHubError(error instanceof Error ? error.message : "无法读取英语今日任务，请重试。");
    } finally {
      if (!signal?.aborted) setLoadingHub(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHub(controller.signal);
    return () => {
      controller.abort();
      stopEnglishAudio();
    };
  }, [loadHub]);

  const handleManualRefresh = () => {
    if (onTrackRefresh) {
      onTrackRefresh();
    } else {
      const now = performance.now();
      const consecutive =
        lastRefreshAtRef.current !== null &&
        now - lastRefreshAtRef.current <= MANUAL_REFRESH_WINDOW_MS
          ? consecutiveRefreshRef.current + 1
          : 1;
      lastRefreshAtRef.current = now;
      consecutiveRefreshRef.current = consecutive;
      trackEvent("project_refresh_clicked", {
        source: "english",
        consecutive_count: consecutive,
      });
    }
    void loadHub();
    onRefreshSummary();
  };

  const handleExternalOpen = () => {
    const pending = project?.today?.data?.pending ?? today?.review_count;
    trackEvent("project_opened", {
      project_id: "english",
      source: "external_fallback",
      status_at_click: project?.availability.status ?? "loading",
      ...(pending !== undefined ? { english_pending_bucket: smallCountBucket(pending) } : {}),
    });
  };

  const openSkill = useCallback(async (mode: EnglishModeKey) => {
    setStartingMode(mode);
    setHubError(null);
    setSubmitError(null);
    stopEnglishAudio();
    try {
      const data = await fetchEnglishPracticeTasks(mode);
      setToday(data);
      const tasks = Array.isArray(data.tasks) ? data.tasks : [];
      if (tasks.length === 0) {
        setStage({ kind: "hub" });
        return;
      }
      setPracticeDone(false);
      setOutcomes({});
      setTaskIndex(0);
      setSpeakingRevealed(false);
      setUsageDraft("");
      setUsageRevealed(false);
      setTaskItem(null);
      setStage({ kind: "practice", mode, tasks });
    } catch (error) {
      setHubError(error instanceof Error ? error.message : "无法加载练习任务，请重试。");
    } finally {
      setStartingMode(null);
    }
  }, []);

  // Support deep-linking straight into a skill clicked on the Home page.
  useEffect(() => {
    if (!initialSkill) return;
    const mode: EnglishModeKey | null = isCoreEnglishSkill(initialSkill)
      ? initialSkill
      : initialSkill === "mixed"
        ? "mixed"
        : null;
    onInitialSkillHandled?.();
    if (mode) {
      void openSkill(mode);
    }
  }, [initialSkill, onInitialSkillHandled, openSkill]);

  const currentTask =
    stage.kind === "practice" && !practiceDone ? (stage.tasks[taskIndex] ?? null) : null;
  const currentOutcome = currentTask ? (outcomes[currentTask.id] ?? null) : null;

  const playRecording = useCallback(async (recording: EnglishPronunciationAudio) => {
    audioAbortRef.current?.abort();
    const controller = new AbortController();
    audioAbortRef.current = controller;
    setAudioError(null);
    try {
      await playEnglishAudioUrl(recording.audio_url, {
        signal: controller.signal,
        onPlayingChange: (playing) => {
          if (!controller.signal.aborted) setAudioPlaying(playing);
        },
      });
    } catch {
      if (!controller.signal.aborted) setAudioError("发音暂不可用");
    }
  }, []);

  const playWordAudio = useCallback(
    async (term: string, { autoPlay = true, fresh = false } = {}) => {
      const clean = term.trim();
      if (!clean) return;
      const seq = ++audioSeqRef.current;
      setAudioError(null);
      if (!fresh) {
        const cached = getCachedEnglishPronunciation(clean);
        if (cached) {
          setTaskAudio(cached);
          if (autoPlay) void playRecording(cached);
          return;
        }
      }
      setAudioLoading(true);
      try {
        const res = await lookupEnglishPronunciation(clean, { fresh });
        if (seq !== audioSeqRef.current) return;
        const rec = res.phonetics?.[0] ?? null;
        setTaskAudio(rec);
        if (!rec) {
          setAudioError("暂无发音");
          return;
        }
        if (autoPlay) void playRecording(rec);
      } catch {
        if (seq === audioSeqRef.current) setAudioError("发音加载失败");
      } finally {
        if (seq === audioSeqRef.current) setAudioLoading(false);
      }
    },
    [playRecording],
  );

  const replayCurrentAudio = useCallback(() => {
    if (!currentTask) return;
    if (outcomesRef.current[currentTask.id]) {
      setAutoAdvancePaused(true);
    }
    if (currentTask.task_type === "listening_choice" && currentTask.source_audio_url) {
      const audio = sourceAudioRef.current;
      if (audio) {
        const startRatio = currentTask.source_start_ratio ?? 0;
        if (audio.duration && Number.isFinite(audio.duration)) {
          audio.currentTime = audio.duration * startRatio;
        }
        void audio.play().catch(() => setAudioError("原声播放失败"));
      }
      return;
    }
    if (taskAudio) {
      void playRecording(taskAudio);
    } else {
      const term = taskTerm(currentTask, taskItem);
      if (term) void playWordAudio(term, { autoPlay: true, fresh: true });
    }
  }, [currentTask, playRecording, playWordAudio, taskAudio, taskItem]);

  // Load pronunciation on task arrival for reading & listening tasks; prefetch next item.
  useEffect(() => {
    audioAbortRef.current?.abort();
    stopEnglishAudio();
    setAudioPlaying(false);
    setAudioError(null);
    setTaskAudio(null);
    setAudioLoading(false);

    if (!currentTask) return;
    if (isChoiceTask(currentTask) && !currentTask.source_audio_url) {
      const term = taskTerm(currentTask, null);
      if (term) void playWordAudio(term, { autoPlay: true });
    }

    if (stage.kind === "practice") {
      const next = stage.tasks[taskIndex + 1];
      if (next) {
        const nextTerm = taskTerm(next, null);
        if (nextTerm) prefetchSavedEnglishPronunciation(nextTerm);
      }
    }

    return () => {
      audioSeqRef.current += 1;
      audioAbortRef.current?.abort();
    };
  }, [currentTask?.id]);

  // Refresh item details when word_card_item is absent or item was already updated in this round.
  useEffect(() => {
    setTaskItem(null);
    if (!currentTask) return;
    if (currentTask.word_card_item && !submittedItemIdsRef.current.has(currentTask.item_id)) {
      return;
    }
    const controller = new AbortController();
    void fetchEnglishItem(currentTask.item_id, controller.signal)
      .then((item) => {
        if (!controller.signal.aborted) setTaskItem(item);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [currentTask?.id]);

  const submitAnswer = useCallback(
    async (answer: TaskAnswer) => {
      const task = currentTask;
      if (!task || submittingRef.current || outcomesRef.current[task.id]) return;
      submittingRef.current = true;
      setSubmitting(true);
      setSubmitError(null);
      lastSubmissionRef.current = { taskId: task.id, answer };

      try {
        const result = await submitEnglishTask(task.id, {
          user_answer: answer.userAnswer,
          self_rating: answer.selfRating,
        });
        submittedItemIdsRef.current.add(task.item_id);

        setOutcomes((prev) => ({
          ...prev,
          [task.id]: {
            result,
            selectedOption: answer.userAnswer,
            spellingSubmission:
              "via" in answer ? { ...answer, isCorrect: result.is_correct } : undefined,
            rewriteCompleted: task.task_type !== "spelling_input" || result.is_correct,
          },
        }));

        if (!result.is_correct && result.retry_required && result.retry_task_id) {
          const retryId = result.retry_task_id;
          setStage((cur) => {
            if (cur.kind !== "practice") return cur;
            if (cur.tasks.some((t) => t.id === retryId)) return cur;
            return { ...cur, tasks: [...cur.tasks, { ...task, id: retryId }] };
          });
        }

        // Play pronunciation after spelling submission so the learner hears the word.
        if (task.task_type === "spelling_input") {
          const term = taskTerm(task, taskItem);
          if (term) void playWordAudio(term, { autoPlay: true });
        }
      } catch (error) {
        setSubmitError(error instanceof Error ? error.message : "提交失败，请重试。");
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [currentTask, playWordAudio, taskItem],
  );

  const returnToHub = useCallback(() => {
    stopEnglishAudio();
    setStage({ kind: "hub" });
    setSubmitError(null);
    void loadHub();
    onRefreshSummary();
  }, [loadHub, onRefreshSummary]);

  const markRewriteComplete = useCallback(() => {
    if (!currentTask) return;
    setOutcomes((prev) => {
      const existing = prev[currentTask.id];
      if (!existing || existing.rewriteCompleted) return prev;
      return { ...prev, [currentTask.id]: { ...existing, rewriteCompleted: true } };
    });
  }, [currentTask]);

  const advancePractice = useCallback(() => {
    if (stage.kind !== "practice" || !currentOutcome || submittingRef.current) return;
    if (currentTask?.task_type === "spelling_input" && !currentOutcome.rewriteCompleted) return;
    stopEnglishAudio();
    setAutoAdvancePaused(false);
    autoAdvanceReadyAtRef.current = null;
    setSpeakingRevealed(false);
    setUsageDraft("");
    setUsageRevealed(false);
    setSubmitError(null);
    if (taskIndex + 1 >= stage.tasks.length) {
      setPracticeDone(true);
      void loadHub();
      onRefreshSummary();
    } else {
      setTaskIndex((i) => i + 1);
    }
  }, [currentOutcome, currentTask?.task_type, loadHub, onRefreshSummary, stage, taskIndex]);

  useEffect(() => {
    setAutoAdvancePaused(false);
    autoAdvanceReadyAtRef.current = null;
  }, [currentTask?.id]);

  // Automatically advance after a brief confirmation beat when answered correctly or rewrite completes.
  const shouldAutoAdvance = Boolean(
    stage.kind === "practice" &&
    !practiceDone &&
    currentTask &&
    currentOutcome &&
    !autoAdvancePaused &&
    (currentOutcome.result.is_correct ||
      (currentTask.task_type === "spelling_input" && currentOutcome.rewriteCompleted)),
  );

  useEffect(() => {
    if (!shouldAutoAdvance || !currentTask || !currentOutcome) return;
    const now = Date.now();
    if (autoAdvanceReadyAtRef.current?.taskId !== currentTask.id) {
      autoAdvanceReadyAtRef.current = { taskId: currentTask.id, at: now };
    }
    const elapsed = now - autoAdvanceReadyAtRef.current.at;
    const baseDelay =
      currentTask.task_type === "speaking_self_check"
        ? 450
        : currentTask.task_type === "spelling_input"
          ? currentOutcome.result.is_correct
            ? 750
            : 650
          : 700;
    const maxAudioWait = 1500;
    const waitForSpellingAudio =
      currentTask.task_type === "spelling_input" &&
      currentOutcome.result.is_correct &&
      audioPlaying &&
      elapsed < maxAudioWait;
    const delay = waitForSpellingAudio
      ? Math.max(0, maxAudioWait - elapsed)
      : Math.max(150, baseDelay - elapsed);

    const timer = window.setTimeout(() => {
      advancePractice();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [advancePractice, audioPlaying, currentOutcome, currentTask, shouldAutoAdvance]);

  const revealSpeaking = useCallback(() => {
    if (!currentTask) return;
    setSpeakingRevealed(true);
    const term = taskTerm(currentTask, taskItem);
    if (term) void playWordAudio(term);
  }, [currentTask, playWordAudio, taskItem]);

  useEffect(() => {
    if (!currentTask) return;
    const choice = isChoiceTask(currentTask);
    const speaking = currentTask.task_type === "speaking_self_check";
    const canReplay =
      choice ||
      (speaking && speakingRevealed) ||
      (currentTask.task_type === "spelling_input" && currentOutcome);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      const confirm = e.key === "Enter" || e.key === " ";

      if (canReplay && e.key.toLowerCase() === "r") {
        e.preventDefault();
        replayCurrentAudio();
        return;
      }

      if (currentOutcome) {
        if (confirm && currentOutcome.rewriteCompleted) {
          e.preventDefault();
          advancePractice();
        }
        return;
      }

      if (choice) {
        if (!confirm && !/^[1-4]$/.test(e.key)) return;
        const userAnswer = confirm ? UNKNOWN_ANSWER : currentTask.options?.[Number(e.key) - 1];
        if (userAnswer) {
          e.preventDefault();
          void submitAnswer({ userAnswer });
        }
        return;
      }

      if (!speaking) return;
      if (!speakingRevealed && confirm) {
        e.preventDefault();
        revealSpeaking();
      } else if (speakingRevealed && (e.key === "1" || e.key === "2")) {
        e.preventDefault();
        void submitAnswer({ selfRating: e.key === "1" ? "success" : "failed" });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    advancePractice,
    currentOutcome,
    currentTask,
    replayCurrentAudio,
    revealSpeaking,
    speakingRevealed,
    submitAnswer,
  ]);

  const skillCounts = useMemo(() => {
    const raw = today?.skill_counts ?? {};
    return {
      reading: raw.reading ?? 0,
      listening: raw.listening ?? 0,
      spelling: raw.spelling ?? 0,
      speaking: raw.speaking ?? 0,
    };
  }, [today]);

  const mixedTotal =
    skillCounts.reading + skillCounts.listening + skillCounts.spelling + skillCounts.speaking;

  const weakSkill = useMemo(() => {
    const rawWeak = today?.weak_skill;
    if (!isCoreEnglishSkill(rawWeak)) return null;
    const count = skillCounts[rawWeak];
    return count > 0 ? { key: rawWeak, label: SKILL_LABELS[rawWeak], count } : null;
  }, [skillCounts, today?.weak_skill]);

  const displayCardItem = currentTask ? buildDisplayWordCard(currentTask, taskItem) : null;
  const result = currentOutcome?.result;
  const needsRewrite = currentOutcome && !currentOutcome.rewriteCompleted;
  const resultCard = currentTask && displayCardItem && result && (
    <InlineWordCard
      item={displayCardItem}
      skill={currentTask.skill}
      scoreBefore={result.new_skill_score - result.score_change}
      scoreAfter={result.new_skill_score}
      scoreDelta={result.score_change}
      linkedSkill={currentTask.task_type === "usage_self_check" ? undefined : result.linked_skill}
      linkedDelta={result.linked_score_change}
      outcome={result.is_correct ? "correct" : "wrong"}
      audioPlaying={audioPlaying}
      onPlayAudio={replayCurrentAudio}
      onContinue={advancePractice}
      continueDisabled={Boolean(needsRewrite)}
      continueLabel={needsRewrite ? "先重写一遍" : "下一题"}
    />
  );

  return (
    <div className="eng-shell" data-testid="english-view">
      <header className="eng-topbar">
        <div className="eng-topbar-left">
          <button
            type="button"
            className="eng-nav-btn"
            onClick={stage.kind === "hub" ? onBackHome : returnToHub}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{stage.kind === "hub" ? "待办" : "返回"}</span>
          </button>
        </div>

        <div className="eng-topbar-center">
          <strong>
            {stage.kind === "hub"
              ? "词汇内化"
              : `${SKILL_LABELS[stage.mode]} · ${Math.min(taskIndex + 1, stage.tasks.length)} / ${stage.tasks.length}`}
          </strong>
        </div>

        <div className="eng-topbar-right">
          {stage.kind === "practice" &&
            !practiceDone &&
            currentTask?.task_type === "spelling_input" && (
              <button
                type="button"
                className="eng-nav-btn"
                onClick={() =>
                  setSpellingInputMode((m) => (m === "tablet" ? "keyboard" : "tablet"))
                }
                title={spellingInputMode === "tablet" ? "切换键盘输入" : "切换手写"}
              >
                {spellingInputMode === "tablet" ? (
                  <>
                    <Keyboard size={13.5} aria-hidden="true" />
                    <span>键盘</span>
                  </>
                ) : (
                  <>
                    <PenTool size={13.5} aria-hidden="true" />
                    <span>手写</span>
                  </>
                )}
              </button>
            )}
          {stage.kind === "hub" && (
            <button
              type="button"
              className="eng-icon-ghost"
              onClick={handleManualRefresh}
              title="刷新英语任务"
              aria-label="刷新英语任务"
            >
              <RefreshCw size={13.5} className={loadingHub ? "mw-spin-once" : undefined} />
            </button>
          )}
          {externalUrl && (
            <a
              className="eng-ext-link"
              href={externalUrl}
              target="_blank"
              rel="noreferrer"
              title="在浏览器打开完整版词汇内化"
              onClick={handleExternalOpen}
            >
              <span>完整版</span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      <main className="eng-stage">
        {stage.kind === "hub" && (
          <>
            {!today && loadingHub ? (
              <div className="eng-complete">
                <p>正在连接词汇内化…</p>
              </div>
            ) : !today && hubError ? (
              <div className="eng-complete" role="alert">
                <h1>英语服务未连接</h1>
                <p>{hubError}</p>
                <div className="eng-complete-actions">
                  <button
                    type="button"
                    className="eng-btn eng-btn-primary"
                    onClick={handleManualRefresh}
                  >
                    <RefreshCw size={13.5} aria-hidden="true" />
                    <span>重试</span>
                  </button>
                  <button type="button" className="eng-btn eng-btn-ghost" onClick={onBackHome}>
                    返回待办
                  </button>
                </div>
              </div>
            ) : (
              <div className="eng-hub" data-testid="eng-skill-hub">
                <header className="eng-hub-header">
                  <h1 className="eng-hub-title">按技能练一练</h1>
                  {weakSkill && (
                    <button
                      type="button"
                      className="eng-weak-link"
                      disabled={startingMode !== null}
                      onClick={() => void openSkill(weakSkill.key)}
                    >
                      <span>
                        优先补弱：{weakSkill.label}（{weakSkill.count} 道）
                      </span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  )}
                </header>

                {hubError && (
                  <div className="eng-error-inline" role="alert">
                    <span>{hubError}</span>
                    <button type="button" className="eng-link-muted" onClick={handleManualRefresh}>
                      重试
                    </button>
                  </div>
                )}

                <section className="eng-matrix" aria-label="英语技能入口">
                  {CORE_SKILLS.map((skill) => {
                    const count = skillCounts[skill];
                    const isWeak = weakSkill?.key === skill;
                    const busy = startingMode === skill;
                    return (
                      <button
                        key={skill}
                        type="button"
                        className={`eng-matrix-cell ${isWeak ? "is-weak" : ""}`}
                        disabled={startingMode !== null || count === 0}
                        onClick={() => void openSkill(skill)}
                        data-testid={`eng-skill-${skill}`}
                      >
                        <SkillIcon mode={skill} />
                        <span className="eng-cell-label">
                          {SKILL_LABELS[skill]}
                          {isWeak && <span className="eng-weak-dot" aria-label="优先补弱" />}
                        </span>
                        <strong className="eng-cell-count">{busy ? "…" : count}</strong>
                      </button>
                    );
                  })}
                </section>

                <button
                  type="button"
                  className="eng-mixed-row"
                  disabled={startingMode !== null || mixedTotal === 0}
                  onClick={() => void openSkill("mixed")}
                  data-testid="eng-skill-mixed"
                >
                  <SkillIcon mode="mixed" />
                  <span className="eng-mixed-name">混合</span>
                  <strong className="eng-mixed-count">
                    {startingMode === "mixed" ? "…" : mixedTotal}
                  </strong>
                  <ArrowRight size={15} className="eng-mixed-arrow" aria-hidden="true" />
                </button>
              </div>
            )}
          </>
        )}

        {stage.kind === "practice" && practiceDone && (
          <div className="eng-complete" data-testid="eng-round-complete">
            <h1>本轮已完成</h1>
            <p>已完成 {Object.values(outcomes).filter((o) => o.result.is_correct).length} 项</p>
            <div className="eng-complete-actions">
              <button type="button" className="eng-btn eng-btn-primary" onClick={returnToHub}>
                <span>返回</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="eng-btn eng-btn-ghost"
                onClick={() => void openSkill(stage.mode)}
              >
                <RotateCcw size={13.5} aria-hidden="true" />
                <span>继续下一轮</span>
              </button>
            </div>
          </div>
        )}

        {stage.kind === "practice" && !practiceDone && currentTask && displayCardItem && (
          <div
            className={`eng-session ${
              currentTask.task_type === "spelling_input" ? "is-spelling-session" : ""
            }`}
            data-testid={`eng-session-${currentTask.skill}`}
          >
            <div className="eng-session-rail" aria-hidden="true">
              <div
                className="eng-session-rail-fill"
                style={{
                  transform: `scaleX(${Math.min(1, Math.max(0, (taskIndex + (currentOutcome ? 1 : 0)) / stage.tasks.length))})`,
                }}
              />
            </div>

            {submitError && (
              <div className="eng-error-inline" role="alert">
                <span>{submitError}</span>
                <button
                  type="button"
                  className="eng-link-muted"
                  disabled={submitting}
                  onClick={() => {
                    const last = lastSubmissionRef.current;
                    if (last && last.taskId === currentTask.id) {
                      void submitAnswer(last.answer);
                    }
                  }}
                >
                  重试
                </button>
              </div>
            )}

            {isChoiceTask(currentTask) && (
              <div key={currentTask.id} className="eng-choice-stage">
                <div className="eng-word-hero">
                  {currentTask.task_type === "reading_choice" ? (
                    <>
                      <button
                        type="button"
                        className="eng-word-speak-btn"
                        onClick={replayCurrentAudio}
                        disabled={audioLoading}
                        title="播放发音 (R)"
                      >
                        <span className="eng-word-display">{currentTask.prompt}</span>
                        <Volume2
                          size={17}
                          className={`eng-word-speak-icon ${audioPlaying ? "is-playing" : ""}`}
                          aria-hidden="true"
                        />
                      </button>
                      {displayCardItem.phonetic && (
                        <span className="eng-phonetic">{displayCardItem.phonetic}</span>
                      )}
                    </>
                  ) : currentTask.source_audio_url ? (
                    <div className="eng-source-audio">
                      <audio
                        ref={sourceAudioRef}
                        controls
                        preload="metadata"
                        src={`${serviceOrigin}${currentTask.source_audio_url}`}
                        onLoadedMetadata={(e) => {
                          const ratio = currentTask.source_start_ratio ?? 0;
                          if (e.currentTarget.duration && ratio) {
                            e.currentTarget.currentTime = e.currentTarget.duration * ratio;
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={`eng-listen-orb ${audioPlaying ? "is-playing" : ""}`}
                      onClick={replayCurrentAudio}
                      disabled={audioLoading}
                      aria-label="播放单词发音"
                    >
                      <Volume2 size={20} aria-hidden="true" />
                      <span>{audioLoading ? "加载中…" : "播放发音"}</span>
                    </button>
                  )}
                  {audioError && <span className="eng-ocr-hint">{audioError}</span>}
                </div>

                <ChoiceOptions
                  options={currentTask.options}
                  outcome={currentOutcome}
                  submitting={submitting}
                  onSelect={(userAnswer) => void submitAnswer({ userAnswer })}
                />
                {resultCard}
              </div>
            )}

            {/* SPEAKING */}
            {currentTask.task_type === "speaking_self_check" && (
              <div key={currentTask.id} className="eng-speaking-stage">
                <div className="eng-word-hero">
                  <h1 className="eng-speaking-prompt">{currentTask.prompt}</h1>
                  {!speakingRevealed && (
                    <button
                      type="button"
                      className="eng-btn eng-btn-primary"
                      onClick={revealSpeaking}
                    >
                      <span>显示英文</span>
                    </button>
                  )}
                </div>

                {speakingRevealed && !currentOutcome && (
                  <InlineWordCard
                    item={displayCardItem}
                    skill={currentTask.skill}
                    scoreBefore={displayCardItem.skills?.speaking}
                    scoreAfter={displayCardItem.skills?.speaking}
                    submitting={submitting}
                    audioPlaying={audioPlaying}
                    onPlayAudio={replayCurrentAudio}
                    speakingActions={{
                      onKnown: () => void submitAnswer({ selfRating: "success" }),
                      onUnknown: () => void submitAnswer({ selfRating: "failed" }),
                    }}
                  />
                )}
                {speakingRevealed && resultCard}
              </div>
            )}

            {/* SPELLING WITH PEN TABLET */}
            {currentTask.task_type === "spelling_input" && (
              <div key={currentTask.id} className="eng-spelling-wrapper">
                <TabletSpellingPad
                  task={currentTask}
                  inputMode={spellingInputMode}
                  submitted={currentOutcome?.spellingSubmission ?? null}
                  submitting={submitting}
                  rewriteCompleted={Boolean(currentOutcome?.rewriteCompleted)}
                  onSubmit={submitAnswer}
                  onRewriteComplete={markRewriteComplete}
                  onContinue={currentOutcome?.rewriteCompleted ? advancePractice : undefined}
                  onPlayAudio={replayCurrentAudio}
                />

                {resultCard}
              </div>
            )}

            {/* USAGE FALLBACK (in case mixed queue contains a usage task) */}
            {currentTask.task_type === "usage_self_check" && (
              <div key={currentTask.id} className="eng-spelling-wrapper">
                <div className="eng-spelling-prompt">
                  <h1>{currentTask.prompt}</h1>
                </div>
                <textarea
                  className="eng-usage-textarea"
                  value={usageDraft}
                  disabled={Boolean(currentOutcome) || submitting}
                  onChange={(e) => setUsageDraft(e.target.value)}
                  rows={4}
                  aria-label="造句"
                />
                {!usageRevealed ? (
                  <div className="eng-pad-foot-right">
                    <button
                      type="button"
                      className="eng-btn eng-btn-primary"
                      disabled={!usageDraft.trim() || submitting}
                      onClick={() => setUsageRevealed(true)}
                    >
                      核对
                    </button>
                  </div>
                ) : !currentOutcome ? (
                  <div className="eng-speaking-rating">
                    {USAGE_RATINGS.map(({ value, label }) => (
                      <button
                        key={value}
                        type="button"
                        className={`eng-btn ${value === "success" ? "eng-btn-primary" : "eng-btn-ghost"}`}
                        disabled={submitting}
                        onClick={() =>
                          void submitAnswer({ userAnswer: usageDraft, selfRating: value })
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  resultCard
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
