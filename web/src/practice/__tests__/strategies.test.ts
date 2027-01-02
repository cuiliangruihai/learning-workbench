// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildApproachQueue,
  buildDeckFsrsQueue,
  buildFsrsDeckSummaries,
  buildStrategyPlans,
  getQuestionApproach,
  MEMORY_NEW_LIMIT,
  ONCE_SESSION_LIMIT,
} from "../strategies";
import type { PracticeState, QuestionItem } from "../types";

const NOW = new Date("2026-12-28T08:00:00.000Z");

function makeQuestion(id: string, overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    id,
    sourcePath: `check/${overrides.subject ?? "数学"}｜测试.md`,
    sourceTitle: "测试",
    subject: "数学",
    deck: "测试",
    kind: "qa",
    payload: {},
    stem: `题干 ${id}`,
    correctAnswer: "答案",
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 1,
    ...overrides,
  } as QuestionItem;
}

function makeState(
  progress: PracticeState["progress"] = {},
  sessions: PracticeState["sessions"] = [],
): PracticeState {
  return {
    version: 1,
    updatedAt: NOW.toISOString(),
    progress,
    settings: {
      autoEnqueueMistakes: true,
      ratingMode: "two",
      showSourceBadge: true,
    },
    sessions,
  };
}

describe("buildStrategyPlans", () => {
  it("handles an empty library without fabricating metrics", () => {
    const plans = buildStrategyPlans([], makeState(), NOW);
    expect(plans.map((p) => p.key)).toEqual(["fsrs", "once"]);
    for (const plan of plans) {
      expect(plan.poolCount).toBe(0);
      expect(plan.queue).toEqual([]);
      expect(plan.accuracyRate).toBeNull();
    }
  });

  it("partitions the entire library cleanly between fsrs and once", () => {
    const dueCard = makeQuestion("mem_due", {
      kind: "qa",
      payload: { compact: true },
      defaultInFsrs: true,
    });
    const scheduledCard = makeQuestion("mem_sched", {
      kind: "qa",
      payload: { compact: true },
      defaultInFsrs: true,
    });
    const mistakeCard = makeQuestion("mem_mistake", {
      kind: "choice",
      payload: { options: [], multiSelect: false, correctKeys: ["A"] },
      defaultInFsrs: false,
    });
    const newCards = Array.from({ length: MEMORY_NEW_LIMIT + 3 }, (_, idx) =>
      makeQuestion(`mem_new_${idx}`, {
        kind: "qa",
        payload: { compact: true },
        defaultInFsrs: true,
      }),
    );
    const disabledCard = makeQuestion("once_disabled", {
      subject: "计算机基础",
      defaultInFsrs: true,
    });
    const oncePendingMath = Array.from({ length: 6 }, (_, i) =>
      makeQuestion(`once_math_${i}`, { subject: "数学" }),
    );
    const oncePendingCs = Array.from({ length: 6 }, (_, i) =>
      makeQuestion(`once_cs_${i}`, { subject: "计算机基础" }),
    );
    const onceAcceptedCorrect = makeQuestion("once_ok", { subject: "数学" });
    const onceAcceptedWrong = makeQuestion("once_wrong", { subject: "计算机基础" });

    const state = makeState(
      {
        mem_due: {
          attempts: [{ id: "a1", timestamp: NOW.toISOString(), mode: "fsrs", outcome: "correct" }],
          fsrs: {
            state: "review",
            stability: 2,
            difficulty: 5,
            due: "2026-12-27T08:00:00.000Z",
            reps: 1,
            lapses: 0,
            enabled: true,
            enqueuedReason: "default",
          },
        },
        mem_sched: {
          attempts: [{ id: "a2", timestamp: NOW.toISOString(), mode: "fsrs", outcome: "wrong" }],
          fsrs: {
            state: "review",
            stability: 5,
            difficulty: 5,
            due: "2027-01-10T08:00:00.000Z",
            reps: 2,
            lapses: 0,
            enabled: true,
            enqueuedReason: "default",
          },
        },
        mem_mistake: {
          attempts: [],
          fsrs: {
            state: "relearning",
            stability: 0.5,
            difficulty: 7,
            due: "2026-12-28T06:00:00.000Z",
            reps: 1,
            lapses: 1,
            enabled: true,
            enqueuedReason: "mistake",
          },
        },
        once_disabled: {
          attempts: [],
          fsrs: {
            state: "new",
            stability: 0,
            difficulty: 5,
            due: NOW.toISOString(),
            reps: 0,
            lapses: 0,
            enabled: false,
            enqueuedReason: "default",
          },
        },
        once_ok: {
          attempts: [{ id: "a3", timestamp: NOW.toISOString(), mode: "drill", outcome: "correct" }],
        },
        once_wrong: {
          attempts: [{ id: "a4", timestamp: NOW.toISOString(), mode: "drill", outcome: "wrong" }],
        },
      },
      [
        {
          id: "s1",
          timestamp: NOW.toISOString(),
          mode: "fsrs",
          label: "FSRS",
          total: 2,
          correct: 1,
          partial: 0,
          wrong: 1,
          durationMs: 1000,
        },
      ],
    );

    const allQuestions = [
      scheduledCard,
      ...newCards,
      dueCard,
      mistakeCard,
      disabledCard,
      ...oncePendingMath,
      ...oncePendingCs,
      onceAcceptedCorrect,
      onceAcceptedWrong,
    ];
    const [fsrs, once] = buildStrategyPlans(allQuestions, state, NOW);

    expect(fsrs.poolCount + once.poolCount).toBe(allQuestions.length);

    expect(fsrs.sessionMode).toBe("fsrs");
    expect(fsrs.skipAutoFsrs).toBe(false);
    expect(fsrs.dueCount).toBe(2);
    expect(fsrs.newCount).toBe(MEMORY_NEW_LIMIT + 3);
    expect(fsrs.newQueueCount).toBe(MEMORY_NEW_LIMIT);
    expect(fsrs.scheduledCount).toBe(1);
    expect(fsrs.mistakeEnqueuedCount).toBe(1);
    expect(fsrs.queue.slice(0, 2).map((q) => q.id)).toEqual(["mem_due", "mem_mistake"]);
    expect(fsrs.queue).toHaveLength(MEMORY_NEW_LIMIT + 2);
    expect(fsrs.accuracyRate).toBe(50);
    expect(fsrs.sessionCount).toBe(1);

    expect(once.sessionMode).toBe("drill");
    expect(once.skipAutoFsrs).toBe(true);
    expect(once.pendingCount).toBe(13);
    expect(once.acceptedCount).toBe(2);
    expect(once.acceptedCorrectCount).toBe(1);
    expect(once.acceptedOtherCount).toBe(1);
    expect(once.accuracyRate).toBe(50);
    expect(once.queue).toHaveLength(ONCE_SESSION_LIMIT);
    expect(once.queue.slice(0, 4).map((q) => q.subject)).toEqual([
      "计算机基础",
      "数学",
      "数学",
      "计算机基础",
    ]);
  });

  it("counts the full pool and includes late subjects even after the first fills the queue", () => {
    const math = Array.from({ length: 100 }, (_, i) =>
      makeQuestion(String(i), { hints: ["提示"] }),
    );
    const late = makeQuestion("late", { subject: "英语", hints: ["提示"] });
    const questions = [...math, late];
    const [, once] = buildStrategyPlans(questions, makeState(), NOW);
    expect(once.pendingCount).toBe(questions.length);
    expect(once.queue).toEqual([math[0], late, ...math.slice(1, ONCE_SESSION_LIMIT - 1)]);
    expect(buildApproachQueue(questions)).toEqual(once.queue);
  });

  it("keeps first-round order at the limit and distinguishes attempts from answered questions", () => {
    const pending = Array.from({ length: ONCE_SESSION_LIMIT + 2 }, (_, i) =>
      makeQuestion(String(i), { subject: String(i) }),
    );
    const state = makeState({
      done: {
        attempts: [
          { id: "a", timestamp: NOW.toISOString(), mode: "drill", outcome: "wrong" },
          { id: "b", timestamp: NOW.toISOString(), mode: "drill", outcome: "correct" },
        ],
      },
    });
    const [, once] = buildStrategyPlans([...pending, makeQuestion("done")], state, NOW);
    expect(once.queue).toEqual(pending.slice(0, ONCE_SESSION_LIMIT));
    expect(once.pendingCount).toBe(pending.length);
    expect(once.attemptedCount).toBe(1);
    expect(once.attemptCount).toBe(2);
    expect(once.accuracyRate).toBe(50);
    expect(once.acceptedCorrectCount).toBe(1);
  });

  it("extracts approach cues with fallback order and interleaves approach queue", () => {
    const withApproach = makeQuestion("a1", { subject: "数学", approach: "先看对称性" });
    const withHint = makeQuestion("a2", { subject: "计算机基础", hints: ["画出就绪队列"] });
    const withCheckpoint = makeQuestion("a3", {
      subject: "数学",
      payload: { checkpoints: ["验证原点奇点"] },
    });
    const withExplanation = makeQuestion("a4", {
      subject: "计算机基础",
      explanation: "用二分思路切分",
    });
    const choiceWithHint = makeQuestion("c1", {
      kind: "choice",
      payload: {
        options: [{ key: "A", text: "一" }],
        multiSelect: false,
        correctKeys: ["A"],
      },
      hints: ["选择题不应进入思路快练"],
    });
    const empty = makeQuestion("a5");

    expect(getQuestionApproach(withApproach)).toEqual({
      label: "切入思路",
      lines: ["先看对称性"],
    });
    expect(getQuestionApproach(withHint)).toEqual({
      label: "切入提示",
      lines: ["画出就绪队列"],
    });
    expect(getQuestionApproach(withCheckpoint)).toEqual({
      label: "关键步骤",
      lines: ["验证原点奇点"],
    });
    expect(getQuestionApproach(withExplanation)).toEqual({
      label: "思路解析",
      lines: ["用二分思路切分"],
    });
    expect(getQuestionApproach(empty)).toBeNull();

    const queue = buildApproachQueue([
      choiceWithHint,
      withApproach,
      withCheckpoint,
      empty,
      withHint,
    ]);
    expect(queue.map((q) => q.id)).toEqual(["a1", "a2", "a3"]);
  });

  it("builds per-deck FSRS queues and summaries even when earlier decks exceed the global cap", () => {
    const earlyCards = Array.from({ length: MEMORY_NEW_LIMIT + 5 }, (_, idx) =>
      makeQuestion(`early_${idx}`, {
        subject: "移动终端开发",
        deck: "00-高频",
        sourcePath: "check/鸿蒙｜高频.md",
        defaultInFsrs: true,
      }),
    );
    const lateNew = Array.from({ length: 3 }, (_, idx) =>
      makeQuestion(`la_${idx}`, {
        subject: "线性代数",
        deck: "必备知识点通关",
        sourcePath: "check/线性代数｜必备知识点通关.md",
        defaultInFsrs: true,
      }),
    );
    const lateDue = makeQuestion("la_due", {
      subject: "线性代数",
      deck: "必备知识点通关",
      sourcePath: "check/线性代数｜必备知识点通关.md",
      defaultInFsrs: true,
    });
    const onceCard = makeQuestion("once_1", {
      subject: "线性代数",
      deck: "必备知识点通关",
      sourcePath: "check/线性代数｜必备知识点通关.md",
      defaultInFsrs: false,
    });
    const state = makeState({
      la_due: {
        attempts: [{ id: "att_1", timestamp: NOW.toISOString(), mode: "fsrs", outcome: "correct" }],
        fsrs: {
          state: "review",
          stability: 1,
          difficulty: 5,
          due: "2026-12-27T08:00:00.000Z",
          reps: 1,
          lapses: 0,
          enabled: true,
          enqueuedReason: "default",
        },
      },
    });
    const all = [...earlyCards, ...lateNew, lateDue, onceCard];

    // Global FSRS queue is capped at due + MEMORY_NEW_LIMIT and excludes lateNew
    const [globalFsrs] = buildStrategyPlans(all, state, NOW);
    expect(globalFsrs.queue.some((q) => q.id === "la_0")).toBe(false);

    // Scoped deck queue includes all due + new FSRS cards for 必备知识点通关, ordered due-first
    const laQueue = buildDeckFsrsQueue(
      all,
      state.progress,
      "check/线性代数｜必备知识点通关.md",
      NOW.getTime(),
    );
    expect(laQueue.map((q) => q.id)).toEqual(["la_due", "la_0", "la_1", "la_2"]);

    // Summaries put decks with due cards first and exclude non-FSRS questions
    const summaries = buildFsrsDeckSummaries(all, state, NOW);
    expect(summaries.map((s) => s.deck)).toEqual(["必备知识点通关", "00-高频"]);
    expect(summaries[0]).toMatchObject({
      poolCount: 4,
      dueCount: 1,
      newCount: 3,
      scheduledCount: 0,
    });
    expect(summaries[1]).toMatchObject({
      poolCount: MEMORY_NEW_LIMIT + 5,
      dueCount: 0,
      newCount: MEMORY_NEW_LIMIT + 5,
    });
    expect(summaries[1].queue).toHaveLength(MEMORY_NEW_LIMIT);
  });
});
