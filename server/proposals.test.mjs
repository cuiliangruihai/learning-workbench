import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createProposalStore,
  proposalCreateSchema,
} from './practice/proposals.mjs';

function makeTempFile(t, name = 'proposals.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-proposals-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

const learningUnitInput = {
  source: 'mock',
  kind: 'learning_unit',
  title: '格林公式奇点挖洞法',
  subject: '数学',
  deck: '多元微积分',
  mentalModel:
    '格林公式要求被积函数在闭区域内处处一阶偏导连续；遇原点奇点须挖去小圆并注意内边界顺时针定向。',
  triggerSignals: [
    '分母出现 x^2 + y^2 且闭曲线包围原点',
    '求偏导发现 dQ/dx = dP/dy 但在原点无定义',
  ],
  preconditions: [
    '区域单连通或复连通且各边界定向清晰',
    '挖洞后区域内一阶偏导连续',
  ],
  counterexamples: ['未挖洞直接套格林公式误算为 0'],
  recommendedStrategy: 'fsrs',
  sourceRef: '同济高数下册 第十一章 第三节',
  confidence: 'high',
  authorAgent: 'codex',
  draftQuestions: [
    {
      id: 'q_diag',
      kind: 'choice',
      role: 'diagnostic',
      stem: '闭曲线 L 包围原点时，能否直接对 P=(x+y)/(x^2+y^2) 套用单连通格林公式？',
      options: [
        { key: 'A', text: '能，因为偏导相等' },
        { key: 'B', text: '不能，原点为奇点须挖洞' },
      ],
      correctAnswer: 'B',
      explanation: '原点不在定义域内，必须挖去小圆转化为复连通区域。',
      hint: '先检查定义域是否含原点。',
      approach: '检查奇点 -> 挖小圆 -> 换边界方向',
      knowledgeLinks: ['格林公式'],
    },
    {
      kind: 'qa',
      role: 'counterexample',
      stem: '若将积分路径改为不包含原点的小圆，积分值是多少？',
      correctAnswer: '0（区域内处处连续且旋度为零）',
      recommendedStrategy: 'once',
    },
  ],
};

test('提案队列支持 learning_unit / questions / strategy 三类创建与校验', () => {
  const store = createProposalStore();

  const unit = store.createProposal(learningUnitInput);
  assert.equal(unit.status, 'pending');
  assert.equal(unit.kind, 'learning_unit');
  assert.equal(unit.draftQuestions.length, 2);
  assert.equal(unit.draftQuestions[0].id, 'q_diag');
  assert.ok(unit.draftQuestions[1].id.startsWith('dq_2_'));
  assert.equal(store.getProposal(unit.id).title, '格林公式奇点挖洞法');
  assert.equal(store.getProposal('missing'), null);
  assert.equal(store.getProposal(123), null);

  const questionsProp = store.createProposal({
    source: 'vault',
    kind: 'questions',
    title: '泰勒展开反例变式',
    subject: '数学',
    deck: '极限与连续',
    rationale: '连续两次因展开阶数不足失误',
    targetQuestionId: 'q_taylor_1',
    confidence: 'medium',
    draftQuestions: [
      {
        id: 'dup_id',
        kind: 'fill',
        role: 'transfer',
        stem: 'ln(1+x) 展开到 x^3 项的系数为 ____',
        correctAnswer: '1/3',
      },
      {
        id: 'dup_id',
        kind: 'judge',
        role: 'signal',
        stem: '分母为 x^3 时只需展开到 x^2 项',
        correctAnswer: '错',
      },
    ],
  });
  assert.equal(questionsProp.kind, 'questions');
  // Duplicate draft question IDs are deduplicated safely.
  assert.notEqual(
    questionsProp.draftQuestions[0].id,
    questionsProp.draftQuestions[1].id,
  );

  const strategyProp = store.createProposal({
    source: 'mock',
    kind: 'strategy',
    title: '将原点奇点卡片纳入 FSRS',
    questionId: 'mock_m1_qa_green',
    recommendedStrategy: 'fsrs',
    hypothesis: '近两次未提示独立作答均遗漏奇点条件，需要间隔巩固前提检查。',
    suggestedRetention: 0.92,
    confidence: 'high',
  });
  assert.equal(strategyProp.kind, 'strategy');
  assert.equal(strategyProp.suggestedRetention, 0.92);

  // Source isolation and status filtering
  const mockList = store.listProposals('mock', 'pending');
  assert.equal(mockList.total, 2);
  assert.equal(mockList.pendingCount, 2);
  const vaultList = store.listProposals('vault', 'pending');
  assert.equal(vaultList.total, 1);
  assert.equal(store.listProposals(undefined, 'all').total, 3);

  // Invalid inputs rejected with 400
  assert.throws(
    () =>
      store.createProposal({
        source: 'mock',
        kind: 'learning_unit',
        title: '缺心智模型',
      }),
    (err) => err.status === 400,
  );
  assert.throws(
    () =>
      store.createProposal({
        source: 'mock',
        kind: 'questions',
        title: '空题目',
        draftQuestions: [],
      }),
    (err) => err.status === 400,
  );
  assert.throws(
    () =>
      store.createProposal({
        source: 'mock',
        kind: 'strategy',
        title: '缺假设与策略',
      }),
    (err) => err.status === 400,
  );
  assert.throws(
    () => store.listProposals('invalid', 'pending'),
    (err) => err.status === 400,
  );
  assert.throws(
    () => store.listProposals('mock', 'unknown'),
    (err) => err.status === 400,
  );
});

test('审阅采纳支持按题勾选、策略覆盖、回调落盘以及状态机防重复操作', async () => {
  const store = createProposalStore();
  const created = store.createProposal(learningUnitInput);

  const commits = [];
  const res = await store.approveProposal(
    created.id,
    {
      selectedQuestionIds: ['q_diag'],
      subject: '高等数学',
      deck: '曲线积分',
      recommendedStrategy: 'fsrs',
    },
    async (ctx) => {
      commits.push(ctx);
      return {
        createdCount: ctx.questionsToCreate.length,
        sourcePaths: ['check/高等数学｜曲线积分.md'],
        strategyApplied: true,
      };
    },
  );

  assert.equal(commits.length, 1);
  assert.equal(commits[0].questionsToCreate.length, 1);
  assert.equal(commits[0].questionsToCreate[0].subject, '高等数学');
  assert.equal(commits[0].questionsToCreate[0].deck, '曲线积分');
  assert.equal(commits[0].questionsToCreate[0].addToFsrs, true);
  assert.equal(
    commits[0].questionsToCreate[0].approach,
    '检查奇点 -> 挖小圆 -> 换边界方向',
  );
  assert.equal(res.proposal.status, 'approved');
  assert.equal(res.committed.createdCount, 1);
  assert.deepEqual(res.committed.sourcePaths, ['check/高等数学｜曲线积分.md']);
  assert.equal(res.committed.strategyApplied, true);

  // Double approve / reject after approve throws 409
  await assert.rejects(
    () => store.approveProposal(created.id, {}),
    (err) => err.status === 409,
  );
  assert.throws(
    () => store.rejectProposal(created.id, '晚了'),
    (err) => err.status === 409,
  );

  // Questions proposal cannot approve 0 selected questions
  const qProp = store.createProposal({
    source: 'mock',
    kind: 'questions',
    title: '变式包',
    draftQuestions: [
      { id: 'only_q', kind: 'qa', stem: '题干', correctAnswer: '答案' },
    ],
  });
  await assert.rejects(
    () => store.approveProposal(qProp.id, { selectedQuestionIds: [] }),
    (err) => err.status === 400,
  );

  // Approving without commitFn still transitions cleanly and supports edited draftQuestions
  const noCallbackRes = await store.approveProposal(qProp.id, {
    draftQuestions: [
      {
        id: 'edited_q',
        kind: 'qa',
        stem: '改写题干',
        correctAnswer: '改写答案',
      },
    ],
  });
  assert.equal(noCallbackRes.proposal.status, 'approved');
  assert.equal(noCallbackRes.committed.createdCount, 1);

  // Missing / invalid IDs
  await assert.rejects(
    () => store.approveProposal('', {}),
    (err) => err.status === 400,
  );
  await assert.rejects(
    () => store.approveProposal('prop_missing', {}),
    (err) => err.status === 404,
  );
  await assert.rejects(
    () => store.approveProposal(created.id, { recommendedStrategy: 'bad' }),
    (err) => err.status === 409,
  );
});

test('驳回提案与边界校验，支持磁盘原子持久化与重载恢复及 clear', async (t) => {
  const persistPath = makeTempFile(t);
  const store1 = createProposalStore({ persistPath });
  const p1 = store1.createProposal(learningUnitInput);
  const p2 = store1.createProposal({
    source: 'vault',
    kind: 'learning_unit',
    title: '特征值正交性',
    mentalModel: '实对称矩阵不同特征值对应的特征向量正交。',
  });

  // Invalid edits on pending proposal
  await assert.rejects(
    () => store1.approveProposal(p1.id, { recommendedStrategy: 'invalid' }),
    (err) => err.status === 400,
  );

  // Reject validation & execution
  assert.throws(
    () => store1.rejectProposal('', 'x'),
    (err) => err.status === 400,
  );
  assert.throws(
    () => store1.rejectProposal('prop_none', 'x'),
    (err) => err.status === 404,
  );
  assert.throws(
    () => store1.rejectProposal(p1.id, 'x'.repeat(301)),
    (err) => err.status === 400,
  );
  const rejected = store1.rejectProposal(p1.id, '题目范围偏离当前章节');
  assert.equal(rejected.proposal.status, 'rejected');
  assert.equal(rejected.proposal.rejectReason, '题目范围偏离当前章节');

  // Reload from disk verifies persistence
  const store2 = createProposalStore({ persistPath });
  assert.equal(store2.getProposal(p1.id).status, 'rejected');
  assert.equal(store2.getProposal(p1.id).rejectReason, '题目范围偏离当前章节');
  assert.equal(store2.getProposal(p2.id).status, 'pending');
  assert.equal(store2.listProposals('mock', 'rejected').total, 1);
  assert.equal(store2.listProposals('vault', 'pending').total, 1);

  // Clear mock leaves vault intact and persists
  store2.clear('mock');
  const store3 = createProposalStore({ persistPath });
  assert.equal(store3.listProposals('mock', 'all').total, 0);
  assert.equal(store3.listProposals('vault', 'pending').total, 1);
});

test('自定义 storage 适配器与损坏持久化文件可安全容错', () => {
  let saved = null;
  const memAdapter = {
    load: () => [
      { invalid: true },
      {
        id: 'prop_seeded',
        source: 'mock',
        kind: 'learning_unit',
        status: 'pending',
        title: '预设单元',
        mentalModel: '模型',
        confidence: 'medium',
        draftQuestions: [],
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ],
    save: (items) => {
      saved = items;
    },
  };
  const store = createProposalStore({ storage: memAdapter });
  assert.equal(store.getProposal('prop_seeded').title, '预设单元');
  store.rejectProposal('prop_seeded');
  assert.ok(Array.isArray(saved));
  assert.equal(saved[0].status, 'rejected');
  store.clear();
  assert.equal(saved.length, 0);

  // Schema export sanity
  assert.equal(
    proposalCreateSchema.safeParse({ source: 'mock' }).success,
    false,
  );
});

test('提案文件损坏时安全忽略，达到上限时先淘汰已审提案', (t) => {
  const corruptPath = makeTempFile(t, 'corrupt.json');
  fs.writeFileSync(corruptPath, '{bad json', 'utf8');
  const store = createProposalStore({ persistPath: corruptPath });
  assert.equal(store.listProposals('mock', 'all').total, 0);

  // Fill up to 200 with first one rejected so pruning reclaims it.
  const first = store.createProposal({
    source: 'mock',
    kind: 'learning_unit',
    title: '最早提案',
    mentalModel: 'm',
  });
  store.rejectProposal(first.id);
  for (let i = 1; i < 200; i += 1) {
    store.createProposal({
      source: 'mock',
      kind: 'learning_unit',
      title: `提案 ${i}`,
      mentalModel: 'm',
    });
  }
  const extra = store.createProposal({
    source: 'mock',
    kind: 'learning_unit',
    title: '第 201 条',
    mentalModel: 'm',
  });
  assert.ok(extra.id);
  assert.equal(store.getProposal(first.id), null);

  // Now all 200 are pending -> 201st fails with 429.
  assert.throws(
    () =>
      store.createProposal({
        source: 'mock',
        kind: 'learning_unit',
        title: '超出上限',
        mentalModel: 'm',
      }),
    (err) => err.status === 429,
  );
});
