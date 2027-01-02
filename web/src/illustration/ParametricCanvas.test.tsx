import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  ParametricCanvas,
  compileMathExpression,
  computeEigen2d,
  computeGraphLayout,
  evaluateMathExpression,
  parseMathExpression,
  type GraphDiagram,
  type ParametricDiagram,
} from "./ParametricCanvas";
import {
  ProposalInbox,
  postStudyContext,
  type StagedProposal,
} from "../practice/components/ProposalInbox";

test("递归下降数学求值器支持白名单运算与函数，拒绝非法/注入表达式", () => {
  expect(evaluateMathExpression("2 + 3 * 4")).toBe(14);
  expect(evaluateMathExpression("2^3^2")).toBe(512);
  expect(evaluateMathExpression("-x^2 + 3x - 1", { x: 2 })).toBe(1);
  expect(evaluateMathExpression("sin(pi / 2) + cos(0)")).toBeCloseTo(2, 6);
  expect(evaluateMathExpression("ln(e) + log(100) + sqrt(9) + abs(-4)")).toBeCloseTo(10, 6);
  expect(evaluateMathExpression("pow(2, 4) + min(3, 1, 5) + max(2, 8)")).toBe(25);
  expect(evaluateMathExpression("exp(0) + log(8, 2)")).toBeCloseTo(4, 6);
  expect(evaluateMathExpression("1e-2 * 100")).toBeCloseTo(1, 6);
  expect(evaluateMathExpression("tan(0)")).toBeCloseTo(0, 6);
  expect(evaluateMathExpression("1 / 0")).toBeNaN();
  expect(evaluateMathExpression(42)).toBe(42);
  expect(evaluateMathExpression(Number.POSITIVE_INFINITY)).toBeNaN();

  for (const unsafe of [
    "eval('1+1')",
    "constructor",
    "__proto__",
    "prototype",
    "window.alert(1)",
    "sin",
    "pow(2)",
    "2 + (3",
    "2 + 3)",
    "",
    "a".repeat(300),
    "(".repeat(40) + "1" + ")".repeat(40),
  ]) {
    expect(() => parseMathExpression(unsafe)).toThrow();
    expect(compileMathExpression(unsafe)({})).toBeNaN();
  }
});

test("computeEigen2d 准确计算实特征值、标量矩阵与复特征值", () => {
  const shear = computeEigen2d(2, 1, 0, 1);
  expect(shear.det).toBe(2);
  expect(shear.trace).toBe(3);
  expect(shear.real).toBe(true);
  expect(shear.eigenvalues).toEqual([2, 1]);
  expect(shear.eigenvectors.length).toBe(2);

  const scalar = computeEigen2d(3, 0, 0, 3);
  expect(scalar.real).toBe(true);
  expect(scalar.eigenvectors.length).toBe(2);

  const rotation = computeEigen2d(0, -1, 1, 0);
  expect(rotation.det).toBe(1);
  expect(rotation.real).toBe(false);
  expect(rotation.eigenvectors).toEqual([]);
});

test("ParametricCanvas 渲染函数曲线、参数曲线、2x2 矩阵变换与实时滑块联动", async () => {
  const diagram: ParametricDiagram = {
    mode: "parametric",
    title: "线性变换与曲线",
    tex: "f(x) = a \\sin(x)",
    viewport: { xMin: -4, xMax: 4, yMin: -3, yMax: 3 },
    params: [
      { name: "a", label: "缩放 a", min: -2, max: 3, step: 0.5, initial: 2 },
      { name: "b", label: "错切 b", min: -2, max: 2, step: 0.5, initial: 0 },
    ],
    plots: [
      { fn: "a * sin(x)", label: "正弦", color: "blue", tex: "y=a\\sin x" },
      { parametric: ["cos(t)", "sin(t)", 0, 6.28], color: "muted", dashed: true },
    ],
    vectors: [{ from: [0, 0], to: ["a", "b"], label: "v", color: "orange" }],
    points: [{ x: "a", y: "b", label: "P", color: "green", hollow: true }],
    matrix2d: {
      entries: [
        ["a", "b"],
        [0, 1],
      ],
      showGrid: true,
      showBasis: true,
      showEigenvectors: true,
      showUnitCircle: true,
      showDetArea: true,
    },
    caption: "拖动滑块观察矩阵行列式和曲线变化。",
  };

  render(<ParametricCanvas diagram={diagram} />);
  expect(screen.getByText("线性变换与曲线")).toBeVisible();
  expect(screen.getByTestId("matrix2d-layer")).toBeInTheDocument();
  expect(screen.getByTestId("matrix2d-metrics")).toHaveTextContent("det = 2");
  expect(screen.getByTestId("parametric-plot-0")).toHaveAttribute("d");
  expect(screen.getByTestId("parametric-point-0")).toBeInTheDocument();

  const sliderA = screen.getByRole("slider", { name: "缩放 a" });
  const beforePath = screen.getByTestId("parametric-plot-0").getAttribute("d");
  fireEvent.change(sliderA, { target: { value: "3" } });
  expect(screen.getByTestId("matrix2d-metrics")).toHaveTextContent("det = 3");
  expect(screen.getByTestId("parametric-plot-0").getAttribute("d")).not.toBe(beforePath);

  // Reset restores initial parameter values
  fireEvent.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByTestId("matrix2d-metrics")).toHaveTextContent("det = 2");

  // KaTeX lazily renders formula markup
  await waitFor(() => {
    expect(screen.getByTestId("parametric-formulas").innerHTML).toContain("katex");
  });
});

