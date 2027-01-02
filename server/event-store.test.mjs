import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  WorkbenchEventStore,
  buildFtsMatchQuery,
  resolveWorkbenchDbPath,
  tokenizeForFts,
} from './practice/event-store.mjs';
import { createPracticeLibrary } from './practice/library.mjs';
import { PracticeStore } from './practice/store.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WorkbenchEventStore uses SQLite WAL and preserves unlimited attempts & sessions without truncation', (t) => {
  const dir = makeTempDir(t, 'mw-ev-unlimited-');
  const statePath = path.join(dir, 'practice-state.json');
  const dbPath = resolveWorkbenchDbPath({ statePath });
  assert.equal(dbPath, path.join(dir, 'practice-state.sqlite'));

  const eventStore = new WorkbenchEventStore(dbPath);
  t.after(() => eventStore.close());
  const journalMode = eventStore.db
    .prepare('PRAGMA journal_mode')
    .get().journal_mode;
  assert.equal(journalMode.toLowerCase(), 'wal');

  const store = new PracticeStore(dir, statePath, undefined, {
    eventStore,
    source: 'vault',
  });

  // Record 65 attempts (> 40 JSON cap) and 115 sessions (> 100 JSON cap).
  let firstAttemptId = null;
  for (let i = 1; i <= 65; i++) {
    const prog = store.recordAttempt({
      questionId: 'q_long',
      mode: i % 2 === 0 ? 'fsrs' : 'drill',
      outcome: i % 5 === 0 ? 'wrong' : 'correct',
      userAnswer: `ans-${i}`,
      usedHint: i % 7 === 0,
      durationMs: 1000 + i,
      mistakeReasons: i % 5 === 0 ? ['条件遗漏'] : undefined,
    });
    if (i === 1) firstAttemptId = prog.attempts[0].id;
  }

  for (let s = 1; s <= 115; s++) {
    store.recordSession({
      mode: 'drill',
      label: `Session ${s}`,
      total: 3,
      correct: 2,
      partial: 0,
      wrong: 1,
      durationMs: 5000 + s,
    });
  }

  // Backward-compatible JSON mirror keeps latest 40 attempts & 100 sessions.
  const jsonState = store.getState();
  assert.equal(jsonState.progress.q_long.attempts.length, 40);
  assert.equal(jsonState.sessions.length, 100);

  // Event-sourced SQLite retains full unlimited history.
  const allAttempts = store.getAllAttempts('q_long');
  assert.equal(allAttempts.length, 65);
  assert.equal(allAttempts[0].id, firstAttemptId);
  assert.equal(allAttempts[0].userAnswer, 'ans-1');
  assert.equal(allAttempts[64].userAnswer, 'ans-65');

  const allSessions = store.getAllSessions();
  assert.equal(allSessions.length, 115);
  assert.equal(eventStore.countEvents('vault', 'attempt'), 65);
  assert.equal(eventStore.countEvents('vault', 'session'), 115);
  assert.equal(eventStore.countEvents('vault'), 180);

  // Edit latest attempt meta and verify event projection reflects edits.
  const lastId = jsonState.progress.q_long.attempts.at(-1).id;
  store.updateAttemptMeta('q_long', lastId, {
    outcome: 'partial',
    mistakeReasons: ['步骤不严密'],
    note: '漏掉验证边界',
  });
  const projected = eventStore.getAttempts('vault', 'q_long');
  assert.equal(projected.at(-1).outcome, 'partial');
  assert.deepEqual(projected.at(-1).mistakeReasons, ['步骤不严密']);
  assert.equal(projected.at(-1).note, '漏掉验证边界');

  // Verify generic event queries with filters & pagination.
  const editEvents = eventStore.getEvents('vault', {
    eventType: 'attempt_edit',
    questionId: 'q_long',
    limit: 10,
  });
  assert.equal(editEvents.length, 1);
  assert.equal(editEvents[0].eventType, 'attempt_edit');

  // Verify syncFromJsonState is idempotent on restart/reload.
  const secondStore = new PracticeStore(dir, statePath, undefined, {
    eventStore,
    source: 'vault',
  });
  assert.equal(secondStore.getAllAttempts('q_long').length, 65);

  // Also cover PracticeStore without eventStore (fallback JSON-only mode) & rebind merge.
  const plainStore = new PracticeStore(dir, path.join(dir, 'plain-state.json'));
  plainStore.recordAttempt({
    questionId: 'old_q',
    mode: 'fsrs',
    outcome: 'wrong',
  });
  plainStore.recordAttempt({
    questionId: 'new_q',
    mode: 'fsrs',
    outcome: 'correct',
  });
  assert.equal(plainStore.getAllAttempts('old_q').length, 1);
  assert.equal(plainStore.getAllAttempts().length, 2);
  assert.deepEqual(plainStore.getAllSessions(), []);
  assert.equal(
    plainStore.rebindQuestionIds([{ oldId: 'old_q', canonicalId: 'new_q' }]),
    1,
  );
  assert.equal(plainStore.getState().progress.new_q.attempts.length, 2);
  assert.equal(plainStore.getState().progress.old_q, undefined);
});

