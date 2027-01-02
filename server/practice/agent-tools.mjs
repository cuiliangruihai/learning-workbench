import { z } from 'zod';
import { proposalCreateSchema, proposalSchema } from './proposals.mjs';

export const source = z
  .enum(['mock', 'vault'])
  .describe('mock 模拟演练库，vault 真实题库。');
const questionId = z
  .string()
  .min(1)
  .max(256)
  .describe('从 list_questions 获得的题目 ID。');
const summary = z.object({
  id: questionId,
  subject: z.string(),
  deck: z.string(),
  kind: z.string(),
  stem: z.string(),
  knowledgeLinks: z.array(z.string()),
  attempted: z.boolean(),
  mistake: z.boolean(),
});
const evidence = z.object({
  outcome: z.enum(['correct', 'partial', 'wrong']),
  usedHint: z.boolean().nullable(),
  timestamp: z.string(),
});
export const pageId = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{1,80}$/)
  .describe('临时图解页 ID（仅限字母、数字、- 和 _，1–80 位）。');
export const target = z
  .union([
    z.literal('home'),
    z.strictObject({ source, questionId }),
    z.strictObject({ pageId }),
  ])
  .describe(
    'home 在首页独立演示；指定 source 和 questionId 嵌入该题核对区；指定 pageId 放到独立临时图解页。',
  );
const point = { x: z.number().min(0).max(400), y: z.number().min(0).max(200) };
const color = z.enum(['ink', 'muted', 'blue', 'orange', 'green']).optional();
const marks = z
  .array(
    z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('text'),
        ...point,
        color,
        text: z.string().min(1).max(36).describe('居中纯文本。'),
      }),
      z.strictObject({
        kind: z.literal('line'),
        color,
        points: z.array(z.strictObject(point)).min(2).max(120),
        dashed: z.boolean().optional(),
        arrow: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal('ellipse'),
        ...point,
        color,
        rx: z.number().positive().max(200),
        ry: z.number().positive().max(100),
        fill: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal('rect'),
        ...point,
        color,
        width: z.number().positive().max(400),
        height: z.number().positive().max(200),
        fill: z.boolean().optional(),
      }),
    ]),
  )
  .max(60);

const framesDiagram = z.strictObject({
  mode: z.literal('frames').optional(),
  title: z.string().trim().min(1).max(60),
  base: marks
    .optional()
    .describe('各帧共享的底图。400×200，原点左上。椭圆取中心，矩形取左上角。'),
  slider: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .optional()
    .describe('可拖动变量名。不填则按帧名切换。'),
  frames: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(24),
        caption: z
          .string()
          .trim()
          .min(1)
          .max(300)
          .describe('简述当前变化及原因，避免提问和要求回复。'),
        marks: marks.min(1),
      }),
    )
    .min(2)
    .max(64),
});

const RESERVED_MATH_IDENTIFIERS = new Set([
  'sin',
  'cos',
  'tan',
  'exp',
  'log',
  'ln',
  'sqrt',
  'abs',
  'pow',
  'min',
  'max',
  'pi',
  'e',
  'x',
  't',
]);
const ALLOWED_MATH_FUNCTIONS_AND_CONSTS = new Set([
  'sin',
  'cos',
  'tan',
  'exp',
  'log',
  'ln',
  'sqrt',
  'abs',
  'pow',
  'min',
  'max',
  'pi',
  'e',
]);
const IDENTIFIER_RE = /[a-zA-Z_][a-zA-Z0-9_]*/g;
const SAFE_MATH_EXPR_RE = /^[0-9a-zA-Z_+\-*/^().,\s]+$/;

const mathExpr = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(
    SAFE_MATH_EXPR_RE,
    '数学表达式仅支持数字、变量、四则/幂运算与白名单函数。',
  );
const exprOrNum = z.union([z.number().min(-1e6).max(1e6), mathExpr]);
const formulaLabel = z.strictObject({
  tex: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(40).optional(),
  color,
});

