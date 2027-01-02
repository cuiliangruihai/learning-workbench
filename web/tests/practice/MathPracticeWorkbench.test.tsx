import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SessionRunner, type ActiveSession } from "@/practice/components/SessionRunner";
import {
  clearInkSnapshotCache,
  InkSnapshotPreview,
} from "@/practice/components/InkSnapshotPreview";
import {
  createEmptyInkDocument,
  resetInkStorageForTests,
  saveLocalInkDraft,
  type InkDocumentV1,
  type InkStroke,
} from "@/practice/ink";
import type { PracticeSettings, QuestionItem } from "@/practice/types";

function makeCanvasMock() {
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    lineWidth: 1,
    strokeStyle: "#000",
    fillStyle: "#000",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,MOCK");
}

function makePointer(
  type: string,
  opts: {
    clientX: number;
    clientY: number;
    pointerId?: number;
    pointerType?: string;
    pressure?: number;
    button?: number;
    buttons?: number;
    shiftKey?: boolean;
  },
): PointerEvent {
  const ev = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX,
    clientY: opts.clientY,
    pointerId: opts.pointerId ?? 1,
    pointerType: opts.pointerType ?? "pen",
    button: opts.button ?? 0,
    buttons: opts.buttons ?? (type === "pointerup" ? 0 : 1),
    shiftKey: opts.shiftKey ?? false,
  });
  Object.defineProperty(ev, "pressure", {
    value: opts.pressure ?? (type === "pointerup" ? 0 : 0.65),
    configurable: true,
  });
  Object.defineProperty(ev, "getCoalescedEvents", { value: () => [] });
  Object.defineProperty(ev, "getPredictedEvents", { value: () => [] });
  return ev;
}

function drawPenStroke(
  stage: HTMLElement,
  points: Array<[number, number, number?]>,
  extra: {
    pointerType?: string;
    pointerId?: number;
    button?: number;
    buttons?: number;
    shiftKey?: boolean;
  } = {},
) {
  const [x0, y0, p0 = 0.65] = points[0];
  act(() => {
    stage.dispatchEvent(
      makePointer("pointerdown", {
        clientX: x0,
        clientY: y0,
        pointerType: extra.pointerType ?? "pen",
        pointerId: extra.pointerId ?? 1,
        pressure: p0,
        button: extra.button,
        buttons: extra.buttons,
        shiftKey: extra.shiftKey,
      }),
    );
    for (let i = 1; i < points.length; i++) {
      const [x, y, p = 0.65] = points[i];
      stage.dispatchEvent(
        makePointer("pointermove", {
          clientX: x,
          clientY: y,
          pointerType: extra.pointerType ?? "pen",
          pointerId: extra.pointerId ?? 1,
          pressure: p,
          buttons: extra.buttons,
          shiftKey: extra.shiftKey,
        }),
      );
    }
    const [xl, yl] = points[points.length - 1];
    stage.dispatchEvent(
      makePointer("pointerup", {
        clientX: xl,
        clientY: yl,
        pointerType: extra.pointerType ?? "pen",
        pointerId: extra.pointerId ?? 1,
        button: extra.button,
        buttons: 0,
        shiftKey: extra.shiftKey,
      }),
    );
  });
}

const DEFAULT_SETTINGS: PracticeSettings = {
  autoEnqueueMistakes: true,
  ratingMode: "two",
  showSourceBadge: true,
  handedness: "right",
  penOnlyMode: "auto",
  barrelAction: "eraser",
  defaultPaper: "dot",
  inkStabilizer: "smooth",
  inkSheetMode: "physical",
  tabletPxPerMm: 0,
  tabletOrientation: "portrait",
  tabletPortraitRotation: 90,
  otdAutoLock: true,
  otdOffsetY: 0,
  inkStemOnPaper: true,
  splitRatio: 0.32,
};

