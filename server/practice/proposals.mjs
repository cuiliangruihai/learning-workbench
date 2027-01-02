import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { writeRawJsonAtomic } from './atomic-json.mjs';

const MAX_PROPOSALS = 200;

export const proposalSourceSchema = z.enum(['mock', 'vault']);
export const proposalKindSchema = z.enum([
  'learning_unit',
  'questions',
  'strategy',
]);
export const proposalStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export const proposalConfidenceSchema = z.enum(['high', 'medium', 'low']);
export const recommendedStrategySchema = z.enum(['fsrs', 'once', 'skip']);

export const draftQuestionSchema = z.strictObject({
  id: z.string().trim().min(1).max(64).optional(),
  kind: z.enum(['choice', 'judge', 'fill', 'qa']).default('qa'),
  stem: z.string().trim().min(1).max(2000),
  options: z
    .array(
      z.strictObject({
        key: z.string().trim().min(1).max(8),
        text: z.string().trim().min(1).max(400),
      }),
    )
    .min(2)
    .max(8)
    .optional(),
  correctAnswer: z.string().trim().min(1).max(2000),
  explanation: z.string().trim().max(2000).optional(),
  hint: z.string().trim().max(600).optional(),
  approach: z.string().trim().max(400).optional(),
  knowledgeLinks: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  role: z
    .enum(['diagnostic', 'signal', 'counterexample', 'transfer'])
    .optional(),
  recommendedStrategy: z.enum(['fsrs', 'once']).optional(),
});

export const proposalCreateSchema = z
  .strictObject({
    source: proposalSourceSchema,
    kind: proposalKindSchema.default('learning_unit'),
    title: z.string().trim().min(1).max(120),
    subject: z.string().trim().min(1).max(60).optional(),
    deck: z.string().trim().min(1).max(80).optional(),
    mentalModel: z.string().trim().min(1).max(1500).optional(),
    triggerSignals: z
      .array(z.string().trim().min(1).max(200))
      .max(12)
      .optional(),
    preconditions: z
      .array(z.string().trim().min(1).max(200))
      .max(12)
      .optional(),
    counterexamples: z
      .array(z.string().trim().min(1).max(300))
      .max(12)
      .optional(),
    recommendedStrategy: recommendedStrategySchema.optional(),
    hypothesis: z.string().trim().min(1).max(1000).optional(),
    rationale: z.string().trim().min(1).max(1000).optional(),
    targetQuestionId: z.string().trim().min(1).max(256).optional(),
    questionId: z.string().trim().min(1).max(256).optional(),
    suggestedRetention: z.number().min(0.7).max(0.98).optional(),
    sourceRef: z.string().trim().min(1).max(200).optional(),
    confidence: proposalConfidenceSchema.default('medium'),
    draftQuestions: z.array(draftQuestionSchema).max(20).optional(),
    authorAgent: z.string().trim().min(1).max(60).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === 'learning_unit' && !val.mentalModel) {
      ctx.addIssue({
        code: 'custom',
        path: ['mentalModel'],
        message: 'learning_unit 提案须提供 mentalModel。',
      });
    }
    if (val.kind === 'questions' && !val.draftQuestions?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['draftQuestions'],
        message: 'questions 提案须包含至少 1 道草稿题。',
      });
    }
    if (val.kind === 'strategy') {
      if (!val.hypothesis) {
        ctx.addIssue({
          code: 'custom',
          path: ['hypothesis'],
          message: 'strategy 提案须提供 hypothesis。',
        });
      }
      if (!val.recommendedStrategy) {
        ctx.addIssue({
          code: 'custom',
          path: ['recommendedStrategy'],
          message: 'strategy 提案须提供 recommendedStrategy。',
        });
      }
    }
  });

