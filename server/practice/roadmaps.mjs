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

const clusterGuideStepSchema = z.object({
  label: z.string().trim().min(1).max(40),
  hint: z.string().trim().max(80).default(''),
  passedLabel: z.string().trim().max(40).optional(),
  milestoneId: z.string().trim().regex(SAFE_ID_RE).optional(),
});

const clusterGuideSchema = z.object({
  start: z.string().trim().min(1).max(80),
  end: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(1200).optional(),
  summary: z.string().trim().max(1000).optional(),
  steps: z.array(clusterGuideStepSchema).min(2).max(6),
});

const clusterInputSchema = z.object({
  id: z.string().trim().regex(SAFE_ID_RE, '板块 ID 无效'),
  title: z.string().trim().min(1, '板块标题不能为空').max(40),
  tone: z.enum(CLUSTER_TONES).default('slate'),
  guide: clusterGuideSchema.optional(),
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
  const baseMs = Date.parse(nowIso);
  const tsAt = (daysAgo) =>
    Number.isFinite(baseMs)
      ? new Date(baseMs - daysAgo * 86_400_000).toISOString()
      : nowIso;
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
    {
      id: 'calculus',
      title: '微积分',
      goal: '建立极限、局部线性逼近与累积求和的直觉',
      skip: ['繁琐技巧性不定积分', '复杂 ε-δ 套娃构造'],
      sources: ['3Blue1Brown《微积分的本质》', 'MIT 18.01 单变量微积分'],
      updatedAt: tsAt(1),
      clusters: [
        { id: 'limits', title: '极限与连续', tone: 'amber' },
        { id: 'derivatives', title: '导数与逼近', tone: 'green' },
        { id: 'integrals', title: '积分与累积', tone: 'blue' },
        { id: 'multivar', title: '多元与梯度', tone: 'coral' },
      ],
      milestones: [
        {
          id: 'limit-intuition',
          clusterId: 'limits',
          title: '极限直觉',
          question: '函数值趋近某点与在该点取值有什么区别？',
          passCriteria: '能用去心邻域区分“趋近”和“等于”',
          status: 'passed',
          dependsOn: [],
          sources: ['3B1B 微积分第 7 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n极限关心的是 $x$ **靠近** $a$ 时 $f(x)$ 的去向，并不要求 $x = a$ 本身有定义。\n\n### 常见误区\n\n- $\\frac{0}{0}$ 不是“等于 1”也不是“无解”，只是**信息不够**，需要约分、化简或比较阶数再看趋向。',
          note: '',
        },
        {
          id: 'infinitesimal',
          clusterId: 'limits',
          title: '无穷小与等价替换',
          question: '为什么加减法里不能随便做等价无穷小替换？',
          passCriteria: '能解释主部抵消导致阶数出错的反例',
          status: 'active',
          dependsOn: ['limit-intuition'],
          sources: ['MIT 18.01 第 1 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n当 $x \\to 0$ 时，$\\sin x = x - \\frac{x^3}{6} + o(x^3)$。等价替换本质是只留第一项主部。\n\n- **乘除**里只比主部比例，替换安全；\n- **加减**里若两项主部刚好抵消（如 $x - \\sin x$），扔掉高阶项会把真正剩下的 $\\frac{x^3}{6}$ 也扔掉。',
          note: '',
        },
        {
          id: 'continuity',
          clusterId: 'limits',
          title: '连续与介值',
          question: '连续性保证了哪些关于零点和极值的结论？',
          passCriteria: '能说明闭区间上介值定理与最值定理的条件',
          status: 'pending',
          dependsOn: ['limit-intuition'],
          sources: ['MIT 18.01 第 2 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n连续就是“极限值 = 函数值”，图像上没有跳跃、断裂或空洞。因此闭区间 $[a, b]$ 上从负走到正，必定穿过零点。',
          note: '',
        },
        {
          id: 'derivative-tangent',
          clusterId: 'derivatives',
          title: '导数与切线',
          question: '为什么导数是局部放大的最佳线性斜率？',
          passCriteria: "能用 f(x+h) ≈ f(x) + f'(x)h 解释切线",
          status: 'pending',
          dependsOn: ['limit-intuition'],
          sources: ['3B1B 微积分第 2 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            "### 核心直觉\n\n导数 $f'(x)$ 就是把曲线在点 $x$ 附近无限放大后看到的**直线斜率**：\n\n$$f(x + h) \\approx f(x) + f'(x)h$$",
          note: '',
        },
        {
          id: 'chain-rule',
          clusterId: 'derivatives',
          title: '链式法则',
          question: '复合函数的变化率为什么是逐层相乘？',
          passCriteria: '能用放大倍数连乘解释 dy/dx = (dy/du)(du/dx)',
          status: 'pending',
          dependsOn: ['derivative-tangent'],
          sources: ['3B1B 微积分第 4 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n把 $x \\to u \\to y$ 看成两级传动齿轮：第一级放大 $\\frac{du}{dx}$ 倍，第二级放大 $\\frac{dy}{du}$ 倍，合起来变化率自然是两级**相乘**。',
          note: '',
        },
        {
          id: 'taylor-series',
          clusterId: 'derivatives',
          title: '泰勒展开',
          question: '怎么用多项式在一点附近逐阶逼近复杂函数？',
          passCriteria: '能说明各阶导数分别对齐高度、斜率与弯曲度',
          status: 'pending',
          dependsOn: ['derivative-tangent'],
          sources: ['3B1B 微积分第 11 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            "### 核心直觉\n\n0 阶对齐数值，1 阶对齐斜率（切线），2 阶对齐弯曲程度（抛物线）：\n\n$$f(x) \\approx f(a) + f'(a)(x-a) + \\frac{f''(a)}{2}(x-a)^2$$",
          note: '',
        },
        {
          id: 'definite-integral',
          clusterId: 'integrals',
          title: '定积分与面积',
          question: '黎曼和怎么把不规则总量拆成细长矩形再相加？',
          passCriteria: '能把 ∫ₐᵇ f(x)dx 读作“高 × 宽”的连续累积',
          status: 'pending',
          dependsOn: ['limit-intuition'],
          sources: ['3B1B 微积分第 8 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n定积分本质是**无限细分再求和**：把区间切成很多窄条 $dx$，每条近似成矩形 $f(x)\\,dx$，累加的极限就是有向面积或累积量。',
          note: '',
        },
        {
          id: 'ftc',
          clusterId: 'integrals',
          title: '微积分基本定理',
          question: '为什么求面积（积分）和求斜率（导数）互为逆运算？',
          passCriteria: "能用右端点拉宽一点增加的面积解释 A'(x) = f(x)",
          status: 'pending',
          dependsOn: ['derivative-tangent', 'definite-integral'],
          sources: ['3B1B 微积分第 8 集'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n记累计面积为 $A(x) = \\int_a^x f(t)\\,dt$。右边界往右挪一小步 $dx$，新增加的窄条面积约等于 $f(x)\\,dx$，所以 $\\frac{dA}{dx} = f(x)$。',
          note: '',
        },
        {
          id: 'integration-techniques',
          clusterId: 'integrals',
          title: '换元与分部积分',
          question: '换元法和分部积分分别对应哪条求导法则的倒放？',
          passCriteria: '能指出换元对应链式法则、分部对应乘积法则',
          status: 'pending',
          dependsOn: ['chain-rule', 'ftc'],
          sources: ['MIT 18.01 第 15–16 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            "### 核心直觉\n\n- **换元积分**：链式法则的倒放；\n- **分部积分**：乘积求导 $(uv)' = u'v + uv'$ 移项后的倒放，用来把难积的因子换成导数更简单的形式。",
          note: '',
        },
        {
          id: 'partial-gradient',
          clusterId: 'multivar',
          title: '偏导与梯度',
          question: '梯度为什么指向函数上升最快的方向？',
          passCriteria: '能用方向导数 ∇f·u 说明最大增长方向',
          status: 'pending',
          dependsOn: ['derivative-tangent'],
          sources: ['3B1B 多元微积分'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n沿单位方向 $u$ 的变化率是 $\\nabla f \\cdot u$。点积在 $u$ 与 $\\nabla f$ 同向时最大，所以**梯度**（gradient）指向最陡上升方向，负梯度指向下降最快方向。',
          note: '',
        },
        {
          id: 'jacobian',
          clusterId: 'multivar',
          title: '多元链式与雅可比',
          question: '高维空间里局部线性逼近怎么写成矩阵？',
          passCriteria: '能把雅可比矩阵看作局部的线性变换矩阵',
          status: 'pending',
          dependsOn: ['chain-rule', 'partial-gradient'],
          sources: ['MIT 18.02'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n多元映射 $F: \\mathbb{R}^n \\to \\mathbb{R}^m$ 在某一点放大看，就是一个线性变换——它的矩阵就是**雅可比矩阵** $J$，而 $|\\det J|$ 就是微元体积的局部缩放倍数。',
          note: '',
        },
        {
          id: 'multiple-integrals',
          clusterId: 'multivar',
          title: '重积分直觉',
          question: '换坐标算二重积分时为什么要乘雅可比行列式？',
          passCriteria: '能用极坐标小扇形面积 r·dr·dθ 说明面积元伸缩',
          status: 'pending',
          dependsOn: ['definite-integral', 'jacobian'],
          sources: ['MIT 18.02'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n把网格从直角坐标弯成极坐标或曲线坐标后，每个小格子的面积会被拉大或缩小。$|\\det J|$ 补上的正是这份面积/体积伸缩系数（如极坐标里的 $r$）。',
          note: '',
        },
      ],
      edges: [
        { from: 'limit-intuition', to: 'infinitesimal', type: 'prerequisite' },
        { from: 'limit-intuition', to: 'continuity', type: 'prerequisite' },
        {
          from: 'limit-intuition',
          to: 'derivative-tangent',
          type: 'prerequisite',
        },
        { from: 'derivative-tangent', to: 'chain-rule', type: 'prerequisite' },
        {
          from: 'derivative-tangent',
          to: 'taylor-series',
          type: 'prerequisite',
        },
        {
          from: 'limit-intuition',
          to: 'definite-integral',
          type: 'prerequisite',
        },
        { from: 'derivative-tangent', to: 'ftc', type: 'prerequisite' },
        { from: 'definite-integral', to: 'ftc', type: 'prerequisite' },
        {
          from: 'chain-rule',
          to: 'integration-techniques',
          type: 'prerequisite',
        },
        { from: 'ftc', to: 'integration-techniques', type: 'prerequisite' },
        {
          from: 'derivative-tangent',
          to: 'partial-gradient',
          type: 'prerequisite',
        },
        { from: 'chain-rule', to: 'jacobian', type: 'prerequisite' },
        { from: 'partial-gradient', to: 'jacobian', type: 'prerequisite' },
        {
          from: 'definite-integral',
          to: 'multiple-integrals',
          type: 'prerequisite',
        },
        { from: 'jacobian', to: 'multiple-integrals', type: 'prerequisite' },
      ],
    },
    {
      id: 'probability-statistics',
      title: '概率论与数理统计',
      goal: '打通从随机建模、分布特征到数据推断的逻辑主线',
      skip: ['冷门分布的参数记忆', '复杂测度论构造'],
      sources: ['Harvard Stat 110', '3Blue1Brown 贝叶斯定理'],
      updatedAt: tsAt(2),
      clusters: [
        { id: 'prob-foundations', title: '概率与条件', tone: 'amber' },
        { id: 'rv-dist', title: '随机变量与分布', tone: 'green' },
        { id: 'moments-limit', title: '数字特征与极限', tone: 'blue' },
        { id: 'inference', title: '统计推断', tone: 'coral' },
      ],
      milestones: [
        {
          id: 'sample-space',
          clusterId: 'prob-foundations',
          title: '样本空间与概率',
          question: '怎么把不确定性严谨地量化到 [0, 1]？',
          passCriteria: '能区分事件互斥与独立，并说出三条概率公理',
          status: 'passed',
          dependsOn: [],
          sources: ['Stat 110 第 1 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n先把所有可能结果列成**样本空间** $\\Omega$，概率就是总质量为 `1` 的“权重分配”。互斥事件不能同时发生，权重可以直接相加。',
          note: '',
        },
        {
          id: 'conditional-prob',
          clusterId: 'prob-foundations',
          title: '条件概率与独立',
          question: '知道 B 发生后，怎么缩窄样本空间重新算 A 的概率？',
          passCriteria: '能区分 P(A|B) 与 P(A∩B)',
          status: 'active',
          dependsOn: ['sample-space'],
          sources: ['Stat 110 第 4 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n$P(A \\mid B) = \\frac{P(A \\cap B)}{P(B)}$ 就是把宇宙缩小到 $B$ 里，重新算 $A$ 占了多少比例。\n\n### 常见误区\n\n- 互斥（交集为空）通常**不是**独立：只要两个事件都有正概率，互斥反而说明一个发生时另一个一定不发生。',
          note: '',
        },
        {
          id: 'bayes-rule',
          clusterId: 'prob-foundations',
          title: '全概率与贝叶斯',
          question: '拿到新证据后，怎么把“先验”更新成“后验”？',
          passCriteria: '能用树状图或面积块推导贝叶斯公式',
          status: 'pending',
          dependsOn: ['conditional-prob'],
          sources: ['3B1B 贝叶斯定理'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n$$P(H \\mid E) = \\frac{P(E \\mid H)P(H)}{P(E)}$$\n\n不要只看检出率 $P(E \\mid H)$，必须先乘上**基础概率**（先验 $P(H)$），再看它在所有触发证据 $E$ 的情况里占多少。',
          note: '',
        },
        {
          id: 'discrete-continuous',
          clusterId: 'rv-dist',
          title: '离散与连续分布',
          question: '为什么连续随机变量单点概率为 0，却有概率密度？',
          passCriteria: '能把 PDF 读作“单位长度上的概率密度”，积分才是概率',
          status: 'pending',
          dependsOn: ['sample-space'],
          sources: ['Stat 110 第 5 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n离散看单点质量（PMF），连续看**密度**（PDF）：$f(x)$ 可以大于 `1`，只有落在区间 $[a, b]$ 里的面积 $\\int_a^b f(x)\\,dx$ 才是概率。',
          note: '',
        },
        {
          id: 'normal-dist',
          clusterId: 'rv-dist',
          title: '正态分布',
          question: '为什么自然界和误差项里总是反复出现钟形曲线？',
          passCriteria: '能做标准化 Z = (X − μ)/σ 并记住 68-95-99.7',
          status: 'pending',
          dependsOn: ['discrete-continuous'],
          sources: ['Stat 110 第 13 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n大量微小、独立影响叠加的结果趋向正态分布。标准化 $Z = \\frac{X - \\mu}{\\sigma}$ 只是平移中心、缩放刻度，把任意正态分布拉回标准钟形曲线查表。',
          note: '',
        },
        {
          id: 'joint-cov',
          clusterId: 'rv-dist',
          title: '多维分布与协方差',
          question: '协方差为 0 一定代表两个随机变量独立吗？',
          passCriteria: '能举出非线性相关但协方差为 0 的反例',
          status: 'pending',
          dependsOn: ['discrete-continuous', 'conditional-prob'],
          sources: ['Stat 110 第 18 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n协方差只测**线性**同向变化趋势。独立一定不相关（协方差为 0），反之未必：若 $X \\sim \\mathcal{N}(0,1)$ 且 $Y = X^2$，两者完全确定相关，但 $\\operatorname{Cov}(X, Y) = 0$。',
          note: '',
        },
        {
          id: 'expectation-variance',
          clusterId: 'moments-limit',
          title: '期望与方差',
          question: '期望的线性性质为什么不要求随机变量相互独立？',
          passCriteria: '能区分 E(X+Y) = E(X)+E(Y) 与方差叠加条件',
          status: 'pending',
          dependsOn: ['discrete-continuous'],
          sources: ['Stat 110 第 8 讲'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n**期望**（expectation）是概率加权的重心，不管相关与否，$E(X+Y) = E(X) + E(Y)$ 永远成立；但**方差**是波动幅度，只有不相关时 $\\operatorname{Var}(X+Y) = \\operatorname{Var}(X) + \\operatorname{Var}(Y)$。',
          note: '',
        },
        {
          id: 'lln-clt',
          clusterId: 'moments-limit',
          title: '大数定律与中心极限定理',
          question: '这两个定理分别保证了样本均值的“稳”和“形状”？',
          passCriteria: '能说清 LLN 收敛到真值、CLT 刻画均值波动分布',
          status: 'pending',
          dependsOn: ['normal-dist', 'expectation-variance'],
          sources: ['3B1B 中心极限定理'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n- **大数定律**（LLN）：样本越多，样本均值越贴近总体均值 $\\mu$；\n- **中心极限定理**（CLT）：无论原始分布长什么样，独立同分布样本均值波动的形状都会逼近正态分布，方差按 $1/n$ 收缩。',
          note: '',
        },
        {
          id: 'mle',
          clusterId: 'inference',
          title: '点估计与最大似然',
          question: '拿到样本后，怎么反推最可能生成它的参数？',
          passCriteria: '能写出对数似然函数并说明为什么取对数',
          status: 'pending',
          dependsOn: ['bayes-rule', 'lln-clt'],
          sources: ['Stat 110 / Casella'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n**最大似然估计**（MLE）把“给定参数看数据”的概率公式反过来，当成参数的函数去最大化：哪组参数让当前这批数据**最不意外**，就选哪组参数。取对数是把连乘变连加，方便求导。',
          note: '',
        },
        {
          id: 'ci-hypothesis',
          clusterId: 'inference',
          title: '区间估计与假设检验',
          question: '95% 置信区间和 p 值的准确含义是什么？',
          passCriteria: '能避免“参数落进该区间的概率是 95%”等常见误读',
          status: 'pending',
          dependsOn: ['mle'],
          sources: ['Stat 110 / 统计推断导论'],
          decks: [],
          knowledgeLinks: [],
          material:
            '### 核心直觉\n\n- **置信区间**：用同样方法重复抽样造很多区间，约 95% 的区间会框住固定真值；\n- **p 值**：在原假设为真的前提下，观察到当前结果或更极端结果的概率，不是“原假设为真的概率”。',
          note: '',
        },
      ],
      edges: [
        {
          from: 'sample-space',
          to: 'conditional-prob',
          type: 'prerequisite',
        },
        { from: 'conditional-prob', to: 'bayes-rule', type: 'prerequisite' },
        {
          from: 'sample-space',
          to: 'discrete-continuous',
          type: 'prerequisite',
        },
        {
          from: 'discrete-continuous',
          to: 'normal-dist',
          type: 'prerequisite',
        },
        {
          from: 'discrete-continuous',
          to: 'joint-cov',
          type: 'prerequisite',
        },
        { from: 'conditional-prob', to: 'joint-cov', type: 'prerequisite' },
        {
          from: 'discrete-continuous',
          to: 'expectation-variance',
          type: 'prerequisite',
        },
        { from: 'normal-dist', to: 'lln-clt', type: 'prerequisite' },
        { from: 'expectation-variance', to: 'lln-clt', type: 'prerequisite' },
        { from: 'bayes-rule', to: 'mle', type: 'prerequisite' },
        { from: 'lln-clt', to: 'mle', type: 'prerequisite' },
        { from: 'mle', to: 'ci-hypothesis', type: 'prerequisite' },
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
