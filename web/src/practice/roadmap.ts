import type {
  LearningRoadmap,
  QuestionItem,
  RoadmapCluster,
  RoadmapClusterTone,
  RoadmapEdge,
  RoadmapEdgeType,
  RoadmapInput,
  RoadmapMilestone,
  RoadmapStatus,
} from "./types";

export const ROADMAP_STATUS_OPTIONS: ReadonlyArray<{ value: RoadmapStatus; label: string }> = [
  { value: "pending", label: "未开始" },
  { value: "active", label: "进行中" },
  { value: "stuck", label: "卡住" },
  { value: "passed", label: "已过" },
  { value: "skipped", label: "已跳过" },
];

export const ROADMAP_STATUS_LABELS: Record<RoadmapStatus, string> = {
  pending: "未开始",
  active: "进行中",
  stuck: "卡住",
  passed: "已过",
  skipped: "已跳过",
};

const VALID_STATUSES = new Set<string>(ROADMAP_STATUS_OPTIONS.map((o) => o.value));
const VALID_TONES = new Set<string>(["amber", "green", "blue", "coral", "slate"]);
const VALID_EDGE_TYPES = new Set<string>(["prerequisite", "equivalence"]);

export interface ResolvedClusterGroup {
  cluster: RoadmapCluster;
  nodes: RoadmapMilestone[];
}

/** Groups milestones into stable cluster bands and synthesizes edges if none are explicit. */
export function resolveSubjectGraph(roadmap: LearningRoadmap): {
  groups: ResolvedClusterGroup[];
  edges: RoadmapEdge[];
} {
  const clusters = roadmap.clusters ?? [];
  const groups: ResolvedClusterGroup[] = [];
  if (clusters.length > 0) {
    const byCluster = new Map<string, RoadmapMilestone[]>();
    for (const c of clusters) byCluster.set(c.id, []);
    const ungrouped: RoadmapMilestone[] = [];
    for (const m of roadmap.milestones) {
      if (m.clusterId && byCluster.has(m.clusterId)) byCluster.get(m.clusterId)!.push(m);
      else ungrouped.push(m);
    }
    for (const c of clusters) {
      const nodes = byCluster.get(c.id) ?? [];
      if (nodes.length > 0) groups.push({ cluster: c, nodes });
    }
    if (ungrouped.length > 0) {
      groups.push({ cluster: { id: "__other__", title: "其他", tone: "slate" }, nodes: ungrouped });
    }
  } else {
    groups.push({
      cluster: { id: "__all__", title: "", tone: "slate" },
      nodes: roadmap.milestones,
    });
  }

  const edges: RoadmapEdge[] =
    roadmap.edges && roadmap.edges.length > 0
      ? roadmap.edges
      : roadmap.milestones.flatMap((m) =>
          m.dependsOn.map((dep) => ({
            from: dep,
            to: m.id,
            type: "prerequisite" as RoadmapEdgeType,
          })),
        );

  return { groups, edges };
}

export const ROADMAP_IMPORT_TEMPLATE = JSON.stringify(
  {
    title: "线性代数",
    goal: "看懂机器学习中的矩阵运算与分解",
    skip: ["4×4 及以上手算行列式", "克莱姆法则"],
    sources: ["3Blue1Brown《线性代数的本质》", "Strang 讲义第 1–4 讲"],
    milestones: [
      {
        id: "space",
        title: "空间与变换",
        question: "向量和矩阵到底是什么？",
        passCriteria: "能解释列向量与基向量变换的对应",
        status: "active",
        dependsOn: [],
        sources: ["3B1B 第 1–4 集"],
        decks: [],
      },
      {
        id: "det",
        title: "组合与退化",
        question: "变换叠加后何时压扁空间、无法倒放？",
        passCriteria: "能说清 det=0 与不可逆、秩的联系",
        status: "pending",
        dependsOn: ["space"],
        sources: ["3B1B 第 5–7 集"],
        decks: [],
      },
    ],
  },
  null,
  2,
);

function cleanLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

