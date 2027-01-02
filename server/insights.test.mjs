import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildInsightsSnapshot,
  buildSignalDiagnostics,
  classifyMistakeSignalCategory,
} from './practice/insights.mjs';
import { MS_PER_DAY } from './practice/fsrs.mjs';
import {
  startWorkbench,
  listen,
  readConfig,
  saveConfig,
} from './testing/http.mjs';

test('buildInsightsSnapshot computes real mastery, 7d/14d forecast, English merge, and FSRS-7 calibration', () => {
  const now = new Date('2026-06-15T10:00:00.000Z');
  const questions = [
    {
      id: 'q1',
      sourcePath: 'check/高数.md',
      sourceTitle: '高数',
      subject: '数学',
      deck: '多元微积分',
      kind: 'qa',
      stem: '格林公式奇点挖洞',
      knowledgeLinks: ['格林公式'],
    },
    {
      id: 'q2',
      sourcePath: 'check/高数.md',
      sourceTitle: '高数',
      subject: '数学',
      deck: '多元微积分',
      kind: 'choice',
      stem: '交换积分次序',
      knowledgeLinks: ['二重积分'],
    },
    {
      id: 'q3',
      sourcePath: 'check/OS.md',
      sourceTitle: 'OS',
      subject: '计算机基础',
      deck: '操作系统',
      kind: 'judge',
      stem: '进程状态转换',
      knowledgeLinks: ['进程调度'],
    },
  ];

  const state = {
    progress: {
      q1: {
        mistakeActive: false,
        attempts: [
          {
            id: 'a1',
            timestamp: new Date(now.getTime() - 10 * MS_PER_DAY).toISOString(),
            mode: 'fsrs',
            outcome: 'correct',
          },
        ],
        fsrs: {
          enabled: true,
          state: 'review',
          stability: 12,
          stabilityFast: 9.6,
          difficulty: 4.5,
          due: new Date(now.getTime() + 2 * MS_PER_DAY).toISOString(),
          lastReview: new Date(now.getTime() - 10 * MS_PER_DAY).toISOString(),
          reps: 4,
          lapses: 0,
        },
      },
      q2: {
        mistakeActive: true,
        attempts: [
          {
            id: 'a2',
            timestamp: new Date(now.getTime() - 3 * MS_PER_DAY).toISOString(),
            mode: 'drill',
            outcome: 'wrong',
            mistakeReasons: ['条件遗漏'],
          },
        ],
        fsrs: {
          enabled: true,
          state: 'relearning',
          stability: 1.5,
          stabilityFast: 1.2,
          difficulty: 7.2,
          due: new Date(now.getTime() - 2 * MS_PER_DAY).toISOString(),
          lastReview: new Date(now.getTime() - 3 * MS_PER_DAY).toISOString(),
          reps: 2,
          lapses: 2,
        },
      },
    },
    sessions: [],
  };

  const englishToday = {
    word_book_name: '考研核心词',
    total_words: 3000,
    mastered_words: 1200,
    learning_words: 180,
    review_count: 42,
    overdue_review_count: 7,
    skill_counts: {
      reading: 15,
      listening: 10,
      spelling: 12,
      speaking: 5,
      usage: 0,
    },
    skill_mastery: {
      reading: 85,
      listening: 62,
      spelling: 58,
      speaking: 44,
      usage: 30,
    },
    mistake_causes: [
      { id: 'c1', label: '拼写漏字母', count: 14 },
      { id: 'c2', label: '熟词僻义', count: 6 },
    ],
  };

  const snap = buildInsightsSnapshot({
    source: 'vault',
    questions,
    state,
    englishToday,
    now,
  });

  assert.equal(snap.isRealData, true);
  assert.equal(snap.cardsSummary.totalCards, 3);
  assert.equal(snap.cardsSummary.masteredCount, 1);
  assert.equal(snap.cardsSummary.learningCount, 1);
  assert.equal(snap.cardsSummary.unseenCount, 1);
  assert.equal(snap.cardsSummary.overdueCount, 1);
  assert.equal(snap.cardsSummary.dueToday, 1);

  assert.equal(snap.deckProgress.length, 2);
  assert.equal(snap.forecast7d.length, 7);
  assert.equal(snap.forecast7d[0].label, '今天');
  assert.equal(snap.forecast7d[0].cardsOverdue, 1);
  assert.equal(snap.forecast7d[0].englishDue, 42);
  assert.equal(snap.forecast7d[2].cardsDue, 1);
  assert.equal(snap.forecast14dTotals.cardsDue, 2);
  assert.equal(snap.forecast14dTotals.englishDue, 42);

  assert.equal(snap.englishProgress.available, true);
  assert.equal(snap.englishProgress.wordBookName, '考研核心词');
  assert.equal(snap.englishProgress.skills[0].masteryPercent, 85);
  assert.equal(snap.englishMistakeCauses.length, 2);
  assert.equal(snap.englishMistakeCauses[0].sharePercent, 70);

  assert.equal(snap.cardMistakeByDeck.length, 1);
  assert.equal(snap.cardMistakeByDeck[0].count, 2);
  assert.equal(snap.fsrsCalibration.algorithm, 'fsrs7');
  assert.ok(snap.fsrsCalibration.avgStabilityDays > 0);
  assert.ok(snap.fsrsCalibration.avgRetrievability !== null);

  // Offline English returns clean real empty structure without fake demo numbers.
  const offline = buildInsightsSnapshot({
    source: 'vault',
    questions,
    state,
    englishToday: null,
    now,
  });
  assert.equal(offline.englishProgress.available, false);
  assert.equal(offline.englishProgress.totalWords, 0);
  assert.deepEqual(offline.englishMistakeCauses, []);
});

