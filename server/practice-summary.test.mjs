import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkbench } from './testing/http.mjs';

async function bootstrap(base, params) {
  const response = await fetch(base + '/api/practice/bootstrap?' + params);
  assert.equal(response.status, 200);
  return response.json();
}

async function change(
  base,
  path,
  body,
  { method = 'POST', status = 200 } = {},
) {
  const response = await fetch(base + '/api/practice/' + path, {
    method,
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, result.error);
  return result;
}

test('真实进度文件损坏时拒绝覆盖，不影响模拟库，恢复原件后可直接重试', async (t) => {
  const { base, vaultDir, restart } = await startWorkbench(t);
  const path = join(vaultDir, '.myworld', 'practice-state.json');
  const star = { questionId: 'q1', starred: true };
  await change(base, 'star?source=vault', star);
  const saved = await readFile(path, 'utf8');
  const truncated = saved.slice(0, -1);
  await writeFile(path, truncated);
  const origin = await restart();

  const failure = await change(
    origin,
    'star?source=vault',
    { questionId: 'q2', starred: true },
    { status: 503 },
  );
  assert.match(failure.error, /practice-state\.json/);
  assert.equal(await readFile(path, 'utf8'), truncated);
  const summary = await fetch(
    origin + '/api/practice/bootstrap?source=vault&summary=1',
  );
  assert.equal(summary.status, 503);
  assert.ok((await bootstrap(origin, 'source=mock')).questions.length);

  await change(
    origin,
    'questions',
    {
      subject: '算术',
      deck: '加法',
      kind: 'fill',
      stem: '1 + 2',
      correctAnswer: '3',
    },
    { status: 503 },
  );
  await writeFile(path, saved);
  const { state, questions } = await bootstrap(
    origin,
    'source=vault&refresh=1',
  );
  assert.deepEqual(questions, []);
  assert.equal(state.progress.q1.starred, true);
  assert.equal(state.progress.q2, undefined);
  await change(origin, 'star?source=vault', { ...star, starred: false });
  const reloaded = await bootstrap(await restart(), 'source=vault');
  assert.equal(reloaded.state.progress.q1.starred, false);
});

test('首页摘要按题组文件计数，刷新后只返回学科统计', async (t) => {
  const { base, vaultDir } = await startWorkbench(t);
  const dir = join(vaultDir, 'check');
  await mkdir(dir, { recursive: true });
  const header = '---\nsubject: "算术"\n---\n\n';
  await writeFile(
    join(dir, '加法.md'),
    header +
      '【判断】1 加 1 等于 2（ ）::对\n\n【判断】1 加 2 等于 1（ ）::错\n',
  );
  const params = 'source=vault&summary=1';
  const subject = {
    subject: '算术',
    total: 2,
    deckCount: 1,
    attempted: 0,
    mistakes: 0,
    dueFsrs: 0,
    newFsrs: 0,
  };
  assert.deepEqual(await bootstrap(base, params), {
    source: 'vault',
    subjects: [subject],
  });
  await writeFile(
    join(dir, '减法.md'),
    header + '【判断】2 减 1 等于 1（ ）::对\n',
  );
  assert.deepEqual(await bootstrap(base, params + '&refresh=1'), {
    source: 'vault',
    subjects: [{ ...subject, total: 3, deckCount: 2 }],
  });
});

test('返回题库时只复用同一版本的题目，仍获取最新进度和学科统计', async (t) => {
  const { base, vaultDir, restart } = await startWorkbench(t);
  const dir = join(vaultDir, 'check');
  await mkdir(dir, { recursive: true });
  const file = join(dir, '算术.md');
  await writeFile(file, '1 + 1::2\n');
  const initial = await bootstrap(base, 'source=vault');
  assert.ok(initial.questionsVersion);
  const questionId = initial.questions[0].id;
  await change(base, 'attempts?source=vault', {
    questionId,
    mode: 'drill',
    outcome: 'wrong',
  });
  const known = 'knownQuestions=' + initial.questionsVersion;
  const update = await bootstrap(base, 'source=vault&' + known);
  assert.equal('questions' in update, false);
  assert.equal(update.questionsVersion, initial.questionsVersion);
  assert.equal(update.state.progress[questionId].mistakeActive, true);
  assert.equal(update.subjects[0].mistakes, 1);

  const mock = await bootstrap(base, 'source=mock&' + known);
  assert.ok(mock.questions.length);
  assert.notEqual(mock.questionsVersion, initial.questionsVersion);
  await writeFile(file, '1 + 1::2\n2 + 2::4\n');
  await bootstrap(base, 'source=vault&summary=1&refresh=1');
  const changed = await bootstrap(base, 'source=vault&' + known);
  assert.equal(changed.questions.length, 2);
  assert.notEqual(changed.questionsVersion, initial.questionsVersion);
  const next = await restart();
  const reloaded = await bootstrap(
    next,
    'source=vault&knownQuestions=' + changed.questionsVersion,
  );
  assert.deepEqual(reloaded.questions, changed.questions);
});

test('错题重启后仍在首页，到期时计入待复习，独立答对后移出错题', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { base, vaultDir, restart } = await startWorkbench(t);
  const dir = join(vaultDir, 'check');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '算术.md'), '【判断】1 加 1 等于 2（ ）::对\n');
  const { questions } = await bootstrap(base, 'source=vault');
  const questionId = questions[0].id;
  async function attempt(origin, outcome, usedHint = false) {
    const { progress } = await change(origin, 'attempts?source=vault', {
      questionId,
      mode: 'drill',
      outcome,
      usedHint,
    });
    return progress;
  }

  const wrong = await attempt(base, 'wrong');
  const next = await restart();
  const summary = async () =>
    (await bootstrap(next, 'source=vault&summary=1')).subjects[0];
  const due = Date.parse(wrong.fsrs.due);
  t.mock.timers.setTime(due - 1);
  const before = await summary();
  assert.equal(before.attempted, 1);
  assert.equal(before.mistakes, 1);
  assert.equal(before.dueFsrs, 0);
  t.mock.timers.setTime(due);
  assert.equal((await summary()).dueFsrs, 1);

  await attempt(next, 'correct', true);
  assert.equal((await summary()).mistakes, 1);
  await attempt(next, 'correct');
  const after = await summary();
  assert.equal(after.mistakes, 0);
  assert.equal(after.attempted, 1);
});

