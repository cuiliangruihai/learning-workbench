import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { practiceApi } from "../api";
import { RoadmapPanel } from "../components/RoadmapPanel";
import {
  buildMilestonePrompt,
  buildRoadmapContext,
  matchMilestoneQuestions,
  parseRoadmapImport,
  resolveSubjectGraph,
} from "../roadmap";
import type { LearningRoadmap, QuestionItem } from "../types";

const SAMPLE_ROADMAP: LearningRoadmap = {
  id: "linear-algebra",
  title: "线性代数",
  goal: "看懂矩阵变换与分解",
  skip: ["克莱姆法则"],
  sources: ["3B1B《线性代数的本质》"],
  updatedAt: "2026-01-01T00:00:00.000Z",
  clusters: [
    { id: "space", title: "空间与变换", tone: "amber" },
    { id: "solve", title: "退化与求解", tone: "green" },
  ],
  milestones: [
    {
      id: "space",
      clusterId: "space",
      title: "空间与变换",
      question: "向量和矩阵是什么？",
      passCriteria: "能解释列向量对应基变换",
      status: "active",
      dependsOn: [],
      sources: ["3B1B 第 1–4 集"],
      decks: ["排序"],
      knowledgeLinks: ["基变换"],
      material: "### 核心直觉\n\n矩阵的两列就是基向量的新落点。",
      note: "",
    },
    {
      id: "det",
      clusterId: "solve",
      title: "组合与退化",
      question: "何时压扁空间？",
      passCriteria: "理解 det=0 与不可逆",
      status: "pending",
      dependsOn: ["space"],
      sources: [],
      decks: [],
      knowledgeLinks: [],
      material: "",
      note: "待验证",
    },
  ],
  edges: [{ from: "space", to: "det", type: "equivalence" }],
};

const SAMPLE_QUESTION: QuestionItem = {
  id: "q1",
  sourcePath: "check/408｜排序.md",
  sourceTitle: "408｜排序",
  subject: "408",
  deck: "排序",
  kind: "choice",
  payload: { options: [{ key: "A", text: "a" }], multiSelect: false, correctKeys: ["A"] },
  stem: "测试题",
  correctAnswer: "A",
  hints: [],
  knowledgeLinks: [],
  defaultInFsrs: false,
  lineNo: 1,
};

describe("roadmap helpers", () => {
  it("parses raw, fenced, and clustered property graph JSON drafts", () => {
    const fenced = parseRoadmapImport(
      '```json\n{"title":"线代","clusters":[{"id":"c1","title":"基础","tone":"amber"}],"nodes":[{"id":"n1","clusterId":"c1","title":"变换","status":"active"},{"id":"n2","clusterId":"c1","title":"逆"}],"edges":[{"from":"n1","to":"n2","type":"equivalence"}]}\n```',
    );
    expect(fenced.title).toBe("线代");
    expect(fenced.clusters).toHaveLength(1);
    expect(fenced.edges?.[0].type).toBe("equivalence");
    expect(fenced.milestones[0].status).toBe("active");

    const invalidStatus = parseRoadmapImport(
      JSON.stringify({ title: "线代", milestones: [{ title: "变换", status: "unknown" }] }),
    );
    expect(invalidStatus.milestones[0].status).toBe("pending");

    expect(() => parseRoadmapImport("")).toThrow(/填入/);
    expect(() => parseRoadmapImport("{bad")).toThrow(/JSON/);
    expect(() => parseRoadmapImport("[]")).toThrow(/对象/);
    expect(() => parseRoadmapImport("{}")).toThrow(/title/);
    expect(() => parseRoadmapImport('{"title":"x","milestones":[]}')).toThrow(/milestones/);
    expect(() => parseRoadmapImport('{"title":"x","milestones":[1]}')).toThrow(/对象/);
    expect(() => parseRoadmapImport('{"title":"x","milestones":[{}]}')).toThrow(/title/);
  });

  it("matches questions, builds prompts, resolves cluster groups, and routes orthogonal edges", () => {
    expect(matchMilestoneQuestions(SAMPLE_ROADMAP.milestones[0], [SAMPLE_QUESTION])).toHaveLength(
      1,
    );
    expect(matchMilestoneQuestions(SAMPLE_ROADMAP.milestones[1], [SAMPLE_QUESTION])).toHaveLength(
      0,
    );
    const context = buildRoadmapContext(SAMPLE_ROADMAP);
    expect(context).toContain("# 学习路线图：线性代数");
    expect(context).toContain("先跳过：克莱姆法则");
    expect(context).toContain("备注：待验证");

    const prompt = buildMilestonePrompt(SAMPLE_ROADMAP, SAMPLE_ROADMAP.milestones[0]);
    expect(prompt).toContain("当前关口：空间与变换");
    expect(prompt).toContain("2 道先试诊断题");

    const resolved = resolveSubjectGraph(SAMPLE_ROADMAP);
    expect(resolved.groups).toHaveLength(2);
    expect(resolved.edges).toEqual([{ from: "space", to: "det", type: "equivalence" }]);

    // Legacy roadmap without explicit clusters/edges synthesizes a single group and prerequisite edges
    const legacy = resolveSubjectGraph({
      ...SAMPLE_ROADMAP,
      clusters: undefined,
      edges: undefined,
    });
    expect(legacy.groups).toHaveLength(1);
    expect(legacy.edges).toEqual([{ from: "space", to: "det", type: "prerequisite" }]);
  });
});

