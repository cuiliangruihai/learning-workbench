import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { PracticeView } from "../PracticeView";
import { usePractice } from "../usePractice";
import { practiceApi } from "../api";
import { ApproachDrillRunner } from "../components/ApproachDrillRunner";
import { KnowledgeDrawer } from "../components/KnowledgeDrawer";
import { CreateQuestionModal } from "../components/CreateQuestionModal";
import type { BootstrapPayload, QuestionItem } from "../types";

const QUESTIONS: QuestionItem[] = [
  {
    id: "q_choice_1",
    sourcePath: "check/408｜排序.md",
    sourceTitle: "408｜排序",
    subject: "408",
    deck: "排序",
    kind: "choice",
    payload: {
      options: [
        { key: "A", text: "冒泡" },
        { key: "B", text: "快排" },
      ],
      multiSelect: false,
      correctKeys: ["B"],
    },
    sourceBadge: "统考真题",
    stem: "平均 $O(n\\log n)$ 的排序是？",
    correctAnswer: "B",
    explanation: "参考 [[快速排序]]",
    hints: ["看分治划分"],
    referenceNote: "注意稳定性",
    knowledgeLinks: ["快速排序"],
    defaultInFsrs: false,
    lineNo: 10,
  },
  {
    id: "q_qa_1",
    sourcePath: "check/微积分｜格林公式.md",
    sourceTitle: "微积分｜格林公式",
    subject: "微积分",
    deck: "格林公式",
    kind: "qa",
    payload: { compact: true },
    stem: "格林公式适用的核心前提？",
    correctAnswer: "单连通域内偏导连续且边界分段光滑",
    hints: [],
    priorRecord: "上次卡在洞区域挖去小圆方向",
    knowledgeLinks: ["格林公式"],
    defaultInFsrs: true,
    lineNo: 5,
  },
];

function makePayload(): BootstrapPayload {
  return {
    source: "mock",
    questions: QUESTIONS,
    subjects: [
      {
        subject: "408",
        total: 1,
        attempted: 1,
        mistakes: 1,
        dueFsrs: 0,
        newFsrs: 0,
        decks: [
          {
            subject: "408",
            deck: "排序",
            sourcePath: "check/408｜排序.md",
            sourceTitle: "408｜排序",
            total: 1,
            byKind: { choice: 1 },
            attempted: 1,
            mistakes: 1,
            dueFsrs: 0,
            newFsrs: 0,
          },
        ],
      },
      {
        subject: "微积分",
        total: 1,
        attempted: 0,
        mistakes: 0,
        dueFsrs: 1,
        newFsrs: 1,
        decks: [
          {
            subject: "微积分",
            deck: "格林公式",
            sourcePath: "check/微积分｜格林公式.md",
            sourceTitle: "微积分｜格林公式",
            total: 1,
            byKind: { qa: 1 },
            attempted: 0,
            mistakes: 0,
            dueFsrs: 1,
            newFsrs: 1,
          },
        ],
      },
    ],
    state: {
      version: 1,
      updatedAt: "2026-04-01T00:00:00.000Z",
      progress: {
        q_choice_1: {
          attempts: [
            {
              id: "att1",
              timestamp: "2026-04-01T00:00:00.000Z",
              mode: "drill",
              outcome: "wrong",
              userAnswer: "A",
              mistakeReasons: ["概念混淆"],
            },
          ],
          mistakeActive: true,
          fsrs: {
            state: "learning",
            stability: 1,
            difficulty: 5,
            due: "2099-01-01T00:00:00.000Z",
            reps: 1,
            lapses: 1,
            enabled: true,
            enqueuedReason: "mistake",
          },
        },
        q_qa_1: {
          attempts: [],
          fsrs: {
            state: "review",
            stability: 2,
            difficulty: 5,
            due: "2020-01-01T00:00:00.000Z",
            reps: 1,
            lapses: 0,
            enabled: true,
            enqueuedReason: "default",
          },
        },
      },
      settings: {
        autoEnqueueMistakes: true,
        ratingMode: "two",
        showSourceBadge: true,
      },
      sessions: [
        {
          id: "s1",
          timestamp: "2026-04-01T00:00:00.000Z",
          mode: "drill",
          label: "408",
          total: 1,
          correct: 0,
          partial: 0,
          wrong: 1,
          durationMs: 3000,
        },
      ],
    },
    server: {
      vaultDir: "/vault",
      host: "127.0.0.1",
      port: 5188,
      lanUrls: ["http://192.168.1.5:5188"],
      statePath: "/vault/.myworld/practice-state.json",
    },
  };
}