test('录题只更新真实题库，重置只清空模拟进度并返回完整模拟题库', async (t) => {
  const { base, mockStatePath } = await startWorkbench(t);
  const vault = await bootstrap(base, 'source=vault');
  const mock = await bootstrap(base, 'source=mock');
  const created = await change(
    base,
    'questions?source=mock',
    {
      subject: '算术',
      deck: '加法',
      kind: 'fill',
      stem: '1 + 2',
      correctAnswer: '3',
      addToFsrs: true,
    },
    { status: 201 },
  );
  assert.notEqual(created.questionsVersion, vault.questionsVersion);
  const questionId = created.questions[0].id;
  assert.equal(created.state.progress[questionId].fsrs.enabled, true);
  const refreshed = await bootstrap(
    base,
    'knownQuestions=' + vault.questionsVersion,
  );
  assert.deepEqual(refreshed.questions, created.questions);
  assert.equal(refreshed.questionsVersion, created.questionsVersion);
  assert.deepEqual(refreshed.subjects, created.subjects);

  await change(base, 'drafts?source=mock', { questionId, draftText: '草稿' });
  const reset = await change(base, 'mock/reset?source=vault', {});
  assert.equal(reset.source, 'mock');
  assert.equal(reset.server.statePath, mockStatePath);
  assert.equal(reset.questionsVersion, mock.questionsVersion);
  assert.deepEqual(reset.questions, mock.questions);
  assert.equal(reset.state.progress[questionId], undefined);
  assert.deepEqual(reset, await bootstrap(base, 'source=mock'));
  assert.deepEqual(await bootstrap(base, 'source=vault'), refreshed);
  const forced = await bootstrap(
    base,
    'source=mock&refresh=1&knownQuestions=' + mock.questionsVersion,
  );
  assert.deepEqual(forced.questions, mock.questions);
});

test('进度操作返回最新学科统计，草稿和收藏只返回进度', async (t) => {
  const { base, vaultDir } = await startWorkbench(t);
  const dir = join(vaultDir, 'check');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '算术.md'), '1 + 1::2\n');
  const { questions, questionsVersion } = await bootstrap(base, '');
  const questionId = questions[0].id;
  async function update(path, patch, method = 'POST') {
    const result = await change(
      base,
      path,
      { questionId, ...patch },
      { method },
    );
    const current = await bootstrap(base, 'knownQuestions=' + questionsVersion);
    assert.equal('questions' in current, false);
    assert.deepEqual(result.progress, current.state.progress[questionId]);
    assert.deepEqual(result.subjects, current.subjects);
    return result;
  }
  const attempt = await update('attempts', {
    outcome: 'wrong',
    skipAutoFsrs: true,
  });
  assert.equal(attempt.subjects[0].mistakes, 1);
  assert.equal(attempt.progress.fsrs, undefined);
  const meta = await update(
    'attempts/meta',
    {
      attemptId: attempt.progress.attempts[0].id,
      outcome: 'correct',
    },
    'PATCH',
  );
  assert.equal(meta.subjects[0].mistakes, 0);
  const reopened = await update('mistakes/resolve', { resolved: false });
  assert.equal(reopened.subjects[0].mistakes, 1);
  const enabled = await update('fsrs/toggle', { enabled: true });
  assert.equal(enabled.subjects[0].newFsrs, 1);
  const draft = await change(base, 'drafts', { questionId, draftText: '草稿' });
  assert.deepEqual(Object.keys(draft), ['progress']);
  const star = await change(base, 'star', { questionId, starred: true });
  assert.deepEqual(Object.keys(star), ['progress']);
});

test('知识笔记优先读取 knowledge，附件优先读取根目录，缺失时回退', async (t) => {
  const { base, vaultDir } = await startWorkbench(t);
  await mkdir(join(vaultDir, 'knowledge'), { recursive: true });
  await writeFile(join(vaultDir, 'same.md'), '根目录');
  await writeFile(join(vaultDir, 'knowledge', 'same.md'), '知识目录');
  await writeFile(join(vaultDir, 'only.md'), '仅根目录');
  const note = (title) =>
    fetch(base + '/api/practice/knowledge?title=' + title).then((res) =>
      res.json(),
    );
  assert.equal((await note('knowledge/same.md')).content, '知识目录');
  assert.equal((await note('only')).content, '仅根目录');
  const asset = await fetch(base + '/vault-assets/same.md');
  assert.equal(await asset.text(), '根目录');
  const etag = asset.headers.get('etag');
  assert.ok(etag);
  const notModified = await fetch(base + '/vault-assets/same.md', {
    headers: { 'if-none-match': etag },
  });
  assert.equal(notModified.status, 304);
  assert.equal(await notModified.text(), '');
  for (const path of ['missing.png', '%ZZ', '%00']) {
    const response = await fetch(base + '/vault-assets/' + path);
    assert.equal(response.status, 404);
  }
});