function makeSampleQuestions(): QuestionItem[] {
  return [
    {
      id: "math_choice_1",
      sourcePath: "mock/math_choice.md",
      sourceTitle: "极限与连续",
      subject: "考研数学一",
      deck: "高数 · 极限与连续",
      kind: "choice",
      payload: {
        options: [
          { key: "A", text: "$\\lim_{x\\to 0}\\frac{f(1-\\cos x)}{x^2}$" },
          { key: "B", text: "$\\lim_{x\\to 0}\\frac{f(x^3)}{x^3}$" },
        ],
        multiSelect: false,
        correctKeys: ["B"],
      },
      stem: "下列条件中能推出 $f(x)$ 在 $x=0$ 可导的是（ ）。",
      correctAnswer: "B",
      hints: ["尝试用 $f(x)=|x|$ 排除干扰项。"],
      knowledgeLinks: ["极限与连续性"],
      defaultInFsrs: false,
      lineNo: 1,
    },
    {
      id: "math_fill_1",
      sourcePath: "mock/math_fill.md",
      sourceTitle: "多元微积分",
      subject: "考研数学一",
      deck: "高数 · 多元微积分",
      kind: "fill",
      payload: {
        variant: "inline",
        expectedBlanks: ["x", "(e-1)/2"],
      },
      stem: "交换累次积分 $\\int_0^1 dy \\int_y^1 e^{x^2} dx$ 次序：上限 `________`，结果 `________`。",
      correctAnswer: "`x`、`(e-1)/2`",
      hints: ["先画出积分区域 $D$。"],
      knowledgeLinks: ["二重积分"],
      defaultInFsrs: false,
      lineNo: 2,
    },
    {
      id: "math_qa_green",
      sourcePath: "mock/math_qa.md",
      sourceTitle: "多元微积分",
      subject: "考研数学一",
      deck: "高数 · 多元微积分",
      kind: "qa",
      payload: {
        preferredWorkspace: "sketch",
        checkpoints: ["识别原点 $(0,0)$ 为奇点", "挖去小圆 $L_r$ 并应用格林公式"],
      },
      stem: "计算闭椭圆上的第二类曲线积分 $\\oint_L \\frac{(x+y)dx-(x-y)dy}{x^2+y^2}$。",
      correctAnswer: "$-2\\pi$",
      hints: ["检查分母 $x^2+y^2$ 是否在原点奇异。", "在原点周围挖去小圆 $L_r$。"],
      knowledgeLinks: ["格林公式"],
      defaultInFsrs: true,
      lineNo: 3,
    },
    {
      id: "math_qa_green_variant",
      sourcePath: "mock/math_qa.md",
      sourceTitle: "多元微积分",
      subject: "考研数学一",
      deck: "高数 · 多元微积分",
      kind: "qa",
      payload: {
        preferredWorkspace: "sketch",
        checkpoints: ["沿圆周参数化求解"],
      },
      stem: "变式检验：计算 $\\oint_{x^2+y^2=9} \\frac{-y\\,dx + x\\,dy}{4x^2+y^2}$。",
      correctAnswer: "$\\pi$",
      hints: ["直接参数化 $x=3\\cos t, y=3\\sin t$。"],
      knowledgeLinks: ["格林公式"],
      defaultInFsrs: false,
      lineNo: 4,
    },
    {
      id: "cs_choice_1",
      sourcePath: "mock/408_os.md",
      sourceTitle: "操作系统",
      subject: "考研 408",
      deck: "操作系统",
      kind: "choice",
      payload: {
        options: [
          { key: "A", text: "运行态 → 就绪态" },
          { key: "C", text: "阻塞态 → 运行态" },
        ],
        multiSelect: false,
        correctKeys: ["C"],
      },
      stem: "下列进程状态转换不可能直接发生的是（ ）。",
      correctAnswer: "C",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 5,
    },
  ];
}

function makeSnapshotDoc(id = "s_snap_1"): InkDocumentV1 {
  const doc = createEmptyInkDocument("dot");
  const stroke: InkStroke = {
    id,
    tool: "pen",
    color: "ink",
    width: 2.5,
    points: [30, 40, 0.6, 120, 80, 0.6],
    bbox: [28, 38, 122, 82],
    createdAt: Date.now(),
  };
  doc.pages[0].strokes.push(stroke);
  return doc;
}

