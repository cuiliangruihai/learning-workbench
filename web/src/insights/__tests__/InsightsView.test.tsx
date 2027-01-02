import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InsightsView, type InsightsPracticeInput } from "../InsightsView";
import { createDemoInsightsSnapshot } from "../demoInsightsData";
import type { InsightsSnapshot, SignalDiagnosticsSnapshot } from "../types";
import type { BootstrapPayload } from "@/practice/types";

function makeChoiceQuestion(
  id: string,
  subject: string,
  deck: string,
  sourcePath: string,
  stem: string,
  defaultInFsrs: boolean,
): BootstrapPayload["questions"][number] {
  return {
    id,
    kind: "choice",
    subject,
    deck,
    sourcePath,
    sourceTitle: subject,
    stem,
    correctAnswer: "A",
    hints: [],
    explanation: "",
    knowledgeLinks: [],
    defaultInFsrs,
    lineNo: 1,
    payload: {
      options: [
        { key: "A", text: "A" },
        { key: "B", text: "B" },
      ],
      multiSelect: false,
      correctKeys: ["A"],
    },
  };
}

function makePracticeInput(overrides: Partial<InsightsPracticeInput> = {}): InsightsPracticeInput {
  const payload: BootstrapPayload = {
    source: "mock",
    server: {
      vaultDir: "/mock",
      host: "127.0.0.1",
      port: 5188,
      lanUrls: [],
      statePath: "/mock/state.json",
    },
    subjects: [],
    questions: [
      makeChoiceQuestion("q-fsrs-due", "微积分", "极限", "check/calculus.md", "极限题", true),
      makeChoiceQuestion("q-fsrs-new", "微积分", "极限", "check/calculus.md", "新卡题", true),
      makeChoiceQuestion(
        "q-once-pending",
        "线代",
        "矩阵",
        "check/linalg.md",
        "只练一次未做",
        false,
      ),
      makeChoiceQuestion("q-once-done", "线代", "矩阵", "check/linalg.md", "只练一次已做", false),
    ],
    state: {
      version: 1,
      updatedAt: "2027-01-02T00:00:00.000Z",
      settings: {
        autoEnqueueMistakes: true,
        showSourceBadge: true,
        ratingMode: "four",
        activeStudyDecks: [],
      },
      progress: {
        "q-fsrs-due": {
          attempts: [
            {
              id: "att-1",
              timestamp: "2026-12-01T00:00:00.000Z",
              mode: "fsrs",
              outcome: "correct",
            },
          ],
          fsrs: {
            enabled: true,
            state: "review",
            due: "2026-12-20T00:00:00.000Z",
            stability: 1,
            difficulty: 5,
            reps: 1,
            lapses: 0,
            lastReview: "2026-12-01T00:00:00.000Z",
          },
        },
        "q-once-done": {
          attempts: [
            {
              id: "att-2",
              timestamp: "2026-12-20T00:00:00.000Z",
              mode: "drill",
              outcome: "correct",
            },
          ],
        },
      },
      sessions: [],
    },
  };

  return {
    source: "mock",
    data: payload,
    loading: false,
    error: null,
    onSwitchSource: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe("InsightsView", () => {
  it("renders all inventory data with pure-display cards and source switcher", () => {
    const onSwitchSource = vi.fn();
    const snapshot = createDemoInsightsSnapshot(new Date("2027-01-02T12:00:00"));
    render(<InsightsView snapshot={snapshot} practice={makePracticeInput({ onSwitchSource })} />);

    expect(screen.getByRole("heading", { name: "学习概览" })).toBeInTheDocument();

    const fsrs = screen.getByTestId("insights-strategy-fsrs");
    expect(fsrs).toHaveTextContent("2待练");
    expect(fsrs).toHaveTextContent("到期 1");
    expect(fsrs).toHaveTextContent("新卡 1");
    expect(fsrs).toHaveTextContent("共 2");
    expect(fsrs).toHaveTextContent("待复习");

    const once = screen.getByTestId("insights-strategy-once");
    expect(once).toHaveTextContent("1待练");
    expect(once).toHaveTextContent("已接受 1");
    expect(once).toHaveTextContent("共 2");
    expect(once).toHaveTextContent("50%");

    const cards = screen.getByTestId("insights-cards-mastery");
    expect(cards).toHaveTextContent("68%");
    expect(cards).toHaveTextContent("待练 15");
    expect(cards).toHaveTextContent("逾期 4");
    expect(cards).toHaveTextContent("微积分");
    expect(cards).toHaveTextContent("38/54");

    const english = screen.getByTestId("insights-english-radar");
    expect(english).toHaveTextContent("CET4/6");
    expect(english).toHaveTextContent("36%");
    expect(english).toHaveTextContent("待练 30");
    expect(english).toHaveTextContent("逾期 8");
    expect(english).toHaveTextContent("阅读");
    expect(english).toHaveTextContent("93%");
    expect(english).toHaveTextContent("口语");
    expect(english).toHaveTextContent("薄弱");

    const forecast = screen.getByTestId("insights-forecast");
    expect(forecast).toHaveTextContent("7 天");
    expect(forecast).toHaveTextContent("14 天");
    expect(forecast).toHaveTextContent("112");
    expect(forecast).toHaveTextContent("247");

    const mistakes = screen.getByTestId("insights-mistake-causes");
    expect(mistakes).toHaveTextContent("530");
    expect(mistakes).toHaveTextContent("63");
    expect(mistakes).toHaveTextContent("词义记混");
    expect(mistakes).toHaveTextContent("35%");
    expect(mistakes).toHaveTextContent("微积分");
    expect(mistakes).toHaveTextContent("41%");

    for (const region of [
      screen.getByTestId("insights-strategies"),
      cards,
      english,
      forecast,
      mistakes,
    ]) {
      expect(region.querySelectorAll("button")).toHaveLength(0);
    }
    expect(screen.getByTestId("insights-view").querySelectorAll('[role="tab"]')).toHaveLength(0);

    const group = screen.getByRole("group", { name: "题库数据源" });
    const [vaultBtn, mockBtn] = group.querySelectorAll("button");
    expect(mockBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(vaultBtn);
    expect(onSwitchSource).toHaveBeenCalledWith("vault");
  });

  it("supports keyboard inspection and Escape reset on the 7-day forecast chart", () => {
    const snapshot = createDemoInsightsSnapshot(new Date("2027-01-02T12:00:00"));
    render(<InsightsView snapshot={snapshot} practice={makePracticeInput()} />);

    const forecast = screen.getByTestId("insights-forecast");
    const todayCol = forecast.querySelector(".mw-ins-bar-col") as SVGGElement;
    fireEvent.focus(todayCol);
    expect(forecast).toHaveTextContent("今天 1/2");
    expect(forecast).toHaveTextContent("逾期 4");
    expect(forecast).toHaveTextContent("逾期 8");

    fireEvent.keyDown(todayCol, { key: "Escape" });
    expect(forecast).toHaveTextContent("14 天");
  });

  it("renders loading, error with retry, and empty strategy states cleanly", () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <InsightsView practice={makePracticeInput({ data: null, loading: true })} />,
    );
    expect(screen.getByTestId("insights-strategies")).toHaveTextContent("正在加载练习策略…");

    rerender(
      <InsightsView practice={makePracticeInput({ data: null, error: "服务不可用", onRetry })} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("无法加载练习策略：服务不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <InsightsView
        practice={makePracticeInput({
          data: { ...makePracticeInput().data!, questions: [] },
        })}
      />,
    );
    expect(screen.getByTestId("insights-strategies")).toHaveTextContent("暂无题目");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads live insights and signal weakness diagnostics from backend APIs", async () => {
    const liveSnapshot: InsightsSnapshot = {
      ...createDemoInsightsSnapshot(new Date("2027-01-02T12:00:00")),
      isRealData: true,
      cardsSummary: {
        masteredCount: 12,
        learningCount: 3,
        unseenCount: 5,
        totalCards: 20,
        dueToday: 4,
        overdueCount: 1,
      },
      deckProgress: [
        {
          deckPath: "check/线代.md",
          name: "特征值与正交",
          masteredCount: 12,
          learningCount: 3,
          unseenCount: 5,
          totalCards: 20,
          forgotTotal: 5,
        },
      ],
    };

    const liveSignals: SignalDiagnosticsSnapshot = {
      source: "vault",
      isRealData: true,
      generatedAt: "2027-01-02T12:00:00.000Z",
      totalAttempts: 18,
      totalMistakes: 6,
      mistakeReasons: [
        {
          reason: "切入点没想到",
          signalCategory: "signal",
          count: 4,
          sharePercent: 67,
          questionIds: ["q1", "q2"],
          topSubjects: ["线性代数"],
        },
      ],
      weakKnowledgeLinks: [
        {
          link: "格林公式",
          mistakeCount: 3,
          attemptCount: 4,
          errorRate: 0.75,
          topReasons: ["条件遗漏"],
          questionIds: ["q3"],
        },
      ],
      signalClusters: [
        {
          id: "c1",
          subject: "微积分",
          deck: "曲线积分",
          reason: "条件遗漏",
          signalCategory: "precondition",
          mistakeCount: 3,
          activeMistakeQuestions: 2,
          hintAssistedCount: 1,
          knowledgeLinks: ["格林公式"],
          questionIds: ["q3", "q4"],
          sampleStems: ["计算曲线积分"],
        },
      ],
      transferMetrics: {
        unfamiliarFirstAttempts: 10,
        unfamiliarIndependentCorrect: 7,
        unfamiliarTransferRate: 0.7,
        variantFirstAttempts: 5,
        variantIndependentCorrect: 4,
        variantTransferRate: 0.8,
        hintDependencyRate: 0.2,
      },
      deckWeaknesses: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/practice/insights")) return Response.json(liveSnapshot);
      if (url.includes("/api/practice/signals")) return Response.json(liveSignals);
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<InsightsView practice={makePracticeInput({ source: "vault" })} />);

    await waitFor(() => {
      expect(screen.getByTestId("insights-cards-mastery")).toHaveTextContent("特征值与正交");
    });
    expect(screen.getByTestId("insights-cards-mastery")).toHaveTextContent("12 / 20 已掌握");

    const signalsSection = await screen.findByTestId("insights-signal-weakness");
    expect(signalsSection).toHaveTextContent("解题信号与薄弱前提");
    expect(signalsSection).toHaveTextContent("曲线积分 · 条件遗漏");
    expect(signalsSection).toHaveTextContent("格林公式");
    expect(signalsSection).toHaveTextContent("70%");
    expect(signalsSection).toHaveTextContent("80%");
    expect(signalsSection.querySelectorAll("button")).toHaveLength(0);
  });
});