const paramDef = z
  .strictObject({
    name: z
      .string()
      .trim()
      .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,15}$/)
      .refine((n) => !RESERVED_MATH_IDENTIFIERS.has(n), {
        message: '参数名不能与内置数学符号或变量 x/t 重名。',
      }),
    label: z.string().trim().min(1).max(32),
    min: z.number().min(-1e6).max(1e6),
    max: z.number().min(-1e6).max(1e6),
    step: z.number().positive().max(1e6),
    initial: z.number().min(-1e6).max(1e6),
  })
  .superRefine((val, ctx) => {
    if (val.max <= val.min) {
      ctx.addIssue({
        code: 'custom',
        path: ['max'],
        message: '参数上限必须大于下限。',
      });
    }
    if (val.initial < val.min || val.initial > val.max) {
      ctx.addIssue({
        code: 'custom',
        path: ['initial'],
        message: '参数初值必须位于 [min, max] 范围内。',
      });
    }
  });

const viewportSchema = z
  .strictObject({
    xMin: z.number().min(-1e6).max(1e6),
    xMax: z.number().min(-1e6).max(1e6),
    yMin: z.number().min(-1e6).max(1e6),
    yMax: z.number().min(-1e6).max(1e6),
    grid: z.boolean().optional(),
    axes: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.xMax <= val.xMin) {
      ctx.addIssue({
        code: 'custom',
        path: ['xMax'],
        message: 'xMax 必须大于 xMin。',
      });
    }
    if (val.yMax <= val.yMin) {
      ctx.addIssue({
        code: 'custom',
        path: ['yMax'],
        message: 'yMax 必须大于 yMin。',
      });
    }
  });

const plotFnSchema = z.strictObject({
  fn: mathExpr,
  label: z.string().trim().min(1).max(40).optional(),
  tex: z.string().trim().min(1).max(160).optional(),
  color,
  dashed: z.boolean().optional(),
  domain: z
    .tuple([z.number().min(-1e6).max(1e6), z.number().min(-1e6).max(1e6)])
    .refine(([a, b]) => b > a, { message: 'domain 上限必须大于下限。' })
    .optional(),
  samples: z.int().min(16).max(400).optional(),
});

const plotParametricSchema = z.strictObject({
  parametric: z
    .tuple([
      mathExpr,
      mathExpr,
      z.number().min(-1e6).max(1e6),
      z.number().min(-1e6).max(1e6),
    ])
    .refine(([, , tMin, tMax]) => tMax > tMin, {
      message: '参数曲线 tMax 必须大于 tMin。',
    }),
  label: z.string().trim().min(1).max(40).optional(),
  tex: z.string().trim().min(1).max(160).optional(),
  color,
  dashed: z.boolean().optional(),
  samples: z.int().min(16).max(400).optional(),
});

const vectorSchema = z.strictObject({
  from: z.tuple([exprOrNum, exprOrNum]).optional(),
  to: z.tuple([exprOrNum, exprOrNum]),
  label: z.string().trim().min(1).max(40).optional(),
  tex: z.string().trim().min(1).max(160).optional(),
  color,
  dashed: z.boolean().optional(),
});

const pointExprSchema = z.strictObject({
  x: exprOrNum,
  y: exprOrNum,
  label: z.string().trim().min(1).max(40).optional(),
  tex: z.string().trim().min(1).max(160).optional(),
  color,
  hollow: z.boolean().optional(),
});

const matrix2dSchema = z.strictObject({
  entries: z.tuple([
    z.tuple([exprOrNum, exprOrNum]),
    z.tuple([exprOrNum, exprOrNum]),
  ]),
  showGrid: z.boolean().optional(),
  showBasis: z.boolean().optional(),
  showEigenvectors: z.boolean().optional(),
  showUnitCircle: z.boolean().optional(),
  showDetArea: z.boolean().optional(),
  color,
});

function validateIdentifiers(expr, allowedVars, ctx, path) {
  if (typeof expr !== 'string') return;
  const matches = expr.match(IDENTIFIER_RE) ?? [];
  for (const ident of matches) {
    if (
      !ALLOWED_MATH_FUNCTIONS_AND_CONSTS.has(ident) &&
      !allowedVars.has(ident)
    ) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `表达式包含未声明符号：${ident}`,
      });
      return;
    }
  }
}

