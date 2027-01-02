import { createInterleavedQueue } from "./drill";
import type { PracticeState, PracticeStrategy, QuestionItem, QuestionProgress } from "./types";

export const MEMORY_NEW_LIMIT = 20;
export const ONCE_SESSION_LIMIT = 10;
export const APPROACH_SESSION_LIMIT = 10;

export type LearningStrategyKey = "fsrs" | "once";

export interface StrategyPlan {
  key: LearningStrategyKey;
  title: string;
  tag: string;
  sessionMode: PracticeStrategy;
  skipAutoFsrs: boolean;
  sessionLabel: string;
  actionLabel: string;
  queue: QuestionItem[];
  poolCount: number;
  attemptedCount: number;
  attemptCount: number;
  accuracyRate: number | null;
  sessionCount: number;
  // fsrs-specific
  dueCount: number;
  newCount: number;
  newQueueCount: number;
  scheduledCount: number;
  mistakeEnqueuedCount: number;
  // once-specific
  pendingCount: number;
  acceptedCount: number;
  acceptedCorrectCount: number;
  acceptedOtherCount: number;
}

export function isQuestionDueFsrs(
  q: QuestionItem,
  progress: Record<string, QuestionProgress>,
  nowMs: number = Date.now(),
): boolean {
  const fsrs = progress[q.id]?.fsrs;
  if (!fsrs || !fsrs.enabled || fsrs.state === "new") return false;
  return new Date(fsrs.due).getTime() <= nowMs;
}

export function isQuestionNewFsrs(
  q: QuestionItem,
  progress: Record<string, QuestionProgress>,
): boolean {
  const fsrs = progress[q.id]?.fsrs;
  if (fsrs) return fsrs.enabled && fsrs.state === "new";
  return q.defaultInFsrs;
}

export function isFsrsPlanned(q: QuestionItem, prog?: QuestionProgress): boolean {
  return prog?.fsrs ? prog.fsrs.enabled : q.defaultInFsrs;
}

export interface FsrsDeckSummary {
  sourcePath: string;
  subject: string;
  deck: string;
  poolCount: number;
  dueCount: number;
  newCount: number;
  scheduledCount: number;
  queue: QuestionItem[];
}

export function buildFsrsQueueForQuestions(
  questions: QuestionItem[],
  progress: Record<string, QuestionProgress>,
  nowMs: number = Date.now(),
): QuestionItem[] {
  const due: QuestionItem[] = [];
  const fresh: QuestionItem[] = [];
  for (const q of questions) {
    if (!isFsrsPlanned(q, progress[q.id])) continue;
    if (isQuestionDueFsrs(q, progress, nowMs)) {
      due.push(q);
    } else if (isQuestionNewFsrs(q, progress)) {
      if (fresh.length < MEMORY_NEW_LIMIT) fresh.push(q);
    }
  }
  return [...due, ...fresh];
}

export function buildDeckFsrsQueue(
  questions: QuestionItem[],
  progress: Record<string, QuestionProgress>,
  sourcePath: string,
  nowMs: number = Date.now(),
): QuestionItem[] {
  return buildFsrsQueueForQuestions(
    questions.filter((q) => q.sourcePath === sourcePath),
    progress,
    nowMs,
  );
}

export function buildFsrsDeckSummaries(
  questions: QuestionItem[],
  state: PracticeState,
  now: Date = new Date(),
): FsrsDeckSummary[] {
  const nowMs = now.getTime();
  const progress = state.progress;
  const byPath = new Map<string, FsrsDeckSummary>();

  for (const q of questions) {
    const p = progress[q.id];
    if (!isFsrsPlanned(q, p)) continue;
    let entry = byPath.get(q.sourcePath);
    if (!entry) {
      entry = {
        sourcePath: q.sourcePath,
        subject: q.subject,
        deck: q.deck,
        poolCount: 0,
        dueCount: 0,
        newCount: 0,
        scheduledCount: 0,
        queue: [],
      };
      byPath.set(q.sourcePath, entry);
    }
    entry.poolCount++;
    if (isQuestionDueFsrs(q, progress, nowMs)) {
      entry.dueCount++;
      entry.queue.unshift(q);
    } else if (isQuestionNewFsrs(q, progress)) {
      entry.newCount++;
      if (entry.queue.length - entry.dueCount < MEMORY_NEW_LIMIT) {
        entry.queue.push(q);
      }
    } else {
      entry.scheduledCount++;
    }
  }

  return [...byPath.values()].sort((a, b) => {
    const aDue = a.dueCount > 0 ? 1 : 0;
    const bDue = b.dueCount > 0 ? 1 : 0;
    if (aDue !== bDue) return bDue - aDue;
    const aPending = a.dueCount + a.newCount > 0 ? 1 : 0;
    const bPending = b.dueCount + b.newCount > 0 ? 1 : 0;
    if (aPending !== bPending) return bPending - aPending;
    const subCmp = a.subject.localeCompare(b.subject, "zh-CN");
    if (subCmp !== 0) return subCmp;
    return a.deck.localeCompare(b.deck, "zh-CN");
  });
}

