import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const ROADMAP_STATUSES = [
  'pending',
  'active',
  'stuck',
  'passed',
  'skipped',
];

export const CLUSTER_TONES = ['amber', 'green', 'blue', 'coral', 'slate'];
export const EDGE_TYPES = ['prerequisite', 'equivalence'];

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

const stringList = (maxItems, maxLen) =>
  z.array(z.string().trim().min(1).max(maxLen)).max(maxItems).default([]);

const clusterInputSchema = z.object({
  id: z.string().trim().regex(SAFE_ID_RE, '板块 ID 无效'),
  title: z.string().trim().min(1, '板块标题不能为空').max(40),
  tone: z.enum(CLUSTER_TONES).default('slate'),
});

const edgeInputSchema = z.object({
  from: z.string().trim().regex(SAFE_ID_RE, '边起点 ID 无效'),
  to: z.string().trim().regex(SAFE_ID_RE, '边终点 ID 无效'),
  type: z.enum(EDGE_TYPES).default('prerequisite'),
});

const milestoneInputSchema = z.object({
  id: z.string().trim().optional(),
  clusterId: z.string().trim().optional(),
  title: z.string().trim().min(1, '概念标题不能为空').max(80),
  question: z.string().trim().max(240).default(''),
  passCriteria: z.string().trim().max(240).default(''),
  status: z.enum(ROADMAP_STATUSES).default('pending'),
  dependsOn: stringList(10, 80),
  sources: stringList(10, 160),
  decks: stringList(10, 120),
  knowledgeLinks: stringList(10, 120),
  material: z.string().trim().max(8000).default(''),
  note: z.string().trim().max(500).default(''),
});

const roadmapInputSchema = z
  .object({
    id: z.string().trim().optional(),
    title: z.string().trim().min(1, '学科标题不能为空').max(80),
    goal: z.string().trim().max(300).default(''),
    skip: stringList(20, 120),
    sources: stringList(20, 160),
    clusters: z.array(clusterInputSchema).max(10).optional(),
    nodes: z.array(milestoneInputSchema).max(40).optional(),
    milestones: z.array(milestoneInputSchema).max(40).optional(),
    edges: z.array(edgeInputSchema).max(120).optional(),
  })
  .refine(
    (data) =>
      (Array.isArray(data.nodes) && data.nodes.length > 0) ||
      (Array.isArray(data.milestones) && data.milestones.length > 0),
    { message: '至少保留一个关口' },
  );

const milestonePatchSchema = z.object({
  roadmapId: z.string().trim().regex(SAFE_ID_RE, '图谱 ID 无效'),
  milestoneId: z.string().trim().regex(SAFE_ID_RE, '节点 ID 无效'),
  status: z.enum(ROADMAP_STATUSES).optional(),
  material: z.string().trim().max(8000).optional(),
  note: z.string().trim().max(500).optional(),
});

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function sortRoadmaps(items) {
  return [...items].sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.title.localeCompare(b.title, 'zh-CN'),
  );
}