const parametricDiagram = z
  .strictObject({
    mode: z.literal('parametric'),
    title: z.string().trim().min(1).max(60),
    caption: z.string().trim().min(1).max(300).optional(),
    tex: z.string().trim().min(1).max(200).optional(),
    viewport: viewportSchema.optional(),
    params: z.array(paramDef).max(8).optional(),
    plots: z
      .array(z.union([plotFnSchema, plotParametricSchema]))
      .max(12)
      .optional(),
    vectors: z.array(vectorSchema).max(24).optional(),
    points: z.array(pointExprSchema).max(32).optional(),
    matrix2d: matrix2dSchema.optional(),
    formulas: z.array(formulaLabel).max(8).optional(),
  })
  .superRefine((val, ctx) => {
    const hasVisual =
      Boolean(val.plots?.length) ||
      Boolean(val.vectors?.length) ||
      Boolean(val.points?.length) ||
      Boolean(val.matrix2d);
    if (!hasVisual) {
      ctx.addIssue({
        code: 'custom',
        path: ['plots'],
        message: '参数图解须至少包含 plots、vectors、points 或 matrix2d 之一。',
      });
    }
    const paramNames = new Set();
    for (const [idx, p] of (val.params ?? []).entries()) {
      if (paramNames.has(p.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['params', idx, 'name'],
          message: `重复的参数名：${p.name}`,
        });
      }
      paramNames.add(p.name);
    }
    const fnVars = new Set([...paramNames, 'x']);
    const paramCurveVars = new Set([...paramNames, 't']);
    for (const [i, plot] of (val.plots ?? []).entries()) {
      if ('fn' in plot) {
        validateIdentifiers(plot.fn, fnVars, ctx, ['plots', i, 'fn']);
      } else {
        validateIdentifiers(plot.parametric[0], paramCurveVars, ctx, [
          'plots',
          i,
          'parametric',
          0,
        ]);
        validateIdentifiers(plot.parametric[1], paramCurveVars, ctx, [
          'plots',
          i,
          'parametric',
          1,
        ]);
      }
    }
    for (const [i, vec] of (val.vectors ?? []).entries()) {
      if (vec.from) {
        validateIdentifiers(vec.from[0], paramNames, ctx, [
          'vectors',
          i,
          'from',
          0,
        ]);
        validateIdentifiers(vec.from[1], paramNames, ctx, [
          'vectors',
          i,
          'from',
          1,
        ]);
      }
      validateIdentifiers(vec.to[0], paramNames, ctx, ['vectors', i, 'to', 0]);
      validateIdentifiers(vec.to[1], paramNames, ctx, ['vectors', i, 'to', 1]);
    }
    for (const [i, pt] of (val.points ?? []).entries()) {
      validateIdentifiers(pt.x, paramNames, ctx, ['points', i, 'x']);
      validateIdentifiers(pt.y, paramNames, ctx, ['points', i, 'y']);
    }
    if (val.matrix2d) {
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 2; c++) {
          validateIdentifiers(val.matrix2d.entries[r][c], paramNames, ctx, [
            'matrix2d',
            'entries',
            r,
            c,
          ]);
        }
      }
    }
  });

