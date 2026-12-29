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
import type { PracticeSettings, QuestionItem, QuestionProgress } from "@/practice/types";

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

  function addInkPage() {
    const surface = screen.getByTestId("ink-surface");
    const pen = { pointerType: "pen", pointerId: 42, button: 1, clientX: 250, clientY: 250 };
    fireEvent.pointerDown(surface, { ...pen, buttons: 4 });
    fireEvent.pointerUp(surface, { ...pen, buttons: 0 });
    fireEvent.click(screen.getByRole("menuitem", { name: "加页" }));
  }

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
      await screen.findByLabelText("手写演草快照");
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
      run: () => fireEvent.click(screen.getByRole("button", { name: "重写" })),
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
      run: () => fireEvent.click(screen.getByTitle("改为 B")),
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
    expect(screen.getByText("刷题复盘结算")).toBeInTheDocument();
    expect(draftRequests).toHaveLength(0);
  });

  it("未作答时也能直接结算手写选择题，且不会提交作答", () => {
    const { onSessionFinished } = renderDrill([makeSampleQuestions()[0]]);
    fireEvent.click(screen.getByRole("button", { name: "结算本轮" }));
    expect(screen.getByText("刷题复盘结算")).toBeInTheDocument();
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

  it("handles pen/eraser/barrel PointerEvents, conflict-free hotkeys, focus mode, and calibration", async () => {
    const questions = makeSampleQuestions();
    const qaOnly: ActiveSession = {
      mode: "drill",
      label: "曲线积分",
      questions: [questions[2]],
    };
    const onUpdateSettings = vi.fn();

    render(
      <SessionRunner
        session={qaOnly}
        source="mock"
        allQuestions={questions}
        progressMap={{}}
        settings={DEFAULT_SETTINGS}
        onProgressChange={vi.fn()}
        onUpdateSettings={onUpdateSettings}
        onSessionFinished={vi.fn()}
        onExit={vi.fn()}
        onStartRetryMistakes={vi.fn()}
        onOpenKnowledge={vi.fn()}
      />,
    );

    const stage = screen.getByTestId("ink-canvas-stage");

    // Draw first stroke with pen -> auto-detects stylus and increments stroke count to 1
    drawPenStroke(stage, [
      [40, 60],
      [140, 60],
    ]);
    const sheet = screen.getByTestId("ink-sheet");
    expect(sheet).toHaveAttribute("data-stylus", "true");
    expect(sheet).toHaveAttribute("data-strokes", "1");

    // Draw second stroke, then erase it with hardware tail eraser (buttons: 32)
    drawPenStroke(stage, [
      [40, 140],
      [140, 140],
    ]);
    expect(sheet).toHaveAttribute("data-strokes", "2");
    drawPenStroke(
      stage,
      [
        [90, 136],
        [90, 144],
      ],
      { buttons: 32, button: 5 },
    );
    expect(sheet).toHaveAttribute("data-strokes", "1");

    // Draw another stroke, then erase it with stylus barrel button (buttons: 2)
    drawPenStroke(stage, [
      [40, 210],
      [140, 210],
    ]);
    expect(sheet).toHaveAttribute("data-strokes", "2");
    drawPenStroke(
      stage,
      [
        [90, 206],
        [90, 214],
      ],
      { buttons: 2, button: 2 },
    );
    expect(sheet).toHaveAttribute("data-strokes", "1");

    // Hold Space -> spring-loaded pan, MUST NOT reveal answer
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByText("抓手平移")).toBeInTheDocument();
    expect(screen.queryByText("采分点自查清单")).not.toBeInTheDocument();
    drawPenStroke(stage, [
      [200, 200],
      [240, 220],
    ]);
    expect(sheet).toHaveAttribute("data-strokes", "1");
    fireEvent.keyUp(window, { key: " ", code: "Space" });
    expect(screen.queryByText("抓手平移")).not.toBeInTheDocument();

    // H no longer reveals step hints
    fireEvent.keyDown(window, { key: "h" });
    expect(screen.queryByText("切入点提示 1")).not.toBeInTheDocument();

    // Tab reveals reference answer & checkpoints
    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.getByText("采分点自查清单")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "独立做出" })).toBeInTheDocument();

    // Presets 1-4 stay active even after reveal (for red-pen correction), with bottom dock removed
    expect(document.querySelector(".pw-ink-hud-dock")).toBeNull();
    const activeTool = screen.getByTestId("ink-sheet");
    fireEvent.keyDown(window, { key: "3" });
    expect(activeTool).toHaveAttribute("data-color", "accent");
    fireEvent.keyDown(window, { key: "2" });
    expect(activeTool).toHaveAttribute("data-color", "blue");
    fireEvent.keyDown(window, { key: "4" });
    expect(activeTool).toHaveAttribute("data-color", "highlight");
    fireEvent.keyDown(window, { key: "1" });
    expect(activeTool).toHaveAttribute("data-color", "ink");

    // F toggles fullscreen pure-paper focus mode (0 toolbars by default; T toggles top HUD)
    const runner = document.querySelector(".pw-runner");
    expect(runner).toHaveAttribute("data-focus-mode", "false");
    fireEvent.keyDown(window, { key: "f" });
    expect(runner).toHaveAttribute("data-focus-mode", "true");
    expect(screen.getByRole("button", { name: "退出专注 (F)" })).toBeInTheDocument();
    expect(screen.queryByTestId("ink-clear-page")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "t" });
    expect(screen.getByTestId("ink-clear-page")).toBeInTheDocument();
    expect(document.querySelector(".pw-ink-hud-dock")).toBeNull();
    fireEvent.keyDown(window, { key: "t" });
    expect(screen.queryByTestId("ink-clear-page")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "f" });
    expect(runner).toHaveAttribute("data-focus-mode", "false");
    expect(screen.getByTestId("ink-clear-page")).toBeInTheDocument();

    expect(document.querySelector(".pw-review-drawer")).toHaveClass("is-left");

    // Stem collapse (Q), review drawer toggle
    fireEvent.keyDown(window, { key: "q" });
    expect(document.querySelector(".pw-question-pane")).toBeNull();
    expect(screen.getByRole("button", { name: "展开侧栏 (Q)" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "q" });
    expect(document.querySelector(".pw-question-pane")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起侧栏 (Q)" })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("toggle-review-drawer"));
    expect(document.querySelector(".pw-review-drawer")).toBeNull();
    fireEvent.click(screen.getByTestId("toggle-review-drawer"));
    expect(document.querySelector(".pw-review-drawer")).toBeInTheDocument();

    fireEvent.click(await screen.findByTestId("ink-otd-toggle"));
    fireEvent.click(screen.getByText("铺满书写区"));
    expect(onUpdateSettings).toHaveBeenCalledWith({ inkSheetMode: "fit" });
    expect(sheet).toHaveAttribute("data-sheet-mode", "fit");
    fireEvent.click(screen.getByText("1:1 实体尺寸"));
    expect(onUpdateSettings).toHaveBeenCalledWith({ inkSheetMode: "physical" });
    expect(sheet).toHaveAttribute("data-sheet-mode", "physical");
    const otdPopover = screen.getByTestId("ink-otd-popover");
    expect(otdPopover).toBeInTheDocument();
    expect(otdPopover).toHaveTextContent("Display Area");
    fireEvent.click(screen.getByTestId("ink-placement-landscape"));
    expect(onUpdateSettings).toHaveBeenCalledWith({ tabletOrientation: "landscape" });
    fireEvent.click(screen.getByTestId("ink-placement-portrait-270"));
    expect(onUpdateSettings).toHaveBeenCalledWith({ tabletOrientation: "portrait" });
    expect(onUpdateSettings).toHaveBeenCalledWith({ tabletPortraitRotation: 270 });
    const slider = screen.getByLabelText("1:1 实体尺寸校准");
    fireEvent.change(slider, { target: { value: "4.8" } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ tabletPxPerMm: 4.8 });
    fireEvent.click(screen.getByRole("button", { name: "自动识别" }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ tabletPxPerMm: 0 });
    fireEvent.click(screen.getByLabelText("关闭手绘板设置面板"));
    expect(screen.queryByTestId("ink-otd-popover")).not.toBeInTheDocument();
  });

  it("keeps multi-part math QA compact before reveal and moves grading panel into review drawer", async () => {
    const multiPart: QuestionItem = {
      id: "math_multi_1",
      sourcePath: "mock/multi.md",
      sourceTitle: "变上限积分",
      subject: "微积分",
      deck: "变上限积分函数求导检测",
      kind: "qa",
      payload: {
        preferredWorkspace: "sketch",
        subQuestions: [
          { id: "sub1", prompt: "求 $F'(u)$。", answer: "$u^2+1$" },
          { id: "sub2", prompt: "求 $G'(x)$。", answer: "$2x e^{x^2}$" },
        ],
      },
      stem: "完成以下变上限积分求导。",
      correctAnswer: "见各小问",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };

    const { updateSettings } = renderDrill([multiPart]);
    const topStrip = document.querySelector(".pw-question-pane");
    expect(topStrip).toBeInTheDocument();
    expect(topStrip?.querySelectorAll("textarea")).toHaveLength(0);
    expect(topStrip?.querySelector(".pw-subq-compact-list")).toBeNull();
    expect(
      screen.getByTestId("ink-sheet-question").querySelector(".pw-sheet-subq-list"),
    ).toBeInTheDocument();

    // Toggling off "纸面题干" restores left-column sub-question list
    updateSettings({ inkStemOnPaper: false });
    expect(topStrip?.querySelector(".pw-subq-compact-list")).toBeInTheDocument();
    updateSettings({ inkStemOnPaper: true });
    expect(topStrip?.querySelector(".pw-subq-compact-list")).toBeNull();

    fireEvent.keyDown(window, { key: "Tab" });
    const drawer = document.querySelector(".pw-review-drawer");
    expect(drawer).toBeInTheDocument();
    expect(drawer?.querySelectorAll("textarea").length).toBeGreaterThanOrEqual(2);
  });

  it("enforces anti-peek retry guard, supports multiple pages, submits vector ink, and jumps to transfer variant", async () => {
    const questions = makeSampleQuestions();
    const qGreen = { ...questions[2], id: "math_qa_green_antipeek" };
    const qVariant = { ...questions[3], id: "math_qa_green_variant_unseen" };
    const allWithVariants = [questions[0], questions[1], qGreen, qVariant];
    const readCandidate = vi.fn(() => qVariant);
    Object.defineProperty(allWithVariants, 3, { get: readCandidate });

    const progressWithMistake: Record<string, QuestionProgress> = {
      [qGreen.id]: {
        mistakeActive: true,
        attempts: [
          {
            id: "att_prev",
            timestamp: new Date(Date.now() - 3600_000).toISOString(),
            mode: "drill",
            outcome: "partial",
            note: "上次漏了原点奇点",
            inkSnapshotId: "snap_prev_1",
          },
        ],
      },
    };

    const onStartTransferVariant = vi.fn();

    render(
      <SessionRunner
        session={{ mode: "drill", label: "错题重练", questions: [qGreen] }}
        source="mock"
        allQuestions={allWithVariants}
        progressMap={progressWithMistake}
        settings={DEFAULT_SETTINGS}
        onProgressChange={vi.fn()}
        onSessionFinished={vi.fn()}
        onExit={vi.fn()}
        onStartRetryMistakes={vi.fn()}
        onStartTransferVariant={onStartTransferVariant}
        onOpenKnowledge={vi.fn()}
      />,
    );

    // 1. Anti-peek guard hides previous notes and ink snapshot before reveal
    expect(screen.getByTestId("anti-peek-banner")).toHaveTextContent("先独立重试");
    expect(screen.queryByText(/历史作答与留存/)).not.toBeInTheDocument();
    expect(screen.queryByText(/上次漏了原点奇点/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("ink-snapshot-preview")).not.toBeInTheDocument();

    const stage = screen.getByTestId("ink-canvas-stage");
    drawPenStroke(stage, [
      [30, 50],
      [150, 50],
    ]);

    // After trying, user gets opt-in early unlock button, while notes stay locked until reveal/unlock
    expect(screen.getByRole("button", { name: "解锁上次记录" })).toBeInTheDocument();

    // Add a continuation page from the pen menu and check both pages on submission.
    addInkPage();
    expect(screen.getByTestId("ink-sheet")).toHaveAttribute("data-page", "2");
    drawPenStroke(stage, [
      [50, 90],
      [160, 90],
    ]);
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(screen.getByTestId("ink-sheet")).toHaveAttribute("data-page", "1");

    // 3. Reveal via Tab unlocks attempt history + vector InkSnapshotPreview
    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.queryByTestId("anti-peek-banner")).not.toBeInTheDocument();
    const historyBtn = screen.getByRole("button", { name: /历史作答与留存/ });
    fireEvent.click(historyBtn);

    await waitFor(() => {
      expect(screen.getByText(/上次漏了原点奇点/)).toBeInTheDocument();
      const preview = screen.getByTestId("ink-snapshot-preview");
      expect(preview.tagName).toBe("CANVAS");
    });

    // Answering and revealing the reference should not scan the library.
    expect(readCandidate).not.toHaveBeenCalled();

    // 4. Clean pass (no hints used) submits vector inkDocument and triggers transfer variant CTA
    fireEvent.click(screen.getByRole("button", { name: "独立做出" }));
    await waitFor(() => {
      expect(attemptRequests).toHaveLength(1);
    });
    const sentAttempt = attemptRequests[0];
    expect(sentAttempt.outcome).toBe("correct");
    const sentDoc = sentAttempt.inkDocument as InkDocumentV1;
    expect(sentDoc.version).toBe(1);
    expect(sentDoc.pages.map((p) => p.strokes.length)).toEqual([1, 1]);

    const transferBtn = await screen.findByTestId("transfer-variant-btn");
    fireEvent.click(transferBtn);
    expect(onStartTransferVariant).toHaveBeenCalledWith(qVariant);
  });

  it("auto-locks OpenTabletDriver on mount, toggles via L/button, handles blur/focus/offset/restore, and unlocks on unmount", async () => {
    vi.useFakeTimers();
    const advance = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    const otdCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const count = (path: string) => otdCalls.filter((call) => call.path === path).length;
    let isLocked = false;
    const makeOtdStatus = () => ({
      supported: true,
      enabled: true,
      available: true,
      daemonRunning: true,
      tablet: "Huion L310",
      outputMode: "Absolute Mode",
      display: { x: 0, y: 0, width: 1470, height: 918 },
      displays: [{ index: 0, name: "Display 0", x: 0, y: 0, width: 1470, height: 918 }],
      tabletArea: { width: 160, height: 100, x: 80, y: 50 },
      displayPhysical: { mmWidth: 290.6, mmHeight: 181.5, pxPerMm: 5.059 },
      currentArea: { width: 1470, height: 918, x: 735, y: 459 },
      baselineArea: isLocked ? { width: 1470, height: 918, x: 735, y: 459 } : null,
      locked: isLocked,
      lockedArea: isLocked ? { width: 800, height: 500, x: 400, y: 250 } : null,
      error: null,
    });

    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const getRectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const isPhysical = this.getAttribute?.("data-sheet-mode") === "physical";
        const left = isPhysical ? 260 : 100;
        const top = isPhysical ? 140 : 80;
        const width = isPhysical ? 720 : 800;
        const height = isPhysical ? 450 : 500;
        return {
          x: left,
          y: top,
          left,
          top,
          right: left + width,
          bottom: top + height,
          width,
          height,
          toJSON: () => ({}),
        } as DOMRect;
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.includes("/api/practice/otd/status")) {
          return Response.json(makeOtdStatus());
        }
        if (url.includes("/api/practice/otd/lock")) {
          isLocked = true;
          otdCalls.push({ path: "lock", body });
          return Response.json(makeOtdStatus());
        }
        if (url.includes("/api/practice/otd/heartbeat")) {
          otdCalls.push({ path: "heartbeat", body });
          return Response.json(makeOtdStatus());
        }
        if (url.includes("/api/practice/otd/restore")) {
          isLocked = false;
          otdCalls.push({ path: "restore", body });
          return Response.json(makeOtdStatus());
        }
        if (url.includes("/api/practice/otd/restart")) {
          isLocked = false;
          otdCalls.push({ path: "restart", body });
          return Response.json(makeOtdStatus());
        }
        if (url.includes("/api/practice/ink/draft")) {
          return Response.json({ document: null });
        }
        return Response.json({ ok: true, progress: { attempts: [] }, subjects: [] });
      }),
    );

    const onUpdateSettings = vi.fn();
    const { unmount } = render(
      <SessionRunner
        session={{ mode: "drill", label: "OTD 测试", questions: [makeSampleQuestions()[0]] }}
        source="mock"
        allQuestions={makeSampleQuestions()}
        progressMap={{}}
        settings={DEFAULT_SETTINGS}
        onProgressChange={vi.fn()}
        onUpdateSettings={onUpdateSettings}
        onSessionFinished={vi.fn()}
        onExit={vi.fn()}
        onStartRetryMistakes={vi.fn()}
        onOpenKnowledge={vi.fn()}
      />,
    );

    // Let the status response schedule the initial mapping before advancing its debounce.
    await advance(0);
    await advance(119);
    expect(count("lock")).toBe(0);
    await advance(1);
    expect(count("lock")).toBe(1);
    const otdToggle = screen.getByTestId("ink-otd-toggle");
    expect(otdToggle).toHaveTextContent("已锁");

    // Open tablet settings popover, switch to full-bleed mode -> triggers re-sync
    fireEvent.click(otdToggle);
    fireEvent.click(screen.getByRole("button", { name: "铺满书写区" }));
    await advance(120);
    expect(count("lock")).toBe(2);

    // Adjusting Y offset in OTD popover updates setting and re-syncs
    const offsetSlider = screen.getByLabelText("Y 偏移微调");
    fireEvent.change(offsetSlider, { target: { value: "-20" } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ otdOffsetY: -20 });
    await advance(120);
    expect(count("lock")).toBe(3);

    // Blur restores, focus re-locks
    fireEvent.blur(window);
    await advance(179);
    expect(count("restore")).toBe(0);
    await advance(1);
    expect(count("restore")).toBe(1);
    fireEvent.focus(window);
    await advance(120);
    expect(count("lock")).toBe(4);

    // L toggles off and restores
    fireEvent.keyDown(window, { key: "l" });
    expect(onUpdateSettings).toHaveBeenCalledWith({ otdAutoLock: false });
    await advance(0);
    expect(otdToggle).toHaveTextContent("手绘板");

    // L toggles back on and re-locks
    fireEvent.keyDown(window, { key: "l" });
    expect(onUpdateSettings).toHaveBeenCalledWith({ otdAutoLock: true });
    await advance(120);
    expect(otdToggle).toHaveTextContent("已锁");

    // Explicit force restore button
    fireEvent.click(screen.getByTestId("ink-otd-restore-btn"));
    await advance(0);
    expect(otdCalls.some((c) => c.path === "restore" && c.body.force === true)).toBe(true);
    expect(onUpdateSettings).toHaveBeenCalledWith({ otdAutoLock: false });

    // One-click dual-monitor OTD restart button
    fireEvent.click(screen.getByTestId("ink-otd-restart-btn"));
    await advance(0);
    expect(otdCalls.some((c) => c.path === "restart")).toBe(true);

    // 1. Quick tap upper barrel button keeps Apple Pencil Pro radial ring pinned open, click picks blue
    const surface = screen.getByTestId("ink-surface");
    fireEvent.pointerDown(surface, {
      pointerId: 9,
      pointerType: "pen",
      button: 1,
      buttons: 4,
      clientX: 300,
      clientY: 240,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 9,
      pointerType: "pen",
      button: 1,
      buttons: 0,
      clientX: 300,
      clientY: 240,
    });
    const radial = screen.getByTestId("ink-radial-menu");
    expect(radial).toHaveAttribute("data-radial-mode", "pinned");
    fireEvent.click(radial.querySelectorAll('[role="menuitem"]')[1]);
    expect(screen.queryByTestId("ink-radial-menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("ink-sheet")).toHaveAttribute("data-color", "blue");

    // 2. Press-glide-release (Apple Pencil Pro squeeze-flick): hold, glide right (+60px -> 批注红), release
    fireEvent.pointerDown(surface, {
      pointerId: 10,
      pointerType: "pen",
      button: 1,
      buttons: 4,
      clientX: 300,
      clientY: 240,
    });
    expect(screen.getByTestId("ink-radial-menu")).toHaveAttribute("data-radial-mode", "holding");
    fireEvent.pointerMove(surface, {
      pointerId: 10,
      pointerType: "pen",
      button: 1,
      buttons: 4,
      clientX: 360,
      clientY: 240,
    });
    expect(screen.getByTestId("ink-radial-menu")).toHaveTextContent("批注红");
    fireEvent.pointerUp(surface, {
      pointerId: 10,
      pointerType: "pen",
      button: 1,
      buttons: 0,
      clientX: 360,
      clientY: 240,
    });
    expect(screen.queryByTestId("ink-radial-menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("ink-sheet")).toHaveAttribute("data-color", "accent");

    // Re-enable via L shortcut and verify visibility hidden + unmount restore
    fireEvent.keyDown(window, { key: "l" });
    await advance(120);
    expect(otdToggle).toHaveTextContent("已锁");
    const restoresBeforeHidden = count("restore");
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await advance(0);
    expect(count("restore")).toBe(restoresBeforeHidden + 1);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await advance(120);
    expect(otdToggle).toHaveTextContent("已锁");

    const restoresBeforeUnmount = count("restore");
    unmount();
    expect(count("restore")).toBe(restoresBeforeUnmount + 1);

    getRectSpy.mockRestore();
    hasFocusSpy.mockRestore();
  });

  it("auto-locks after tablet connects post-mount and uses active multi-monitor display physical density and offset", async () => {
    vi.useFakeTimers();
    const advance = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    const otdCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let isConnected = false;
    let isLocked = false;

    const hostDisplays = [
      {
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        mmWidth: 602.1,
        mmHeight: 329.5,
        pxPerMm: 2.126,
        isMain: true,
      },
      {
        x: -1470,
        y: 0,
        width: 1470,
        height: 918,
        mmWidth: 290.6,
        mmHeight: 181.5,
        pxPerMm: 5.059,
        isMain: false,
      },
    ];

    const makeStatus = () => ({
      supported: true,
      enabled: true,
      available: isConnected,
      daemonRunning: true,
      connectionMode: isConnected ? "usb" : "bluetooth",
      tablet: "Huion L310",
      outputMode: "Absolute Mode",
      display: { x: 0, y: 0, width: 2750, height: 918 },
      displays: [
        { index: 0, name: "Display 0", x: 1470, y: 0, width: 1280, height: 720 },
        { index: 1, name: "Display 1", x: 0, y: 0, width: 1470, height: 918 },
      ],
      hostDisplays,
      screenOffset: { x: 1470, y: 0 },
      tabletArea: { width: 160, height: 100, x: 80, y: 50 },
      displayPhysical: { mmWidth: 602.1, mmHeight: 329.5, pxPerMm: 2.126 },
      currentArea: { width: 1470, height: 918, x: 735, y: 459 },
      baselineArea: isLocked ? { width: 1470, height: 918, x: 735, y: 459 } : null,
      locked: isLocked,
      lockedArea: isLocked ? { width: 506, height: 809, x: 653, y: 504 } : null,
      error: isConnected
        ? null
        : "检测到蓝牙连接的手绘板（Inspiroy Frego S-938），OpenTabletDriver 仅支持 USB 有线连接",
    });

    const screenXDesc = Object.getOwnPropertyDescriptor(window, "screenX");
    const screenYDesc = Object.getOwnPropertyDescriptor(window, "screenY");
    Object.defineProperty(window, "screenX", { configurable: true, value: -1470 });
    Object.defineProperty(window, "screenY", { configurable: true, value: 0 });
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const getRectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute?.("data-testid") === "ink-sheet") {
          return {
            x: 400,
            y: 100,
            left: 400,
            top: 100,
            right: 906,
            bottom: 909,
            width: 506,
            height: 809,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 1400,
          bottom: 900,
          width: 1400,
          height: 900,
          toJSON: () => ({}),
        } as DOMRect;
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.includes("/api/practice/otd/status")) {
          otdCalls.push({ path: "status", body: { url } });
          return Response.json(makeStatus());
        }
        if (url.includes("/api/practice/otd/lock")) {
          isLocked = true;
          otdCalls.push({ path: "lock", body });
          return Response.json(makeStatus());
        }
        if (url.includes("/api/practice/otd/restore")) {
          isLocked = false;
          otdCalls.push({ path: "restore", body });
          return Response.json(makeStatus());
        }
        if (url.includes("/api/practice/ink/draft")) {
          return Response.json({ document: null });
        }
        return Response.json({ ok: true, progress: { attempts: [] }, subjects: [] });
      }),
    );

    try {
      const { unmount } = render(
        <SessionRunner
          session={{ mode: "drill", label: "OTD 重连测试", questions: [makeSampleQuestions()[0]] }}
          source="mock"
          allQuestions={makeSampleQuestions()}
          progressMap={{}}
          settings={DEFAULT_SETTINGS}
          onProgressChange={vi.fn()}
          onUpdateSettings={vi.fn()}
          onSessionFinished={vi.fn()}
          onExit={vi.fn()}
          onStartRetryMistakes={vi.fn()}
          onOpenKnowledge={vi.fn()}
        />,
      );

      await advance(200);
      expect(otdCalls.filter((c) => c.path === "lock").length).toBe(0);
      // Warning indicator is shown while auto-lock is enabled but tablet is not detected
      expect(
        screen.getByTestId("ink-otd-toggle").querySelector(".pw-otd-dot.is-warn"),
      ).not.toBeNull();

      // Open OTD popover: physical calibration picks the active built-in display (5.06 px/mm), not external 2.13 px/mm,
      // and displayed Center X is shifted by screenOffset (+1470) into OTD virtual coordinates
      fireEvent.click(screen.getByTestId("ink-otd-toggle"));
      const popover = screen.getByTestId("ink-otd-popover");
      expect(popover).toHaveTextContent("自动 5.06 px/mm");
      expect(popover).toHaveTextContent("290.6×181.5 mm");
      expect(popover).toHaveTextContent("653");

      // Now user connects tablet via USB while page is already open -> auto-detects and locks without manual click
      isConnected = true;
      await advance(4200);
      await advance(150);

      expect(otdCalls.filter((c) => c.path === "lock").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByTestId("ink-otd-toggle")).toHaveTextContent("已锁");
      unmount();
    } finally {
      if (screenXDesc) Object.defineProperty(window, "screenX", screenXDesc);
      if (screenYDesc) Object.defineProperty(window, "screenY", screenYDesc);
      getRectSpy.mockRestore();
      hasFocusSpy.mockRestore();
    }
  });

  it("prints read-only question on page 1 only, hides duplicate single-part QA stem, converts wiki links to plain text, and follows settings", async () => {
    const qaWithWiki: QuestionItem = {
      ...makeSampleQuestions()[2],
      id: "math_qa_paper_wiki",
      stem: "结合 [[格林公式]] 计算 $\\oint_L P\\,dx + Q\\,dy$。",
    };

    const { updateSettings } = renderDrill([qaWithWiki]);
    const paperQuestion = screen.getByTestId("ink-sheet-question");
    expect(paperQuestion).toBeInTheDocument();
    expect(paperQuestion).toHaveAttribute("aria-hidden", "true");
    expect(paperQuestion).toHaveTextContent("格林公式");
    expect(paperQuestion.querySelectorAll("button")).toHaveLength(0);
    expect(paperQuestion.querySelector(".pw-sheet-wiki")).toBeInTheDocument();
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeNull();

    // Switching to page 2 ("过程") keeps continuation page blank and restores left-column stem
    addInkPage();
    await waitFor(() => {
      expect(screen.queryByTestId("ink-sheet-question")).not.toBeInTheDocument();
    });
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeInTheDocument();

    // Returning to page 1 prints question again (re-query tabs after portal mounts/unmounts)
    fireEvent.keyDown(window, { key: "PageUp" });
    await waitFor(() => {
      expect(screen.getByTestId("ink-sheet-question")).toBeInTheDocument();
    });
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeNull();

    updateSettings({ inkStemOnPaper: false, handedness: "left" });
    expect(screen.queryByTestId("ink-sheet-question")).not.toBeInTheDocument();
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeInTheDocument();
    expect(document.querySelector("main.pw-stage")).toHaveAttribute("data-handedness", "left");
    updateSettings({ inkStemOnPaper: true });
    expect(screen.getByTestId("ink-sheet-question")).toBeInTheDocument();
  });

  it("auto-hides the left panel on single-choice paper mode, embeds answer slot, and allows manual pad or toggle restore", async () => {
    const { updateSettings } = renderDrill([makeSampleQuestions()[0]]);

    // Side panel is hidden by default on single-choice paper mode
    const paperQuestion = screen.getByTestId("ink-sheet-question");
    expect(paperQuestion.querySelectorAll(".pw-sheet-option")).toHaveLength(2);
    expect(screen.getByTestId("ink-choice-answer-slot")).toBeInTheDocument();
    expect(screen.queryByTestId("choice-recognition-bar")).not.toBeInTheDocument();
    expect(document.querySelector(".pw-question-pane")).toBeNull();

    // Pressing Q expands side panel with compact answer pad (zero duplicate formulas)
    fireEvent.keyDown(window, { key: "q" });
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeNull();
    expect(document.querySelector(".pw-question-pane .pw-choice-row")).toBeNull();
    expect(document.querySelector(".pw-question-pane .pw-choice-pad")).toBeInTheDocument();

    // Toggling off "纸面题干" restores full stem + option rows on the left
    updateSettings({ inkStemOnPaper: false });
    expect(document.querySelector(".pw-question-pane .pw-stem")).toBeInTheDocument();
    expect(document.querySelectorAll(".pw-question-pane .pw-choice-row")).toHaveLength(2);

    // Toggle back on and submit via compact keycap button
    updateSettings({ inkStemOnPaper: true });
    fireEvent.click(screen.getByRole("button", { name: "选择选项 B" }));
    await waitFor(() => {
      expect(attemptRequests).toHaveLength(1);
    });
    expect(attemptRequests[0].outcome).toBe("correct");
  });

  it("renders adjacent carousel wings on wide choice view and auto-switches only on pen hover dwell at the edge", async () => {
    const q1 = makeSampleQuestions()[0];
    const q2: QuestionItem = { ...q1, id: "math_choice_2", stem: "第 2 题：选（ ）。" };
    const q3: QuestionItem = { ...q1, id: "math_choice_3", stem: "第 3 题：选（ ）。" };

    const getRectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute?.("data-testid") === "ink-sheet") {
          return {
            x: 400,
            y: 60,
            left: 400,
            top: 60,
            right: 906,
            bottom: 869,
            width: 506,
            height: 809,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 1440,
          bottom: 900,
          width: 1440,
          height: 900,
          toJSON: () => ({}),
        } as DOMRect;
      });

    vi.useFakeTimers();
    try {
      render(
        <SessionRunner
          session={{ mode: "drill", label: "横向滑动测试", questions: [q1, q2, q3] }}
          source="mock"
          allQuestions={[q1, q2, q3]}
          progressMap={{}}
          settings={DEFAULT_SETTINGS}
          onProgressChange={vi.fn()}
          onSessionFinished={vi.fn()}
          onExit={vi.fn()}
          onStartRetryMistakes={vi.fn()}
          onOpenKnowledge={vi.fn()}
        />,
      );

      expect(screen.queryByTestId("carousel-prev-card")).not.toBeInTheDocument();
      expect(screen.getByTestId("carousel-next-card")).toBeInTheDocument();

      const sheet = screen.getByTestId("ink-sheet");

      // Mouse/trackpad hover at right edge MUST NOT trigger edge switch
      act(() => {
        sheet.dispatchEvent(
          makePointer("pointermove", {
            clientX: 902,
            clientY: 400,
            pointerType: "mouse",
            pressure: 0,
            buttons: 0,
          }),
        );
        vi.advanceTimersByTime(400);
      });
      expect(screen.queryByTestId("carousel-prev-card")).not.toBeInTheDocument();

      // Active pen contact near right edge MUST NOT interrupt writing
      act(() => {
        sheet.dispatchEvent(
          makePointer("pointermove", {
            clientX: 902,
            clientY: 400,
            pointerType: "pen",
            pressure: 0.6,
            buttons: 1,
          }),
        );
        vi.advanceTimersByTime(400);
      });
      expect(screen.queryByTestId("carousel-prev-card")).not.toBeInTheDocument();

      // Pen hovering near right edge for >= 280ms glides forward to Q2
      act(() => {
        sheet.dispatchEvent(
          makePointer("pointermove", {
            clientX: 902,
            clientY: 400,
            pointerType: "pen",
            pressure: 0,
            buttons: 0,
          }),
        );
        vi.advanceTimersByTime(300);
      });
      expect(screen.getByTestId("carousel-prev-card")).toBeInTheDocument();
      expect(screen.getByTestId("carousel-next-card")).toBeInTheDocument();
      expect(screen.getByTestId("ink-sheet-question")).toHaveTextContent("第 2 题");

      // Leaving edge and waiting past cooldown lets left edge glide back to Q1
      act(() => {
        sheet.dispatchEvent(
          makePointer("pointermove", {
            clientX: 650,
            clientY: 400,
            pointerType: "pen",
            pressure: 0,
            buttons: 0,
          }),
        );
        vi.advanceTimersByTime(950);
        sheet.dispatchEvent(
          makePointer("pointermove", {
            clientX: 404,
            clientY: 400,
            pointerType: "pen",
            pressure: 0,
            buttons: 0,
          }),
        );
        vi.advanceTimersByTime(300);
      });
      expect(screen.queryByTestId("carousel-prev-card")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      getRectSpy.mockRestore();
    }
  });
});