export const proposalApproveSchema = z.object({
  selectedQuestionIds: z.array(z.string().trim().min(1).max(64)).optional(),
  subject: z.string().trim().min(1).max(60).optional(),
  deck: z.string().trim().min(1).max(80).optional(),
  recommendedStrategy: recommendedStrategySchema.optional(),
  draftQuestions: z.array(draftQuestionSchema).max(20).optional(),
});

export const proposalRejectSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export const storedDraftQuestionSchema = draftQuestionSchema.extend({
  id: z.string().trim().min(1).max(64),
});

export const proposalSchema = z.object({
  id: z.string().min(1),
  source: proposalSourceSchema,
  kind: proposalKindSchema,
  status: proposalStatusSchema,
  title: z.string().min(1),
  subject: z.string().optional(),
  deck: z.string().optional(),
  mentalModel: z.string().optional(),
  triggerSignals: z.array(z.string()).optional(),
  preconditions: z.array(z.string()).optional(),
  counterexamples: z.array(z.string()).optional(),
  recommendedStrategy: recommendedStrategySchema.optional(),
  hypothesis: z.string().optional(),
  rationale: z.string().optional(),
  targetQuestionId: z.string().optional(),
  questionId: z.string().optional(),
  suggestedRetention: z.number().optional(),
  sourceRef: z.string().optional(),
  confidence: proposalConfidenceSchema,
  draftQuestions: z.array(storedDraftQuestionSchema),
  authorAgent: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  reviewedAt: z.string().optional(),
  rejectReason: z.string().optional(),
  committedResult: z
    .object({
      createdCount: z.int().nonnegative(),
      sourcePaths: z.array(z.string()),
      selectedQuestionIds: z.array(z.string()).optional(),
      strategyApplied: z.boolean().optional(),
    })
    .optional(),
});

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function normalizeDraftQuestions(questions = []) {
  const seen = new Set();
  return questions.map((item, idx) => {
    let id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `dq_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
    while (seen.has(id)) {
      id = `dq_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
    }
    seen.add(id);
    return { ...item, id };
  });
}

function cloneProposal(proposal) {
  return JSON.parse(JSON.stringify(proposal));
}

function toCreateQuestionInput(draft, subject, deck, defaultStrategy) {
  const strategy = draft.recommendedStrategy ?? defaultStrategy;
  const out = {
    subject,
    deck,
    kind: draft.kind,
    stem: draft.stem,
    correctAnswer: draft.correctAnswer,
    addToFsrs: strategy === 'fsrs',
  };
  if (draft.options?.length) out.options = draft.options;
  if (draft.explanation) out.explanation = draft.explanation;
  if (draft.hint) out.hint = draft.hint;
  if (draft.approach) out.approach = draft.approach;
  if (draft.knowledgeLinks?.length) out.knowledgeLinks = draft.knowledgeLinks;
  return out;
}

