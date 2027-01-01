import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PracticeStore, buildSubjectSummaries } from './practice/store.mjs';

function openStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new PracticeStore(dir);
}

test('只练一次仍记错题和作答，显式评分也不改已有排期', (t) => {
  const store = openStore(t);
  const questionId = 'q1';
  const { fsrs } = store.toggleFsrs(questionId, true);
  const progress = store.recordAttempt({
    questionId,
    mode: 'drill',
    outcome: 'partial',
    skipAutoFsrs: true,
    fsrsRating: 4,
  });
  assert.equal(progress.mistakeActive, true);
  assert.equal(progress.attempts.length, 1);
  assert.deepEqual(progress.fsrs, fsrs);
});

test('半对的普通练习按错题入队，复习按结果评分，显式评分优先', (t) => {
  const store = openStore(t);
  const answer = { outcome: 'partial', defaultInFsrs: true };
  const drill = store.recordAttempt({
    ...answer,
    questionId: 'a',
    mode: 'drill',
  });
  assert.equal(drill.fsrs.enqueuedReason, 'mistake');
  assert.equal(drill.fsrs.lapses, 1);

  store.updateSettings({ autoEnqueueMistakes: false });
  const once = store.recordAttempt({
    ...answer,
    questionId: 'b',
    mode: 'drill',
  });
  assert.equal(once.mistakeActive, true);
  assert.equal(once.fsrs, undefined);
  const review = store.recordAttempt({
    ...answer,
    questionId: 'c',
    mode: 'fsrs',
  });
  assert.equal(review.fsrs.enqueuedReason, 'default');
  assert.equal(review.fsrs.lapses, 0);
  assert.equal(
    Date.parse(review.fsrs.due) - Date.parse(review.fsrs.lastReview),
    12 * 60 * 60 * 1000,
  );
  const rated = store.recordAttempt({
    ...answer,
    questionId: 'd',
    mode: 'fsrs',
    fsrsRating: 1,
  });
  assert.equal(rated.fsrs.lapses, 1);
});

test('手动入队的卡片保留原来源，停用后因错题重新入队时从头排期', (t) => {
  const store = openStore(t);
  const answer = { questionId: 'q1', mode: 'drill', outcome: 'wrong' };
  store.toggleFsrs('q1', true);
  store.recordAttempt(answer);
  const active = store.recordAttempt(answer);
  assert.equal(active.fsrs.enqueuedReason, 'manual');
  assert.equal(active.fsrs.reps, 2);
  store.toggleFsrs('q1', false);
  const restarted = store.recordAttempt(answer);
  assert.equal(restarted.fsrs.enqueuedReason, 'mistake');
  assert.equal(restarted.fsrs.reps, 1);
  assert.equal(restarted.attempts.length, 3);
});

test('只保留最近 40 次作答，修改已过期的作答不写盘，更正结果不重新排期', (t) => {
  const store = openStore(t);
  const answer = { questionId: 'q1', mode: 'fsrs', outcome: 'wrong' };
  const first = store.recordAttempt(answer);
  for (let i = 1; i <= 40; i++) {
    store.recordAttempt({ ...answer, userAnswer: String(i) });
  }
  const { attempts, fsrs } = store.getState().progress.q1;
  assert.equal(attempts.length, 40);
  assert.equal(attempts[0].userAnswer, '1');
  assert.equal(attempts.at(-1).userAnswer, '40');
  assert.equal(fsrs.reps, 41);

  const patch = { outcome: 'correct', note: '  更正  ' };
  const before = store.getState().updatedAt;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(before) + 1000 });
  const unchanged = store.updateAttemptMeta('q1', first.attempts[0].id, patch);
  assert.equal(store.getState().updatedAt, before);
  assert.equal(unchanged.mistakeActive, true);
  const corrected = store.updateAttemptMeta('q1', attempts[0].id, patch);
  assert.equal(corrected.attempts[0].note, '更正');
  assert.equal(corrected.mistakeActive, false);
  assert.deepEqual(corrected.fsrs, fsrs);
  assert.equal(attempts[0].outcome, 'wrong');
});

test('加载旧设置和提交补丁共用取值规则，非法字段不覆盖当前值', (t) => {
  const store = openStore(t);
  const initial = store.getState();
  const patch = {
    ratingMode: 'four',
    autoEnqueueMistakes: false,
    tabletPxPerMm: 4.567,
    splitRatio: 0.4456,
    otdOffsetY: -1.7,
    unknown: '忽略',
  };
  const expected = {
    ...initial.settings,
    ratingMode: 'four',
    autoEnqueueMistakes: false,
    tabletPxPerMm: 4.57,
    splitRatio: 0.446,
    otdOffsetY: -2,
  };
  assert.deepEqual(store.updateSettings(patch), expected);
  fs.writeFileSync(
    store.statePath,
    JSON.stringify({ ...initial, settings: patch }),
  );
  assert.deepEqual(store.getState().settings, expected);
  assert.deepEqual(
    store.updateSettings({
      ratingMode: 'other',
      autoEnqueueMistakes: 1,
      tabletPxPerMm: -1,
      splitRatio: NaN,
      otdOffsetY: Infinity,
    }),
    expected,
  );
});

test('同名题组按文件分开计数，学科汇总与各题组相符', () => {
  const common = {
    subject: '数学',
    deck: '练习',
    kind: 'qa',
    defaultInFsrs: true,
  };
  const questions = [
    { ...common, id: 'a', sourcePath: '一.md' },
    { ...common, id: 'b', sourcePath: '二.md' },
    { ...common, id: 'c', sourcePath: '一.md', kind: 'fill' },
  ];
  const now = new Date('2026-01-01T00:00:00Z');
  const progress = {
    a: {
      attempts: [{}],
      mistakeActive: true,
      fsrs: { enabled: true, state: 'review', due: now.toISOString() },
    },
    b: { attempts: [{}], fsrs: { enabled: false, state: 'new' } },
  };
  const [subject] = buildSubjectSummaries(questions, { progress }, now);
  const { decks, ...counts } = subject;
  assert.deepEqual(counts, {
    subject: '数学',
    total: 3,
    attempted: 2,
    mistakes: 1,
    dueFsrs: 1,
    newFsrs: 1,
  });
  assert.deepEqual(
    decks.map((deck) => deck.sourcePath),
    ['一.md', '二.md'],
  );
  assert.deepEqual(decks[0].byKind, { qa: 1, fill: 1 });
  for (const field of [
    'total',
    'attempted',
    'mistakes',
    'dueFsrs',
    'newFsrs',
  ]) {
    assert.equal(counts[field], decks[0][field] + decks[1][field]);
  }
});