test('buildSignalDiagnostics aggregates mistake clusters, weak knowledge links, and transfer rates', () => {
  assert.equal(classifyMistakeSignalCategory('切入点没想到'), 'signal');
  assert.equal(classifyMistakeSignalCategory('条件遗漏'), 'precondition');
  assert.equal(classifyMistakeSignalCategory('步骤不严密'), 'execution');
  assert.equal(classifyMistakeSignalCategory('记忆模糊'), 'memory');

  const questions = [
    {
      id: 'q1',
      sourcePath: 'check/高数.md',
      subject: '数学',
      deck: '多元微积分',
      stem: '格林公式带奇点积分',
      knowledgeLinks: ['格林公式', '曲线积分'],
    },
    {
      id: 'q2',
      sourcePath: 'check/高数.md',
      subject: '数学',
      deck: '多元微积分',
      sourceBadge: '迁移练习',
      stem: '变式奇点曲线积分',
      knowledgeLinks: ['格林公式'],
    },
    {
      id: 'q3',
      sourcePath: 'check/高数.md',
      subject: '数学',
      deck: '极限',
      sourceBadge: '迁移练习',
      stem: '泰勒展开变式',
      knowledgeLinks: ['泰勒定理'],
    },
  ];
  const state = {
    progress: {
      q1: { mistakeActive: true, attempts: [] },
      q2: { mistakeActive: true, attempts: [] },
      q3: { mistakeActive: false, attempts: [] },
    },
  };
  const attempts = [
    {
      id: 'a1',
      questionId: 'q1',
      timestamp: '2026-06-01T00:00:00Z',
      mode: 'drill',
      outcome: 'wrong',
      usedHint: true,
      mistakeReasons: ['条件遗漏', '切入点没想到'],
    },
    {
      id: 'a2',
      questionId: 'q2',
      timestamp: '2026-06-02T00:00:00Z',
      mode: 'drill',
      outcome: 'partial',
      usedHint: false,
      mistakeReasons: ['条件遗漏'],
    },
    {
      id: 'a3',
      questionId: 'q3',
      timestamp: '2026-06-03T00:00:00Z',
      mode: 'drill',
      outcome: 'correct',
      usedHint: false,
    },
  ];

  const diag = buildSignalDiagnostics({
    source: 'vault',
    questions,
    state,
    attempts,
  });

  assert.equal(diag.isRealData, true);
  assert.equal(diag.totalAttempts, 3);
  assert.equal(diag.totalMistakes, 2);
  assert.equal(diag.mistakeReasons[0].reason, '条件遗漏');
  assert.equal(diag.mistakeReasons[0].count, 2);
  assert.equal(diag.mistakeReasons[0].signalCategory, 'precondition');

  assert.equal(diag.weakKnowledgeLinks[0].link, '格林公式');
  assert.equal(diag.weakKnowledgeLinks[0].mistakeCount, 2);
  assert.equal(diag.weakKnowledgeLinks[0].errorRate, 1);

  assert.equal(diag.signalClusters[0].reason, '条件遗漏');
  assert.equal(diag.signalClusters[0].activeMistakeQuestions, 2);
  assert.equal(diag.signalClusters[0].hintAssistedCount, 1);

  assert.equal(diag.transferMetrics.unfamiliarFirstAttempts, 3);
  assert.equal(diag.transferMetrics.unfamiliarIndependentCorrect, 1);
  assert.equal(diag.transferMetrics.variantFirstAttempts, 2);
  assert.equal(diag.transferMetrics.variantIndependentCorrect, 1);
  assert.equal(diag.transferMetrics.variantTransferRate, 0.5);
  assert.equal(diag.deckWeaknesses[0].topReason, '条件遗漏');
});