export function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function splitTokens(text: string): string[] {
  return text
    .split(/[,，\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseRoadmapImport(raw: string): RoadmapInput {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("路线图 JSON 不能为空，粘贴内容或点击「填入示例」后再导入。");
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = (fence ? fence[1] : trimmed).trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("JSON 解析失败，检查括号、引号与逗号后重试。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("路线图 JSON 须为对象（以 { 开头），修改格式或参考示例后重试。");
  }
  const obj = parsed as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!title) throw new Error("缺少路线图标题（title），补充后再导入。");
  const rawNodes = Array.isArray(obj.nodes)
    ? obj.nodes
    : Array.isArray(obj.milestones)
      ? obj.milestones
      : [];
  if (rawNodes.length === 0) {
    throw new Error("缺少关口列表（milestones），至少添加一个关口后再导入。");
  }

  const clusters: RoadmapCluster[] = Array.isArray(obj.clusters)
    ? obj.clusters
        .filter((entry): entry is Record<string, unknown> =>
          Boolean(entry && typeof entry === "object"),
        )
        .map((c) => ({
          id: typeof c.id === "string" ? c.id.trim() : "",
          title: typeof c.title === "string" ? c.title.trim() : "",
          tone: (VALID_TONES.has(String(c.tone)) ? c.tone : "slate") as RoadmapClusterTone,
        }))
        .filter((c) => c.id && c.title)
    : [];

  const milestones = rawNodes.map((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`第 ${idx + 1} 个关口格式错误，须为包含 title 的对象，修改后再导入。`);
    }
    const m = entry as Record<string, unknown>;
    const mTitle = typeof m.title === "string" ? m.title.trim() : "";
    if (!mTitle) throw new Error(`第 ${idx + 1} 个关口缺少标题（title），补充后再导入。`);
    const rawStatus = typeof m.status === "string" ? m.status.trim() : "pending";
    const status = (VALID_STATUSES.has(rawStatus) ? rawStatus : "pending") as RoadmapStatus;
    return {
      ...(typeof m.id === "string" && m.id.trim() ? { id: m.id.trim() } : {}),
      ...(typeof m.clusterId === "string" && m.clusterId.trim()
        ? { clusterId: m.clusterId.trim() }
        : {}),
      title: mTitle,
      question: typeof m.question === "string" ? m.question.trim() : "",
      passCriteria: typeof m.passCriteria === "string" ? m.passCriteria.trim() : "",
      status,
      dependsOn: cleanLines(m.dependsOn),
      sources: cleanLines(m.sources),
      decks: cleanLines(m.decks),
      knowledgeLinks: cleanLines(m.knowledgeLinks),
      material: typeof m.material === "string" ? m.material.trim() : "",
      note: typeof m.note === "string" ? m.note.trim() : "",
    };
  });

  const edges: RoadmapEdge[] = Array.isArray(obj.edges)
    ? obj.edges
        .filter((entry): entry is Record<string, unknown> =>
          Boolean(entry && typeof entry === "object"),
        )
        .map((e) => ({
          from: typeof e.from === "string" ? e.from.trim() : "",
          to: typeof e.to === "string" ? e.to.trim() : "",
          type: (VALID_EDGE_TYPES.has(String(e.type)) ? e.type : "prerequisite") as RoadmapEdgeType,
        }))
        .filter((e) => e.from && e.to)
    : [];

  return {
    ...(typeof obj.id === "string" && obj.id.trim() ? { id: obj.id.trim() } : {}),
    title,
    goal: typeof obj.goal === "string" ? obj.goal.trim() : "",
    skip: cleanLines(obj.skip),
    sources: cleanLines(obj.sources),
    ...(clusters.length ? { clusters } : {}),
    milestones,
    ...(edges.length ? { edges } : {}),
  };
}

export function matchMilestoneQuestions(
  milestone: RoadmapMilestone,
  questions: QuestionItem[],
): QuestionItem[] {
  if (!milestone.decks.length) return [];
  const targets = new Set(milestone.decks.map((d) => d.trim().toLowerCase()).filter(Boolean));
  return questions.filter((q) => {
    const fields = [q.deck, q.subject, q.sourceTitle, q.sourcePath];
    return fields.some((f) => targets.has(f.trim().toLowerCase()));
  });
}

export function buildRoadmapContext(roadmap: LearningRoadmap): string {
  const lines: string[] = [`# 学习路线图：${roadmap.title}`];
  if (roadmap.goal) lines.push(`目标：${roadmap.goal}`);
  if (roadmap.skip.length) lines.push(`先跳过：${roadmap.skip.join("、")}`);
  if (roadmap.sources.length) lines.push(`参考来源：${roadmap.sources.join("；")}`);
  lines.push("", "## 关口");
  roadmap.milestones.forEach((m, idx) => {
    const parts = [`${idx + 1}. ${m.title}（${ROADMAP_STATUS_LABELS[m.status]}）`];
    if (m.question) parts.push(`核心问题：${m.question}`);
    if (m.passCriteria) parts.push(`过关标准：${m.passCriteria}`);
    if (m.sources.length) parts.push(`参考来源：${m.sources.join("；")}`);
    if (m.note) parts.push(`备注：${m.note}`);
    lines.push(parts.join("\n   "));
  });
  return lines.join("\n");
}

export function buildMilestonePrompt(
  roadmap: LearningRoadmap,
  milestone: RoadmapMilestone,
): string {
  const lines: string[] = [
    `路线图：${roadmap.title}`,
    roadmap.goal ? `目标：${roadmap.goal}` : "",
    roadmap.skip.length ? `先跳过：${roadmap.skip.join("、")}` : "",
    `当前关口：${milestone.title}`,
    milestone.question ? `核心问题：${milestone.question}` : "",
    milestone.passCriteria ? `过关标准：${milestone.passCriteria}` : "",
    milestone.sources.length ? `参考来源：${milestone.sources.join("；")}` : "",
    milestone.note ? `备注：${milestone.note}` : "",
    "",
    "请把本关整理成一个最小学习包：",
    "1. 一屏心智模型（机制、成立条件、边界）；",
    "2. 2 道先试诊断题（答案隐藏/放在末尾）；",
    "3. 关键要点与 2–3 个最易错反例；",
    "4. 3–4 道辨析/迁移题（附分级提示与错因要点）；",
    "5. 建议哪些进 FSRS 长期巩固，哪些只练一次。",
  ];
  return lines.filter((line, idx, arr) => line !== "" || arr[idx - 1] !== "").join("\n");
}