test("ParametricCanvas graph 模式支持自动布局与分步推进交互", () => {
  // Layout helpers cover acyclic layered, cyclic circular, and horizontal modes
  const acyclicCoords = computeGraphLayout(
    [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
      { id: "c", label: "C" },
    ],
    [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
    "auto",
  );
  expect(acyclicCoords.get("a")!.x).toBeLessThan(acyclicCoords.get("b")!.x);
  expect(acyclicCoords.get("b")!.x).toBeLessThan(acyclicCoords.get("c")!.x);

  const cyclicCoords = computeGraphLayout(
    [
      { id: "s1", label: "S1" },
      { id: "s2", label: "S2" },
      { id: "s3", label: "S3" },
    ],
    [
      { from: "s1", to: "s2" },
      { from: "s2", to: "s3" },
      { from: "s3", to: "s1" },
    ],
    "auto",
  );
  expect(cyclicCoords.size).toBe(3);

  const graphDiagram: GraphDiagram = {
    mode: "graph",
    title: "进程状态机",
    graph: {
      nodes: [
        { id: "blocked", label: "阻塞", state: "muted" },
        { id: "ready", label: "就绪" },
        { id: "running", label: "运行" },
      ],
      edges: [
        { from: "blocked", to: "ready", label: "I/O 完成" },
        { from: "ready", to: "running", label: "调度" },
        { from: "running", to: "ready", label: "时间片" },
        { from: "running", to: "running", label: "继续" },
      ],
    },
    steps: [
      {
        label: "等待 I/O",
        caption: "进程处于阻塞态。",
        nodeStates: { blocked: "active" },
      },
      {
        label: "进入就绪",
        caption: "I/O 完成进入就绪队列。",
        nodeStates: { blocked: "visited", ready: "active" },
        activeEdges: ["blocked->ready"],
      },
    ],
  };

  render(<ParametricCanvas diagram={graphDiagram} />);
  expect(screen.getByText("进程处于阻塞态。")).toBeVisible();
  expect(screen.getByText("1/2")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  expect(screen.getByText("I/O 完成进入就绪队列。")).toBeVisible();
  expect(screen.getByText("2/2")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "上一步" }));
  expect(screen.getByText("进程处于阻塞态。")).toBeVisible();
});

test("ProposalInbox 空时完全隐藏，有待审提案时支持勾选题目、切换策略、采纳与忽略", async () => {
  const { container, rerender } = render(<ProposalInbox source="mock" proposals={[]} />);
  expect(container).toBeEmptyDOMElement();

  const sample: StagedProposal = {
    id: "prop_1",
    source: "mock",
    kind: "learning_unit",
    status: "pending",
    title: "格林公式奇点挖洞法",
    subject: "数学",
    deck: "多元微积分",
    mentalModel: "先检奇点，再决定挖洞定向。",
    triggerSignals: ["分母出现 x^2+y^2"],
    preconditions: ["区域内偏导连续"],
    counterexamples: ["包围原点误算为 0"],
    recommendedStrategy: "once",
    sourceRef: "同济高数 11.3",
    confidence: "high",
    draftQuestions: [
      {
        id: "q1",
        kind: "choice",
        role: "diagnostic",
        stem: "原点奇点是否需要挖洞？",
        correctAnswer: "需要",
      },
      {
        id: "q2",
        kind: "qa",
        role: "counterexample",
        stem: "不含原点时积分值？",
        correctAnswer: "0",
      },
    ],
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  };

  const onApprove = vi.fn().mockResolvedValue(undefined);
  const onReject = vi.fn().mockResolvedValue(undefined);
  rerender(
    <ProposalInbox source="mock" proposals={[sample]} onApprove={onApprove} onReject={onReject} />,
  );

  expect(screen.getByTestId("proposal-inbox")).toBeVisible();
  expect(screen.getByTestId("proposal-pending-count")).toHaveTextContent("1");
  expect(screen.getByText("先检奇点，再决定挖洞定向。")).toBeVisible();
  expect(screen.getByText("分母出现 x^2+y^2")).toBeVisible();

  // Uncheck the second question and switch strategy to FSRS
  const checkboxes = screen.getAllByRole("checkbox");
  expect(checkboxes).toHaveLength(2);
  fireEvent.click(checkboxes[1]);
  fireEvent.click(screen.getByRole("button", { name: "FSRS" }));
  fireEvent.click(screen.getByRole("button", { name: "采纳 1 题" }));

  await waitFor(() => {
    expect(onApprove).toHaveBeenCalledWith("prop_1", {
      selectedQuestionIds: ["q1"],
      recommendedStrategy: "fsrs",
    });
  });

  fireEvent.click(screen.getByRole("button", { name: "忽略" }));
  await waitFor(() => {
    expect(onReject).toHaveBeenCalledWith("prop_1");
  });

  // postStudyContext sends beacon cleanly
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true }),
  } as Response);
  await postStudyContext({
    source: "mock",
    view: "practice",
    questionId: "q1",
    phase: "reviewing",
  });
  expect(fetchSpy).toHaveBeenCalledWith(
    "/api/practice/study-context",
    expect.objectContaining({ method: "POST" }),
  );
  fetchSpy.mockRestore();
});