function createAttemptStats() {
  let poolCount = 0;
  let attemptedCount = 0;
  let attemptCount = 0;
  let correctAttempts = 0;

  return {
    add(progress?: QuestionProgress) {
      poolCount++;
      if (!progress?.attempts?.length) return;
      attemptedCount++;
      attemptCount += progress.attempts.length;
      for (const attempt of progress.attempts) {
        if (attempt.outcome === "correct") correctAttempts++;
      }
    },
    summary() {
      return {
        poolCount,
        attemptedCount,
        attemptCount,
        accuracyRate: attemptCount > 0 ? Math.round((correctAttempts / attemptCount) * 100) : null,
      };
    },
  };
}

export function buildStrategyPlans(
  questions: QuestionItem[],
  state: PracticeState,
  now: Date = new Date(),
): StrategyPlan[] {
  const nowMs = now.getTime();
  const progress = state.progress;
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];

  const fsrsStats = createAttemptStats();
  const fsrsQueue: QuestionItem[] = [];
  const newQueue: QuestionItem[] = [];
  let newCount = 0;
  let scheduledCount = 0;
  let mistakeEnqueuedCount = 0;

  const onceStats = createAttemptStats();
  const onceQueue = createInterleavedQueue("subject", ONCE_SESSION_LIMIT);
  let pendingCount = 0;
  let acceptedCorrectCount = 0;
  let acceptedOtherCount = 0;

  for (const q of questions) {
    const p = progress[q.id];
    if (isFsrsPlanned(q, p)) {
      fsrsStats.add(p);
      if (p?.fsrs?.enqueuedReason === "mistake") mistakeEnqueuedCount++;
      if (isQuestionDueFsrs(q, progress, nowMs)) {
        fsrsQueue.push(q);
      } else if (isQuestionNewFsrs(q, progress)) {
        newCount++;
        if (newQueue.length < MEMORY_NEW_LIMIT) newQueue.push(q);
      } else {
        scheduledCount++;
      }
      continue;
    }

    onceStats.add(p);
    const latest = p?.attempts?.at(-1);
    if (!latest) {
      pendingCount++;
      onceQueue.add(q);
    } else {
      if (latest.outcome === "correct") acceptedCorrectCount++;
      else acceptedOtherCount++;
    }
  }

  const dueCount = fsrsQueue.length;
  fsrsQueue.push(...newQueue);

  const fsrsPlan: StrategyPlan = {
    key: "fsrs",
    title: "FSRS",
    tag: "长期记忆",
    sessionMode: "fsrs",
    skipAutoFsrs: false,
    sessionLabel: "FSRS 复习",
    actionLabel: "开始复习",
    queue: fsrsQueue,
    ...fsrsStats.summary(),
    sessionCount: sessions.filter((s) => s.mode === "fsrs").length,
    dueCount,
    newCount,
    newQueueCount: newQueue.length,
    scheduledCount,
    mistakeEnqueuedCount,
    pendingCount: 0,
    acceptedCount: 0,
    acceptedCorrectCount: 0,
    acceptedOtherCount: 0,
  };

  const acceptedCount = acceptedCorrectCount + acceptedOtherCount;

  const oncePlan: StrategyPlan = {
    key: "once",
    title: "只练一次",
    tag: "练完即结束",
    sessionMode: "drill",
    skipAutoFsrs: true,
    sessionLabel: "只练一次",
    actionLabel: "开始练习",
    queue: onceQueue.items(),
    ...onceStats.summary(),
    sessionCount: sessions.filter((s) => s.mode === "drill").length,
    dueCount: 0,
    newCount: 0,
    newQueueCount: 0,
    scheduledCount: 0,
    mistakeEnqueuedCount: 0,
    pendingCount,
    acceptedCount,
    acceptedCorrectCount,
    acceptedOtherCount,
  };

  return [fsrsPlan, oncePlan];
}

export interface QuestionApproach {
  label: string;
  lines: string[];
}

export function getQuestionApproach(q: QuestionItem): QuestionApproach | null {
  if (q.approach?.trim()) {
    return { label: "切入思路", lines: [q.approach.trim()] };
  }
  if (q.hints.length > 0) {
    return { label: "切入提示", lines: q.hints };
  }
  if (q.kind === "qa" && q.payload.checkpoints?.length) {
    return { label: "关键步骤", lines: q.payload.checkpoints };
  }
  if (q.explanation?.trim()) {
    return { label: "思路解析", lines: [q.explanation.trim()] };
  }
  return null;
}

export function buildApproachQueue(questions: QuestionItem[]): QuestionItem[] {
  const queue = createInterleavedQueue("subject", APPROACH_SESSION_LIMIT);
  for (const q of questions) {
    if (q.kind === "qa" && getQuestionApproach(q)) queue.add(q);
  }
  return queue.items();
}