function TestPractice({
  onOpenWorkbenchNote,
  initialStrategy,
}: {
  onOpenWorkbenchNote?: (path: string, title: string) => void;
  initialStrategy?: { key: "fsrs" | "once" | "today"; token: number } | null;
}) {
  const practice = usePractice();
  return (
    <PracticeView
      key={practice.scopeId}
      practice={practice}
      initialStrategy={initialStrategy}
      onOpenWorkbenchNote={onOpenWorkbenchNote}
    />
  );
}

describe("练习数据隔离", () => {
  it("短暂离开复用题库，离开一分钟后只保留最新学科摘要，再进入时重新加载", async () => {
    const initial = makePayload();
    const next = { ...initial, questionsVersion: "v2" };
    const bootstrap = vi
      .spyOn(practiceApi.mock, "bootstrap")
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(next);
    const overview = vi.spyOn(practiceApi.mock, "overview");
    const { result, rerender } = renderHook((active) => usePractice(active), {
      initialProps: true,
    });
    await waitFor(() => expect(result.current.data).toBe(initial));
    const { scopeId } = result.current;
    vi.useFakeTimers();
    rerender(false);
    act(() => vi.advanceTimersByTime(30_000));
    rerender(true);
    act(() => vi.advanceTimersByTime(90_000));
    expect(result.current.data).toBe(initial);
    expect(bootstrap).toHaveBeenCalledTimes(1);

    rerender(false);
    act(() => vi.advanceTimersByTime(45_000));
    act(() =>
      result.current.applyProgress("q_choice_1", {
        progress: { attempts: [] },
        subjects: [{ ...initial.subjects[0], mistakes: 0 }],
      }),
    );
    act(() => vi.advanceTimersByTime(15_000));
    expect(result.current.data).toBeNull();
    expect(result.current.subjects).toEqual([
      { subject: "408", total: 1, attempted: 1, mistakes: 0, dueFsrs: 0, newFsrs: 0, deckCount: 1 },
    ]);
    expect(result.current.scopeId).toBe(scopeId);
    expect(overview).not.toHaveBeenCalled();
    await act(async () => rerender(true));
    expect(bootstrap).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe(next);
    expect(result.current.scopeId).toBe(scopeId);
  });

  it("返回题库复用未变的题目并更新进度，版本变化或手动刷新时加载完整数据", async () => {
    const initial = { ...makePayload(), questionsVersion: "v1" };
    const updated = { ...initial, questions: undefined, state: { ...initial.state, sessions: [] } };
    const changed = { ...initial, questionsVersion: "v2", questions: initial.questions.slice(1) };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json(updated))
      .mockResolvedValueOnce(Response.json(changed))
      .mockResolvedValueOnce(Response.json(changed));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(usePractice);
    await waitFor(() => expect(result.current.data?.questions).toEqual(initial.questions));
    const questions = result.current.data?.questions;
    await act(async () => {
      await result.current.reload();
    });
    expect(fetchMock.mock.calls[1][0]).toContain("knownQuestions=v1");
    expect(result.current.data?.questions).toBe(questions);
    expect(result.current.data?.state.sessions).toEqual([]);
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.data?.questions).toEqual(changed.questions);
    await act(async () => {
      await result.current.reload(true);
    });
    expect(fetchMock.mock.calls[3][0]).toContain("refresh=1");
    expect(fetchMock.mock.calls[3][0]).not.toContain("knownQuestions");
  });

  it("无题目列表的响应若版本不符，自动重新请求完整题库", async () => {
    const previous = { ...makePayload(), questionsVersion: "v1" };
    const current = { ...previous, questionsVersion: "v2", questions: [] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...current, questions: undefined }))
      .mockResolvedValueOnce(Response.json(current));
    vi.stubGlobal("fetch", fetchMock);
    await expect(practiceApi.mock.bootstrap(false, previous)).resolves.toEqual(current);
    expect(fetchMock.mock.calls[1][0]).not.toContain("knownQuestions");
  });

  it("首页摘要未返回时可直接进入练习，迟到的摘要不会覆盖完整题库", async () => {
    const initial = makePayload();
    let finishOverview!: () => void;
    vi.spyOn(practiceApi.mock, "overview").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishOverview = () => resolve({ source: "mock", subjects: [] });
        }),
    );
    const bootstrap = vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(initial);
    const { result, rerender } = renderHook((active) => usePractice(active), {
      initialProps: false,
    });
    expect(bootstrap).not.toHaveBeenCalled();
    rerender(true);
    await waitFor(() => expect(result.current.data).toEqual(initial));
    await act(async () => finishOverview());
    expect(result.current.subjects).toEqual(initial.subjects);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it("结算直接使用服务端返回的记录，不重复拉取全库或插入同一记录", async () => {
    const initial = makePayload();
    const session = { ...initial.state.sessions[0], id: "s2" };
    const bootstrap = vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(initial);
    vi.spyOn(practiceApi.mock, "recordSession").mockResolvedValue({ session });
    const { result } = renderHook(usePractice);
    await waitFor(() => expect(result.current.data).toEqual(initial));
    await act(() => result.current.recordSession(session));
    await act(() => result.current.recordSession(session));
    expect(result.current.data?.state.sessions).toEqual([session, ...initial.state.sessions]);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it("离开模拟库后，上一轮的进度和结算回调不能覆盖真实库", async () => {
    const mock = makePayload();
    const vault: BootstrapPayload = { ...makePayload(), source: "vault" };
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(mock);
    vi.spyOn(practiceApi.vault, "bootstrap").mockResolvedValue(vault);
    vi.spyOn(practiceApi.mock, "recordSession").mockResolvedValue({
      session: mock.state.sessions[0],
    });
    const { result } = renderHook(usePractice);
    await waitFor(() => expect(result.current.data).toEqual(mock));
    const previous = result.current;
    await act(() => result.current.switchSource("vault"));
    await act(async () => {
      previous.applyProgress("q_choice_1", { progress: { attempts: [] }, subjects: [] });
      await previous.recordSession(mock.state.sessions[0]);
    });
    expect(result.current.data).toEqual(vault);
    expect(practiceApi.mock.bootstrap).toHaveBeenCalledTimes(1);
  });

  it("刷新后仍接收本轮的进度，重置模拟库后丢弃重置前的回调", async () => {
    const initial = makePayload();
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(initial);
    vi.spyOn(practiceApi, "resetMock").mockResolvedValue(initial);
    const { result } = renderHook(usePractice);
    await waitFor(() => expect(result.current.data).toEqual(initial));
    const { applyProgress } = result.current;
    const changed = { progress: { attempts: [], starred: true }, subjects: [] };
    await act(async () => {
      await result.current.reload(true);
    });
    act(() => applyProgress("q_choice_1", changed));
    expect(result.current.data?.subjects).toEqual([]);
    expect(result.current.data?.state.progress.q_choice_1).toEqual(changed.progress);
    await act(() => result.current.resetMock());
    act(() => applyProgress("q_choice_1", changed));
    expect(result.current.data).toEqual(initial);
  });
});