test('FTS5 question_fts supports CJK, English, subject/scope filters, and pagination', (t) => {
  const dir = makeTempDir(t, 'mw-ev-fts-');
  const eventStore = new WorkbenchEventStore(path.join(dir, 'fts.sqlite'));
  t.after(() => eventStore.close());

  assert.equal(tokenizeForFts('格林公式 Green'), '格 林 公 式 Green');
  assert.match(buildFtsMatchQuery('格林 公式'), /格 林/);
  assert.equal(buildFtsMatchQuery('   '), '');

  const questions = [
    {
      id: 'q1',
      sourcePath: 'check/数学.md',
      subject: '数学',
      deck: '多元微积分',
      kind: 'qa',
      stem: '使用格林公式计算正向椭圆上的第二类曲线积分。',
      correctAnswer: '-2pi',
      knowledgeLinks: ['格林公式', '曲线积分'],
    },
    {
      id: 'q2',
      sourcePath: 'check/数学.md',
      subject: '数学',
      deck: '极限与连续',
      kind: 'choice',
      stem: '泰勒展开求极限与无穷小阶数比较。',
      correctAnswer: 'B',
      knowledgeLinks: ['泰勒定理'],
    },
    {
      id: 'q3',
      sourcePath: 'check/408.md',
      subject: '计算机基础',
      deck: '操作系统',
      kind: 'fill',
      stem: 'LRU 页面置换算法与 Cache 组相联映射。',
      correctAnswer: '缺页',
      knowledgeLinks: ['虚拟内存', 'Cache'],
    },
  ];

  const { indexed } = eventStore.syncQuestionCatalog('vault', questions);
  assert.equal(indexed, 3);

  const progressMap = {
    q1: {
      attempts: [{ id: 'a1', outcome: 'wrong' }],
      mistakeActive: true,
      starred: true,
      fsrs: {
        enabled: true,
        state: 'review',
        due: '2020-01-01T00:00:00.000Z',
      },
    },
    q2: { attempts: [{ id: 'a2', outcome: 'correct' }], mistakeActive: false },
  };

  const cjkHit = eventStore.searchQuestions({
    source: 'vault',
    query: '格林公式',
    progressMap,
  });
  assert.equal(cjkHit.total, 1);
  assert.equal(cjkHit.items[0].id, 'q1');
  assert.equal(cjkHit.items[0].mistakeActive, true);
  assert.equal(cjkHit.items[0].starred, true);
  assert.equal(cjkHit.items[0].dueFsrs, true);

  const engHit = eventStore.searchQuestions({
    source: 'vault',
    query: 'Cache',
    progressMap,
  });
  assert.equal(engHit.total, 1);
  assert.equal(engHit.items[0].id, 'q3');

  const mistakesOnly = eventStore.searchQuestions({
    source: 'vault',
    scope: 'mistakes',
    progressMap,
  });
  assert.deepEqual(
    mistakesOnly.items.map((x) => x.id),
    ['q1'],
  );

  const unattempted = eventStore.searchQuestions({
    source: 'vault',
    scope: 'unattempted',
    progressMap,
  });
  assert.deepEqual(
    unattempted.items.map((x) => x.id),
    ['q3'],
  );

  const dueOnly = eventStore.searchQuestions({
    source: 'vault',
    scope: 'due',
    progressMap,
  });
  assert.deepEqual(
    dueOnly.items.map((x) => x.id),
    ['q1'],
  );

  const starredOnly = eventStore.searchQuestions({
    source: 'vault',
    scope: 'starred',
    progressMap,
  });
  assert.deepEqual(
    starredOnly.items.map((x) => x.id),
    ['q1'],
  );

  const page1 = eventStore.searchQuestions({
    source: 'vault',
    subject: '数学',
    limit: 1,
    offset: 0,
    progressMap,
  });
  assert.equal(page1.total, 2);
  assert.equal(page1.items.length, 1);
  assert.equal(page1.nextOffset, 1);

  const page2 = eventStore.searchQuestions({
    source: 'vault',
    subject: '数学',
    limit: 1,
    offset: 1,
    progressMap,
  });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.nextOffset, null);

  // Symbol-only query safely returns 0 results without FTS syntax error.
  const sym = eventStore.searchQuestions({ source: 'vault', query: '***' });
  assert.equal(sym.total, 0);
});