function validateRoadmap(raw, nowIso = new Date().toISOString()) {
  const parsed = roadmapInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    fail(400, issue?.message || '图谱格式无效，请检查字段后重试。');
  }

  const data = parsed.data;
  const id = data.id ? data.id : makeId('rm');
  if (!SAFE_ID_RE.test(id)) {
    fail(400, '路线图 ID 仅支持字母、数字、下划线和连字符。');
  }

  const clusterSeen = new Set();
  const clusters = (data.clusters ?? []).map((c) => {
    if (clusterSeen.has(c.id)) fail(400, `存在重复板块 ID：${c.id}`);
    clusterSeen.add(c.id);
    return c;
  });

  const rawItems = data.nodes?.length ? data.nodes : (data.milestones ?? []);
  const seen = new Set();
  const milestones = rawItems.map((m) => {
    const mId = m.id ? m.id : makeId('ms');
    if (!SAFE_ID_RE.test(mId)) {
      fail(400, `关口「${m.title}」的 ID 格式无效。`);
    }
    if (seen.has(mId)) {
      fail(400, `存在重复关口 ID：${mId}`);
    }
    seen.add(mId);
    const clusterId =
      m.clusterId && clusterSeen.has(m.clusterId) ? m.clusterId : undefined;
    return {
      ...m,
      id: mId,
      ...(clusterId ? { clusterId } : { clusterId: undefined }),
    };
  });

  for (const m of milestones) {
    if (m.clusterId === undefined) delete m.clusterId;
    const uniqueDeps = [];
    for (const dep of m.dependsOn) {
      if (dep === m.id) fail(400, `关口「${m.title}」不能依赖自身。`);
      if (!seen.has(dep))
        fail(400, `关口「${m.title}」引用了不存在的前置关口。`);
      if (!uniqueDeps.includes(dep)) uniqueDeps.push(dep);
    }
    m.dependsOn = uniqueDeps;
  }

  const edgeKeys = new Set();
  const edges = [];
  if (Array.isArray(data.edges)) {
    for (const e of data.edges) {
      if (e.from === e.to) continue;
      if (!seen.has(e.from) || !seen.has(e.to)) {
        fail(400, '边引用了不存在的节点。');
      }
      const key =
        e.type === 'equivalence'
          ? `eq:${[e.from, e.to].sort().join('--')}`
          : `pre:${e.from}->${e.to}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push(e);
    }
  } else {
    for (const m of milestones) {
      for (const dep of m.dependsOn) {
        const key = `pre:${dep}->${m.id}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({ from: dep, to: m.id, type: 'prerequisite' });
        }
      }
    }
  }

  return {
    id,
    title: data.title,
    goal: data.goal,
    skip: data.skip,
    sources: data.sources,
    clusters,
    milestones,
    edges,
    updatedAt: nowIso,
  };
}