export function createProposalStore(options = {}) {
  const persistPath =
    typeof options.persistPath === 'string' && options.persistPath.trim()
      ? options.persistPath.trim()
      : null;
  const storage = options.storage ?? null;
  const ensuredDirs = new Set();
  const items = new Map();

  function loadInitial() {
    let rawItems = null;
    if (storage?.load) {
      rawItems = storage.load();
    } else if (persistPath && fs.existsSync(persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
        rawItems = Array.isArray(parsed) ? parsed : parsed?.items;
      } catch {
        rawItems = null;
      }
    }
    if (!Array.isArray(rawItems)) return;
    for (const candidate of rawItems) {
      const checked = proposalSchema.safeParse(candidate);
      if (checked.success) {
        items.set(checked.data.id, checked.data);
      }
    }
  }

  function persist() {
    const serialized = [...items.values()];
    if (storage?.save) {
      storage.save(serialized);
      return;
    }
    if (!persistPath) return;
    writeRawJsonAtomic(
      persistPath,
      JSON.stringify({ version: 1, items: serialized }, null, 2),
      ensuredDirs,
    );
  }

  function pruneIfNeeded() {
    if (items.size < MAX_PROPOSALS) return;
    const reviewed = [...items.values()]
      .filter((entry) => entry.status !== 'pending')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const old of reviewed) {
      items.delete(old.id);
      if (items.size < MAX_PROPOSALS) return;
    }
    fail(429, '待审提案已达上限，请先审阅或清理已有提案。');
  }

  loadInitial();

  function listProposals(source, status = 'all') {
    if (source !== undefined && source !== 'mock' && source !== 'vault') {
      fail(400, '无效的题库来源。');
    }
    if (
      status !== undefined &&
      status !== 'all' &&
      status !== 'pending' &&
      status !== 'approved' &&
      status !== 'rejected'
    ) {
      fail(400, '无效的提案状态筛选。');
    }
    const allForSource = [...items.values()]
      .filter((entry) => (source ? entry.source === source : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const pendingCount = allForSource.filter(
      (entry) => entry.status === 'pending',
    ).length;
    const filtered =
      !status || status === 'all'
        ? allForSource
        : allForSource.filter((entry) => entry.status === status);
    return {
      source: source ?? 'all',
      items: filtered.map(cloneProposal),
      pendingCount,
      total: filtered.length,
    };
  }

  function getProposal(id) {
    if (typeof id !== 'string' || !id) return null;
    const entry = items.get(id);
    return entry ? cloneProposal(entry) : null;
  }

  function createProposal(input) {
    const parsed = proposalCreateSchema.safeParse(input);
    if (!parsed.success) {
      fail(400, parsed.error.issues[0]?.message || '请检查提案参数。');
    }
    pruneIfNeeded();
    const data = parsed.data;
    const now = new Date().toISOString();
    const proposal = {
      id: `prop_${crypto.randomUUID().slice(0, 12)}`,
      source: data.source,
      kind: data.kind,
      status: 'pending',
      title: data.title,
      ...(data.subject ? { subject: data.subject } : {}),
      ...(data.deck ? { deck: data.deck } : {}),
      ...(data.mentalModel ? { mentalModel: data.mentalModel } : {}),
      ...(data.triggerSignals?.length
        ? { triggerSignals: data.triggerSignals }
        : {}),
      ...(data.preconditions?.length
        ? { preconditions: data.preconditions }
        : {}),
      ...(data.counterexamples?.length
        ? { counterexamples: data.counterexamples }
        : {}),
      ...(data.recommendedStrategy
        ? { recommendedStrategy: data.recommendedStrategy }
        : data.kind === 'learning_unit'
          ? { recommendedStrategy: 'once' }
          : {}),
      ...(data.hypothesis ? { hypothesis: data.hypothesis } : {}),
      ...(data.rationale ? { rationale: data.rationale } : {}),
      ...(data.targetQuestionId
        ? { targetQuestionId: data.targetQuestionId }
        : {}),
      ...(data.questionId ? { questionId: data.questionId } : {}),
      ...(data.suggestedRetention !== undefined
        ? { suggestedRetention: data.suggestedRetention }
        : {}),
      ...(data.sourceRef ? { sourceRef: data.sourceRef } : {}),
      confidence: data.confidence,
      draftQuestions: normalizeDraftQuestions(data.draftQuestions ?? []),
      ...(data.authorAgent ? { authorAgent: data.authorAgent } : {}),
      createdAt: now,
      updatedAt: now,
    };
    items.set(proposal.id, proposal);
    persist();
    return cloneProposal(proposal);
  }

  async function approveProposal(id, edits = {}, commitFn) {
    if (typeof id !== 'string' || !id.trim()) {
      fail(400, '缺少提案 ID。');
    }
    const existing = items.get(id);
    if (!existing) fail(404, '未找到该提案。');
    if (existing.status !== 'pending') {
      fail(409, '该提案已处理，无法重复操作。');
    }

    const parsedEdits = proposalApproveSchema.safeParse(edits ?? {});
    if (!parsedEdits.success) {
      fail(400, '请检查提案审核参数。');
    }
    const patch = parsedEdits.data;
    const effectiveSubject = patch.subject ?? existing.subject ?? '自定义练习';
    const effectiveDeck = patch.deck ?? existing.deck ?? existing.title;
    const effectiveStrategy =
      patch.recommendedStrategy ?? existing.recommendedStrategy ?? 'once';
    const baseDrafts = patch.draftQuestions
      ? normalizeDraftQuestions(patch.draftQuestions)
      : existing.draftQuestions;

    const selectedSet = patch.selectedQuestionIds
      ? new Set(patch.selectedQuestionIds)
      : null;
    const selectedQuestions = selectedSet
      ? baseDrafts.filter((q) => selectedSet.has(q.id))
      : baseDrafts;

    if (
      existing.kind === 'questions' &&
      baseDrafts.length > 0 &&
      selectedQuestions.length === 0
    ) {
      fail(400, '请至少选择一道题目再采纳。');
    }

    const questionsToCreate = selectedQuestions.map((draft) =>
      toCreateQuestionInput(
        draft,
        effectiveSubject,
        effectiveDeck,
        effectiveStrategy,
      ),
    );

    const committedRaw = commitFn
      ? await commitFn({
          proposal: cloneProposal(existing),
          source: existing.source,
          kind: existing.kind,
          subject: effectiveSubject,
          deck: effectiveDeck,
          recommendedStrategy: effectiveStrategy,
          questionsToCreate,
        })
      : { createdCount: questionsToCreate.length, sourcePaths: [] };

    const committed = {
      createdCount:
        typeof committedRaw?.createdCount === 'number'
          ? committedRaw.createdCount
          : questionsToCreate.length,
      sourcePaths: Array.isArray(committedRaw?.sourcePaths)
        ? [...new Set(committedRaw.sourcePaths.filter(Boolean))]
        : [],
      selectedQuestionIds: selectedQuestions.map((q) => q.id),
      ...(committedRaw?.strategyApplied !== undefined
        ? { strategyApplied: Boolean(committedRaw.strategyApplied) }
        : {}),
    };

    const now = new Date().toISOString();
    const updated = {
      ...existing,
      subject: effectiveSubject,
      deck: effectiveDeck,
      recommendedStrategy: effectiveStrategy,
      draftQuestions: baseDrafts,
      status: 'approved',
      reviewedAt: now,
      updatedAt: now,
      committedResult: committed,
    };
    items.set(existing.id, updated);
    persist();
    return {
      proposal: cloneProposal(updated),
      committed: committedRaw
        ? { ...committedRaw, ...committed }
        : { ...committed },
    };
  }

  function rejectProposal(id, reason = '') {
    if (typeof id !== 'string' || !id.trim()) {
      fail(400, '缺少提案 ID。');
    }
    const existing = items.get(id);
    if (!existing) fail(404, '未找到该提案。');
    if (existing.status !== 'pending') {
      fail(409, '该提案已处理，无法重复操作。');
    }
    const parsed = proposalRejectSchema.safeParse({
      reason: typeof reason === 'string' ? reason : '',
    });
    if (!parsed.success) {
      fail(400, '驳回原因长度超出限制。');
    }
    const now = new Date().toISOString();
    const updated = {
      ...existing,
      status: 'rejected',
      reviewedAt: now,
      updatedAt: now,
      ...(parsed.data.reason ? { rejectReason: parsed.data.reason } : {}),
    };
    items.set(existing.id, updated);
    persist();
    return { proposal: cloneProposal(updated) };
  }

  function clear(source) {
    let changed = false;
    for (const [id, entry] of items.entries()) {
      if (!source || entry.source === source) {
        items.delete(id);
        changed = true;
      }
    }
    if (changed) persist();
  }

  return {
    listProposals,
    getProposal,
    createProposal,
    approveProposal,
    rejectProposal,
    clear,
  };
}