describe("MathPracticeWorkbench integration", () => {
  let attemptRequests: Array<Record<string, unknown>>;
  let draftRequests: Array<Record<string, unknown>>;
  let snapshotDoc: InkDocumentV1 | null;

  beforeEach(() => {
    clearInkSnapshotCache();
    resetInkStorageForTests();
    attemptRequests = [];
    draftRequests = [];
    snapshotDoc = makeSnapshotDoc();
    makeCanvasMock();

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 800, 600),
    );
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.releasePointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
    HTMLElement.prototype.scrollTo = vi.fn();

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(16);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.includes("/api/practice/ink/draft") && (!init?.method || init.method === "GET")) {
          return Response.json({ document: null });
        }
        if (url.includes("/api/practice/ink/draft") && init?.method === "PUT") {
          draftRequests.push(body);
          return Response.json({ ok: true, updatedAt: new Date().toISOString() });
        }
        if (url.includes("/api/practice/ink/snapshot")) {
          return Response.json({ document: snapshotDoc });
        }
        if (url.includes("/api/practice/otd/")) {
          return Response.json({
            supported: true,
            enabled: false,
            available: false,
            daemonRunning: false,
            tablet: null,
            outputMode: null,
            display: null,
            displays: [],
            currentArea: null,
            baselineArea: null,
            locked: false,
            lockedArea: null,
            error: null,
          });
        }
        if (url.includes("/api/practice/attempts")) {
          attemptRequests.push(body);
          const hasInk = Boolean(body.inkDocument);
          return Response.json({
            progress: {
              attempts: [
                {
                  id: "att_new",
                  timestamp: new Date().toISOString(),
                  mode: body.mode,
                  outcome: body.outcome,
                  userAnswer: body.userAnswer,
                  inkSnapshotId: hasInk ? "snap_created_1" : undefined,
                  usedHint: body.usedHint,
                },
              ],
              mistakeActive: body.outcome !== "correct" || Boolean(body.usedHint),
            },
            subjects: [],
          });
        }
        return Response.json({ ok: true, progress: { attempts: [] }, subjects: [] });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderDrill(questions: QuestionItem[]) {
    const onSessionFinished = vi.fn();
    const onProgressChange = vi.fn();
    const session: ActiveSession = { mode: "drill", label: "数学练习", questions };
    const runner = (settings: PracticeSettings) => (
      <SessionRunner
        session={session}
        source="mock"
        allQuestions={questions}
        progressMap={{}}
        settings={settings}
        onProgressChange={onProgressChange}
        onSessionFinished={onSessionFinished}
        onExit={vi.fn()}
        onStartRetryMistakes={vi.fn()}
        onOpenKnowledge={vi.fn()}
      />
    );
    const view = render(runner(DEFAULT_SETTINGS));
    return {
      onSessionFinished,
      updateSettings: (patch: Partial<PracticeSettings>) =>
        view.rerender(runner({ ...DEFAULT_SETTINGS, ...patch })),
    };
  }

  it("复用近期六份笔迹快照，淘汰后按需重新读取", async () => {
    const preview = async (id: string) => {
      const { unmount } = render(<InkSnapshotPreview source="mock" snapshotId={id} />);
      await screen.findByLabelText("演草快照");
      unmount();
    };
    for (let i = 0; i < 6; i++) await preview(String(i));
    await preview("0");
    expect(fetch).toHaveBeenCalledTimes(6);
    await preview("6");
    await preview("0");
    expect(fetch).toHaveBeenCalledTimes(7);
    await preview("1");
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it("按住工具键可切换临时工具，失焦和切题会释放临时工具", () => {
    const [choice, fill] = makeSampleQuestions();
    renderDrill([choice, fill]);
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByText("抓手平移")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /切入点提示/ })).not.toBeInTheDocument();
    fireEvent.blur(window);
    expect(screen.queryByText("抓手平移")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Shift" });
    expect(screen.getByText("直线标尺")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByLabelText("填空 1")).toBeInTheDocument();
    expect(screen.queryByText("直线标尺")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    expect(screen.getByTestId("ink-choice-answer-slot")).toBeInTheDocument();
  });

  it("按住 E 落笔只临时擦除，侧栏关闭时字母键仍能单次答题", async () => {
    const [choice] = makeSampleQuestions();
    renderDrill([choice]);
    expect(document.querySelector(".pw-ink-hud-dock")).toBeNull();
    const activeTool = screen.getByTestId("ink-sheet");
    fireEvent.keyDown(window, { key: "e" });
    expect(screen.getByText("临时橡皮")).toBeInTheDocument();
    drawPenStroke(screen.getByTestId("ink-canvas-stage"), [
      [80, 80],
      [120, 80],
    ]);
    fireEvent.keyUp(window, { key: "e" });
    expect(activeTool).toHaveAttribute("data-tool", "pen");
    fireEvent.keyDown(window, { key: "2" });
    expect(activeTool).toHaveAttribute("data-color", "blue");
    fireEvent.keyDown(window, { key: "a", metaKey: true });
    fireEvent.keyDown(window, { key: "b" });
    await waitFor(() => expect(attemptRequests).toHaveLength(1));
    expect(attemptRequests[0]).toMatchObject({ userAnswer: "B", outcome: "correct" });
  });

  it.each([
    {
      action: "切题",
      run: () => fireEvent.keyDown(window, { key: "j" }),
      answer: null,
      hasInk: false,
    },
    {
      action: "重写",
      run: () => fireEvent.click(screen.getByRole("button", { name: "清空手写并重写" })),
      answer: null,
      hasInk: false,
    },
    {
      action: "核对",
      run: () => fireEvent.keyDown(window, { key: "Tab" }),
      answer: null,
      hasInk: true,
    },
    {
      action: "改选",
      run: () => fireEvent.click(screen.getByTitle("改选 B 并提交")),
      answer: "B",
      hasInk: true,
    },
    {
      action: "按 Enter 确认",
      run: () => fireEvent.keyDown(window, { key: "Enter" }),
      answer: "A",
      hasInk: true,
    },
    { action: "等待自动提交", run: () => {}, answer: "A", hasInk: true },
  ])("识别出手写选项后$action，检查作答框和提交记录", async ({ run, answer, hasInk }) => {
    vi.useFakeTimers();
    const [choice] = makeSampleQuestions();
    renderDrill([choice, { ...choice, id: "second" }]);
    const stage = screen.getByTestId("ink-canvas-stage");
    drawPenStroke(stage, [
      [120, 40],
      [100, 90],
    ]);
    drawPenStroke(stage, [
      [120, 40],
      [140, 90],
    ]);
    drawPenStroke(stage, [
      [108, 70],
      [132, 70],
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("choice-recognized-letter")).toHaveTextContent("识别为 A");

    run();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByTestId("choice-recognized-letter")).not.toBeInTheDocument();
    expect(screen.getByTestId("ink-choice-answer-slot").classList.contains("has-ink")).toBe(hasInk);
    expect(
      attemptRequests.map(({ questionId, userAnswer }) => ({ questionId, userAnswer })),
    ).toEqual(answer ? [{ questionId: choice.id, userAnswer: answer }] : []);
  });

  it("结算关闭画板后不回传刚读到的旧草稿", async () => {
    const [choice] = makeSampleQuestions();
    await saveLocalInkDraft("mock", choice.id, makeSnapshotDoc());
    renderDrill([choice]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "结算本轮" }));
    });
    expect(screen.getByText("本轮练习完成")).toBeInTheDocument();
    expect(draftRequests).toHaveLength(0);
  });

  it("未作答时也能直接结算手写选择题，且不会提交作答", () => {
    const { onSessionFinished } = renderDrill([makeSampleQuestions()[0]]);
    fireEvent.click(screen.getByRole("button", { name: "结算本轮" }));
    expect(screen.getByText("本轮练习完成")).toBeInTheDocument();
    expect(onSessionFinished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ total: 0 }),
    );
    expect(attemptRequests).toHaveLength(0);
  });

  it("mounts MathInkBoard side-by-side immediately across math choice, fill, and qa archetypes", async () => {
    const questions = makeSampleQuestions();
    const session: ActiveSession = {
      mode: "drill",
      label: "数一全题型检验",
      questions: [questions[0], questions[1], questions[2], questions[4]],
    };

    render(
      <SessionRunner
        session={session}
        source="mock"
        allQuestions={questions}
        progressMap={{}}
        settings={DEFAULT_SETTINGS}
        onProgressChange={vi.fn()}
        onSessionFinished={vi.fn()}
        onExit={vi.fn()}
        onStartRetryMistakes={vi.fn()}
        onOpenKnowledge={vi.fn()}
      />,
    );

    // 1. Math choice -> split MathInkBoard mounted immediately
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
    expect(screen.getByTestId("ink-canvas-stage")).toBeInTheDocument();
    expect(document.querySelector("main.pw-stage")).toHaveClass("is-split");

    // 2. Math fill -> split MathInkBoard mounted immediately
    fireEvent.click(screen.getByTitle(/第 2 题/));
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
    expect(document.querySelector("main.pw-stage")).toHaveClass("is-split");

    // 3. Math qa -> split MathInkBoard mounted immediately
    fireEvent.click(screen.getByTitle(/第 3 题/));
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
    expect(document.querySelector("main.pw-stage")).toHaveClass("is-split");

    // 4. Non-math 408 choice -> centered by default, toggleable via top-bar 演草纸
    fireEvent.click(screen.getByTitle(/第 4 题/));
    expect(screen.queryByTestId("math-ink-board")).not.toBeInTheDocument();
    expect(document.querySelector("main.pw-stage")).toHaveClass("is-centered");
    fireEvent.click(screen.getByRole("button", { name: "演草纸" }));
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
  });
});