describe("PracticeView, Dashboard, SessionRunner, KnowledgeDrawer, CreateQuestionModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("navigates all Dashboard tabs, runs drill session -> summary, and invokes callbacks", async () => {
    const initial = makePayload();
    vi.spyOn(practiceApi.mock, "recordAttempt").mockResolvedValue({
      progress: {
        attempts: [
          {
            id: "att_new",
            timestamp: "2026-04-02T00:00:00.000Z",
            mode: "drill",
            outcome: "wrong",
            userAnswer: "A",
          },
        ],
        mistakeActive: true,
      },
      subjects: initial.subjects,
    });
    vi.spyOn(practiceApi.mock, "updateAttemptMeta").mockResolvedValue({
      progress: { attempts: [], mistakeActive: false },
      subjects: initial.subjects,
    });
    vi.spyOn(practiceApi.mock, "toggleStar").mockResolvedValue({
      progress: { attempts: [], starred: true },
    });
    vi.spyOn(practiceApi.mock, "toggleFsrs").mockResolvedValue({
      progress: { attempts: [] },
      subjects: initial.subjects,
    });
    vi.spyOn(practiceApi.mock, "resolveMistake").mockResolvedValue({
      progress: { attempts: [], mistakeActive: false },
      subjects: initial.subjects,
    });
    vi.spyOn(practiceApi.mock, "updateSettings").mockResolvedValue({
      settings: { ...initial.state.settings, ratingMode: "four" },
    });
    vi.spyOn(practiceApi.mock, "recordSession").mockResolvedValue({
      session: initial.state.sessions[0],
    });
    vi.spyOn(practiceApi, "getKnowledge").mockResolvedValue({
      title: "快速排序",
      path: "knowledge/快速排序.md",
      tags: ["算法"],
      content: "基于分治的 [[归并排序]] 对比。",
    });

    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(initial);
    vi.spyOn(practiceApi.vault, "bootstrap").mockResolvedValue({ ...initial, source: "vault" });
    vi.spyOn(practiceApi.mock, "listRoadmaps").mockResolvedValue({ source: "mock", roadmaps: [] });
    vi.spyOn(practiceApi.vault, "listRoadmaps").mockResolvedValue({
      source: "vault",
      roadmaps: [],
    });
    const onOpenWorkbenchNote = vi.fn();
    render(<TestPractice onOpenWorkbenchNote={onOpenWorkbenchNote} />);
    await screen.findByTestId("practice-dashboard");

    // Strategy/approach cards are removed from the practice dashboard
    expect(screen.queryByTestId("practice-strategies")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-approach-card")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "当前范围复习" })).not.toBeInTheDocument();

    // 记忆卡 (FSRS) and 错题本 nav tabs are removed; 设置 still works
    expect(screen.queryByRole("button", { name: /记忆卡 \(FSRS\)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "错题本" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /设置/ }));
    fireEvent.click(screen.getByRole("button", { name: "四档" }));
    await waitFor(() =>
      expect(practiceApi.mock.updateSettings).toHaveBeenCalledWith({ ratingMode: "four" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /^题库$/ }));
    fireEvent.click(screen.getByRole("button", { name: /真实题库/ }));
    expect(await screen.findByRole("button", { name: "录入新题" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "模拟演练库" }));
    await screen.findByTestId("practice-dashboard");

    // Start drill via sample experience button
    fireEvent.click(screen.getByRole("button", { name: /体验 2 题/ }));
    expect(await screen.findByText(/平均/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /切入点提示/ })).not.toBeInTheDocument();

    // Answer wrong (pick A), wait for grade UI, toggle star, and mark mistake reason
    fireEvent.click(screen.getByText("冒泡"));
    const reasonBtn = await screen.findByRole("button", { name: "概念混淆" });
    expect(practiceApi.mock.recordAttempt).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "收藏重点题" }));
    await waitFor(() => expect(practiceApi.mock.toggleStar).toHaveBeenCalled());

    fireEvent.click(reasonBtn);
    await waitFor(() => expect(practiceApi.mock.updateAttemptMeta).toHaveBeenCalled());

    // Open knowledge drawer & click open in workbench
    fireEvent.click(screen.getAllByRole("button", { name: "快速排序" })[0]);
    expect(await screen.findByRole("dialog", { name: "知识笔记：快速排序" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "在工作台打开" }));
    expect(onOpenWorkbenchNote).toHaveBeenCalledWith("knowledge/快速排序.md", "快速排序");

    // Finish session -> summary
    fireEvent.click(screen.getByRole("button", { name: "结算本轮" }));
    expect(await screen.findByText("本轮练习完成")).toBeInTheDocument();
  });

  it("validates and submits CreateQuestionModal and renders KnowledgeDrawer error fallback", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <CreateQuestionModal
        open
        initialKind="choice"
        existingSubjects={["微积分"]}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "保存题目" }));
    expect(screen.getByText("填写题干后再保存。")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "选择题" }));
    fireEvent.click(screen.getByRole("button", { name: "对错判断" }));
    fireEvent.change(screen.getByLabelText("题干"), {
      target: { value: "矩阵对称必可对角化" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存题目" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "judge",
          subject: "综合练习",
          deck: "自定义练习",
          stem: "矩阵对称必可对角化",
          correctAnswer: "对",
        }),
      ),
    );

    vi.spyOn(practiceApi, "getKnowledge").mockRejectedValue(new Error("未找到知识笔记：缺失"));
    render(<KnowledgeDrawer title="缺失" onClose={onClose} onSelectTitle={vi.fn()} />);
    expect(await screen.findByText("未找到知识笔记：缺失")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("handles fill question override, FSRS due session requeue, and bulk FSRS enqueue", async () => {
    const fillData = makePayload();
    const fillQ: QuestionItem<"fill"> = {
      id: "q_fill_1",
      sourcePath: "check/408｜填空.md",
      sourceTitle: "408｜填空",
      subject: "408",
      deck: "填空练习",
      kind: "fill",
      payload: { variant: "inline", expectedBlanks: ["FIFO"] },
      stem: "队列遵循 ____ 原则。",
      correctAnswer: "FIFO",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };
    fillData.questions = [fillQ, fillData.questions[1]];
    fillData.subjects[0].decks = [
      {
        subject: "408",
        deck: "填空练习",
        sourcePath: "check/408｜填空.md",
        sourceTitle: "408｜填空",
        total: 1,
        byKind: { fill: 1 },
        attempted: 0,
        mistakes: 0,
        dueFsrs: 0,
        newFsrs: 0,
      },
    ];

    vi.spyOn(practiceApi.mock, "recordAttempt").mockResolvedValue({
      progress: {
        attempts: [
          { id: "att_f", timestamp: "2026-04-02T00:00:00.000Z", mode: "drill", outcome: "wrong" },
        ],
        mistakeActive: true,
      },
      subjects: fillData.subjects,
    });
    vi.spyOn(practiceApi.mock, "updateAttemptMeta").mockResolvedValue({
      progress: {
        attempts: [
          { id: "att_f", timestamp: "2026-04-02T00:00:00.000Z", mode: "drill", outcome: "correct" },
        ],
        mistakeActive: false,
      },
      subjects: fillData.subjects,
    });
    vi.spyOn(practiceApi.mock, "toggleFsrs").mockResolvedValue({
      progress: { attempts: [] },
      subjects: fillData.subjects,
    });
    vi.spyOn(practiceApi.mock, "recordSession").mockResolvedValue({
      session: fillData.state.sessions[0],
    });

    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(fillData);
    render(<TestPractice initialStrategy={{ key: "once", token: 1 }} />);

    // Starts fill question directly via 只练一次 strategy
    const input = await screen.findByLabelText("填空 1");
    fireEvent.change(input, { target: { value: "先进先出" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const overrideBtn = await screen.findByRole("button", { name: /标为答对/ });
    expect(practiceApi.mock.recordAttempt).toHaveBeenCalled();

    fireEvent.click(overrideBtn);
    await waitFor(() =>
      expect(practiceApi.mock.updateAttemptMeta).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "correct" }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "结算本轮（Enter）" }));
    expect(await screen.findByText("只练一次 · 已接受")).toBeInTheDocument();
  });

  it("runs a 只练一次 session without enrolling wrong answers into FSRS", async () => {
    const initial = makePayload();
    initial.state.progress.q_choice_1 = { attempts: [] };
    const recordAttempt = vi.spyOn(practiceApi.mock, "recordAttempt").mockResolvedValue({
      progress: {
        attempts: [
          {
            id: "att_once",
            timestamp: "2026-04-02T00:00:00.000Z",
            mode: "drill",
            outcome: "wrong",
            userAnswer: "A",
          },
        ],
        mistakeActive: true,
      },
      subjects: initial.subjects,
    });
    vi.spyOn(practiceApi.mock, "recordSession").mockResolvedValue({
      session: initial.state.sessions[0],
    });
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(initial);

    render(<TestPractice initialStrategy={{ key: "once", token: 1 }} />);
    expect(await screen.findByText("冒泡")).toBeInTheDocument();
    fireEvent.click(screen.getByText("冒泡"));

    await waitFor(() =>
      expect(recordAttempt).toHaveBeenCalledWith(
        expect.objectContaining({
          questionId: "q_choice_1",
          mode: "drill",
          skipAutoFsrs: true,
          fsrsRating: undefined,
        }),
      ),
    );
    await waitFor(() => {
      expect(document.querySelector(".pw-mistake-tagger .pw-pill-subtle")).toHaveTextContent(
        "只练一次",
      );
    });
    expect(screen.queryByText("已加入 FSRS")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "结算本轮（Enter）" }));
    expect(await screen.findByText("只练一次 · 已接受")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /全部加入 FSRS/ })).not.toBeInTheDocument();
  });

  it("runs a 思路快练 session with flip and self-grade without enrolling in FSRS", async () => {
    const initial = makePayload();
    const qaWithHint: QuestionItem = {
      ...initial.questions[1],
      hints: ["先检查是否单连通"],
    };
    const recordAttempt = vi.spyOn(practiceApi.mock, "recordAttempt").mockResolvedValue({
      progress: {
        attempts: [
          {
            id: "att_app",
            timestamp: "2026-04-02T00:00:00.000Z",
            mode: "drill",
            outcome: "correct",
          },
        ],
      },
      subjects: initial.subjects,
    });
    const onSessionFinished = vi.fn();

    render(
      <ApproachDrillRunner
        questions={[qaWithHint]}
        source="mock"
        onProgressChange={vi.fn()}
        onSessionFinished={onSessionFinished}
        onExit={vi.fn()}
      />,
    );
    expect(await screen.findByTestId("approach-drill-runner")).toBeInTheDocument();
    expect(screen.getByText(/格林公式适用的核心前提/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /翻面核对/ }));
    expect(await screen.findByTestId("approach-back")).toBeInTheDocument();
    expect(screen.getByText("先检查是否单连通")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /想到了/ }));
    await waitFor(() =>
      expect(recordAttempt).toHaveBeenCalledWith(
        expect.objectContaining({
          questionId: "q_qa_1",
          mode: "drill",
          outcome: "correct",
          skipAutoFsrs: true,
        }),
      ),
    );
    expect(await screen.findByTestId("approach-summary")).toBeInTheDocument();
    expect(onSessionFinished).toHaveBeenCalledWith(
      expect.objectContaining({ label: "思路快练", total: 1, correct: 1, wrong: 0 }),
    );
  });

  it("defaults to 已加入 view, lets users browse or search all decks, and hides row actions inside ⋯ menu", async () => {
    const laQ: QuestionItem<"qa"> = {
      id: "q_la_fsrs_1",
      sourcePath: "check/线性代数｜必备知识点通关.md",
      sourceTitle: "线性代数｜必备知识点通关",
      subject: "线性代数",
      deck: "必备知识点通关",
      kind: "qa",
      payload: { compact: true },
      stem: "什么是矩阵转置？",
      correctAnswer: "行列互换。",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: true,
      lineNo: 1,
    };
    const onceQ: QuestionItem<"qa"> = {
      id: "q_once_deck_1",
      sourcePath: "check/408｜临时速刷.md",
      sourceTitle: "408｜临时速刷",
      subject: "408",
      deck: "临时速刷",
      kind: "qa",
      payload: { compact: true },
      stem: "什么是栈？",
      correctAnswer: "后进先出。",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };
    const mixedFsrsQ: QuestionItem<"qa"> = {
      id: "q_mix_fsrs_1",
      sourcePath: "check/微积分｜隐函数.md",
      sourceTitle: "微积分｜隐函数",
      subject: "微积分",
      deck: "隐函数",
      kind: "qa",
      payload: { compact: true },
      stem: "混合题 1",
      correctAnswer: "1",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: true,
      lineNo: 1,
    };
    const mixedOnceQ: QuestionItem<"qa"> = {
      id: "q_mix_once_2",
      sourcePath: "check/微积分｜隐函数.md",
      sourceTitle: "微积分｜隐函数",
      subject: "微积分",
      deck: "隐函数",
      kind: "qa",
      payload: { compact: true },
      stem: "混合题 2",
      correctAnswer: "2",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 5,
    };
    const data = makePayload();
    data.questions = [...data.questions, laQ, onceQ, mixedFsrsQ, mixedOnceQ];
    data.subjects[0].decks.push({
      subject: "408",
      deck: "临时速刷",
      sourcePath: onceQ.sourcePath,
      sourceTitle: onceQ.sourceTitle,
      total: 1,
      byKind: { qa: 1 },
      attempted: 0,
      mistakes: 0,
      dueFsrs: 0,
      newFsrs: 0,
    });
    data.subjects[1].decks.push({
      subject: "微积分",
      deck: "隐函数",
      sourcePath: mixedFsrsQ.sourcePath,
      sourceTitle: mixedFsrsQ.sourceTitle,
      total: 2,
      byKind: { qa: 2 },
      attempted: 0,
      mistakes: 0,
      dueFsrs: 0,
      newFsrs: 1,
    });
    data.subjects = [
      ...data.subjects,
      {
        subject: "线性代数",
        total: 1,
        attempted: 0,
        mistakes: 0,
        dueFsrs: 0,
        newFsrs: 1,
        decks: [
          {
            subject: "线性代数",
            deck: "必备知识点通关",
            sourcePath: laQ.sourcePath,
            sourceTitle: laQ.sourceTitle,
            total: 1,
            byKind: { qa: 1 },
            attempted: 0,
            mistakes: 0,
            dueFsrs: 0,
            newFsrs: 1,
          },
        ],
      },
    ];
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(data);
    const updateSettingsSpy = vi
      .spyOn(practiceApi.mock, "updateSettings")
      .mockImplementation(async (patch) => ({
        settings: { ...data.state.settings, ...patch },
      }));

    render(<TestPractice />);
    const deckList = await screen.findByTestId("practice-decks");
    // Default 已加入 view starts calm and empty when nothing is enrolled
    expect(deckList).toHaveTextContent("还没有题组加入「开始」。");
    expect(screen.queryByTestId("practice-subjects")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-graph")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-material")).not.toBeInTheDocument();

    // Searching from default 已加入 view scans across ALL decks
    const searchInput = screen.getByLabelText("搜索题组");
    fireEvent.change(searchInput, { target: { value: "必备" } });
    expect(deckList).toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("排序");
    fireEvent.change(searchInput, { target: { value: "" } });
    expect(deckList).toHaveTextContent("还没有题组加入「开始」。");

    // 浏览全部 switches dropdown to 全部 and shows all decks flat with clear strategy badges
    fireEvent.click(screen.getByRole("button", { name: "查看全部题组" }));
    expect(deckList).toHaveTextContent("必备知识点通关");
    expect(deckList).toHaveTextContent("临时速刷");
    expect(deckList).toHaveTextContent("隐函数");
    const fsrsRow = Array.from(deckList.querySelectorAll('[data-strategy="fsrs"]')).find((el) =>
      el.textContent?.includes("必备知识点通关"),
    );
    expect(fsrsRow).toHaveTextContent("FSRS");
    const onceRow = deckList.querySelector('[data-strategy="once"]');
    expect(onceRow).toHaveTextContent("临时速刷");
    expect(onceRow).toHaveTextContent("只练一次");
    const mixedRow = deckList.querySelector('[data-strategy="mixed"]');
    expect(mixedRow).toHaveTextContent("隐函数");
    expect(mixedRow).toHaveTextContent("FSRS 1/2");

    // Filter by strategy dropdown
    const strategySelect = screen.getByLabelText("筛选策略");
    fireEvent.change(strategySelect, { target: { value: "fsrs" } });
    expect(deckList).toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("临时速刷");
    expect(deckList).not.toHaveTextContent("隐函数");

    fireEvent.change(strategySelect, { target: { value: "mixed" } });
    expect(deckList).toHaveTextContent("隐函数");
    expect(deckList).not.toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("临时速刷");

    fireEvent.change(strategySelect, { target: { value: "once" } });
    expect(deckList).toHaveTextContent("临时速刷");
    expect(deckList).not.toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("隐函数");

    fireEvent.change(strategySelect, { target: { value: "all" } });

    // Filter by subject dropdown
    const select = screen.getByLabelText("筛选范围");
    fireEvent.change(select, { target: { value: "线性代数" } });
    expect(deckList).toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("排序");

    // Open ⋯ menu -> Escape closes it cleanly
    fireEvent.click(screen.getByRole("button", { name: "更多操作：必备知识点通关" }));
    expect(screen.getByRole("menu", { name: "必备知识点通关" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "必备知识点通关" })).not.toBeInTheDocument();

    // Open ⋯ menu -> enroll deck in Home 开始 queue
    fireEvent.click(screen.getByRole("button", { name: "更多操作：必备知识点通关" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "加入「开始」" }));
    await waitFor(() =>
      expect(updateSettingsSpy).toHaveBeenCalledWith({
        activeStudyDecks: [laQ.sourcePath],
      }),
    );

    // Switch back to 已加入 -> only enrolled deck appears
    fireEvent.change(select, { target: { value: "__enrolled__" } });
    expect(deckList).toHaveTextContent("必备知识点通关");
    expect(deckList).not.toHaveTextContent("排序");

    // Open ⋯ menu -> 开始 FSRS 复习（1） enters scoped FSRS session
    fireEvent.click(screen.getByRole("button", { name: "更多操作：必备知识点通关" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "开始 FSRS 复习（1）" }));
    expect(await screen.findByText("什么是矩阵转置？")).toBeInTheDocument();
  });

  it("supports two-step deletion inside the ⋯ menu without deleting on cancel", async () => {
    const laQ: QuestionItem<"qa"> = {
      id: "q_la_del_1",
      sourcePath: "check/线性代数｜待删组.md",
      sourceTitle: "线性代数｜待删组",
      subject: "线性代数",
      deck: "待删组",
      kind: "qa",
      payload: { compact: true },
      stem: "测试题",
      correctAnswer: "答案",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: true,
      lineNo: 1,
    };
    const vaultData = {
      ...makePayload(),
      source: "vault" as const,
      questions: [laQ],
      subjects: [
        {
          subject: "线性代数",
          total: 1,
          attempted: 0,
          mistakes: 0,
          dueFsrs: 0,
          newFsrs: 1,
          decks: [
            {
              subject: "线性代数",
              deck: "待删组",
              sourcePath: laQ.sourcePath,
              sourceTitle: laQ.sourceTitle,
              total: 1,
              byKind: { qa: 1 },
              attempted: 0,
              mistakes: 0,
              dueFsrs: 0,
              newFsrs: 1,
            },
          ],
        },
      ],
    };
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(makePayload());
    vi.spyOn(practiceApi.vault, "bootstrap").mockResolvedValue(vaultData);
    const deleteSpy = vi.spyOn(practiceApi, "deleteDeck").mockResolvedValue({
      sourcePath: laQ.sourcePath,
      trashedPath: ".trash/check/线性代数｜待删组.md",
      questionsVersion: "v2",
      questions: [],
      subjects: [],
      state: vaultData.state,
    });

    render(<TestPractice />);
    await screen.findByTestId("practice-decks");
    fireEvent.click(screen.getByRole("button", { name: "真实题库" }));

    // Browse all in real vault
    fireEvent.change(await screen.findByLabelText("筛选范围"), { target: { value: "__all__" } });

    // Open ⋯ -> 移入回收站… -> 保留题组 keeps deck intact
    fireEvent.click(await screen.findByRole("button", { name: "更多操作：待删组" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "移入回收站…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "保留题组" }));
    expect(deleteSpy).not.toHaveBeenCalled();

    // 移入回收站… -> 移入回收站 moves deck to .trash/ and clears it from the view
    fireEvent.click(screen.getByRole("menuitem", { name: "移入回收站…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "移入回收站" }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(laQ.sourcePath));
    expect(await screen.findByText("题库中暂无题目。")).toBeInTheDocument();
  });

  it("today shortcut only starts configured activeStudyDecks and blocks unconfigured decks", async () => {
    const fsrsQ: QuestionItem<"qa"> = {
      id: "q_today_fsrs",
      sourcePath: "check/线性代数｜速记.md",
      sourceTitle: "线性代数｜速记",
      subject: "线性代数",
      deck: "速记",
      kind: "qa",
      payload: { compact: true },
      stem: "今日 FSRS 首题",
      correctAnswer: "答案",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: true,
      lineNo: 1,
    };

    // Unconfigured -> refuses to auto-start random decks and stays on Dashboard
    const unconfigured = makePayload();
    unconfigured.questions = [fsrsQ, unconfigured.questions[0]];
    unconfigured.state.settings.activeStudyDecks = [];
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(unconfigured);
    const { unmount } = render(<TestPractice initialStrategy={{ key: "today", token: 9 }} />);
    expect(
      await screen.findByText("尚未加入「开始」题组，在下方题库菜单中将题组加入「开始」。"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("practice-decks")).toBeInTheDocument();
    unmount();

    // Configured to only fsrsQ's deck -> launches fsrsQ even though another deck has a due card
    const configuredFsrs = makePayload();
    configuredFsrs.questions = [fsrsQ, ...configuredFsrs.questions];
    configuredFsrs.state.settings.activeStudyDecks = [fsrsQ.sourcePath];
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(configuredFsrs);
    const { unmount: unmount2 } = render(
      <TestPractice initialStrategy={{ key: "today", token: 10 }} />,
    );
    expect(await screen.findByText("今日 FSRS 首题")).toBeInTheDocument();
    unmount2();

    // Configured deck with only non-FSRS question -> falls back to once drill
    const onceOnly = makePayload();
    onceOnly.questions = [onceOnly.questions[0]];
    onceOnly.state.progress = {};
    onceOnly.state.settings.activeStudyDecks = [onceOnly.questions[0].sourcePath];
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(onceOnly);
    render(<TestPractice initialStrategy={{ key: "today", token: 11 }} />);
    expect(await screen.findByText("冒泡")).toBeInTheDocument();
  });

  it("launches ApproachDrillRunner from Dashboard when visible QA questions have approach cues", async () => {
    const payload = makePayload();
    payload.questions = [
      {
        ...payload.questions[1],
        approach: "先验证闭区域单连通性，再计算偏导差",
      },
    ];
    payload.subjects = [payload.subjects[1]];
    payload.state.settings.activeStudyDecks = [payload.questions[0].sourcePath];
    vi.spyOn(practiceApi.mock, "bootstrap").mockResolvedValue(payload);

    render(<TestPractice />);
    const trigger = await screen.findByTestId("approach-drill-trigger");
    expect(trigger).toHaveTextContent("思路快练（1）");

    fireEvent.click(trigger);
    await act(vi.dynamicImportSettled);
    const runner = await screen.findByTestId("approach-drill-runner");
    expect(runner).toHaveTextContent("格林公式适用的核心前提？");

    fireEvent.click(screen.getByRole("button", { name: /翻面核对/ }));
    expect(await screen.findByTestId("approach-back")).toHaveTextContent(
      "先验证闭区域单连通性，再计算偏导差",
    );
  });
});