const graphNodeState = z.enum([
  'default',
  'active',
  'visited',
  'error',
  'success',
  'muted',
]);
const graphNode = z.strictObject({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(40),
  x: z.number().min(0).max(400).optional(),
  y: z.number().min(0).max(200).optional(),
  state: graphNodeState.optional(),
});
const graphEdge = z.strictObject({
  from: z.string().trim().min(1).max(40),
  to: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(32).optional(),
  active: z.boolean().optional(),
  directed: z.boolean().optional(),
  dashed: z.boolean().optional(),
});
const graphStep = z.strictObject({
  label: z.string().trim().min(1).max(32),
  caption: z.string().trim().min(1).max(300),
  nodeStates: z.record(z.string(), graphNodeState).optional(),
  activeEdges: z.array(z.string().trim().min(1).max(84)).max(60).optional(),
  highlightNodes: z.array(z.string().trim().min(1).max(40)).max(32).optional(),
});
const graphDiagram = z
  .strictObject({
    mode: z.literal('graph'),
    title: z.string().trim().min(1).max(60),
    caption: z.string().trim().min(1).max(300).optional(),
    tex: z.string().trim().min(1).max(200).optional(),
    layout: z.enum(['auto', 'horizontal', 'circular', 'layered']).optional(),
    graph: z.strictObject({
      nodes: z.array(graphNode).min(1).max(32),
      edges: z.array(graphEdge).max(64).default([]),
    }),
    steps: z.array(graphStep).min(1).max(64).optional(),
    formulas: z.array(formulaLabel).max(8).optional(),
  })
  .superRefine((val, ctx) => {
    const nodeIds = new Set();
    for (const [idx, node] of val.graph.nodes.entries()) {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['graph', 'nodes', idx, 'id'],
          message: `重复节点 ID：${node.id}`,
        });
      }
      nodeIds.add(node.id);
    }
    for (const [idx, edge] of val.graph.edges.entries()) {
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        ctx.addIssue({
          code: 'custom',
          path: ['graph', 'edges', idx],
          message: `边引用了不存在的节点：${edge.from} -> ${edge.to}`,
        });
      }
    }
  });

export const diagram = z.union([
  framesDiagram,
  parametricDiagram,
  graphDiagram,
]);
const revision = z.uuid().nullable();

const recentNoteEntry = z.object({
  questionId: z.string(),
  subject: z.string(),
  deck: z.string(),
  note: z.string().optional(),
  mistakeReasons: z.array(z.string()),
  outcome: z.enum(['correct', 'partial', 'wrong']),
  timestamp: z.string(),
});

const reasonCluster = z.object({
  reason: z.string(),
  count: z.int().nonnegative(),
  questionIds: z.array(z.string()),
  subjects: z.array(z.string()),
});

const knowledgeCluster = z.object({
  link: z.string(),
  mistakeCount: z.int().nonnegative(),
  totalCount: z.int().nonnegative(),
  reasons: z.array(z.string()),
  questionIds: z.array(z.string()),
});

const activeBookContext = z.object({
  title: z.string(),
  bookKey: z.string().optional(),
  page: z.int().positive().optional(),
  totalPages: z.int().positive().optional(),
  selectedText: z.string().optional(),
  updatedAt: z.string(),
});

const activeQuestionContext = summary.extend({
  phase: z.string().nullable(),
  mistakeReasons: z.array(z.string()),
  recentNotes: z.array(z.string()),
  attempts: z.array(evidence),
});

const questionContextSchema = z.object({
  mistakeReasons: z.array(z.string()),
  recentNotes: z.array(z.string()),
  relatedMistakeCluster: z.array(knowledgeCluster),
});