describe("RoadmapPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it("navigates gallery -> clustered subject graph -> node learning material and persists updates", async () => {
    const updatedRoadmap: LearningRoadmap = {
      ...SAMPLE_ROADMAP,
      milestones: [
        {
          ...SAMPLE_ROADMAP.milestones[0],
          status: "passed",
          material: "更新后的直觉说明",
          note: "已掌握基向量",
        },
        SAMPLE_ROADMAP.milestones[1],
      ],
    };
    vi.spyOn(practiceApi.mock, "listRoadmaps").mockResolvedValue({
      source: "mock",
      roadmaps: [SAMPLE_ROADMAP],
    });
    vi.spyOn(practiceApi.mock, "updateMilestone").mockResolvedValue({
      roadmap: updatedRoadmap,
      roadmaps: [updatedRoadmap],
    });
    vi.spyOn(practiceApi, "getKnowledge").mockResolvedValue({
      title: "基变换",
      path: "knowledge/基变换.md",
      tags: [],
      content: "这里是基变换的笔记正文。",
    });

    const onStartMilestone = vi.fn();
    const onOpenKnowledge = vi.fn();
    render(
      <RoadmapPanel
        source="mock"
        questions={[SAMPLE_QUESTION]}
        onStartMilestone={onStartMilestone}
        onOpenKnowledge={onOpenKnowledge}
      />,
    );

    // Stage 1: minimal gallery card shows subject title, progress, and editorial spot SVG
    const card = await screen.findByTestId("roadmap-card-linear-algebra");
    expect(card).toHaveTextContent("线性代数");
    expect(card).toHaveTextContent("0/2");
    expect(card).not.toHaveTextContent("空间与变换");
    expect(card.querySelector('[data-testid="subject-spot-svg"]')).toHaveAttribute(
      "data-kind",
      "linear-algebra",
    );

    // Stage 2: click card -> flat chapter list (no explanatory footer strip or graph canvas)
    fireEvent.click(card);
    const chapterList = await screen.findByTestId("roadmap-graph");
    expect(chapterList.querySelector("svg.pw-og-svg")).toBeNull();
    expect(screen.getByText("0/2 已过")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "空间与变换" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "退化与求解" })).toBeInTheDocument();
    expect(screen.queryByText(/克莱姆法则/)).not.toBeInTheDocument();

    // Stage 3: click chapter row -> opens learning material with clickable related link
    const spaceNode = screen.getByTestId("roadmap-node-space");
    fireEvent.click(spaceNode);
    expect(await screen.findByTestId("roadmap-material")).toBeInTheDocument();
    expect(await screen.findByText("矩阵的两列就是基向量的新落点。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关联：组合与退化" })).toBeInTheDocument();

    // Switch to linked vault knowledge note tab
    fireEvent.click(screen.getByRole("tab", { name: "基变换" }));
    expect(await screen.findByText("这里是基变换的笔记正文。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开笔记" }));
    expect(onOpenKnowledge).toHaveBeenCalledWith("基变换");

    // Switch back to material tab & edit material
    fireEvent.click(screen.getByRole("tab", { name: "学习资料" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    fireEvent.change(screen.getByLabelText("空间与变换学习资料"), {
      target: { value: "更新后的直觉说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存资料" }));
    await waitFor(() =>
      expect(practiceApi.mock.updateMilestone).toHaveBeenCalledWith({
        roadmapId: "linear-algebra",
        milestoneId: "space",
        material: "更新后的直觉说明",
      }),
    );

    // Start matched milestone questions & copy prompt
    fireEvent.click(screen.getByRole("button", { name: "开始练习（1）" }));
    expect(onStartMilestone).toHaveBeenCalledWith(updatedRoadmap.milestones[0], [SAMPLE_QUESTION]);
    fireEvent.click(screen.getByRole("button", { name: "复制出题提示" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());

    // Status change & note edit
    fireEvent.change(screen.getByLabelText("空间与变换状态"), { target: { value: "passed" } });
    await waitFor(() =>
      expect(practiceApi.mock.updateMilestone).toHaveBeenCalledWith({
        roadmapId: "linear-algebra",
        milestoneId: "space",
        status: "passed",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "编辑备注" }));
    fireEvent.change(screen.getByLabelText("空间与变换备注"), {
      target: { value: "已掌握基向量" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
    await waitFor(() =>
      expect(practiceApi.mock.updateMilestone).toHaveBeenCalledWith({
        roadmapId: "linear-algebra",
        milestoneId: "space",
        note: "已掌握基向量",
      }),
    );

    // Pager to next node & back to map
    fireEvent.click(screen.getByRole("button", { name: "下一关：组合与退化" }));
    expect(screen.getByText("暂无学习资料")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回线性代数" }));
    expect(await screen.findByTestId("roadmap-graph")).toBeInTheDocument();
  });

  it("supports empty gallery, importing, editing, and deleting a roadmap", async () => {
    vi.spyOn(practiceApi.vault, "listRoadmaps").mockResolvedValue({
      source: "vault",
      roadmaps: [],
    });
    vi.spyOn(practiceApi.vault, "saveRoadmap").mockResolvedValue({
      roadmap: SAMPLE_ROADMAP,
      roadmaps: [SAMPLE_ROADMAP],
    });
    vi.spyOn(practiceApi.vault, "deleteRoadmap").mockResolvedValue({
      ok: true,
      roadmaps: [],
    });

    render(<RoadmapPanel source="vault" questions={[]} onStartMilestone={vi.fn()} />);
    expect(await screen.findByTestId("roadmap-gallery")).toBeInTheDocument();

    // Import modal with template -> lands on map view
    fireEvent.click(screen.getByRole("button", { name: "导入路线图…" }));
    fireEvent.click(screen.getByRole("button", { name: "填入示例" }));
    fireEvent.click(
      screen.getByRole("dialog", { name: "导入路线图" }).querySelector('button[type="submit"]')!,
    );
    await waitFor(() => expect(practiceApi.vault.saveRoadmap).toHaveBeenCalled());
    expect(await screen.findByTestId("roadmap-graph")).toBeInTheDocument();

    // Edit modal -> delete (two-step confirm) -> back to gallery
    fireEvent.click(screen.getByRole("button", { name: "编辑路线图" }));
    fireEvent.click(screen.getByRole("button", { name: "删除路线图…" }));
    fireEvent.click(screen.getByRole("button", { name: "删除路线图" }));
    await waitFor(() =>
      expect(practiceApi.vault.deleteRoadmap).toHaveBeenCalledWith("linear-algebra"),
    );
    expect(await screen.findByTestId("roadmap-gallery")).toBeInTheDocument();
  });

  it("shows error recovery when roadmap loading fails", async () => {
    const listSpy = vi
      .spyOn(practiceApi.mock, "listRoadmaps")
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({ source: "mock", roadmaps: [SAMPLE_ROADMAP] });

    render(<RoadmapPanel source="mock" questions={[]} onStartMilestone={vi.fn()} />);
    expect(await screen.findByText("网络异常")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("roadmap-card-linear-algebra")).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it("maps calculus, probability, and fallback subjects to distinct spot SVGs", async () => {
    const baseNode = SAMPLE_ROADMAP.milestones[0];
    const items: LearningRoadmap[] = [
      {
        ...SAMPLE_ROADMAP,
        id: "calculus",
        title: "微积分",
        clusters: undefined,
        edges: undefined,
        milestones: [{ ...baseNode, id: "c1", title: "极限" }],
      },
      {
        ...SAMPLE_ROADMAP,
        id: "prob-stat",
        title: "概率论与数理统计",
        clusters: undefined,
        edges: undefined,
        milestones: [{ ...baseNode, id: "p1", title: "随机变量" }],
      },
      {
        ...SAMPLE_ROADMAP,
        id: "quick-notes",
        title: "速览",
        clusters: undefined,
        edges: undefined,
        milestones: [{ ...baseNode, id: "m1", title: "第一节" }],
      },
    ];
    vi.spyOn(practiceApi.mock, "listRoadmaps").mockResolvedValue({
      source: "mock",
      roadmaps: items,
    });

    render(<RoadmapPanel source="mock" questions={[]} onStartMilestone={vi.fn()} />);

    const calcCard = await screen.findByTestId("roadmap-card-calculus");
    expect(calcCard.querySelector('[data-testid="subject-spot-svg"]')).toHaveAttribute(
      "data-kind",
      "calculus",
    );

    const probCard = screen.getByTestId("roadmap-card-prob-stat");
    expect(probCard.querySelector('[data-testid="subject-spot-svg"]')).toHaveAttribute(
      "data-kind",
      "probability",
    );

    const card = screen.getByTestId("roadmap-card-quick-notes");
    expect(card).toHaveTextContent("速览");
    expect(card).toHaveTextContent("0/1");
    expect(card.querySelector('[data-testid="subject-spot-svg"]')).toHaveAttribute(
      "data-kind",
      "blocks",
    );
  });

  it("renders simple guide titles on outside, swaps to formal label when passed, and opens material", async () => {
    const guided: LearningRoadmap = {
      ...SAMPLE_ROADMAP,
      clusters: [
        {
          id: "ch1",
          title: "矩阵",
          tone: "amber",
          guide: {
            start: "解二元方程组",
            end: "会判能不能倒推",
            steps: [
              {
                label: "怎么写、怎么算",
                hint: "系数抄成表再相乘",
                passedLabel: "1.1 矩阵乘法",
                milestoneId: "space",
              },
              {
                label: "有没有唯一解",
                hint: "算一个数判断",
                passedLabel: "1.2 行列式",
                milestoneId: "det",
              },
            ],
          },
        },
      ],
      milestones: [
        { ...SAMPLE_ROADMAP.milestones[0], id: "space", clusterId: "ch1", status: "passed" },
        { ...SAMPLE_ROADMAP.milestones[1], id: "det", clusterId: "ch1", status: "active" },
      ],
      edges: [],
    };
    vi.spyOn(practiceApi.mock, "listRoadmaps").mockResolvedValue({
      source: "mock",
      roadmaps: [guided],
    });

    render(<RoadmapPanel source="mock" questions={[]} onStartMilestone={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("roadmap-card-linear-algebra"));

    const list = await screen.findByTestId("roadmap-graph");
    expect(list).toHaveTextContent("1.1 矩阵乘法");
    expect(list).toHaveTextContent("有没有唯一解");
    expect(list).not.toHaveTextContent("1.2 行列式");
    expect(list).not.toHaveTextContent("解二元方程组");
    expect(screen.queryByTestId("chapter-guide-ch1")).toBeNull();

    fireEvent.click(screen.getByTestId("roadmap-node-det"));
    expect(await screen.findByTestId("roadmap-material")).toBeInTheDocument();
  });

  it("renders interactive color-coded matrix demo on m-1-1-mul and switches cells and AB/BA order", async () => {
    const laRoadmap: LearningRoadmap = {
      ...SAMPLE_ROADMAP,
      id: "linear-algebra",
      milestones: [
        {
          ...SAMPLE_ROADMAP.milestones[0],
          id: "m-1-1-mul",
          title: "1.1.1 矩阵乘法与可交换性",
          material: "### 总结\n\n- 左列 = 右行。",
        },
      ],
      edges: [],
    };
    vi.spyOn(practiceApi.vault, "listRoadmaps").mockResolvedValue({
      source: "vault",
      roadmaps: [laRoadmap],
    });

    render(<RoadmapPanel source="vault" questions={[]} onStartMilestone={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("roadmap-card-linear-algebra"));
    fireEvent.click(await screen.findByTestId("roadmap-node-m-1-1-mul"));

    const demo = await screen.findByTestId("matrix-step-demo");
    expect(demo).toHaveTextContent("即 y₁ 里 x₁ 的系数");

    fireEvent.click(screen.getByRole("button", { name: "结果矩阵 第 1 行第 2 列，值 3" }));
    expect(demo).toHaveTextContent("即 y₁ 里 x₂ 的系数");

    fireEvent.click(screen.getByRole("button", { name: "BA" }));
    expect(demo).toHaveTextContent("换序结果不同（交换律失效）");
    expect(screen.getByRole("button", { name: "例题结果 BA 第 2 行第 1 列，值 -2" })).toBeTruthy();
  });
});