test('question_aliases automatically rebinds progress & FSRS history on file rename and minor stem edits', (t) => {
  const vaultDir = makeTempDir(t, 'mw-ev-rebind-');
  const checkDir = path.join(vaultDir, 'check');
  fs.mkdirSync(checkDir, { recursive: true });
  const fileA = path.join(checkDir, '线性代数.md');
  fs.writeFileSync(
    fileA,
    [
      '---',
      'subject: "线性代数"',
      '---',
      '',
      '实对称矩阵属于不同特征值的特征向量有什么几何关系？::必正交',
      '',
      '求三阶矩阵的特征值并完成正交相似对角化的核心步骤是什么？::求特征多项式、求正交单位特征向量、组装正交矩阵Q',
    ].join('\n'),
    'utf8',
  );

  const library = createPracticeLibrary(vaultDir, {
    mockStatePath: path.join(vaultDir, 'mock.json'),
    watchVault: false,
  });
  t.after(() => library.close());

  const bank = library.forSource('vault');
  const boot1 = bank.bootstrap({ refresh: true });
  assert.equal(boot1.questions.length, 2);
  const [q1, q2] = boot1.questions;

  bank.recordAttempt({
    questionId: q1.id,
    mode: 'fsrs',
    outcome: 'correct',
    fsrsRating: 3,
    userAnswer: '正交',
  });
  bank.toggleStar({ questionId: q1.id, starred: true });
  bank.recordAttempt({
    questionId: q2.id,
    mode: 'drill',
    outcome: 'wrong',
    mistakeReasons: ['步骤不严密'],
  });

  // 1) Move/rename fileA -> fileB (changes sourcePath -> changes stableId, same contentFingerprint)
  // AND 2) Make a minor wording edit to q2's stem (same answer, high bigram similarity).
  const fileB = path.join(checkDir, '线代_特征值专题.md');
  fs.unlinkSync(fileA);
  fs.writeFileSync(
    fileB,
    [
      '---',
      'subject: "线性代数"',
      '---',
      '',
      '实对称矩阵属于不同特征值的特征向量有什么几何关系？::必正交',
      '',
      '求三阶矩阵的特征值并完成正交相似对角化的核心步骤有哪些？::求特征多项式、求正交单位特征向量、组装正交矩阵Q',
    ].join('\n'),
    'utf8',
  );

  const boot2 = bank.bootstrap({ refresh: true });
  assert.equal(boot2.questions.length, 2);
  const [newQ1, newQ2] = boot2.questions;
  assert.notEqual(newQ1.id, q1.id);
  assert.notEqual(newQ2.id, q2.id);

  // Progress & FSRS state were rebound seamlessly instead of orphaned!
  assert.equal(boot2.state.progress[q1.id], undefined);
  assert.equal(boot2.state.progress[q2.id], undefined);
  assert.equal(boot2.state.progress[newQ1.id]?.starred, true);
  assert.equal(boot2.state.progress[newQ1.id]?.fsrs?.reps, 1);
  assert.equal(boot2.state.progress[newQ1.id]?.attempts.length, 1);
  assert.equal(boot2.state.progress[newQ2.id]?.mistakeActive, true);
  assert.equal(boot2.state.progress[newQ2.id]?.attempts.length, 1);

  // Alias table recorded both rebindings and events migrated to canonical IDs.
  assert.equal(library.eventStore.resolveCanonicalId('vault', q1.id), newQ1.id);
  assert.equal(library.eventStore.resolveCanonicalId('vault', q2.id), newQ2.id);
  assert.equal(library.eventStore.getAliases('vault').length, 2);
  assert.equal(library.eventStore.getAttempts('vault', newQ1.id).length, 1);
  assert.equal(library.eventStore.getAttempts('vault', newQ2.id).length, 1);
});
