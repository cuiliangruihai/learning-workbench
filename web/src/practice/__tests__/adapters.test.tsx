import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFrontendAdapter, questionUsesSplitLayout } from "../adapters";
import { ChoiceRenderer, JudgeRenderer } from "../adapters/ChoiceJudgeRenderers";
import { FillRenderer } from "../adapters/FillRenderer";
import { QaMainRenderer, QaWorkspaceRenderer } from "../adapters/QaRenderer";
import { practiceApi } from "../api";
import { SketchCanvas } from "../components/SketchCanvas";
import type { PracticeSettings, QuestionItem } from "../types";

const BASE_SETTINGS: PracticeSettings = {
  autoEnqueueMistakes: true,
  ratingMode: "two",
  showSourceBadge: true,
};

const qaBase = {
  sourcePath: "check/q.md",
  sourceTitle: "q",
  subject: "微积分",
  deck: "积分",
  kind: "qa" as const,
  correctAnswer: "结论公式 $x^2$",
  hints: [],
  knowledgeLinks: [],
  defaultInFsrs: true,
  lineNo: 1,
};

function makeAdapterProps() {
  return {
    source: "mock" as const,
    mode: "drill" as const,
    revealed: false,
    gradedOutcome: null,
    gradeResult: null,
    draftText: "",
    draftSketch: "",
    settings: BASE_SETTINGS,
    onDraftTextChange: vi.fn(),
    onDraftSketchChange: vi.fn(),
    onReveal: vi.fn(),
    onAutoGradeSubmit: vi.fn(),
    onSelfGrade: vi.fn(),
    onOpenKnowledge: vi.fn(),
  };
}

function makeCtxMock() {
  return {
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    strokeStyle: "",
    lineCap: "round",
    lineJoin: "round",
    lineWidth: 1,
  };
}