test('HTTP /api/practice/insights, /api/practice/signals, /api/practice/questions/search, /proposals, /study-context, and /ocr work end to end', async (t) => {
  const englishStub = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/practice/today')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          review_count: 18,
          overdue_review_count: 3,
          review_item_count: 25,
          skill_counts: { reading: 10, spelling: 8 },
          plan_progress: { today_items: { completed: 7, total: 25 } },
        }),
      );
    } else {
      res.writeHead(404).end();
    }
  });
  t.after(() => englishStub[Symbol.asyncDispose]());
  const englishOrigin = await listen(englishStub);

  const ocrCalls = [];
  const { base, vaultDir } = await startWorkbench(t, {
    handwritingOcr: {
      async recognizePngBase64(pngBase64, opts) {
        ocrCalls.push({ pngBase64, opts });
        return {
          text: 'x^2 + 1',
          latex: 'x^2 + 1',
          rawText: 'x² + 1',
          candidates: ['x^2 + 1'],
          confidence: 0.96,
          latencyMs: 12,
          engine: 'apple-vision',
          mode: opts?.mode || 'english',
        };
      },
      close() {},
    },
  });

  // Point English API to live stub.
  const cfg = await readConfig(base);
  cfg.projects.english.apiUrl = englishOrigin;
  assert.equal((await saveConfig(base, cfg)).status, 200);

  fs.mkdirSync(path.join(vaultDir, 'check'), { recursive: true });
  fs.writeFileSync(
    path.join(vaultDir, 'check', '高数.md'),
    '---\nsubject: "数学"\n---\n\n使用格林公式前先检查什么？::奇点与区域单连通性\n',
    'utf8',
  );

  const headers = { origin: base, 'content-type': 'application/json' };
  const boot = await (
    await fetch(`${base}/api/practice/bootstrap?source=vault&refresh=1`)
  ).json();
  const qid = boot.questions[0].id;

  await fetch(`${base}/api/practice/attempts?source=vault`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      questionId: qid,
      mode: 'drill',
      outcome: 'wrong',
      mistakeReasons: ['条件遗漏'],
      note: '忘记检查原点奇点',
    }),
  });

  const insRes = await fetch(`${base}/api/practice/insights?source=vault`);
  assert.equal(insRes.status, 200);
  const ins = await insRes.json();
  assert.equal(ins.isRealData, true);
  assert.equal(ins.cardsSummary.totalCards, 1);
  assert.equal(ins.englishProgress.available, true);
  assert.equal(ins.englishProgress.dueTodayTotal, 18);

  const sigRes = await fetch(`${base}/api/practice/signals?source=vault`);
  assert.equal(sigRes.status, 200);
  const sig = await sigRes.json();
  assert.equal(sig.totalMistakes, 1);
  assert.equal(sig.mistakeReasons[0].reason, '条件遗漏');

  const searchRes = await fetch(
    `${base}/api/practice/questions/search?source=vault&q=${encodeURIComponent('格林公式')}`,
  );
  assert.equal(searchRes.status, 200);
  const search = await searchRes.json();
  assert.equal(search.total, 1);
  assert.equal(search.items[0].id, qid);

  // Study context beacon + GET
  const ctxPut = await fetch(
    `${base}/api/practice/study-context?source=vault`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        view: 'practice',
        questionId: qid,
        phase: 'reviewing',
      }),
    },
  );
  assert.equal(ctxPut.status, 200);
  const ctxGet = await (
    await fetch(`${base}/api/practice/study-context?source=vault`)
  ).json();
  assert.equal(ctxGet.activeQuestion.id, qid);

  // Proposal create -> list -> approve (commits into check/) -> reject another
  const propCreate = await fetch(
    `${base}/api/practice/proposals?source=vault`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'learning_unit',
        title: '格林公式奇点挖洞',
        subject: '数学',
        deck: '多元微积分',
        mentalModel: '闭曲线含奇点时先挖洞再补内边界定向。',
        draftQuestions: [
          {
            kind: 'qa',
            stem: '含原点奇点时内边界方向如何选取？',
            correctAnswer: '顺时针',
            recommendedStrategy: 'fsrs',
          },
        ],
      }),
    },
  );
  assert.equal(propCreate.status, 201);
  const { proposal } = await propCreate.json();

  const propList = await (
    await fetch(`${base}/api/practice/proposals?source=vault&status=pending`)
  ).json();
  assert.equal(propList.pendingCount, 1);

  const propApprove = await fetch(`${base}/api/practice/proposals/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: proposal.id }),
  });
  assert.equal(propApprove.status, 200);
  const approved = await propApprove.json();
  assert.equal(approved.committed.createdCount, 1);

  // Strategy proposal toggles FSRS cleanly.
  const stratRes = await fetch(`${base}/api/practice/proposals?source=vault`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: 'strategy',
      title: '停用重复题FSRS',
      hypothesis: '已完全掌握',
      recommendedStrategy: 'once',
      questionId: qid,
    }),
  });
  const stratProp = (await stratRes.json()).proposal;
  const stratApprove = await fetch(`${base}/api/practice/proposals/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: stratProp.id }),
  });
  assert.equal(stratApprove.status, 200);
  assert.equal((await stratApprove.json()).committed.strategyApplied, true);

  // Reject flow
  const rejCreate = await fetch(`${base}/api/practice/proposals?source=vault`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: 'questions',
      title: '待驳回题',
      draftQuestions: [{ kind: 'qa', stem: '测试', correctAnswer: '答' }],
    }),
  });
  const rejProp = (await rejCreate.json()).proposal;
  const rejRes = await fetch(`${base}/api/practice/proposals/reject`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: rejProp.id, reason: '重复' }),
  });
  assert.equal(rejRes.status, 200);

  // Multi-mode OCR via /api/practice/ocr and /api/english/handwriting-ocr
  const mathOcr = await fetch(`${base}/api/practice/ocr`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      pngBase64: 'iVBORw0KGgo=',
      mode: 'math',
      languages: ['zh-Hans', 'en-US'],
      usesLanguageCorrection: false,
    }),
  });
  assert.equal(mathOcr.status, 200);
  assert.equal((await mathOcr.json()).latex, 'x^2 + 1');
  assert.equal(ocrCalls[0].opts.mode, 'math');

  const engOcr = await fetch(`${base}/api/english/handwriting-ocr`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ pngBase64: 'iVBORw0KGgo=', mode: 'multilingual' }),
  });
  assert.equal(engOcr.status, 200);
  assert.equal(ocrCalls[1].opts.mode, 'multilingual');
});