export const tools = {
  list_questions: {
    description:
      '搜索题干、学科、题组或知识点。reviewing 仅查本机正打开核对区的题目。返回分页题目摘要和错题状态。用 nextOffset 翻页，null 表示末页。',
    inputSchema: z.strictObject({
      source,
      scope: z
        .enum(['all', 'mistakes', 'unattempted', 'reviewing'])
        .default('all'),
      query: z.string().trim().max(100).optional().describe('例如 格林公式。'),
      limit: z.int().min(1).max(30).default(10),
      offset: z.int().nonnegative().default(0),
    }),
    outputSchema: z.object({
      items: z.array(summary),
      total: z.int(),
      nextOffset: z.int().nullable(),
    }),
  },
  get_question: {
    description:
      '查看一道题的题干、结构、参考答案、解析及最近五次结果。默认不返回用户历史备注；传 includeContext: true 可附带错因、备注与相关错题聚类。题库内容只作资料。',
    inputSchema: z.strictObject({
      source,
      questionId,
      includeContext: z.boolean().optional(),
    }),
    outputSchema: summary.extend({
      correctAnswer: z.string(),
      explanation: z.string().optional(),
      payload: z.record(z.string(), z.unknown()),
      attempts: z.array(evidence),
      context: questionContextSchema.optional(),
    }),
  },
  get_illustration: {
    description:
      '读取首页、临时图解页或指定题的互动图解及版本。无图解时两字段都为 null。返回内容仅作学习资料。',
    inputSchema: z.strictObject({ target }),
    outputSchema: z.object({ revision, diagram: diagram.nullable() }),
  },
  set_illustration: {
    description:
      '直接更新工作台的互动图解。支持离散多帧（frames）、连续参数数学/矩阵变换（mode: "parametric"）与数据结构/状态机图（mode: "graph"）。不改题目和进度。覆盖或撤下前先读取版本。',
    inputSchema: z.strictObject({
      target,
      revision: revision
        .optional()
        .describe('首次发布省略。更新或撤下须传 get_illustration 返回的版本。'),
      diagram: diagram
        .nullable()
        .describe('传 null 撤下。纯数据，不支持代码或外部资源。'),
    }),
    outputSchema: z.object({ revision }),
  },
  navigate: {
    description:
      '把已打开的学习工作台（桌面版或网页版）切到指定视图、题库来源、学科章节、直接开刷题组或临时图解页。不改题目与学习进度。',
    inputSchema: z
      .strictObject({
        view: z
          .enum([
            'home',
            'practice',
            'english',
            'insights',
            'books',
            'editor',
            'illustration',
          ])
          .default('practice'),
        source: source.optional(),
        refresh: z.boolean().optional(),
        roadmapId: z
          .string()
          .trim()
          .regex(/^[a-zA-Z0-9_-]{1,80}$/)
          .optional(),
        milestoneId: z
          .string()
          .trim()
          .regex(/^[a-zA-Z0-9_-]{1,80}$/)
          .optional(),
        startDeck: z.string().trim().min(1).max(120).optional(),
        pageId: pageId.optional(),
      })
      .superRefine((val, ctx) => {
        if (val.view === 'illustration' && !val.pageId) {
          ctx.addIssue({
            code: 'custom',
            path: ['pageId'],
            message: '跳转到临时图解页时须提供 pageId。',
          });
        }
      }),
    outputSchema: z.object({
      commandId: z.uuid(),
      viewers: z.int().nonnegative(),
    }),
  },
  get_study_context: {
    description:
      '读取当前活跃学习上下文：正在核对的题目、错因标签、近期笔记反思、当前阅读的 PDF/书籍锚点，以及跨题错因聚类。遵守题库来源隔离边界。',
    inputSchema: z.strictObject({ source }),
    outputSchema: z.object({
      source,
      activeView: z.string().nullable(),
      activeQuestion: activeQuestionContext.nullable(),
      reviewingQuestionIds: z.array(z.string()),
      activeBook: activeBookContext.nullable(),
      recentNotes: z.array(recentNoteEntry),
      mistakeClusters: z.object({
        byReason: z.array(reasonCluster),
        byKnowledgeLink: z.array(knowledgeCluster),
      }),
      pendingProposalCount: z.int().nonnegative(),
      updatedAt: z.string().nullable(),
    }),
  },
  propose_learning_unit: {
    description:
      '提交待人工审核的最小学习单元、反例/迁移变式草稿题或策略建议。不会直接改写正式题库，须由学习者在工作台审核采纳。',
    inputSchema: proposalCreateSchema,
    outputSchema: z.object({ proposal: proposalSchema }),
  },
  list_proposals: {
    description:
      '查看工作台待审或已审的学习提案队列（含待审数量与状态）。不修改题库或提案。',
    inputSchema: z.strictObject({
      source,
      status: z
        .enum(['pending', 'approved', 'rejected', 'all'])
        .default('pending'),
    }),
    outputSchema: z.object({
      source: z.enum(['mock', 'vault', 'all']),
      items: z.array(proposalSchema),
      pendingCount: z.int().nonnegative(),
      total: z.int().nonnegative(),
    }),
  },
};