describe("practice adapters and sketch canvas", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(practiceApi.mock, "getInkDraft").mockResolvedValue({ document: null });
    vi.spyOn(practiceApi.mock, "saveInkDraft").mockResolvedValue({ ok: true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => makeCtxMock() as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,SNAP",
    );
  });

  it("handles single and multi-select ChoiceRenderer interactions, shortcuts, and elimination", () => {
    const singleQ: QuestionItem<"choice"> = {
      id: "qc1",
      sourcePath: "check/a.md",
      sourceTitle: "a",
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
      stem: "平均复杂度最优的是？",
      correctAnswer: "B",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };

    const baseProps = { ...makeAdapterProps(), question: singleQ };
    const onSubmit = baseProps.onAutoGradeSubmit;
    const { rerender } = render(<ChoiceRenderer {...baseProps} />);
    // Eliminate option A then pick B via keyboard
    fireEvent.click(screen.getByRole("button", { name: "排除选项 A" }));
    expect(screen.getByRole("button", { name: "排除选项 A" })).toHaveClass("is-active");
    fireEvent.keyDown(window, { key: "2" });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        userAnswer: "B",
        gradeResult: expect.objectContaining({ outcome: "correct" }),
      }),
    );

    const multiSubmit = vi.fn();
    const multiQ: QuestionItem<"choice"> = {
      ...singleQ,
      id: "qc2",
      payload: { ...singleQ.payload, multiSelect: true, correctKeys: ["A", "B"] },
    };
    rerender(<ChoiceRenderer {...baseProps} question={multiQ} onAutoGradeSubmit={multiSubmit} />);
    fireEvent.click(screen.getByText("冒泡"));
    fireEvent.keyDown(window, { key: "B" });
    fireEvent.click(screen.getByRole("button", { name: /确认提交（已选 AB）/ }));
    expect(multiSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        userAnswer: "AB",
        gradeResult: expect.objectContaining({ outcome: "correct" }),
      }),
    );
  });

  it("handles JudgeRenderer clicks, reason note, and keyboard shortcuts", () => {
    const judgeQ: QuestionItem<"judge"> = {
      id: "qj1",
      sourcePath: "check/j.md",
      sourceTitle: "j",
      subject: "408",
      deck: "网络",
      kind: "judge",
      payload: { correctValue: "对" },
      stem: "TCP 可靠吗？",
      correctAnswer: "对",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };
    const props = makeAdapterProps();
    const onSubmit = props.onAutoGradeSubmit;
    render(<JudgeRenderer {...props} question={judgeQ} />);
    const reasonInput = screen.getByPlaceholderText("判断依据（可选）");
    fireEvent.keyDown(reasonInput, { key: "t" });
    fireEvent.keyDown(window, { key: "f", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(reasonInput, { target: { value: "三次握手" } });
    fireEvent.keyDown(window, { key: "t" });
    fireEvent.click(screen.getByRole("button", { name: /对/ }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        userAnswer: "对（三次握手）",
        gradeResult: expect.objectContaining({ outcome: "correct" }),
      }),
    );
  });

  it("renders and grades all four FillRenderer variants", () => {
    const common = {
      sourcePath: "check/f.md",
      sourceTitle: "f",
      subject: "408",
      deck: "综合",
      kind: "fill" as const,
      correctAnswer: "A",
      hints: [],
      knowledgeLinks: [],
      defaultInFsrs: false,
      lineNo: 1,
    };
    const sharedProps = makeAdapterProps();

    // 1. Inline fill
    const onInline = vi.fn();
    const qInline: QuestionItem<"fill"> = {
      ...common,
      id: "qf1",
      stem: "栈是 ____ 表。",
      payload: { variant: "inline", expectedBlanks: ["LIFO"] },
    };
    const { rerender } = render(
      <FillRenderer {...sharedProps} question={qInline} onAutoGradeSubmit={onInline} />,
    );
    const blank1 = screen.getByLabelText("填空 1");
    fireEvent.change(blank1, { target: { value: "LIFO" } });
    fireEvent.keyDown(blank1, { key: "Enter" });
    expect(onInline).toHaveBeenCalledWith(
      expect.objectContaining({ gradeResult: expect.objectContaining({ outcome: "correct" }) }),
    );

    // 2. Code cloze fill
    const onCode = vi.fn();
    const qCode: QuestionItem<"fill"> = {
      ...common,
      id: "qf2",
      stem: "代码",
      payload: {
        variant: "code",
        intro: "补全代码",
        language: "ts",
        codeTemplate: "return [1];",
        slots: [{ index: 1, label: "[1]", expected: "mid" }],
      },
    };
    rerender(<FillRenderer {...sharedProps} question={qCode} onAutoGradeSubmit={onCode} />);
    const slot1 = screen.getByLabelText("代码填空 [1]");
    fireEvent.change(slot1, { target: { value: "mid" } });
    fireEvent.keyDown(slot1, { key: "Enter" });
    expect(onCode).toHaveBeenCalledWith(
      expect.objectContaining({ gradeResult: expect.objectContaining({ outcome: "correct" }) }),
    );

    // 3. Output prediction fill
    const onOutput = vi.fn();
    const qOutput: QuestionItem<"fill"> = {
      ...common,
      id: "qf3",
      stem: "输出",
      payload: {
        variant: "output",
        intro: "预测输出",
        language: "c",
        code: 'printf("42");',
        expectedOutput: "42",
      },
    };
    rerender(<FillRenderer {...sharedProps} question={qOutput} onAutoGradeSubmit={onOutput} />);
    fireEvent.change(screen.getByPlaceholderText("程序输出"), { target: { value: "42" } });
    fireEvent.click(screen.getByRole("button", { name: "提交核对" }));
    expect(onOutput).toHaveBeenCalledWith(
      expect.objectContaining({ gradeResult: expect.objectContaining({ outcome: "correct" }) }),
    );

    // 4. Table fill
    const onTable = vi.fn();
    const qTable: QuestionItem<"fill"> = {
      ...common,
      id: "qf4",
      stem: "填表",
      payload: {
        variant: "table",
        headers: ["项目", "值"],
        rows: [[{ text: "复杂度" }, { blankId: "c1", expected: "O(1)" }]],
      },
    };
    rerender(<FillRenderer {...sharedProps} question={qTable} onAutoGradeSubmit={onTable} />);
    const cell = screen.getByLabelText("表格空格 c1");
    fireEvent.change(cell, { target: { value: "O(1)" } });
    fireEvent.keyDown(cell, { key: "Enter" });
    expect(onTable).toHaveBeenCalledWith(
      expect.objectContaining({ gradeResult: expect.objectContaining({ outcome: "correct" }) }),
    );
  });

  it.each([
    {
      mode: "drill",
      ratingMode: "two",
      labels: ["独立做出", "部分做出", "卡住 · 不会"],
      ratings: [3, 2, 1],
    },
    {
      mode: "drill",
      ratingMode: "four",
      labels: ["独立做出", "部分做出", "卡住 · 不会"],
      ratings: [3, 2, 1],
    },
    { mode: "fsrs", ratingMode: "two", labels: ["没记住 · 重来", "记住了"], ratings: [1, 3] },
    {
      mode: "fsrs",
      ratingMode: "four",
      labels: ["重来", "较难", "记得", "简单"],
      ratings: [1, 2, 3, 4],
    },
  ] as const)(
    "$mode / $ratingMode 的自评数字键和按钮提交相同结果",
    ({ mode, ratingMode, labels, ratings }) => {
      const props = {
        ...makeAdapterProps(),
        draftText: "我的草稿",
        mode,
        settings: { ...BASE_SETTINGS, ratingMode },
        revealed: true,
      };
      const { onSelfGrade } = props;
      const { rerender } = render(<></>);
      for (const compact of [true, false]) {
        const question = { ...qaBase, id: "q", stem: "写出公式。", payload: { compact } };
        const Renderer = compact ? QaMainRenderer : QaWorkspaceRenderer;
        rerender(<Renderer {...props} question={question} />);
        if (!compact) fireEvent.keyDown(screen.getByRole("textbox"), { key: "1" });
        fireEvent.keyDown(window, { key: "1", ctrlKey: true });
        fireEvent.keyDown(window, { key: String(labels.length + 1) });
        expect(onSelfGrade).not.toHaveBeenCalled();

        labels.forEach((label, index) => {
          const key = String(index + 1);
          const fsrsRating = ratings[index];
          const outcome = fsrsRating === 1 ? "wrong" : fsrsRating === 2 ? "partial" : "correct";
          fireEvent.click(screen.getByRole("button", { name: key + " " + label }));
          fireEvent.keyDown(window, { key });
          const grade = { outcome, fsrsRating, ...(!compact && { userAnswer: "我的草稿" }) };
          expect(onSelfGrade.mock.calls).toEqual([[grade], [grade]]);
          onSelfGrade.mockClear();
        });
      }
    },
  );

  it("renders Compact, MultiPart, and Standard QA adapters plus workspaces and splits", () => {
    const compactQ: QuestionItem<"qa"> = {
      ...qaBase,
      id: "qq1",
      stem: "/p/",
      payload: { compact: true, reversible: true, audioUrls: ["/vault-assets/p.mp3"] },
    };
    expect(questionUsesSplitLayout(compactQ)).toBe(false);
    expect(getFrontendAdapter("qa").type).toBe("qa");

    const baseQaProps = {
      ...makeAdapterProps(),
      mode: "fsrs" as const,
      draftText: "我的草稿",
      settings: { ...BASE_SETTINGS, ratingMode: "four" as const },
    };

    const { rerender } = render(<QaMainRenderer {...baseQaProps} question={compactQ} />);
    fireEvent.click(screen.getByRole("button", { name: "切换反向" }));
    fireEvent.click(screen.getByRole("button", { name: "显示参考答案 (Space)" }));
    rerender(<QaMainRenderer {...baseQaProps} question={compactQ} revealed />);
    fireEvent.click(screen.getByRole("button", { name: /简单/ }));
    expect(baseQaProps.onSelfGrade).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "correct", fsrsRating: 4 }),
    );

    // Standard split QA
    const stdQ: QuestionItem<"qa"> = {
      ...qaBase,
      id: "qq2",
      stem: "证明格林公式。",
      payload: {
        compact: false,
        preferredWorkspace: "text",
        codeLanguage: "ts",
        checkpoints: ["闭合条件"],
      },
    };
    expect(questionUsesSplitLayout(stdQ)).toBe(true);
    rerender(
      <>
        <QaMainRenderer {...baseQaProps} question={stdQ} revealed />
        <QaWorkspaceRenderer {...baseQaProps} question={stdQ} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "公式预览" }));
    fireEvent.click(screen.getByRole("button", { name: "手写草稿板" }));
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
    expect(screen.getByTestId("ink-canvas-stage")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "代码 (ts)" }));

    // Multi-part QA
    const multiQ: QuestionItem<"qa"> = {
      ...qaBase,
      id: "qq3",
      stem: "材料背景",
      payload: {
        subQuestions: [
          { id: "sub_1", prompt: "第一问", answer: "答一" },
          { id: "sub_2", prompt: "第二问", answer: "答二" },
        ],
      },
    };
    expect(questionUsesSplitLayout(multiQ)).toBe(true);
    rerender(
      <>
        <QaMainRenderer {...baseQaProps} question={multiQ} />
        <QaWorkspaceRenderer {...baseQaProps} question={multiQ} />
      </>,
    );
    expect(screen.getByText(/分问作答 \(2\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /展开全部答案/ }));
    expect(screen.getByText("答一")).toBeInTheDocument();
  });

  it("supports SketchCanvas drawing, tool switching, undo, and clear", async () => {
    const onChange = vi.fn();
    render(<SketchCanvas source="mock" questionId="sketch-test-1" onChange={onChange} />);
    const stage = screen.getByTestId("ink-canvas-stage");
    const canvas = stage.querySelectorAll("canvas")[3] ?? stage.querySelector("canvas")!;
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "pen", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: "pen",
      clientX: 30,
      clientY: 40,
      pressure: 0.5,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40 });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("data:image/png;base64,SNAP"));

    expect(document.querySelector(".pw-ink-hud-dock")).toBeNull();
    const sheet = screen.getByTestId("ink-sheet");
    const chooseTool = (name: string) => {
      const surface = screen.getByTestId("ink-surface");
      const pen = { pointerId: 9, pointerType: "pen", button: 1, clientX: 160, clientY: 120 };
      fireEvent.pointerDown(surface, { ...pen, buttons: 4 });
      fireEvent.pointerUp(surface, { ...pen, buttons: 0 });
      fireEvent.click(screen.getByRole("menuitem", { name }));
    };
    expect(sheet).toHaveAttribute("data-strokes", "1");
    chooseTool("橡皮");
    expect(sheet).toHaveAttribute("data-tool", "eraser-stroke");
    chooseTool("推演蓝");
    expect(sheet).toHaveAttribute("data-color", "blue");
    chooseTool("撤销");
    expect(sheet).toHaveAttribute("data-strokes", "0");
    chooseTool("重做");
    expect(sheet).toHaveAttribute("data-strokes", "1");
    fireEvent.click(screen.getByRole("button", { name: "清空当前页" }));
    expect(sheet).toHaveAttribute("data-strokes", "0");
    expect(screen.getByTestId("math-ink-board")).toBeInTheDocument();
  });
});