export function createSeedMockRoadmaps(nowIso = '2026-01-01T00:00:00.000Z') {
  return [
    {
      id: 'linear-algebra',
      title: '线性代数',
      goal: '看懂机器学习中的矩阵运算、变换与分解',
      skip: ['4×4 及以上手算行列式', '克莱姆法则', '抽象向量空间公理证明'],
      sources: ['3Blue1Brown《线性代数的本质》', 'Strang 讲义第 1–4 讲'],
      updatedAt: nowIso,
      clusters: [
        { id: 'space', title: '空间与变换', tone: 'amber' },
        { id: 'solve', title: '退化与求解', tone: 'green' },
        { id: 'decomp', title: '主轴与分解', tone: 'blue' },
        { id: 'inner', title: '内积与逼近', tone: 'coral' },
      ],
      milestones: [
        {
          id: 'vectors',
          clusterId: 'space',
          title: '向量与张成',
          question: '向量、基和张成空间怎么直观理解？',
          passCriteria: '能用基向量线性组合描述二维与三维空间',
          status: 'passed',
          dependsOn: [],
          sources: ['3B1B 第 1–2 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n把向量看成**缩放基向量的配方**：$v = x\\hat{\\imath} + y\\hat{\\jmath}$。所有可能组合出来的落点就是**张成空间**（span）。\n\n### 容易踩的坑\n\n- 两个非零向量若共线，它们在二维平面里也只能张成一条直线（线性相关）。\n- “基”不是唯一的，只要能张成整个空间且不冗余，就能当坐标系。',
          note: '',
        },
        {
          id: 'matrix-transform',
          clusterId: 'space',
          title: '线性变换',
          question: '为什么矩阵本质上是变换空间的动作？',
          passCriteria: '能从矩阵两列直接读出基向量的新落点',
          status: 'active',
          dependsOn: ['vectors'],
          sources: ['3B1B 第 3 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n线性变换只守两条规矩：**直线还是直线，原点原地不动**。\n\n因此整个空间的变形完全由基向量落到哪决定——矩阵 $A = \\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}$ 的**第 1 列**是 $\\hat{\\imath}$ 的落点，**第 2 列**是 $\\hat{\\jmath}$ 的落点。\n\n### 反例\n\n- 平移 $x \\mapsto x + 1$ 挪动了原点，**不是**线性变换（所以图形学和神经网络里要单加偏置或齐次坐标）。',
          note: '',
        },
        {
          id: 'matrix-multiply',
          clusterId: 'space',
          title: '矩阵乘法',
          question: '为什么矩阵乘法是右到左的变换叠加？',
          passCriteria: '能说明 AB≠BA 的几何原因',
          status: 'pending',
          dependsOn: ['matrix-transform'],
          sources: ['3B1B 第 4 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n$ABv = A(Bv)$ 表示**先做 $B$，再做 $A$**，所以矩阵乘法是函数的复合，顺序从右往左读。\n\n### 容易踩的坑\n\n- 一般情况下 $AB \\ne BA$：先旋转 90° 再剪切，和先剪切再旋转 90°，网格落点不同。\n- 维数对不上（$A$ 的列数 $\\ne B$ 的行数）本质是上一个变换输出的维度，下一个变换接不住。',
          note: '',
        },
        {
          id: 'change-basis',
          clusterId: 'space',
          title: '基变换',
          question: '同一变换换一套坐标系为什么是 P⁻¹AP？',
          passCriteria: '能画出相似变换的来回翻译步骤',
          status: 'pending',
          dependsOn: ['matrix-multiply'],
          sources: ['3B1B 第 13 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n假设 $P$ 的列是新基在旧坐标系下的坐标。要算同一个变换 $A$ 在新基下的表示 $P^{-1}AP$，从右往左走三步：\n\n1. $P$：把新坐标**翻译回**旧坐标系；\n2. $A$：在旧坐标系下做变换；\n3. $P^{-1}$：把结果**翻译回**新坐标系。',
          note: '',
        },
        {
          id: 'determinant',
          clusterId: 'solve',
          title: '行列式',
          question: 'det(A) 缩放了什么，负号和零代表什么？',
          passCriteria: '能说明面积/体积缩放倍数与翻面、压扁的联系',
          status: 'pending',
          dependsOn: ['matrix-transform'],
          sources: ['3B1B 第 6 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n$\\det(A)$ 只测一件事：**单位正方形（或立方体）经变换后的有向面积/体积缩放倍数**。\n\n- $|\\det(A)| > 1$ 放大，$< 1$ 缩小；\n- $\\det(A) < 0$ 表示空间**翻面**（镜像），依然可逆；\n- $\\det(A) = 0$ 表示**降维塌缩**，信息丢失，不可逆。\n\n### 三个常见误区\n\n- 矩阵里没有 `0` 也能 $\\det = 0$（如 `[[1,2],[2,4]]`，两列共线）。\n- $\\det = -2$ 不是面积小于 0，而是放大 2 倍并翻面。\n- $\\det(A + B) \\ne \\det(A) + \\det(B)$（取 $A = B = I$，左边 4，右边 2）；成立的是 $\\det(AB) = \\det(A)\\det(B)$。',
          note: '',
        },
        {
          id: 'rank-inverse',
          clusterId: 'solve',
          title: '秩与可逆',
          question: '变换什么时候把信息压丢、再也倒不回去？',
          passCriteria: '能串起列满秩、det≠0 与可逆矩阵',
          status: 'pending',
          dependsOn: ['determinant'],
          sources: ['3B1B 第 7 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n**秩**（rank）就是变换后输出空间（列空间）的真实维度。\n\n- 二维方阵 rank=2 → 仍铺满平面 → 一一对应 → 存在逆矩阵 $A^{-1}$。\n- rank<2 → 平面被压成线或点 → 多个输入挤到同一点 → 没法唯一倒放。',
          note: '',
        },
        {
          id: 'linear-systems',
          clusterId: 'solve',
          title: '方程组解',
          question: 'Ax=b 什么时候有唯一解、无解或无穷解？',
          passCriteria: '能用列空间与零空间判断解的结构',
          status: 'pending',
          dependsOn: ['rank-inverse'],
          sources: ['Strang 讲义第 2 单元'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n解 $Ax = b$ 就是问：**哪些输入向量 $x$ 经变换 $A$ 后正好落在 $b$？**\n\n- $b$ 不在列空间里 → **无解**；\n- $b$ 在列空间里且零空间只有 `0` → **唯一解**；\n- $b$ 在列空间里且零空间有非零方向 → **无穷多解**（特解 + 零空间）。',
          note: '',
        },
        {
          id: 'eigenvectors',
          clusterId: 'decomp',
          title: '特征向量',
          question: '变换后有哪些轴的方向没有偏转？',
          passCriteria: '能解释 Av=λv 的几何意义与求法直觉',
          status: 'pending',
          dependsOn: ['matrix-transform'],
          sources: ['3B1B 第 14 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n大多数向量在变换后都会偏离原来的直线；**特征向量**是那些只被拉伸或反向、方向没偏转的特殊轴：$Av = \\lambda v$。\n\n求它就是找什么时候 $(A - \\lambda I)$ 把空间压扁（有非零向量被压到原点），即 $\\det(A - \\lambda I) = 0$。',
          note: '',
        },
        {
          id: 'diagonalization',
          clusterId: 'decomp',
          title: '对角化',
          question: '什么时候能换到主轴坐标系把变换拆成纯缩放？',
          passCriteria: '能说出可对角化条件与计算 Aⁿ 的好处',
          status: 'pending',
          dependsOn: ['eigenvectors'],
          sources: ['Strang 讲义第 6 单元'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n如果矩阵拥有足够多的线性无关特征向量，把它们摆成矩阵 $P$ 的列，在新坐标系里变换就变成了纯对角缩放矩阵 $\\Lambda$：\n\n$$A = P\\Lambda P^{-1} \\implies A^n = P\\Lambda^n P^{-1}$$\n\n高次幂和动力系统演化一下子变得非常透明。',
          note: '',
        },
        {
          id: 'orthogonal-diag',
          clusterId: 'decomp',
          title: '正交对角化',
          question: '对称矩阵为什么总能找到互相垂直的主轴？',
          passCriteria: '能说明实对称矩阵谱定理与几何意义',
          status: 'pending',
          dependsOn: ['diagonalization'],
          sources: ['Strang 讲义第 6.4 节'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n实对称矩阵（$A = A^\\top$，如协方差矩阵）不会歪曲正交关系：它总有一组**两两垂直**的单位特征向量 $Q$，且 $Q^{-1} = Q^\\top$。\n\n因此 $A = Q\\Lambda Q^\\top$ 的几何含义极其干净：**先旋转到主轴，沿各轴缩放，再旋转回来**。',
          note: '',
        },
        {
          id: 'svd-pca',
          clusterId: 'decomp',
          title: 'SVD 与 PCA',
          question: '任意矩阵如何拆成旋转、缩放、再旋转？',
          passCriteria: '能解释奇异值截断为何可以压缩数据维度',
          status: 'pending',
          dependsOn: ['orthogonal-diag'],
          sources: ['Strang 讲义第 7 单元'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n即使矩阵不是方阵、也不可逆，依然可以分解为：\n\n$$A = U\\Sigma V^\\top$$\n\n- $V^\\top$：输入空间正交旋转；\n- $\\Sigma$：沿正交轴按奇异值 $\\sigma_1 \\ge \\sigma_2 \\ge \\dots$ 缩放；\n- $U$：输出空间正交旋转。\n\n**PCA / 图像压缩**的核心就是只保留最大的前 $k$ 个奇异值方向，丢掉几乎不改变整体形状的小方向。',
          note: '',
        },
        {
          id: 'dot-product',
          clusterId: 'inner',
          title: '点积与正交',
          question: '点积为什么同时度量投影长度和垂直关系？',
          passCriteria: '能用投影解释 a·b=0 与线性对偶视角',
          status: 'pending',
          dependsOn: ['vectors'],
          sources: ['3B1B 第 9 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n几何上 $a \\cdot b$ 就是把 $b$ 投影到 $a$ 上再乘 $a$ 的长度；当两向量垂直时投影为 `0`，所以 $a \\cdot b = 0$ 是正交判据。\n\n代数上，行向量乘列向量就是把一个向量当成“降维到数轴的线性变换”。',
          note: '',
        },
        {
          id: 'projection',
          clusterId: 'inner',
          title: '正交投影',
          question: '怎么找一个向量到某个子空间最近的点？',
          passCriteria: '能从误差垂直于子空间推出投影公式',
          status: 'pending',
          dependsOn: ['dot-product'],
          sources: ['Strang 讲义第 4.2 节'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n子空间上离 $b$ 最近的点 $\\hat{b}$，一定满足**误差向量 $b - \\hat{b}$ 垂直于整个子空间**。这样才能把高维信息无冗余地压进目标子空间。',
          note: '',
        },
        {
          id: 'least-squares',
          clusterId: 'inner',
          title: '最小二乘',
          question: '方程无解时怎么找最接近的解？',
          passCriteria: '能从正交投影推回正规方程 AᵀAx̂=Aᵀb',
          status: 'pending',
          dependsOn: ['projection', 'linear-systems'],
          sources: ['Strang 讲义第 4.3 节'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n当 $b$ 落在列空间外导致 $Ax = b$ 无解时，把 $b$ **正交投影**到列空间得到 $\\hat{b} = A\\hat{x}$，让误差 $b - A\\hat{x}$ 垂直于整个列空间：\n\n$$A^\\top(b - A\\hat{x}) = 0 \\implies A^\\top A\\hat{x} = A^\\top b$$\n\n这就是线性回归里最小二乘的几何来源。',
          note: '',
        },
      ],
      edges: [
        { from: 'vectors', to: 'matrix-transform', type: 'prerequisite' },
        {
          from: 'matrix-transform',
          to: 'matrix-multiply',
          type: 'prerequisite',
        },
        { from: 'matrix-multiply', to: 'change-basis', type: 'prerequisite' },
        { from: 'determinant', to: 'rank-inverse', type: 'equivalence' },
        { from: 'rank-inverse', to: 'linear-systems', type: 'prerequisite' },
        { from: 'eigenvectors', to: 'diagonalization', type: 'prerequisite' },
        {
          from: 'diagonalization',
          to: 'orthogonal-diag',
          type: 'prerequisite',
        },
        { from: 'orthogonal-diag', to: 'svd-pca', type: 'prerequisite' },
        { from: 'dot-product', to: 'projection', type: 'prerequisite' },
        { from: 'projection', to: 'least-squares', type: 'prerequisite' },
        { from: 'matrix-transform', to: 'determinant', type: 'prerequisite' },
        { from: 'matrix-transform', to: 'eigenvectors', type: 'prerequisite' },
        { from: 'vectors', to: 'dot-product', type: 'prerequisite' },
        { from: 'change-basis', to: 'diagonalization', type: 'equivalence' },
        { from: 'rank-inverse', to: 'svd-pca', type: 'prerequisite' },
        { from: 'dot-product', to: 'orthogonal-diag', type: 'prerequisite' },
        { from: 'linear-systems', to: 'least-squares', type: 'prerequisite' },
        { from: 'determinant', to: 'eigenvectors', type: 'prerequisite' },
      ],
    },
  ];
}

function applyMilestonePatch(roadmap, patch) {
  const idx = roadmap.milestones.findIndex((m) => m.id === patch.milestoneId);
  if (idx === -1) fail(404, '未找到对应关口。');
  const current = roadmap.milestones[idx];
  const updatedMilestone = {
    ...current,
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.material !== undefined ? { material: patch.material } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
  };
  const nextMilestones = [...roadmap.milestones];
  nextMilestones[idx] = updatedMilestone;
  return {
    ...roadmap,
    milestones: nextMilestones,
    updatedAt: new Date().toISOString(),
  };
}

function parseStoredRoadmap(raw) {
  return validateRoadmap(raw, raw?.updatedAt || new Date().toISOString());
}

export function createRoadmapStore({ vaultDir, mockRoadmapsPath }) {
  const vaultRoadmapsDir = path.join(vaultDir, 'roadmaps');

  function loadMock() {
    try {
      if (!fs.existsSync(mockRoadmapsPath)) return createSeedMockRoadmaps();
      const raw = JSON.parse(fs.readFileSync(mockRoadmapsPath, 'utf8'));
      if (!Array.isArray(raw)) return createSeedMockRoadmaps();
      return raw.map(parseStoredRoadmap);
    } catch (error) {
      console.error('[roadmaps] failed to read mock roadmaps:', error);
      return createSeedMockRoadmaps();
    }
  }

  let mockItems = loadMock();

  function persistMock() {
    writeJsonAtomic(mockRoadmapsPath, mockItems);
  }

  function loadVault() {
    if (!fs.existsSync(vaultRoadmapsDir)) return [];
    const entries = fs.readdirSync(vaultRoadmapsDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (
        !entry.isFile() ||
        entry.name.startsWith('.') ||
        !entry.name.endsWith('.json')
      ) {
        continue;
      }
      const fullPath = path.join(vaultRoadmapsDir, entry.name);
      try {
        const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        items.push(parseStoredRoadmap(raw));
      } catch (error) {
        console.error(`[roadmaps] failed to parse ${entry.name}:`, error);
      }
    }
    return sortRoadmaps(items);
  }

  function vaultFilePath(id) {
    if (!SAFE_ID_RE.test(id)) fail(400, '路线图 ID 无效。');
    const resolved = path.resolve(vaultRoadmapsDir, `${id}.json`);
    const rel = path.relative(vaultRoadmapsDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      fail(400, '路线图路径无效。');
    }
    return resolved;
  }

  function list(source) {
    return source === 'mock' ? sortRoadmaps(mockItems) : loadVault();
  }

  function save(source, rawInput) {
    const roadmap = validateRoadmap(rawInput);
    if (source === 'mock') {
      const idx = mockItems.findIndex((item) => item.id === roadmap.id);
      if (idx === -1) mockItems = [roadmap, ...mockItems];
      else mockItems = mockItems.map((item, i) => (i === idx ? roadmap : item));
      persistMock();
      return { roadmap, roadmaps: list('mock') };
    }
    writeJsonAtomic(vaultFilePath(roadmap.id), roadmap);
    return { roadmap, roadmaps: list('vault') };
  }

  function updateMilestone(source, rawPatch) {
    const parsed = milestonePatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      fail(400, parsed.error.issues[0]?.message || '关口更新参数无效。');
    }
    const patch = parsed.data;
    if (source === 'mock') {
      const idx = mockItems.findIndex((item) => item.id === patch.roadmapId);
      if (idx === -1) fail(404, '未找到对应路线图。');
      const roadmap = applyMilestonePatch(mockItems[idx], patch);
      mockItems = mockItems.map((item, i) => (i === idx ? roadmap : item));
      persistMock();
      return { roadmap, roadmaps: list('mock') };
    }
    const filePath = vaultFilePath(patch.roadmapId);
    if (!fs.existsSync(filePath)) fail(404, '未找到对应路线图。');
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      console.error(
        '[roadmaps] failed to parse vault roadmap:',
        filePath,
        error,
      );
      fail(422, '路线图文件已损坏，无法更新关口。');
    }
    const existing = parseStoredRoadmap(raw);
    const roadmap = applyMilestonePatch(existing, patch);
    writeJsonAtomic(filePath, roadmap);
    return { roadmap, roadmaps: list('vault') };
  }

  function remove(source, id) {
    if (typeof id !== 'string' || !SAFE_ID_RE.test(id)) {
      fail(400, '路线图 ID 无效。');
    }
    if (source === 'mock') {
      const exists = mockItems.some((item) => item.id === id);
      if (!exists) fail(404, '未找到对应路线图。');
      mockItems = mockItems.filter((item) => item.id !== id);
      persistMock();
      return { ok: true, roadmaps: list('mock') };
    }
    const filePath = vaultFilePath(id);
    if (!fs.existsSync(filePath)) fail(404, '未找到对应路线图。');
    fs.unlinkSync(filePath);
    return { ok: true, roadmaps: list('vault') };
  }

  function resetMock() {
    mockItems = createSeedMockRoadmaps();
    if (fs.existsSync(mockRoadmapsPath)) fs.unlinkSync(mockRoadmapsPath);
    return list('mock');
  }

  return { list, save, updateMilestone, remove, resetMock };
}
