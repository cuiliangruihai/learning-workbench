// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { QuestionItem, QuestionProgress } from "../../types";
import {
  clampSplitRatio,
  findBestTransferVariant,
  isAntiPeekLocked,
  isMathQuestion,
  shouldDefaultSplitInk,
} from "../domain";

function makeQuestion(overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    id: "q-1",
    sourcePath: "mock/考研数学一｜极限与连续.md",
    sourceTitle: "高数 · 极限与连续",
    subject: "考研数学一",
    deck: "高数 · 极限与连续",
    kind: "qa",
    payload: { preferredWorkspace: "sketch" },
    stem: "求极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$。",
    correctAnswer: "1",
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 1,
    ...overrides,
  } as QuestionItem;
}

describe("math domain", () => {
  it("detects math questions across subjects, decks, sketch preference, and LaTeX", () => {
    expect(isMathQuestion(makeQuestion())).toBe(true);
    expect(
      isMathQuestion(
        makeQuestion({
          subject: "自定义题组",
          deck: "随手练",
          sourceTitle: "随手练",
          sourcePath: "custom.md",
          payload: {},
          stem: "计算 $$\\int_0^1 x^2 \\mathrm{d}x$$",
        }),
      ),
    ).toBe(true);

    expect(
      isMathQuestion(
        makeQuestion({
          subject: "综合练习",
          deck: "练习",
          sourceTitle: "练习",
          sourcePath: "custom2.md",
          payload: {},
          stem: "已知 $a > 0$ 且 $b > 0$，求最大值。",
          correctAnswer: "$2\\sqrt{ab}$",
        }),
      ),
    ).toBe(true);

    expect(
      isMathQuestion(
        makeQuestion({
          subject: "自定义",
          deck: "随手练",
          sourceTitle: "随手练",
          sourcePath: "custom3.md",
          kind: "qa",
          payload: { preferredWorkspace: "sketch" },
          stem: "证明中值定理。",
        }),
      ),
    ).toBe(true);

    expect(
      isMathQuestion(
        makeQuestion({
          subject: "算法练习",
          deck: "输出预测",
          sourceTitle: "输出预测",
          sourcePath: "algo.md",
          kind: "fill",
          payload: {
            variant: "output",
            intro: "预测输出",
            language: "c",
            code: "x",
            expectedOutput: "1",
          },
          stem: "输出",
        }),
      ),
    ).toBe(false);

    expect(
      isMathQuestion(
        makeQuestion({
          subject: "算法练习",
          deck: "代码",
          sourceTitle: "代码",
          sourcePath: "algo2.md",
          kind: "qa",
          payload: { preferredWorkspace: "code", codeLanguage: "c" },
          stem: "设计时间复杂度为 $O(n)$ 的算法。",
        }),
      ),
    ).toBe(false);

    expect(
      isMathQuestion(
        makeQuestion({
          subject: "考研 408",
          deck: "数据结构",
          sourceTitle: "数据结构",
          sourcePath: "mock/考研408｜数据结构.md",
          kind: "fill",
          payload: { variant: "code", intro: "", language: "c", codeTemplate: "", slots: [] },
          stem: "时间复杂度为 $O(n)$。",
        }),
      ),
    ).toBe(false);
  });

  it("keeps structured inputs available even in a math deck", () => {
    expect(
      shouldDefaultSplitInk(
        makeQuestion({
          kind: "fill",
          payload: {
            variant: "table",
            headers: ["取值"],
            rows: [[{ blankId: "a", expected: "1" }]],
          },
        }),
      ),
    ).toBe(false);
    expect(
      shouldDefaultSplitInk(
        makeQuestion({
          kind: "qa",
          payload: { preferredWorkspace: "code" },
        }),
      ),
    ).toBe(false);
  });

  it("opens split ink scratchpad for all non-compact math archetypes", () => {
    expect(
      shouldDefaultSplitInk(
        makeQuestion({
          kind: "choice",
          payload: { options: [], multiSelect: false, correctKeys: ["A"] },
        }),
      ),
    ).toBe(true);
    expect(
      shouldDefaultSplitInk(makeQuestion({ kind: "judge", payload: { correctValue: "对" } })),
    ).toBe(true);
    expect(
      shouldDefaultSplitInk(
        makeQuestion({ kind: "fill", payload: { variant: "inline", expectedBlanks: ["1"] } }),
      ),
    ).toBe(true);
    expect(shouldDefaultSplitInk(makeQuestion({ kind: "qa", payload: {} }))).toBe(true);
    expect(shouldDefaultSplitInk(makeQuestion({ kind: "qa", payload: { compact: true } }))).toBe(
      false,
    );
  });

  it("prioritizes unattempted transfer variants sharing knowledgeLinks or deck/subject", () => {
    const current = makeQuestion({
      id: "curr",
      deck: "高数 · 多元微积分",
      knowledgeLinks: ["格林公式", "曲线积分"],
    });
    const attemptedLinkMatch = makeQuestion({
      id: "attempted-link",
      deck: "高数 · 积分",
      knowledgeLinks: ["格林公式"],
    });
    const unattemptedLinkMatch = makeQuestion({
      id: "unattempted-link",
      deck: "高数 · 曲线积分",
      knowledgeLinks: ["格林公式", "曲线积分"],
    });
    const unattemptedDeckMatch = makeQuestion({
      id: "unattempted-deck",
      deck: "高数 · 多元微积分",
      knowledgeLinks: [],
    });
    const unattemptedSubjectMatch = makeQuestion({
      id: "unattempted-subject",
      deck: "线代 · 矩阵",
      knowledgeLinks: [],
    });
    const compactCue = makeQuestion({
      id: "compact-cue",
      deck: "高数 · 多元微积分",
      payload: { compact: true },
      knowledgeLinks: [],
    });
    const unrelated408 = makeQuestion({
      id: "os-1",
      subject: "考研 408",
      deck: "操作系统",
      sourceTitle: "操作系统",
      sourcePath: "mock/os.md",
      payload: {},
      stem: "进程状态转换",
      knowledgeLinks: [],
    });

    const progressMap: Record<string, QuestionProgress> = {
      "attempted-link": {
        attempts: [
          { id: "a1", timestamp: "2026-01-01T00:00:00Z", mode: "drill", outcome: "correct" },
        ],
      },
    };

    const remaining = [
      current,
      attemptedLinkMatch,
      compactCue,
      unattemptedSubjectMatch,
      unattemptedDeckMatch,
      unattemptedLinkMatch,
      unrelated408,
    ];
    for (const expected of [
      unattemptedLinkMatch,
      unattemptedDeckMatch,
      compactCue,
      unattemptedSubjectMatch,
      attemptedLinkMatch,
    ]) {
      expect(findBestTransferVariant(current, remaining, progressMap)).toBe(expected);
      remaining.splice(remaining.indexOf(expected), 1);
    }
    expect(findBestTransferVariant(current, remaining, progressMap)).toBeUndefined();
  });

  it("keeps the first tie and allows cross-subject matches only through shared links", () => {
    const current = makeQuestion({ knowledgeLinks: [" Limit "] });
    const first = makeQuestion({ id: "first", subject: "英语", knowledgeLinks: ["limit"] });
    const second = { ...first, id: "second" };
    expect(findBestTransferVariant(current, [first, second], {})).toBe(first);
    expect(findBestTransferVariant(current, [second, first], {})).toBe(second);
    const code = makeQuestion({ id: "code", payload: { preferredWorkspace: "code" } });
    expect(findBestTransferVariant(current, [code], {})).toBeUndefined();
    expect(findBestTransferVariant(code, [current], {})).toBeUndefined();
  });

  it("enforces anti-peek lock on prior wrong/partial attempts or priorRecord until revealed", () => {
    const base = makeQuestion();
    expect(isAntiPeekLocked(base, undefined, false)).toBe(false);
    expect(isAntiPeekLocked(makeQuestion({ priorRecord: "上次忘了奇点" }), undefined, false)).toBe(
      true,
    );
    expect(isAntiPeekLocked(makeQuestion({ priorRecord: "上次忘了奇点" }), undefined, true)).toBe(
      false,
    );

    const activeMistakeProg: QuestionProgress = {
      mistakeActive: true,
      attempts: [],
    };
    expect(isAntiPeekLocked(base, activeMistakeProg, false)).toBe(true);

    const wrongProg: QuestionProgress = {
      mistakeActive: false,
      attempts: [
        { id: "a1", timestamp: "2026-01-01T00:00:00Z", mode: "drill", outcome: "partial" },
      ],
    };
    expect(isAntiPeekLocked(base, wrongProg, false)).toBe(true);
    expect(isAntiPeekLocked(base, wrongProg, true)).toBe(false);

    const cleanProg: QuestionProgress = {
      mistakeActive: false,
      attempts: [
        { id: "a2", timestamp: "2026-01-01T00:00:00Z", mode: "drill", outcome: "correct" },
      ],
    };
    expect(isAntiPeekLocked(base, cleanProg, false)).toBe(false);
  });

  it("clamps split ratio safely within [0.22, 0.6]", () => {
    expect(clampSplitRatio(undefined)).toBe(0.32);
    expect(clampSplitRatio(Number.NaN)).toBe(0.32);
    expect(clampSplitRatio(0.1)).toBe(0.22);
    expect(clampSplitRatio(0.9)).toBe(0.6);
    expect(clampSplitRatio(0.45)).toBe(0.45);
  });
});
