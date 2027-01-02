import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createHandler, createWorkbench } from './index.mjs';
import {
  createInitialFsrsState,
  formatNextInterval,
  isFsrsDue,
  isFsrsNew,
  scheduleFsrs,
} from './practice/fsrs.mjs';
import { getLanAddresses, getLanUrls } from './practice/handler.mjs';
import {
  formatQuestionMarkdownBlock,
  loadVaultQuestions,
  parseMarkdownPracticeFile,
} from './practice/parser.mjs';
import { MOCK_QUESTIONS } from './practice/mock-data.mjs';
import {
  PracticeInkStore,
  countInkDocumentStrokes,
  validateAndSanitizeInkDocument,
} from './practice/ink-store.mjs';
import {
  clipAreaToBounds,
  computeAspectMatchedTabletArea,
  createOtdController,
  parseMacBluetoothTablet,
  parseOtdDisplays,
  parseOtdSettings,
  parseOtdTabletConnected,
} from './practice/otd.mjs';
import { createMacTabletMapper } from './practice/mac-tablet-mapper.mjs';
import { isMathSubject } from './practice/adapters/index.mjs';
import { createPracticeLibrary } from './practice/library.mjs';
import { PracticeStore, buildSubjectSummaries } from './practice/store.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sendRawHttp({
  port,
  method = 'GET',
  reqPath = '/',
  headers = {},
  body,
}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: { connection: 'close', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // plain text / binary
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

test('vault refresh reuses unchanged files and detects edits, moves and deletions', (t) => {
  const vault = makeTempDir(t, 'practice-refresh-');
  const dir = path.join(vault, 'check');
  fs.mkdirSync(dir);
  const first = path.join(dir, 'a.md');
  const second = path.join(dir, 'b.md');
  const time = new Date('2026-01-01T00:00:00Z');
  fs.writeFileSync(first, '1 + 1::2\n');
  fs.writeFileSync(second, '2 + 2::3\n');
  fs.utimesSync(second, time, time);
  const cache = new Map();
  const [a, b] = loadVaultQuestions(vault, cache);
  assert.equal(b.correctAnswer, '3');

  // A sync client can preserve both the file size and the timestamp.
  fs.writeFileSync(second, '2 + 2::4\n');
  fs.utimesSync(second, time, time);
  const [unchanged, edited] = loadVaultQuestions(vault, cache);
  assert.equal(unchanged, a);
  assert.equal(edited.id, b.id);
  assert.equal(edited.correctAnswer, '4');

  fs.unlinkSync(first);
  fs.renameSync(second, path.join(dir, 'c.md'));
  const moved = loadVaultQuestions(vault, cache);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].sourcePath, 'check/c.md');
  assert.notEqual(moved[0].id, b.id);
  assert.equal(cache.size, 1);
});

test('fsrs scheduling covers initial ratings, relearning, recall, due checks and interval labels', () => {
  const t0 = new Date('2026-04-01T00:00:00.000Z');
  const init = createInitialFsrsState(t0, 'manual', true);
  assert.equal(init.state, 'new');
  assert.equal(isFsrsNew(init, false), true);
  assert.equal(isFsrsDue(init, t0), false);
  assert.equal(isFsrsNew(null, true), true);

  const againCard = scheduleFsrs(null, 1, t0, 'mistake');
  assert.equal(againCard.state, 'learning');
  assert.equal(againCard.lapses, 1);

  const hardFirst = scheduleFsrs(
    createInitialFsrsState(t0, 'default', true),
    2,
    t0,
  );
  assert.equal(hardFirst.state, 'review');

  const goodFirst = scheduleFsrs(
    createInitialFsrsState(t0, 'default', true),
    3,
    t0,
  );
  assert.equal(goodFirst.state, 'review');
  assert.equal(isFsrsDue(goodFirst, t0), false);

  const later = new Date(new Date(goodFirst.due).getTime() + 60_000);
  assert.equal(isFsrsDue(goodFirst, later), true);

  const lapsed = scheduleFsrs(goodFirst, 1, later);
  assert.equal(lapsed.state, 'relearning');
  assert.equal(lapsed.lapses, 1);

  const easyRecall = scheduleFsrs(goodFirst, 4, later);
  assert.equal(easyRecall.state, 'review');
  assert.ok(easyRecall.stability > goodFirst.stability);

  assert.match(
    formatNextInterval(
      { due: new Date(t0.getTime() + 10 * 60_000).toISOString() },
      t0,
    ),
    /分钟/,
  );
  assert.match(
    formatNextInterval(
      { due: new Date(t0.getTime() + 3 * 3600_000).toISOString() },
      t0,
    ),
    /小时/,
  );
  assert.match(
    formatNextInterval(
      { due: new Date(t0.getTime() + 5 * 86400_000).toISOString() },
      t0,
    ),
    /天/,
  );
  assert.match(
    formatNextInterval(
      { due: new Date(t0.getTime() + 45 * 86400_000).toISOString() },
      t0,
    ),
    /个月/,
  );
});

test('markdown parser handles choice, judge, all fill variants, qa, math archive, multi-part, and formats blocks', () => {
  const md = `---
subject: "408 与计算机基础"
deck: "综合测试集"
tags:
  - "#flashcards/cs"
knowledge:
  - "[[knowledge/快速排序.md#核心|快速排序]]"
---

## 选择

〔2025统考〕以下排序中平均时间复杂度为 $O(n\\log n)$ 的是？（提纲：排序算法） ^sr-id-c1
A. 冒泡排序
B. 快速排序
C. 插入排序
D. 选择排序
?
B（分治划分期望树高 $O(\\log n)$）
> 参考 [[归并排序]]

以下哪个数据结构支持 LIFO？ 队列 / 栈 / 堆
?
栈（后进先出）

## 判断

【判断】TCP 是面向连接的可靠传输协议（ ）::对（通过序列号、确认和重传保证）

【判断】UDP 提供拥塞控制（ ）::错误（UDP 无连接且不内置拥塞控制）

## 填空

线性表顺序存储支持 ____ 访问，时间复杂度为 ____。::随机、常数时间

补全快速排序划分代码：
\`\`\`ts
function part(a: number[], l: number, r: number) {
  const x = [1];
  return [2];
}
\`\`\`
?
[1]: \`a[l]\`, [2]: \`l\`

下面代码运行输出结果是：
\`\`\`c
printf("%d\\n", 1 + 2);
\`\`\`
?
\`3\`（整数相加）

\`\`\`fill:table
stem: 完成时间复杂度对比表
explanation: 常见排序复杂度对比
hint: 注意快速排序最坏情况
headers: 算法 | 平均 | 最坏
row: 归并排序 | [O(nlogn)] | O(nlogn)
row: 快速排序 | O(nlogn) | [O(n^2)]
\`\`\`

## 简答与记忆

\`/p/\` 发音示例 ![[phonetic_p.mp3]]::清辅音双唇爆破

## 代码实现

手写二分查找函数：
?
\`\`\`ts
function bs(nums: number[], target: number) { return -1; }
\`\`\`
`;

  const questions = parseMarkdownPracticeFile(md, 'check/cs｜综合测试集.md');
  assert.equal(questions.length, 10);

  const [c1, c2, j1, j2, fInline, fCode, fOut, fTable, qaAudio, qaCode] =
    questions;
  assert.equal(c1.kind, 'choice');
  assert.equal(c1.sourceBadge, '2025统考');
  assert.deepEqual(c1.payload.correctKeys, ['B']);
  assert.ok(c1.knowledgeLinks.includes('快速排序'));
  assert.ok(c1.knowledgeLinks.includes('归并排序'));

  assert.equal(c2.kind, 'choice');
  assert.deepEqual(c2.payload.correctKeys, ['B']);

  assert.equal(j1.kind, 'judge');
  assert.equal(j1.payload.correctValue, '对');
  assert.equal(j2.payload.correctValue, '错');

  assert.equal(fInline.kind, 'fill');
  assert.equal(fInline.payload.variant, 'inline');
  assert.deepEqual(fInline.payload.expectedBlanks, ['随机', '常数时间']);

  assert.equal(fCode.kind, 'fill');
  assert.equal(fCode.payload.variant, 'code');
  assert.equal(fCode.payload.slots.length, 2);

  assert.equal(fOut.kind, 'fill');
  assert.equal(fOut.payload.variant, 'output');
  assert.equal(fOut.payload.expectedOutput, '3');

  assert.equal(fTable.kind, 'fill');
  assert.equal(fTable.payload.variant, 'table');
  assert.equal(fTable.payload.headers.length, 3);

  assert.equal(qaAudio.kind, 'qa');
  assert.equal(qaAudio.payload.compact, true);
  assert.ok(qaAudio.payload.audioUrls[0].includes('/vault-assets/'));
  assert.equal(qaAudio.defaultInFsrs, true);

  assert.equal(qaCode.kind, 'qa');
  assert.equal(qaCode.payload.preferredWorkspace, 'code');
  assert.equal(qaCode.payload.codeLanguage, 'ts');

  const mathArchiveMd = `---
subject: "微积分"
---

先想分部积分。

### 原题

计算 $\\int x e^x dx$。

> [!note] 之前卡点
> 忘了把 $e^x$ 凑微分。

> [!example] 标准解
> $x e^x - e^x + C$
`;
  const mathItems = parseMarkdownPracticeFile(
    mathArchiveMd,
    'check/2025数竞赛｜积分题.md',
  );
  assert.equal(mathItems.length, 1);
  assert.equal(mathItems[0].kind, 'qa');
  assert.equal(mathItems[0].hints[0], '先想分部积分。');
  assert.match(mathItems[0].priorRecord, /凑微分/);
  assert.match(mathItems[0].correctAnswer, /x e\^x/);
  assert.equal(mathItems[0].defaultInFsrs, true);

  const scenarioMd = `---
subject: "操作系统"
---

系统包含两个进程 P1、P2。

## 题目

1. 说明死锁四个必要条件。
2. 给出破坏环路等待的方法。

## 作答

第一问答对。
`;
  const scenarioItems = parseMarkdownPracticeFile(
    scenarioMd,
    'check/os-scenario.md',
  );
  assert.equal(scenarioItems.length, 1);
  assert.equal(scenarioItems[0].payload.subQuestions.length, 2);
  assert.match(scenarioItems[0].priorRecord, /第一问答对/);

  // formatQuestionMarkdownBlock round-trip check for all 4 question types
  const choiceBlock = formatQuestionMarkdownBlock({
    kind: 'choice',
    stem: '测试选择？',
    options: [
      { key: 'A', text: '一' },
      { key: 'B', text: '二' },
    ],
    correctAnswer: 'A',
    explanation: '第一项正确',
    hint: '看首项',
  });
  assert.match(choiceBlock, /A\. 一/);
  assert.match(choiceBlock, /> 解析：第一项正确/);
  assert.match(
    formatQuestionMarkdownBlock({
      kind: 'judge',
      stem: '断言对吗',
      correctAnswer: '对',
    }),
    /^【判断】/,
  );
  assert.match(
    formatQuestionMarkdownBlock({
      kind: 'fill',
      stem: '空格 ____',
      correctAnswer: '42',
    }),
    /::42/,
  );
  assert.match(
    formatQuestionMarkdownBlock({
      kind: 'qa',
      stem: '简述',
      correctAnswer: '答案',
    }),
    /简述::答案/,
  );
});

test('PracticeStore persists attempts, FSRS state, mistakes, drafts, stars, and sessions', (t) => {
  const dir = makeTempDir(t, 'pw-store-');
  const statePath = path.join(dir, 'state.json');

  const store = new PracticeStore(dir, statePath);
  assert.equal(store.getState().version, 1);

  const q = {
    id: 'q1',
    subject: '微积分',
    deck: '测试',
    sourcePath: 'check/t.md',
    sourceTitle: 't',
    kind: 'qa',
    defaultInFsrs: false,
  };
  const wrongProg = store.recordAttempt({
    questionId: 'q1',
    mode: 'drill',
    outcome: 'wrong',
    mistakeReasons: ['概念混淆'],
    note: '需要推导',
  });
  assert.equal(wrongProg.mistakeActive, true);
  assert.equal(wrongProg.fsrs?.enabled, true);
  assert.equal(wrongProg.fsrs?.enqueuedReason, 'mistake');

  const onceProg = store.recordAttempt({
    questionId: 'q_once',
    mode: 'drill',
    outcome: 'wrong',
    fsrsRating: 1,
    skipAutoFsrs: true,
    defaultInFsrs: false,
  });
  assert.equal(onceProg.attempts.length, 1);
  assert.equal(onceProg.fsrs, undefined);

  const attId = wrongProg.attempts[0].id;
  store.updateAttemptMeta('q1', attId, {
    outcome: 'correct',
    mistakeReasons: [],
    note: '复盘后已会',
  });
  assert.equal(store.getState().progress.q1.mistakeActive, false);

  store.saveDraft('q1', '草稿文本', 'data:image/png;base64,abc');
  store.toggleStar('q1', true);
  store.toggleFsrs('q1', false);
  store.resolveMistake('q1', false);
  store.updateSettings({ ratingMode: 'four' });
  store.recordSession({
    mode: 'drill',
    label: '微积分',
    total: 1,
    correct: 1,
    partial: 0,
    wrong: 0,
    durationMs: 1200,
  });

  const reloaded = new PracticeStore(dir, statePath);
  assert.equal(reloaded.getState().progress.q1.draftText, '草稿文本');
  assert.equal(reloaded.getState().progress.q1.starred, true);
  assert.equal(reloaded.getState().progress.q1.mistakeActive, true);
  assert.equal(reloaded.getState().progress.q1.fsrs?.enabled, false);
  assert.equal(reloaded.getState().settings.ratingMode, 'four');
  assert.equal(reloaded.getState().sessions.length, 1);

  const summaries = buildSubjectSummaries([q], reloaded.getState());
  assert.equal(summaries[0].mistakes, 1);
  assert.equal(summaries[0].attempted, 1);
});

test('练习进度版本或结构不受支持时，保存设置也不能覆盖原件', (t) => {
  const dir = makeTempDir(t, 'pw-state-format-');
  const statePath = path.join(dir, 'state.json');
  const state = new PracticeStore(dir, statePath).getState();
  for (const patch of [
    { version: 2 },
    { progress: null },
    { progress: [] },
    { progress: { q1: { attempts: null } } },
    { sessions: {} },
    { settings: [] },
  ]) {
    const original = JSON.stringify({ ...state, ...patch });
    fs.writeFileSync(statePath, original);
    const store = new PracticeStore(dir, statePath);
    assert.throws(() => store.updateSettings({ ratingMode: 'four' }), {
      status: 503,
    });
    assert.equal(fs.readFileSync(statePath, 'utf8'), original);
  }
});

test('服务启动后才同步到的进度和后来替换的进度都不会被旧缓存覆盖', (t) => {
  const dir = makeTempDir(t, 'pw-state-sync-');
  const current = new PracticeStore(dir);
  assert.deepEqual(current.getState().progress, {});

  const other = new PracticeStore(dir);
  other.recordAttempt({ questionId: 'q1', mode: 'fsrs', outcome: 'wrong' });
  current.toggleStar('q2', true);
  assert.equal(current.getState().progress.q1?.fsrs.reps, 1);
  other.saveDraft('q1', '同步的草稿');
  current.updateSettings({ ratingMode: 'four' });

  const { progress } = new PracticeStore(dir).getState();
  assert.equal(progress.q1.draftText, '同步的草稿');
  assert.equal(progress.q2.starred, true);
});

test('进度写入期间检测到外部更新时返回冲突，重试保留双方记录', (t) => {
  const dir = makeTempDir(t, 'pw-state-conflict-');
  const statePath = path.join(dir, 'state.json');
  const store = new PracticeStore(dir, statePath);
  const other = new PracticeStore(dir, statePath);
  store.toggleStar('q1', true);

  const write = fs.writeFileSync;
  t.mock.method(
    fs,
    'writeFileSync',
    (...args) => {
      write(...args);
      other.saveDraft('q1', '刚同步的草稿');
    },
    { times: 1 },
  );
  const answer = { questionId: 'q1', mode: 'fsrs', outcome: 'correct' };
  assert.throws(() => store.recordAttempt(answer), { status: 409 });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  const progress = store.recordAttempt(answer);
  assert.equal(progress.draftText, '刚同步的草稿');
  assert.equal(progress.attempts.length, 1);
});

test('进度文件暂时离线时不重新建库，重新上线后可继续保存', (t) => {
  const dir = makeTempDir(t, 'pw-store-offline-');
  const statePath = path.join(dir, 'state.json');
  const store = new PracticeStore(dir, statePath);
  store.toggleStar('q1', true);
  fs.renameSync(statePath, statePath + '.offline');
  assert.throws(() => store.saveDraft('q1', '草稿'), { status: 503 });
  assert.equal(fs.existsSync(statePath), false);
  fs.renameSync(statePath + '.offline', statePath);
  assert.equal(store.saveDraft('q1', '草稿').starred, true);
});

function failNextRename(t) {
  t.mock.method(
    fs,
    'renameSync',
    () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    },
    { times: 1 },
  );
}

test('作答未能落盘时保留原进度，重试只记录和排期一次', (t) => {
  const dir = makeTempDir(t, 'pw-attempt-retry-');
  const statePath = path.join(dir, 'state.json');
  const store = new PracticeStore(dir, statePath);
  const answer = { questionId: 'q1', mode: 'fsrs', outcome: 'wrong' };
  store.recordAttempt(answer);
  const before = structuredClone(store.getState());

  failNextRename(t);
  assert.throws(() => store.recordAttempt(answer), { status: 500 });
  assert.deepEqual(store.getState(), before);
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);

  store.recordAttempt(answer);
  const { q1 } = new PracticeStore(dir, statePath).getState().progress;
  assert.equal(q1.attempts.length, 2);
  assert.equal(q1.fsrs.reps, 2);
  assert.equal(q1.fsrs.lapses, 2);
});

test('练习保存失败的更改不会混入下一次成功保存', (t) => {
  const dir = makeTempDir(t, 'pw-store-recovery-');
  const statePath = path.join(dir, 'state.json');
  const store = new PracticeStore(dir, statePath);
  const { attempts } = store.recordAttempt({
    questionId: 'q1',
    mode: 'fsrs',
    outcome: 'wrong',
  });
  const before = structuredClone(store.getState());
  const failure = t.mock.method(fs, 'writeFileSync', () => {
    throw Object.assign(new Error('read only'), { code: 'EROFS' });
  });
  for (const save of [
    () =>
      store.updateAttemptMeta('q1', attempts[0].id, {
        outcome: 'correct',
        note: '更正',
      }),
    () => store.toggleFsrs('q1', false),
    () => store.resolveMistake('q1', true),
    () => store.toggleStar('q1', true),
    () => store.saveDraft('q2', '草稿'),
    () => store.recordSession({ mode: 'drill' }),
    () => store.updateSettings({ ratingMode: 'four' }),
    () => store.resetState(),
  ]) {
    assert.throws(save, { status: 500 });
    assert.deepEqual(store.getState(), before);
  }
  failure.mock.restore();
  store.toggleStar('q3', true);
  const recovered = new PracticeStore(dir, statePath).getState();
  assert.equal(recovered.progress.q1.attempts[0].outcome, 'wrong');
  assert.equal(recovered.progress.q2, undefined);
  assert.equal(recovered.progress.q3.starred, true);
});

function makeSampleInkDoc(overrides = {}) {
  return {
    version: 1,
    activePageId: 'page_1',
    updatedAt: '2026-12-27T02:00:00.000Z',
    pages: [
      {
        id: 'page_1',
        role: 'scratch',
        label: '演草',
        paper: 'dot',
        width: 1200,
        height: 1400,
        strokes: [
          {
            id: 'stroke_1',
            tool: 'pen',
            color: 'ink',
            width: 2.5,
            points: [10, 20, 0.5, 40, 60, 0.7],
            bbox: [10, 20, 40, 60],
            createdAt: 1735264800000,
          },
        ],
      },
    ],
    ...overrides,
  };
}

test('手写作答保存进度失败时只清理本次快照，保留之前的作答和墨迹', (t) => {
  const dir = makeTempDir(t, 'pw-ink-retry-');
  const library = createPracticeLibrary(dir, {
    mockStatePath: path.join(dir, 'mock.json'),
  });
  t.after(() => library.close());
  const bank = library.forSource('vault');
  const answer = {
    questionId: 'q1',
    mode: 'drill',
    outcome: 'correct',
    inkDocument: makeSampleInkDoc(),
  };
  const { progress } = bank.recordAttempt(answer);
  const id = progress.attempts[0].inkSnapshotId;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === bank.statePath) throw new Error('disk full');
    return rename(from, to);
  });
  assert.throws(() => bank.recordAttempt(answer), { status: 500 });
  assert.equal(bank.bootstrap().state.progress.q1.attempts.length, 1);
  assert.deepEqual(fs.readdirSync(bank.ink.snapshotsDir), [`${id}.json`]);
  assert.deepEqual(bank.ink.getSnapshot(id), answer.inkDocument);
});

test('墨迹写入失败会清理临时文件，并允许重试保存草稿', (t) => {
  const dir = makeTempDir(t, 'pw-draft-retry-');
  const ink = new PracticeInkStore(path.join(dir, 'state.json'));
  const draft = makeSampleInkDoc();
  failNextRename(t);
  assert.throws(() => ink.saveDraft('q1', draft), { status: 500 });
  assert.deepEqual(fs.readdirSync(ink.draftsDir), []);
  ink.saveDraft('q1', draft);
  assert.deepEqual(ink.getDraft('q1'), draft);
});

test('模拟进度重置未能落盘时保留原有草稿和路线图', (t) => {
  const dir = makeTempDir(t, 'pw-reset-retry-');
  const mockRoadmapsPath = path.join(dir, 'roadmaps.json');
  const library = createPracticeLibrary(dir, {
    mockStatePath: path.join(dir, 'mock.json'),
    mockRoadmapsPath,
  });
  t.after(() => library.close());
  const bank = library.forSource('mock');
  const draft = makeSampleInkDoc();
  bank.ink.saveDraft('q1', draft);
  fs.writeFileSync(mockRoadmapsPath, '[]');
  failNextRename(t);
  assert.throws(() => library.resetMock(), { status: 500 });
  assert.deepEqual(bank.ink.getDraft('q1'), draft);
  assert.equal(fs.readFileSync(mockRoadmapsPath, 'utf8'), '[]');
});

test('PracticeInkStore handles drafts, immutable snapshots, validation, sanitization, and path-traversal rejection', (t) => {
  const dir = makeTempDir(t, 'pw-ink-store-');
  const statePath = path.join(dir, 'vault', '.myworld', 'practice-state.json');
  const inkStore = new PracticeInkStore(statePath);

  assert.equal(
    inkStore.inkDir,
    path.join(dir, 'vault', '.myworld', 'practice-ink'),
  );
  assert.equal(inkStore.getDraft('q_alpha'), null);

  const doc = makeSampleInkDoc({ extraField: 'strip-me' });
  doc.pages[0].extraPageProp = true;
  doc.pages[0].strokes[0].extraStrokeProp = 123;

  const saved = inkStore.saveDraft('q_alpha', doc);
  assert.equal(saved.ok, true);
  assert.equal(saved.updatedAt, doc.updatedAt);

  const loaded = inkStore.getDraft('q_alpha');
  assert.equal(loaded.version, 1);
  assert.equal(loaded.extraField, undefined);
  assert.equal(loaded.pages[0].extraPageProp, undefined);
  assert.equal(loaded.pages[0].strokes[0].extraStrokeProp, undefined);
  assert.equal(countInkDocumentStrokes(loaded), 1);

  // Immutable snapshots get unique IDs and persist independently of draft deletion
  const snap1 = inkStore.saveSnapshot(doc);
  const snap2 = inkStore.saveSnapshot(doc);
  assert.notEqual(snap1, snap2);
  assert.match(snap1, /^snap_/);
  assert.equal(countInkDocumentStrokes(inkStore.getSnapshot(snap1)), 1);
  assert.equal(inkStore.getSnapshot('snap_nonexistent_0001'), null);

  // Deleting draft removes file without touching snapshots
  inkStore.saveDraft('q_alpha', null);
  assert.equal(inkStore.getDraft('q_alpha'), null);
  assert.equal(countInkDocumentStrokes(inkStore.getSnapshot(snap1)), 1);

  // Strict path traversal rejection
  for (const badId of ['', '../secret', 'a/b', 'a\\b', '%2e%2e/x', '.']) {
    assert.throws(() => inkStore.getDraft(badId), { status: 400 });
    assert.throws(() => inkStore.saveDraft(badId, doc), { status: 400 });
  }
  for (const badSnap of ['', '../drafts/x', 'bad.id', 'a/b', 'x']) {
    assert.throws(() => inkStore.getSnapshot(badSnap), { status: 400 });
  }

  // Malformed document rejections
  const invalidDocs = [
    null,
    [],
    { version: 2, activePageId: 'p1', pages: [] },
    { version: 1, activePageId: 'p1', pages: 'not-array' },
    { version: 1, pages: [makeSampleInkDoc().pages[0]] },
    {
      ...makeSampleInkDoc(),
      pages: [
        { ...makeSampleInkDoc().pages[0], tool: undefined, role: 'unknown' },
      ],
    },
    {
      ...makeSampleInkDoc(),
      pages: [{ ...makeSampleInkDoc().pages[0], paper: 'hex' }],
    },
    {
      ...makeSampleInkDoc(),
      pages: [{ ...makeSampleInkDoc().pages[0], width: -10 }],
    },
    {
      ...makeSampleInkDoc(),
      pages: [
        {
          ...makeSampleInkDoc().pages[0],
          strokes: [
            { ...makeSampleInkDoc().pages[0].strokes[0], tool: 'laser' },
          ],
        },
      ],
    },
    {
      ...makeSampleInkDoc(),
      pages: [
        {
          ...makeSampleInkDoc().pages[0],
          strokes: [
            { ...makeSampleInkDoc().pages[0].strokes[0], color: 'purple' },
          ],
        },
      ],
    },
    {
      ...makeSampleInkDoc(),
      pages: [
        {
          ...makeSampleInkDoc().pages[0],
          strokes: [
            { ...makeSampleInkDoc().pages[0].strokes[0], points: [1, 2] },
          ],
        },
      ],
    },
    {
      ...makeSampleInkDoc(),
      pages: [
        {
          ...makeSampleInkDoc().pages[0],
          strokes: [
            { ...makeSampleInkDoc().pages[0].strokes[0], bbox: [1, 2, 3] },
          ],
        },
      ],
    },
  ];
  for (const badDoc of invalidDocs) {
    assert.throws(() => validateAndSanitizeInkDocument(badDoc), {
      status: 400,
    });
  }

  // Corrupt JSON on disk returns null gracefully
  const draftPath = inkStore.resolveDraftPath('q_corrupt');
  fs.mkdirSync(path.dirname(draftPath), { recursive: true });
  fs.writeFileSync(draftPath, '{broken', 'utf8');
  const report = t.mock.method(console, 'error', () => {}, { times: 1 });
  assert.equal(inkStore.getDraft('q_corrupt'), null);
  assert.ok(report.mock.calls[0]?.arguments[1] instanceof SyntaxError);
});

test('PracticeStore clamps ergonomic settings and preserves inkSnapshotId on attempts', (t) => {
  const dir = makeTempDir(t, 'pw-ergo-store-');
  const statePath = path.join(dir, 'state.json');
  const store = new PracticeStore(dir, statePath);

  assert.deepEqual(store.getState().settings, {
    autoEnqueueMistakes: true,
    ratingMode: 'two',
    showSourceBadge: true,
    handedness: 'right',
    penOnlyMode: 'auto',
    barrelAction: 'eraser',
    defaultPaper: 'dot',
    inkStabilizer: 'smooth',
    inkSheetMode: 'fit',
    tabletPxPerMm: 0,
    tabletOrientation: 'landscape',
    tabletPortraitRotation: 90,
    otdAutoLock: true,
    otdOffsetY: 0,
    inkStemOnPaper: true,
    splitRatio: 0.32,
    activeStudyDecks: [],
  });

  const enrolled = store.updateSettings({
    activeStudyDecks: [
      ' check/线性代数｜必备知识点通关.md ',
      '',
      42,
      'check/线性代数｜必备知识点通关.md',
    ],
  });
  assert.deepEqual(enrolled.activeStudyDecks, [
    'check/线性代数｜必备知识点通关.md',
  ]);
  const badEnroll = store.updateSettings({ activeStudyDecks: 'invalid' });
  assert.deepEqual(badEnroll.activeStudyDecks, [
    'check/线性代数｜必备知识点通关.md',
  ]);

  const updated = store.updateSettings({
    handedness: 'left',
    penOnlyMode: 'pen-only',
    barrelAction: 'pan',
    defaultPaper: 'grid',
    inkStabilizer: 'light',
    inkSheetMode: 'physical',
    tabletPxPerMm: 4.8,
    tabletOrientation: 'portrait',
    tabletPortraitRotation: 270,
    otdAutoLock: false,
    otdOffsetY: -36,
    inkStemOnPaper: false,
    splitRatio: 0.15,
  });
  assert.equal(updated.handedness, 'left');
  assert.equal(updated.penOnlyMode, 'pen-only');
  assert.equal(updated.barrelAction, 'pan');
  assert.equal(updated.defaultPaper, 'grid');
  assert.equal(updated.inkStabilizer, 'light');
  assert.equal(updated.inkSheetMode, 'physical');
  assert.equal(updated.tabletPxPerMm, 4.8);
  assert.equal(updated.tabletOrientation, 'portrait');
  assert.equal(updated.tabletPortraitRotation, 270);
  assert.equal(updated.otdAutoLock, false);
  assert.equal(updated.otdOffsetY, -36);
  assert.equal(updated.inkStemOnPaper, false);
  assert.equal(updated.splitRatio, 0.22);

  const clampedHigh = store.updateSettings({
    splitRatio: 0.92,
    tabletPxPerMm: 9.5,
    otdOffsetY: 140,
    handedness: 'invalid-hand',
    defaultPaper: 'invalid-paper',
    inkStabilizer: 'invalid-stab',
    inkSheetMode: 'invalid-sheet',
    tabletOrientation: 'diagonal',
    tabletPortraitRotation: 45,
    otdAutoLock: 'nope',
    inkStemOnPaper: 'nope',
  });
  assert.equal(clampedHigh.splitRatio, 0.6);
  assert.equal(clampedHigh.tabletPxPerMm, 7);
  assert.equal(clampedHigh.otdOffsetY, 80);
  assert.equal(clampedHigh.handedness, 'left');
  assert.equal(clampedHigh.defaultPaper, 'grid');
  assert.equal(clampedHigh.inkStabilizer, 'light');
  assert.equal(clampedHigh.inkSheetMode, 'physical');
  assert.equal(clampedHigh.tabletOrientation, 'portrait');
  assert.equal(clampedHigh.tabletPortraitRotation, 270);
  assert.equal(clampedHigh.otdAutoLock, false);
  assert.equal(clampedHigh.inkStemOnPaper, false);

  const clampedLow = store.updateSettings({
    tabletPxPerMm: 1.2,
    otdOffsetY: -120,
  });
  assert.equal(clampedLow.tabletPxPerMm, 3);
  assert.equal(clampedLow.otdOffsetY, -80);

  const resetAutoZero = store.updateSettings({ tabletPxPerMm: 0 });
  assert.equal(resetAutoZero.tabletPxPerMm, 0);
  const manualAgain = store.updateSettings({ tabletPxPerMm: 5.06 });
  assert.equal(manualAgain.tabletPxPerMm, 5.06);
  const resetAutoNull = store.updateSettings({ tabletPxPerMm: null });
  assert.equal(resetAutoNull.tabletPxPerMm, 0);

  const prog = store.recordAttempt({
    questionId: 'q_math_1',
    mode: 'drill',
    outcome: 'correct',
    inkSnapshotId: 'snap_test_001',
    sketchDataUrl: 'data:image/png;base64,legacy',
  });
  assert.equal(prog.attempts[0].inkSnapshotId, 'snap_test_001');
  assert.equal(prog.attempts[0].sketchDataUrl, 'data:image/png;base64,legacy');
});

test('Math parser, adapters, and upgraded mock data handle vault math notes, hints, variants, and sketch workspace', () => {
  assert.equal(isMathSubject('考研数学一'), true);
  assert.equal(isMathSubject('线性代数'), true);
  assert.equal(isMathSubject('概率论'), true);
  assert.equal(isMathSubject('考研 408'), false);

  // 1. Vault archive with ### 原题, > [!tip]- layered hints, > [!example]- Codex solution, > [!note]- prior record + embedded transfer variant
  const archiveWithVariant = `---
knowledge:
  - "[[隐函数求导]]"
  - "[[多元复合函数求导]]"
---
求 $z_x(1,0)$ 时先固定 $y=0$。

### 原题
设 $xz=f(2x-y,xyz)$，求 $z_x(1,0)$。

> [!tip]- 提示
> 1. 先在方程两边固定 $y=0$，消去第二个自变量中的 $y$。
> 2. 分别对 $x$ 使用乘积法则与复合求导链式法则。

> [!example]- Codex 参考解法
> 固定 $y=0$ 得 $xz(x,0)=f(2x,0)$，求导代入得 $z_x(1,0)=7$。

> [!note]- 作答与换题留存
> 原题见 [[第17届非数学A类-初赛-2025]]。用户初次卡在未先代 $y=0$。
>
> 随后换题为 $(x+1)z=f(2x+y,yz)$，给定 $f(2,0)=4$、$f_u(2,0)=5$，仍求 $z_x(1,0)$。用户答 $4$ 并提供正确草稿：固定 $y=0$，先得 $z(1,0)=2$，再用 $(x+1)z_x+z=2f_u(2x,0)$ 得 $(10-2)/2=4$。
`;
  const parsedArchive = parseMarkdownPracticeFile(
    archiveWithVariant,
    'check/固定变量｜隐函数求导.md',
  );
  assert.equal(parsedArchive.length, 2);
  const [primary, embeddedVariant] = parsedArchive;
  assert.equal(primary.subject, '微积分');
  assert.equal(primary.kind, 'qa');
  assert.equal(primary.payload.preferredWorkspace, 'sketch');
  assert.equal(primary.hints.length, 3);
  assert.match(primary.hints[1], /固定 \$y=0\$/);
  assert.match(primary.correctAnswer, /z_x\(1,0\)=7/);
  assert.ok(!primary.stem.includes('初次卡在'));
  assert.ok(!primary.correctAnswer.includes('初次卡在'));
  assert.match(primary.priorRecord, /初次卡在/);

  assert.equal(embeddedVariant.kind, 'qa');
  assert.equal(embeddedVariant.payload.preferredWorkspace, 'sketch');
  assert.match(embeddedVariant.stem, /\(x\+1\)z=f\(2x\+y,yz\)/);
  assert.match(embeddedVariant.correctAnswer, /z\(1,0\)=2/);
  assert.ok(embeddedVariant.knowledgeLinks.includes('隐函数求导'));
  assert.ok(embeddedVariant.knowledgeLinks.includes('多元复合函数求导'));

  // 2. ## 原题 + ### 提示 + ### 参考解法 + ## 练习 subsections + ## 作答记录
  const structuredMathMd = `---
knowledge:
  - "[[定积分换元]]"
---
## 原题
计算 $\\int_0^1 x\\sqrt{1-x^2}\\,dx$。

### 提示
令 $u = 1 - x^2$ 凑微分。

### 参考解法
$\\frac{1}{3}$

## 练习
### 变式 1
求 $\\int_0^1 x^2 e^{x^3}\\,dx$。

> [!hint]- 思路
> 注意 $d(x^3) = 3x^2\\,dx$。

> [!example]- 参考解法
> $\\frac{e-1}{3}$

## 作答记录
原题曾漏写负号。
`;
  const structuredItems = parseMarkdownPracticeFile(
    structuredMathMd,
    'check/2025考研数学｜定积分练习.md',
  );
  assert.equal(structuredItems.length, 2);
  assert.equal(structuredItems[0].payload.preferredWorkspace, 'sketch');
  assert.equal(structuredItems[0].hints[0], '令 $u = 1 - x^2$ 凑微分。');
  assert.equal(structuredItems[0].correctAnswer, '$\\frac{1}{3}$');
  assert.match(structuredItems[0].priorRecord, /漏写负号/);
  assert.equal(structuredItems[1].payload.preferredWorkspace, 'sketch');
  assert.equal(structuredItems[1].hints[0], '注意 $d(x^3) = 3x^2\\,dx$。');
  assert.ok(structuredItems[1].knowledgeLinks.includes('定积分换元'));

  // 3. ## 相近练习 with narrative user record separated from stem & correctAnswer
  const multiPartMathMd = `---
knowledge:
  - "[[变上限积分函数的求导]]"
---
## 题目
1. 求 $F'(u)$。
2. 求 $H'(x)$。

## 作答记录
第一题答对。

## 相近练习：极限与积分上限
题目：求 $\\lim_{x\\to0}\\frac{\\int_0^{\\sin x}(e^t-1)\\,dt}{1-\\cos x}$。用户给出结果 $1$，正确。

用户尝试展开被积函数，尚未换题。
`;
  const multiItems = parseMarkdownPracticeFile(
    multiPartMathMd,
    'check/变上限积分函数求导检测.md',
  );
  assert.equal(multiItems.length, 2);
  assert.equal(multiItems[0].payload.preferredWorkspace, 'sketch');
  assert.equal(multiItems[0].payload.subQuestions.length, 2);
  assert.ok(!multiItems[1].stem.includes('用户给出结果'));
  assert.ok(!multiItems[1].correctAnswer.includes('用户尝试展开'));
  assert.match(multiItems[1].priorRecord, /用户给出结果/);

  // 4. Math route-cue FSRS file defaults to sketch workspace & defaultInFsrs: true
  const cueMd = `---
knowledge:
  - "[[极限的运算]]"
---
#flashcards/微积分

求 $\\lim_{x\\to0}\\frac{1-\\cos x\\sqrt{\\cos 2x}}{x^2}$。先说怎么拆？
?
拆成 $(1-a)+a(1-b)$，再逐项等价。
`;
  const cueItems = parseMarkdownPracticeFile(
    cueMd,
    'check/解题路线识别｜三角函数极限.md',
  );
  assert.equal(cueItems.length, 1);
  assert.equal(cueItems[0].payload.preferredWorkspace, 'sketch');
  assert.equal(cueItems[0].defaultInFsrs, true);

  // 5. Linear algebra / probability subject inference
  assert.equal(
    parseMarkdownPracticeFile(
      '## 原题\n求矩阵 $A$ 的特征值。\n',
      'check/线性代数｜特征值.md',
    )[0].subject,
    '线性代数',
  );
  assert.equal(
    parseMarkdownPracticeFile(
      '## 原题\n求随机变量方差。\n',
      'check/概率论｜方差.md',
    )[0].subject,
    '概率论',
  );

  // 6. Mock math data invariants: non-compact math QA uses sketch, rich hints, checkpoints & transfer pairs
  const mockMath = MOCK_QUESTIONS.filter((q) => q.subject === '数学');
  assert.ok(mockMath.length >= 10);
  for (const q of mockMath) {
    assert.ok(q.hints.length >= 2, `${q.id} should have >= 2 layered hints`);
    if (q.kind === 'qa' && !q.payload.compact) {
      assert.equal(
        q.payload.preferredWorkspace,
        'sketch',
        `${q.id} should default to sketch`,
      );
      assert.ok(
        q.payload.checkpoints?.length >= 3,
        `${q.id} should have checkpoints`,
      );
    }
    const hasPairedSibling = mockMath.some(
      (other) =>
        other.id !== q.id &&
        other.knowledgeLinks.some((link) => q.knowledgeLinks.includes(link)),
    );
    assert.ok(
      hasPairedSibling,
      `${q.id} should share knowledgeLinks with a paired question`,
    );
  }
});

test('HTTP ink draft/snapshot routes, attempt ink snapshots, PUT CSRF check, and mock isolation work end to end', async (t) => {
  const dir = makeTempDir(t, 'pw-http-ink-');
  const assetDir = path.join(dir, 'dist');
  const vaultDir = path.join(dir, 'vault');
  fs.mkdirSync(assetDir, { recursive: true });
  fs.mkdirSync(path.join(vaultDir, 'check'), { recursive: true });
  fs.writeFileSync(
    path.join(vaultDir, 'check', '微积分｜测试.md'),
    '### 原题\n求 $\\int_0^1 x\\,dx$。\n\n> [!example]- 参考解法\n> $\\frac{1}{2}$\n',
    'utf8',
  );

  const server = await createWorkbench({
    assetDir,
    configFile: path.join(dir, 'missing-projects.json'),
    allowLan: false,
    host: '127.0.0.1',
    vaultDir,
    practiceStatePath: path.join(dir, 'vault-state.json'),
    mockStatePath: path.join(dir, 'mock-state.json'),
    watchVault: false,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const localOrigin = `http://127.0.0.1:${port}`;
    const vaultBoot = await sendRawHttp({
      port,
      reqPath: '/api/practice/bootstrap?source=vault',
    });
    const vaultQId = vaultBoot.json.questions[0].id;
    const mockBoot = await sendRawHttp({
      port,
      reqPath: '/api/practice/bootstrap?source=mock',
    });
    const mockQId = mockBoot.json.questions[0].id;
    assert.equal(mockBoot.json.state.settings.handedness, 'right');
    assert.equal(mockBoot.json.state.settings.splitRatio, 0.32);

    // PUT origin check rejects missing/foreign Origin
    const doc = makeSampleInkDoc();
    const csrfPutBlocked = await sendRawHttp({
      port,
      method: 'PUT',
      reqPath: '/api/practice/ink/draft?source=mock',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: mockQId, document: doc }),
    });
    assert.equal(csrfPutBlocked.status, 403);

    // Missing query/body params -> 400
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: '/api/practice/ink/draft?source=mock',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: '/api/practice/ink/snapshot?source=mock',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await sendRawHttp({
          port,
          method: 'PUT',
          reqPath: '/api/practice/ink/draft?source=mock',
          headers: { origin: localOrigin, 'content-type': 'application/json' },
          body: JSON.stringify({ questionId: mockQId }),
        })
      ).status,
      400,
    );

    // Path traversal via HTTP -> 400
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: '/api/practice/ink/draft?questionId=../secret&source=mock',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: '/api/practice/ink/snapshot?id=../drafts/x&source=mock',
        })
      ).status,
      400,
    );

    // Malformed InkDocument -> 400
    const badInkPut = await sendRawHttp({
      port,
      method: 'PUT',
      reqPath: '/api/practice/ink/draft?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: vaultQId,
        document: { version: 99, pages: [] },
      }),
    });
    assert.equal(badInkPut.status, 400);

    // Save & load draft on both mock and vault sources
    const putVault = await sendRawHttp({
      port,
      method: 'PUT',
      reqPath: '/api/practice/ink/draft?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: vaultQId, document: doc }),
    });
    assert.equal(putVault.status, 200);
    assert.equal(putVault.json.ok, true);

    const putMock = await sendRawHttp({
      port,
      method: 'PUT',
      reqPath: '/api/practice/ink/draft?source=mock',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: mockQId, document: doc }),
    });
    assert.equal(putMock.status, 200);

    const getVaultDraft = await sendRawHttp({
      port,
      reqPath: `/api/practice/ink/draft?questionId=${encodeURIComponent(vaultQId)}&source=vault`,
    });
    assert.equal(getVaultDraft.status, 200);
    assert.deepEqual(getVaultDraft.json.document, doc);

    // Attempt with empty inkDocument creates no snapshot; non-empty inkDocument creates immutable snapshot
    const emptyDoc = makeSampleInkDoc({
      pages: [{ ...doc.pages[0], strokes: [] }],
    });
    const attEmpty = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/attempts?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: vaultQId,
        mode: 'drill',
        outcome: 'correct',
        inkDocument: emptyDoc,
      }),
    });
    assert.equal(attEmpty.status, 200);
    assert.equal(attEmpty.json.progress.attempts[0].inkSnapshotId, undefined);

    const attBadInk = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/attempts?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: vaultQId,
        mode: 'drill',
        outcome: 'correct',
        inkDocument: { version: 2, pages: [] },
      }),
    });
    assert.equal(attBadInk.status, 400);

    const attWithInk = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/attempts?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: vaultQId,
        mode: 'drill',
        outcome: 'partial',
        sketchDataUrl: 'data:image/png;base64,compat',
        inkDocument: doc,
      }),
    });
    assert.equal(attWithInk.status, 200);
    const savedAttempt = attWithInk.json.progress.attempts[1];
    assert.ok(savedAttempt.inkSnapshotId);
    assert.equal(savedAttempt.sketchDataUrl, 'data:image/png;base64,compat');

    const getVaultSnap = await sendRawHttp({
      port,
      reqPath: `/api/practice/ink/snapshot?id=${encodeURIComponent(savedAttempt.inkSnapshotId)}&source=vault`,
    });
    assert.equal(getVaultSnap.status, 200);
    assert.deepEqual(getVaultSnap.json.document, doc);

    // Mock attempt snapshot + mock reset cleans mock ink while leaving vault ink untouched!
    const mockAtt = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/attempts?source=mock',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: mockQId,
        mode: 'drill',
        outcome: 'correct',
        inkDocument: doc,
      }),
    });
    assert.equal(mockAtt.status, 200);
    const mockSnapId = mockAtt.json.progress.attempts.at(-1).inkSnapshotId;
    assert.ok(mockSnapId);

    const resetRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/mock/reset',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(resetRes.status, 200);

    // Mock draft & snapshot cleared
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: `/api/practice/ink/draft?questionId=${encodeURIComponent(mockQId)}&source=mock`,
        })
      ).json.document,
      null,
    );
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: `/api/practice/ink/snapshot?id=${encodeURIComponent(mockSnapId)}&source=mock`,
        })
      ).json.document,
      null,
    );

    // Vault draft & snapshot remain completely intact!
    assert.deepEqual(
      (
        await sendRawHttp({
          port,
          reqPath: `/api/practice/ink/draft?questionId=${encodeURIComponent(vaultQId)}&source=vault`,
        })
      ).json.document,
      doc,
    );
    assert.deepEqual(
      (
        await sendRawHttp({
          port,
          reqPath: `/api/practice/ink/snapshot?id=${encodeURIComponent(savedAttempt.inkSnapshotId)}&source=vault`,
        })
      ).json.document,
      doc,
    );

    // Delete draft via document: null
    const delDraft = await sendRawHttp({
      port,
      method: 'PUT',
      reqPath: '/api/practice/ink/draft?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: vaultQId, document: null }),
    });
    assert.equal(delDraft.status, 200);
    assert.equal(
      (
        await sendRawHttp({
          port,
          reqPath: `/api/practice/ink/draft?questionId=${encodeURIComponent(vaultQId)}&source=vault`,
        })
      ).json.document,
      null,
    );

    // PATCH /api/practice/settings clamping
    const clampRes = await sendRawHttp({
      port,
      method: 'PATCH',
      reqPath: '/api/practice/settings?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        splitRatio: 0.99,
        handedness: 'left',
        barrelAction: 'pan',
      }),
    });
    assert.equal(clampRes.status, 200);
    assert.equal(clampRes.json.settings.splitRatio, 0.6);
    assert.equal(clampRes.json.settings.handedness, 'left');
    assert.equal(clampRes.json.settings.barrelAction, 'pan');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HTTP practice routes, vault assets, CSRF origin checks, Tauri CORS, and LAN host checks work end to end', async (t) => {
  const dir = makeTempDir(t, 'pw-http-');
  const assetDir = path.join(dir, 'dist');
  const vaultDir = path.join(dir, 'vault');
  const checkDir = path.join(vaultDir, 'check');
  const knowledgeDir = path.join(vaultDir, 'knowledge');
  fs.mkdirSync(assetDir, { recursive: true });
  fs.mkdirSync(checkDir, { recursive: true });
  fs.mkdirSync(knowledgeDir, { recursive: true });
  fs.writeFileSync(
    path.join(assetDir, 'index.html'),
    '<!doctype html><title>test</title>',
    'utf8',
  );
  fs.writeFileSync(
    path.join(knowledgeDir, '线性代数.md'),
    '---\ntags:\n  - 数学\n---\n\n特征值与特征向量。',
    'utf8',
  );
  fs.writeFileSync(
    path.join(knowledgeDir, 'demo.png'),
    Buffer.from([137, 80, 78, 71]),
  );
  fs.writeFileSync(
    path.join(checkDir, '数学｜线代.md'),
    '---\nsubject: "线代"\n---\n\n【判断】对称矩阵特征值必为实数（ ）::对（实对称矩阵性质）\n',
    'utf8',
  );

  const server = await createWorkbench({
    assetDir,
    configFile: path.join(dir, 'missing-projects.json'),
    allowLan: false,
    host: '127.0.0.1',
    vaultDir,
    practiceStatePath: path.join(dir, 'vault-state.json'),
    mockStatePath: path.join(dir, 'mock-state.json'),
    watchVault: false,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const localOrigin = `http://127.0.0.1:${port}`;

    // Strict localhost rejects LAN IP host when allowLan is false
    const rejectedLan = await sendRawHttp({
      port,
      reqPath: '/api/practice/bootstrap?source=mock',
      headers: { host: `192.168.1.50:${port}` },
    });
    assert.equal(rejectedLan.status, 403);

    // Bootstrap mock & vault
    const mockBoot = await sendRawHttp({
      port,
      reqPath: '/api/practice/bootstrap?source=mock',
    });
    assert.equal(mockBoot.status, 200);
    assert.ok(mockBoot.json.questions.length > 0);
    assert.deepEqual(mockBoot.json.server.lanUrls, []);

    const vaultBoot = await sendRawHttp({
      port,
      reqPath: '/api/practice/bootstrap?source=vault&refresh=1',
    });
    assert.equal(vaultBoot.status, 200);
    assert.equal(vaultBoot.json.questions.length, 1);
    const qId = vaultBoot.json.questions[0].id;

    // Knowledge lookup & 404
    const kOk = await sendRawHttp({
      port,
      reqPath: `/api/practice/knowledge?title=${encodeURIComponent('线性代数')}`,
    });
    assert.equal(kOk.status, 200);
    assert.equal(kOk.json.content, '特征值与特征向量。');
    assert.deepEqual(kOk.json.tags, ['数学']);
    const kMiss = await sendRawHttp({
      port,
      reqPath: `/api/practice/knowledge?title=${encodeURIComponent('不存在')}`,
    });
    assert.equal(kMiss.status, 404);

    // Vault asset serving + knowledge fallback + traversal protection
    const assetOk = await sendRawHttp({
      port,
      reqPath: '/vault-assets/demo.png',
    });
    assert.equal(assetOk.status, 200);
    assert.equal(assetOk.headers['content-type'], 'image/png');
    const assetTraversal = await sendRawHttp({
      port,
      reqPath: '/vault-assets/../vault-state.json',
    });
    assert.equal(assetTraversal.status, 404);

    // CSRF block without Origin
    const csrfBlocked = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/drafts',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qId, draftText: 'x' }),
    });
    assert.equal(csrfBlocked.status, 403);

    // OPTIONS preflight + Tauri Origin CORS headers (+ disallowed Origin)
    const preflightNoOrigin = await sendRawHttp({
      port,
      method: 'OPTIONS',
      reqPath: '/api/practice/attempts',
    });
    assert.equal(preflightNoOrigin.status, 204);
    assert.equal(
      preflightNoOrigin.headers['access-control-allow-methods'],
      undefined,
    );

    const preflight = await sendRawHttp({
      port,
      method: 'OPTIONS',
      reqPath: '/api/practice/attempts',
      headers: { origin: 'tauri://localhost' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers['access-control-allow-origin'],
      'tauri://localhost',
    );
    assert.equal(
      preflight.headers['access-control-allow-methods'],
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );

    const preflightPut = await sendRawHttp({
      port,
      method: 'OPTIONS',
      reqPath: '/api/practice/ink/draft',
      headers: {
        origin: 'tauri://localhost',
        'access-control-request-method': 'PUT',
      },
    });
    assert.equal(preflightPut.status, 204);
    assert.equal(
      preflightPut.headers['access-control-allow-origin'],
      'tauri://localhost',
    );
    assert.match(
      preflightPut.headers['access-control-allow-methods'],
      /\bPUT\b/,
    );

    // Invalid JSON -> 400
    const badJson = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/drafts?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: '{bad-json',
    });
    assert.equal(badJson.status, 400);

    // Valid mutations across practice routes
    const draftRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/drafts?source=vault',
      headers: {
        origin: 'tauri://localhost',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ questionId: qId, draftText: '草稿' }),
    });
    assert.equal(draftRes.status, 200);
    assert.equal(
      draftRes.headers['access-control-allow-origin'],
      'tauri://localhost',
    );

    const attRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/attempts?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: qId,
        mode: 'drill',
        outcome: 'wrong',
        mistakeReasons: ['记忆模糊'],
      }),
    });
    assert.equal(attRes.status, 200);
    const attemptId = attRes.json.progress.attempts[0].id;

    const metaRes = await sendRawHttp({
      port,
      method: 'PATCH',
      reqPath: '/api/practice/attempts/meta?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qId, attemptId, note: '已记录' }),
    });
    assert.equal(metaRes.status, 200);

    const fsrsRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/fsrs/toggle?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qId, enabled: true }),
    });
    assert.equal(fsrsRes.status, 200);

    const starRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/star?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qId, starred: true }),
    });
    assert.equal(starRes.status, 200);

    const mistakeRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/mistakes/resolve?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qId, resolved: true }),
    });
    assert.equal(mistakeRes.status, 200);

    const sessRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/sessions?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'drill',
        label: '线代',
        total: 1,
        correct: 1,
        partial: 0,
        wrong: 0,
        durationMs: 500,
      }),
    });
    assert.equal(sessRes.status, 200);

    const setRes = await sendRawHttp({
      port,
      method: 'PATCH',
      reqPath: '/api/practice/settings?source=vault',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ showSourceBadge: false }),
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.settings.showSourceBadge, false);

    // Create custom question (both missing validation 400 and valid 201)
    const badCreate = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/questions',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ subject: '线代' }),
    });
    assert.equal(badCreate.status, 400);

    const okCreate = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/questions',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        subject: '线代',
        deck: '新增练习',
        kind: 'choice',
        stem: '矩阵秩的性质？',
        options: [
          { key: 'A', text: '性质1' },
          { key: 'B', text: '性质2' },
        ],
        correctAnswer: 'A',
        knowledgeLinks: ['线性代数'],
        addToFsrs: true,
      }),
    });
    assert.equal(okCreate.status, 201);
    assert.equal(loadVaultQuestions(vaultDir).length, 2);

    const resetMock = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/mock/reset',
      headers: { origin: localOrigin, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(resetMock.status, 200);

    const notFoundApi = await sendRawHttp({
      port,
      reqPath: '/api/practice/nonexistent',
    });
    assert.equal(notFoundApi.status, 404);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }

  // Test allowLan: true rejects unknown external Host and allows LAN IPv4 Host
  const lanHandler = await createHandler({
    assetDir,
    configFile: path.join(dir, 'missing-projects.json'),
    allowLan: true,
    host: '0.0.0.0',
    vaultDir,
    practiceStatePath: path.join(dir, 'lan-state.json'),
    mockStatePath: path.join(dir, 'lan-mock.json'),
    watchVault: false,
  });
  const lanServer = http.createServer(lanHandler);
  await new Promise((resolve) => lanServer.listen(0, '127.0.0.1', resolve));
  try {
    const lanPort = lanServer.address().port;
    const deniedExternal = await sendRawHttp({
      port: lanPort,
      reqPath: '/api/practice/bootstrap?source=vault',
      headers: { host: `evil.example.com:${lanPort}` },
    });
    assert.equal(deniedExternal.status, 403);
    assert.match(deniedExternal.json.error, /Host/);

    const lanIp = getLanAddresses()[0];
    if (lanIp) {
      const okLan = await sendRawHttp({
        port: lanPort,
        reqPath: '/api/practice/bootstrap?source=vault',
        headers: { host: `${lanIp}:${lanPort}` },
      });
      assert.equal(okLan.status, 200);
    }
    assert.ok(Array.isArray(getLanUrls(lanPort)));
  } finally {
    lanServer.closeAllConnections?.();
    await new Promise((resolve) => lanServer.close(resolve));
    lanHandler.close?.();
  }
});

test('otd parser helpers handle host CLI stdout and clipping bounds accurately', () => {
  const settingsStdout = `--- Generic Settings ---
Tools: None

--- Profile for 'Other Tablet' ---
Output Mode: 'Relative Mode'
Display area: [1000x600@<500, 300>:0°],
Tablet area: [100x60@<50, 30>:0°],
Area clipping: False

--- Profile for 'Huion L310' ---
Output Mode: 'Absolute Mode'
Display area: [1470x918@<735, 459>:0°],
Tablet area: [160x100@<80, 50>:0°],
Area clipping: True
`;
  const parsed = parseOtdSettings(settingsStdout);
  assert.equal(parsed.profiles.length, 2);
  assert.equal(parsed.primary.tablet, 'Huion L310');
  assert.equal(parsed.primary.outputMode, 'Absolute Mode');
  assert.deepEqual(parsed.primary.displayArea, {
    width: 1470,
    height: 918,
    x: 735,
    y: 459,
    rotation: 0,
  });
  assert.equal(parsed.primary.clipping, true);

  const displays = parseOtdDisplays(
    '0: Display 0 (1470x918@<0, 0>)\n1: Display 1 (1920x1080@<1470, 0>)',
  );
  assert.equal(displays.displays.length, 2);
  assert.deepEqual(displays.bounds, {
    x: 0,
    y: 0,
    width: 3390,
    height: 1080,
  });
  assert.deepEqual(parseOtdDisplays(''), { displays: [], bounds: null });

  const singleBounds = { x: 0, y: 0, width: 1470, height: 918 };
  assert.deepEqual(
    clipAreaToBounds(
      { left: -50, top: 100, width: 800, height: 500 },
      singleBounds,
    ),
    { left: 0, top: 100, width: 750, height: 500, x: 375, y: 350 },
  );
  assert.equal(
    clipAreaToBounds(
      { left: 1420, top: 100, width: 200, height: 300 },
      singleBounds,
    ),
    null,
  );
  assert.equal(
    clipAreaToBounds(
      { left: 10, top: 10, width: 80, height: 50 },
      singleBounds,
    ),
    null,
  );
  assert.equal(
    clipAreaToBounds({ left: NaN, top: 0, width: 300, height: 200 }),
    null,
  );
});

test('otd controller manages locking, clipping enable, dedupe, coalescing, leases, recovery, and close()', async (t) => {
  const dir = makeTempDir(t, 'pw-otd-ctrl-');
  const baselineFile = path.join(dir, 'otd-baseline.json');
  const calls = [];
  const syncCalls = [];
  let clipping = false;
  let currentNow = 1000;

  const makeSettingsOut = (clip) => `--- Profile for 'Huion L310' ---
Output Mode: 'Absolute Mode'
Display area: [1470x918@<735, 459>:0°],
Tablet area: [160x100@<80, 50>:0°],
Area clipping: ${clip ? 'True' : 'False'}
`;

  const runCommand = async (_bin, args) => {
    calls.push(args);
    if (args[0] === 'getallsettings') return makeSettingsOut(clipping);
    if (args[0] === 'listdisplays') return '0: Display 0 (1470x918@<0, 0>)';
    if (args[0] === 'setenableclipping') {
      clipping = args[2] === 'true';
      return '';
    }
    return '';
  };

  // Disabled mode never calls subprocesses
  const disabled = createOtdController({ enabled: false, runCommand });
  assert.equal((await disabled.getStatus()).enabled, false);
  await assert.rejects(() =>
    disabled.lockArea({ left: 0, top: 0, width: 500, height: 400 }),
  );
  assert.equal(calls.length, 0);

  // Crash recovery on startup heals leftover baseline file
  fs.writeFileSync(
    baselineFile,
    JSON.stringify({
      locked: true,
      tablet: 'Huion L310',
      baselineArea: { width: 1470, height: 918, x: 735, y: 459 },
    }),
  );
  const recovered = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => true,
    runCommand,
    runCommandSync: (_bin, args) => syncCalls.push(args),
    watchdogMs: 0,
    now: () => currentNow,
  });
  // A fresh status request queues behind the startup restore.
  assert.equal((await recovered.getStatus({ refresh: true })).locked, false);
  assert.ok(
    calls.some(
      (c) =>
        c[0] === 'setdisplayarea' &&
        c[1] === 'Huion L310' &&
        c[2] === '1470' &&
        c[3] === '918',
    ),
  );
  assert.equal(fs.existsSync(baselineFile), false);
  recovered.close();

  calls.length = 0;
  const ctrl = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => true,
    runCommand,
    runCommandSync: (_bin, args) => syncCalls.push(args),
    measureDisplay: async () => ({
      mmWidth: 290.6,
      mmHeight: 181.5,
      pxPerMm: 5.059,
    }),
    leaseMs: 1000,
    watchdogMs: 25,
    now: () => currentNow,
  });

  const status = await ctrl.getStatus();
  assert.equal(status.available, true);
  assert.equal(status.tablet, 'Huion L310');
  assert.deepEqual(status.tabletArea, {
    width: 160,
    height: 100,
    x: 80,
    y: 50,
    rotation: 0,
  });
  assert.deepEqual(status.displayPhysical, {
    mmWidth: 290.6,
    mmHeight: 181.5,
    pxPerMm: 5.059,
  });

  // Lock enables clipping first and writes baseline atomically
  const locked = await ctrl.lockArea({
    left: 200,
    top: 100,
    width: 720,
    height: 450,
    clientId: 'tab-a',
  });
  assert.equal(locked.locked, true);
  assert.deepEqual(locked.lockedArea, {
    width: 720,
    height: 450,
    x: 560,
    y: 325,
  });
  assert.ok(calls.some((c) => c[0] === 'setenableclipping' && c[2] === 'true'));
  assert.equal(fs.existsSync(baselineFile), true);

  // Dedupe within <=1px skips duplicate setdisplayarea
  const beforeDedupe = calls.filter((c) => c[0] === 'setdisplayarea').length;
  await ctrl.lockArea({
    left: 201,
    top: 100,
    width: 720,
    height: 450,
    clientId: 'tab-a',
  });
  assert.equal(
    calls.filter((c) => c[0] === 'setdisplayarea').length,
    beforeDedupe,
  );

  // Mismatched clientId restore is ignored; heartbeat extends lease
  const stillLocked = await ctrl.restore({ clientId: 'tab-b' });
  assert.equal(stillLocked.locked, true);
  currentNow += 800;
  ctrl.heartbeat({ clientId: 'tab-a' });
  currentNow += 400;
  assert.equal((await ctrl.getStatus()).locked, true);

  // Coalescing & restore cancelling queued lock
  const p1 = ctrl.lockArea({
    left: 10,
    top: 10,
    width: 500,
    height: 400,
    clientId: 'tab-a',
  });
  const p2 = ctrl.lockArea({
    left: 30,
    top: 30,
    width: 600,
    height: 420,
    clientId: 'tab-a',
  });
  const pRestore = ctrl.restore({ clientId: 'tab-a' });
  const [, , restoreRes] = await Promise.all([p1, p2, pRestore]);
  assert.equal(restoreRes.locked, false);
  assert.equal(fs.existsSync(baselineFile), false);

  // Sync close restores both display area and rotated tablet area if modified
  await ctrl.lockArea({
    left: 100,
    top: 100,
    width: 500,
    height: 400,
    clientId: 'tab-a',
    tabletRotation: 90,
  });
  assert.ok(
    calls.some(
      (c) =>
        c[0] === 'settabletarea' &&
        c[1] === 'Huion L310' &&
        c[2] === '100' &&
        c[3] === '160' &&
        c[6] === '90',
    ),
  );
  ctrl.close();
  assert.equal(syncCalls.length, 3);
  assert.deepEqual(syncCalls[2], ['setenableclipping', 'Huion L310', 'false']);
  assert.deepEqual(syncCalls[0], [
    'setdisplayarea',
    'Huion L310',
    '1470',
    '918',
    '735',
    '459',
  ]);
  assert.deepEqual(syncCalls[1], [
    'settabletarea',
    'Huion L310',
    '160',
    '100',
    '80',
    '50',
    '0',
  ]);

  // Async restore also restores rotated tablet area (e.g. 270°)
  calls.length = 0;
  const ctrlRot = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => true,
    runCommand,
    runCommandSync: () => {},
    watchdogMs: 0,
    now: () => currentNow,
  });
  await ctrlRot.lockArea({
    left: 900,
    top: 40,
    width: 506,
    height: 809,
    clientId: 'tab-r',
    tabletRotation: 270,
  });
  assert.ok(
    calls.some(
      (c) =>
        c[0] === 'settabletarea' &&
        c[2] === '100' &&
        c[3] === '160' &&
        c[6] === '270',
    ),
  );
  await ctrlRot.restore({ clientId: 'tab-r' });
  assert.ok(
    calls.some(
      (c) =>
        c[0] === 'settabletarea' &&
        c[2] === '160' &&
        c[3] === '100' &&
        c[6] === '0',
    ),
  );
  ctrlRot.close();

  // Daemon unavailable reports clean Chinese error
  const broken = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => true,
    runCommand: async () => {
      throw new Error('daemon offline');
    },
    watchdogMs: 0,
  });
  const brokenStatus = await broken.getStatus();
  assert.equal(brokenStatus.available, false);
  assert.match(brokenStatus.error, /OpenTabletDriver/);
  broken.close();
});

test('otd HTTP routes enforce loopback, CSRF origin, validation, and delegate cleanly', async (t) => {
  const dir = makeTempDir(t, 'pw-otd-http-');
  const assetDir = path.join(dir, 'dist');
  fs.mkdirSync(assetDir, { recursive: true });
  fs.writeFileSync(path.join(assetDir, 'index.html'), '<h1>ok</h1>');
  const vaultDir = path.join(dir, 'vault');
  fs.mkdirSync(vaultDir, { recursive: true });

  const calls = [];
  const fakeOtd = {
    getStatus: async ({ refresh }) => ({
      supported: true,
      enabled: true,
      available: true,
      daemonRunning: true,
      tablet: 'Huion L310',
      outputMode: 'Absolute Mode',
      display: { x: 0, y: 0, width: 1470, height: 918 },
      displays: [],
      currentArea: { width: 1470, height: 918, x: 735, y: 459 },
      baselineArea: null,
      locked: false,
      lockedArea: null,
      error: null,
      refreshed: refresh,
    }),
    lockArea: async (payload) => {
      calls.push(['lock', payload]);
      return { supported: true, enabled: true, available: true, locked: true };
    },
    heartbeat: (payload) => {
      calls.push(['heartbeat', payload]);
      return { supported: true, enabled: true, available: true, locked: true };
    },
    restore: async (payload) => {
      calls.push(['restore', payload]);
      return { supported: true, enabled: true, available: true, locked: false };
    },
    restartDaemon: async () => {
      calls.push(['restart']);
      return { supported: true, enabled: true, available: true, locked: false };
    },
    close: () => calls.push(['close']),
  };

  const handler = await createHandler({
    assetDir,
    configFile: path.join(dir, 'projects.json'),
    vaultDir,
    practiceStatePath: path.join(dir, 'state.json'),
    mockStatePath: path.join(dir, 'mock.json'),
    watchVault: false,
    otd: fakeOtd,
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;

    const st = await sendRawHttp({
      port,
      reqPath: '/api/practice/otd/status?refresh=1',
    });
    assert.equal(st.status, 200);
    assert.equal(st.json.tablet, 'Huion L310');
    assert.equal(st.json.refreshed, true);

    const badOrigin = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/lock',
      headers: {
        origin: 'http://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ left: 0, top: 0, width: 600, height: 400 }),
    });
    assert.equal(badOrigin.status, 403);

    const badRect = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/lock',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ left: 'x', top: 0, width: 600, height: 400 }),
    });
    assert.equal(badRect.status, 400);

    const lockRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/lock',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        left: 100,
        top: 80,
        width: 720,
        height: 450,
        clientId: 'c1',
      }),
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.locked, true);

    const hbRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/heartbeat',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'c1' }),
    });
    assert.equal(hbRes.status, 200);

    const restoreRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/restore',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: 'c1', force: true }),
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.json.locked, false);

    const restartRes = await sendRawHttp({
      port,
      method: 'POST',
      reqPath: '/api/practice/otd/restart',
      headers: { origin, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(restartRes.status, 200);
    assert.ok(calls.some((c) => c[0] === 'restart'));

    // Non-loopback remoteAddress is rejected with 403
    let nonLoopStatus = 0;
    let nonLoopBody = '';
    const fakeReq = {
      method: 'GET',
      url: '/api/practice/otd/status',
      headers: { host: `127.0.0.1:${port}` },
      socket: { localPort: port, remoteAddress: '192.168.1.50' },
    };
    const fakeRes = {
      headersSent: false,
      setHeader() {},
      writeHead(code) {
        nonLoopStatus = code;
        this.headersSent = true;
      },
      end(chunk) {
        nonLoopBody = String(chunk || '');
      },
    };
    await handler(fakeReq, fakeRes);
    assert.equal(nonLoopStatus, 403);
    assert.match(nonLoopBody, /本机/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    handler.close?.();
  }

  assert.ok(calls.some((c) => c[0] === 'close'));
});

test('otd controller translates multi-monitor negative screen coords, detects disconnected/Bluetooth tablets, and auto-recovers on reconnect', async (t) => {
  const dir = makeTempDir(t, 'pw-otd-multi-');
  const baselineFile = path.join(dir, 'otd-baseline.json');
  const calls = [];
  let connectedLog =
    '[Detect:Info]\tSearching for tablets...\n[Detect:Info]\tNo tablets were detected.\n';
  let btTablet = 'Inspiroy Frego S-938';

  const hostDisplays = [
    {
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      mmWidth: 602.1,
      mmHeight: 329.5,
      pxPerMm: 2.126,
      isMain: true,
    },
    {
      x: -1470,
      y: 0,
      width: 1470,
      height: 918,
      mmWidth: 290.6,
      mmHeight: 181.5,
      pxPerMm: 5.059,
      isMain: false,
    },
  ];

  const ctrl = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => true,
    measureDisplays: async () => hostDisplays,
    detectBluetoothTablet: async () => btTablet,
    nativeMapper: null,
    watchdogMs: 0,
    runCommand: async (_bin, args) => {
      calls.push(args);
      if (args[0] === 'getallsettings') {
        return `--- Profile for 'Huion L310' ---
Output Mode: 'Absolute Mode'
Display area: [1470x918@<735, 459>:0°],
Tablet area: [160x100@<80, 50>:0°],
Area clipping: True
`;
      }
      if (args[0] === 'listdisplays') {
        return '0: Display 0 (1280x720@<1470, 0>)\n1: Display 1 (1470x918@<0, 0>)';
      }
      if (args[0] === 'getcurrentlog') return connectedLog;
      return '';
    },
  });

  try {
    // 1. Saved profile exists, but OTD detected no USB tablet while BLE tablet is paired
    const btStatus = await ctrl.getStatus();
    assert.equal(btStatus.available, false);
    assert.equal(btStatus.connectionMode, 'bluetooth');
    assert.match(btStatus.error, /蓝牙.*Inspiroy Frego S-938.*USB/);
    assert.deepEqual(btStatus.screenOffset, { x: 1470, y: 0 });
    assert.equal(btStatus.hostDisplays.length, 2);
    await assert.rejects(
      () =>
        ctrl.lockArea({
          left: -1070,
          top: 100,
          width: 506,
          height: 800,
          clientId: 'c1',
        }),
      (err) => err.status === 503 && /USB/.test(err.message),
    );

    // 2. Explicit refresh while disconnected triggers OTD detect scan
    await ctrl.getStatus({ refresh: true });
    assert.ok(calls.some((c) => c[0] === 'detect'));

    // 3. Tablet connects via USB -> subsequent getStatus() without refresh=true recovers automatically
    btTablet = null;
    connectedLog += "[Detect:Info]\tFound tablet 'Huion L310'\n";
    const usbStatus = await ctrl.getStatus();
    assert.equal(usbStatus.available, true);
    assert.equal(usbStatus.connectionMode, 'usb');
    assert.equal(usbStatus.error, null);

    // 4. Locking on left secondary display (negative screenX) maps accurately into OTD Display 1 (0..1470)
    const leftLock = await ctrl.lockArea({
      left: -1070,
      top: 100,
      width: 506,
      height: 800,
      clientId: 'c1',
    });
    assert.equal(leftLock.locked, true);
    assert.deepEqual(leftLock.lockedArea, {
      width: 506,
      height: 800,
      x: 653,
      y: 500,
    });

    // 5. Locking on main display (screenX >= 0) maps accurately into OTD Display 0 (1470..2750)
    const mainLock = await ctrl.lockArea({
      left: 400,
      top: 60,
      width: 380,
      height: 600,
      clientId: 'c1',
    });
    assert.equal(mainLock.locked, true);
    assert.deepEqual(mainLock.lockedArea, {
      width: 380,
      height: 600,
      x: 2060,
      y: 360,
    });
  } finally {
    ctrl.close();
  }
});

test('otd controller locks Bluetooth tablets via macOS native mapper even when OTD daemon is offline and switches cleanly to USB', async (t) => {
  const dir = makeTempDir(t, 'pw-otd-bt-');
  const baselineFile = path.join(dir, 'otd-baseline.json');
  const nativeCalls = [];
  let otdOnline = false;
  let otdConnected = false;

  const hostDisplays = [
    {
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      mmWidth: 602.1,
      mmHeight: 329.5,
      pxPerMm: 2.126,
      isMain: true,
    },
    {
      x: -1470,
      y: 0,
      width: 1470,
      height: 918,
      mmWidth: 290.6,
      mmHeight: 181.5,
      pxPerMm: 5.059,
      isMain: false,
    },
  ];

  const fakeNativeMapper = {
    isSupported: () => true,
    lock: async (rect) => {
      nativeCalls.push(['lock', rect]);
      return { type: 'ack', locked: true, ...rect };
    },
    unlock: async () => {
      nativeCalls.push(['unlock']);
    },
    close: () => {
      nativeCalls.push(['close']);
    },
  };

  const ctrl = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile,
    existsSync: () => otdOnline,
    measureDisplays: async () => hostDisplays,
    detectBluetoothTablet: async () => 'Inspiroy Frego S-938',
    nativeMapper: fakeNativeMapper,
    watchdogMs: 0,
    runCommand: async (_bin, args) => {
      if (!otdOnline) throw new Error('offline');
      if (args[0] === 'getallsettings') {
        return `--- Profile for 'Huion L310' ---
Output Mode: 'Absolute Mode'
Display area: [1470x918@<735, 459>:0°],
Tablet area: [160x100@<80, 50>:0°],
Area clipping: True
`;
      }
      if (args[0] === 'listdisplays') {
        return '0: Display 0 (1280x720@<1470, 0>)\n1: Display 1 (1470x918@<0, 0>)';
      }
      if (args[0] === 'getcurrentlog') {
        return otdConnected
          ? "[Detect:Info]\tFound tablet 'Huion L310'\n"
          : '[Detect:Info]\tNo tablets were detected.\n';
      }
      return '';
    },
  });

  try {
    // 1. OTD offline -> Bluetooth native mapper activates seamlessly
    const st = await ctrl.getStatus();
    assert.equal(st.available, true);
    assert.equal(st.backend, 'native-bluetooth');
    assert.equal(st.connectionMode, 'bluetooth');
    assert.equal(st.tablet, 'Inspiroy Frego S-938');
    assert.deepEqual(st.screenOffset, { x: 1470, y: 0 });

    // 2. Lock on negative-X left monitor sends exact CoreGraphics rect + rotation 90
    const locked = await ctrl.lockArea({
      left: -1070,
      top: 100,
      width: 506,
      height: 800,
      clientId: 'bt-1',
      tabletRotation: 90,
    });
    assert.equal(locked.locked, true);
    assert.deepEqual(nativeCalls[0], [
      'lock',
      {
        left: -1070,
        top: 100,
        width: 506,
        height: 800,
        rotation: 90,
        lockAspectRatio: false,
      },
    ]);

    // 3. Dedupe within 1px + same rotation skips redundant native lock call
    await ctrl.lockArea({
      left: -1069,
      top: 100,
      width: 506,
      height: 800,
      clientId: 'bt-1',
      tabletRotation: 90,
    });
    assert.equal(nativeCalls.filter((c) => c[0] === 'lock').length, 1);

    // 4. Switching to USB OTD unlocks native mapper automatically
    otdOnline = true;
    otdConnected = true;
    const usbSt = await ctrl.getStatus({ refresh: true });
    assert.equal(usbSt.backend, 'otd');
    assert.equal(usbSt.locked, false);
    assert.equal(usbSt.connectionMode, 'usb');
    assert.ok(nativeCalls.some((c) => c[0] === 'unlock'));

    // 5. Back to Bluetooth + explicit restore unlocks cleanly
    otdConnected = false;
    await ctrl.getStatus({ refresh: true });
    await ctrl.lockArea({
      left: 400,
      top: 60,
      width: 380,
      height: 600,
      clientId: 'bt-2',
      tabletRotation: 270,
    });
    const restored = await ctrl.restore({ clientId: 'bt-2' });
    assert.equal(restored.locked, false);
  } finally {
    ctrl.close();
  }
  assert.ok(nativeCalls.some((c) => c[0] === 'close'));

  // Helper parsers cover BLE HID ioreg and OTD log lines directly
  assert.equal(
    parseMacBluetoothTablet(
      '+-o AppleBluetoothHID\n  "Transport" = "Bluetooth Low Energy"\n  "PrimaryUsagePage" = 13\n  "PrimaryUsage" = 2\n  "Product" = "Inspiroy Frego S-938"\n',
    ),
    'Inspiroy Frego S-938',
  );
  assert.equal(parseMacBluetoothTablet(''), null);
  assert.deepEqual(
    parseOtdTabletConnected(
      "[Detect:Info]\tFound tablet 'Huion L310'\n[Device:Info]\tDevice disconnected.\n",
    ),
    { detected: false, tablet: null },
  );
});

test('并发锁板共用一次启动，等到就绪后按发送顺序接收分段回复', async (t) => {
  const writes = [];
  const child = new EventEmitter();
  child.exitCode = null;
  child.stdout = new EventEmitter();
  child.stdin = {
    write: (line) => writes.push(JSON.parse(line).left),
    end() {},
  };
  child.kill = () => {};
  let starts = 0;
  const mapper = createMacTabletMapper({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess: () => {
      starts++;
      return child;
    },
  });
  t.after(mapper.close);

  const locks = [50, 100].map((left) =>
    mapper.lock({ left, top: 0, width: 500, height: 400 }),
  );
  await nextTurn();
  assert.equal(starts, 1);
  assert.deepEqual(writes, []);
  child.stdout.emit('data', '\nlog\n{"type":"ready"}\n');
  await nextTurn();
  assert.deepEqual(writes, [50, 100]);
  child.stdout.emit('data', '{"left":5');
  child.stdout.emit('data', '0}\n{"left":100}\n');
  assert.deepEqual(await Promise.all(locks), [{ left: 50 }, { left: 100 }]);
});

test('createMacTabletMapper compiles on demand, speaks NDJSON protocol, handles errors, and cleans up', async () => {
  const unsupported = createMacTabletMapper({
    platform: 'linux',
    existsSync: () => true,
  });
  assert.equal(unsupported.isSupported(), false);
  await assert.rejects(() =>
    unsupported.lock({ left: 0, top: 0, width: 500, height: 400 }),
  );

  let compiled = 0;
  const writes = [];
  let killed = false;
  let fakeProc = null;

  function makeFakeChild(readyPayload) {
    const child = new EventEmitter();
    child.killed = false;
    child.exitCode = null;
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = {
      write(chunk) {
        writes.push(chunk);
        const cmd = JSON.parse(chunk.trim());
        queueMicrotask(() => {
          if (cmd.cmd === 'lock') {
            child.stdout.emit(
              'data',
              `${JSON.stringify({ type: 'ack', locked: true, left: cmd.left })}\n`,
            );
          } else if (cmd.cmd === 'unlock') {
            child.stdout.emit(
              'data',
              `${JSON.stringify({ type: 'ack', locked: false })}\n`,
            );
          }
        });
      },
      end() {},
    };
    child.kill = () => {
      killed = true;
      child.killed = true;
      child.exitCode = 0;
    };
    queueMicrotask(() => {
      child.stdout.emit('data', `${JSON.stringify(readyPayload)}\n`);
    });
    return child;
  }

  let binaryPresent = false;
  const mapper = createMacTabletMapper({
    platform: 'darwin',
    sourcePath: '/fake/mapper.swift',
    binaryPath: '/fake/mapper',
    existsSync: (p) => (p === '/fake/mapper.swift' ? true : binaryPresent),
    statSync: () => ({ mtimeMs: 100 }),
    compile: async () => {
      compiled += 1;
      binaryPresent = true;
    },
    spawnProcess: () => {
      fakeProc = makeFakeChild({ type: 'ready', tap: 'hid', devices: [] });
      return fakeProc;
    },
    commandTimeoutMs: 500,
  });

  assert.equal(mapper.isSupported(), true);
  const res = await mapper.lock({
    left: -1000,
    top: 50,
    width: 500,
    height: 700,
    rotation: 90,
  });
  assert.equal(compiled, 1);
  assert.equal(res.locked, true);
  assert.equal(res.left, -1000);
  await mapper.unlock();
  assert.equal(writes.length, 2);
  mapper.close();
  assert.equal(killed, true);

  // Permission error on startup propagates clean message
  const permDenied = createMacTabletMapper({
    platform: 'darwin',
    sourcePath: '/fake/mapper.swift',
    binaryPath: '/fake/mapper',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 100 }),
    compile: async () => {},
    spawnProcess: () =>
      makeFakeChild({
        type: 'error',
        error: 'accessibility_permission_required',
        message: '需要开启辅助功能权限',
      }),
    commandTimeoutMs: 500,
  });
  await assert.rejects(
    () => permDenied.lock({ left: 0, top: 0, width: 500, height: 400 }),
    /辅助功能/,
  );
  permDenied.close();

  // Source newer than binary triggers recompile; non-ready startup message fails cleanly.
  let recompiled = 0;
  const badReady = createMacTabletMapper({
    platform: 'darwin',
    sourcePath: '/fake/mapper.swift',
    binaryPath: '/fake/mapper',
    existsSync: () => true,
    statSync: (p) => ({ mtimeMs: p === '/fake/mapper' ? 10 : 50 }),
    compile: async () => {
      recompiled += 1;
    },
    spawnProcess: () => makeFakeChild({ type: 'unexpected' }),
    commandTimeoutMs: 200,
  });
  await assert.rejects(
    () => badReady.lock({ left: 0, top: 0, width: 500, height: 400 }),
    /启动失败/,
  );
  assert.equal(recompiled, 1);

  // Command error, unlock failure recovery, child error/exit, and timeout.
  let failUnlock = false;
  const flaky = createMacTabletMapper({
    platform: 'darwin',
    sourcePath: '/fake/mapper.swift',
    binaryPath: '/fake/mapper',
    existsSync: () => true,
    statSync: () => {
      throw new Error('stat error');
    },
    compile: async () => {},
    spawnProcess: () => {
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.stdout.setEncoding = () => {};
      child.stdin = {
        write(chunk) {
          const cmd = JSON.parse(chunk.trim());
          queueMicrotask(() => {
            if (cmd.cmd === 'lock' && cmd.left === -999) {
              child.stdout.emit(
                'data',
                'not-json\n{"type":"error","message":"区域越界"}\n',
              );
            } else if (cmd.cmd === 'unlock' && failUnlock) {
              child.emit('exit');
            } else {
              child.stdout.emit('data', '{"type":"ack","locked":true}\n');
            }
          });
        },
        end() {},
      };
      child.kill = () => {
        child.killed = true;
      };
      queueMicrotask(() => child.stdout.emit('data', '{"type":"ready"}\n'));
      return child;
    },
    commandTimeoutMs: 100,
  });
  await assert.rejects(
    () => flaky.lock({ left: -999, top: 0, width: 500, height: 400 }),
    /区域越界/,
  );
  failUnlock = true;
  await flaky.unlock();
  flaky.close();

  const timedOut = createMacTabletMapper({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    compile: async () => {},
    spawnProcess: () => {
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.stdout.setEncoding = () => {};
      child.stdin = { write() {}, end() {} };
      child.kill = () => {};
      return child;
    },
    commandTimeoutMs: 25,
  });
  // nextMessage() unrefs its timeout handle; keep the event loop alive while awaiting timeout.
  const hold = setInterval(() => {}, 10);
  try {
    await assert.rejects(
      () => timedOut.lock({ left: 0, top: 0, width: 500, height: 400 }),
      /超时/,
    );
  } finally {
    clearInterval(hold);
  }
  timedOut.close();
});

test('computeAspectMatchedTabletArea preserves 1:1 X/Y ratio and restartDaemon refreshes OTD cleanly', async (t) => {
  const base = { width: 160, height: 100, x: 80, y: 50, rotation: 0 };
  // Wider display (1038x549, ratio ~1.89 > 1.6) trims tablet height to ~84.6mm
  const wide = computeAspectMatchedTabletArea(base, 0, {
    width: 1038,
    height: 549,
  });
  assert.equal(wide.width, 160);
  assert.ok(Math.abs(wide.height - 84.6) <= 0.2);
  assert.equal(wide.rotation, 0);

  // Taller display (603x496, ratio ~1.216 < 1.6) trims tablet width to ~121.6mm
  const narrow = computeAspectMatchedTabletArea(base, 0, {
    width: 603,
    height: 496,
  });
  assert.equal(narrow.height, 100);
  assert.ok(Math.abs(narrow.width - 121.6) <= 0.2);

  // Exact ratio keeps full tablet area unchanged
  const exact = computeAspectMatchedTabletArea(base, 90, {
    width: 506,
    height: 809,
  });
  assert.deepEqual(exact, {
    width: 100,
    height: 160,
    x: 80,
    y: 50,
    rotation: 90,
  });

  const dir = makeTempDir(t, 'pw-otd-aspect-');
  const calls = [];
  let restarted = 0;
  const ctrl = createOtdController({
    enabled: true,
    consolePath: '/fake/otd',
    baselineFile: path.join(dir, 'baseline.json'),
    existsSync: () => true,
    nativeMapper: null,
    watchdogMs: 0,
    restartOtdProcess: async () => {
      restarted += 1;
    },
    runCommand: async (_bin, args) => {
      calls.push(args);
      if (args[0] === 'getallsettings') {
        return `--- Profile for 'Huion L310' ---\nOutput Mode: 'Absolute Mode'\nDisplay area: [1470x918@<735, 459>:0°],\nTablet area: [160x100@<80, 50>:0°],\nArea clipping: True\n`;
      }
      if (args[0] === 'listdisplays') return '0: Display 0 (1470x918@<0, 0>)';
      return '';
    },
  });

  try {
    await ctrl.lockArea({
      left: 100,
      top: 80,
      width: 1038,
      height: 549,
      clientId: 'c1',
      tabletRotation: 0,
      lockAspectRatio: true,
    });
    assert.ok(
      calls.some(
        (c) => c[0] === 'settabletarea' && c[2] === '160' && Number(c[3]) < 90,
      ),
    );

    const status = await ctrl.restartDaemon();
    assert.equal(restarted, 1);
    assert.equal(status.available, true);
    assert.equal(status.locked, false);
    assert.ok(calls.some((c) => c[0] === 'detect'));
  } finally {
    ctrl.close();
  }
});

test('vault asset stream errors, fs.watch errors, and prototype question IDs do not crash server', async (t) => {
  const vault = makeTempDir(t, 'pw-crash-guards-');
  const checkDir = path.join(vault, 'check');
  fs.mkdirSync(checkDir, { recursive: true });
  fs.writeFileSync(path.join(checkDir, 'a.md'), '1 + 1::2\n', 'utf8');

  // 1. PracticeStore rejects prototype-polluting IDs and isolates Object.prototype property names.
  const store = new PracticeStore(vault, path.join(vault, 'state.json'));
  for (const badId of ['__proto__', 'constructor', 'prototype', '']) {
    assert.throws(() => store.ensureProgress(badId), { status: 400 });
  }
  const toStringProg = store.recordAttempt({
    questionId: 'toString',
    mode: 'drill',
    outcome: 'correct',
  });
  assert.equal(toStringProg.attempts.length, 1);
  assert.equal(Object.hasOwn(store.getState().progress, 'toString'), true);

  // 2. fs.watch emitting an error must not crash the process and must invalidate cache.
  const fakeWatcher = new EventEmitter();
  let closed = false;
  fakeWatcher.close = () => {
    closed = true;
  };
  fakeWatcher.unref = () => {};
  const watchMock = t.mock.method(fs, 'watch', () => fakeWatcher);
  const lib = createPracticeLibrary(vault, {
    statePath: path.join(vault, 'vault-state.json'),
    mockStatePath: path.join(vault, 'mock-state.json'),
    watchVault: true,
  });
  t.after(() => lib.close());
  const first = lib.forSource('vault').bootstrap();
  assert.equal(first.questions.length, 1);
  assert.equal(watchMock.mock.callCount(), 1);
  assert.doesNotThrow(() =>
    fakeWatcher.emit(
      'error',
      Object.assign(new Error('EPERM'), { code: 'EPERM' }),
    ),
  );
  assert.equal(closed, true);
  fs.writeFileSync(path.join(checkDir, 'b.md'), '2 + 2::4\n', 'utf8');
  const second = lib.forSource('vault').bootstrap();
  assert.equal(second.questions.length, 2);
  watchMock.mock.restore();

  // 3. Unreadable vault asset returns 500 instead of crashing on unhandled ReadStream error.
  const secretAsset = path.join(vault, 'locked.txt');
  fs.writeFileSync(secretAsset, 'hello', 'utf8');
  fs.chmodSync(secretAsset, 0o000);
  t.after(() => {
    try {
      fs.chmodSync(secretAsset, 0o644);
    } catch {
      // ignore
    }
  });
  const server = await createWorkbench({
    vaultDir: vault,
    configFile: path.join(vault, 'connections.json'),
    practiceStatePath: path.join(vault, 'http-vault-state.json'),
    mockStatePath: path.join(vault, 'http-mock-state.json'),
    watchVault: false,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const res = await sendRawHttp({ port, reqPath: '/vault-assets/locked.txt' });
  // Root user can read 0o000 files; on non-root macOS/Linux this returns 500 cleanly without crashing.
  if (process.getuid?.() !== 0) {
    assert.equal(res.status, 500);
  }
  // Server remains healthy after stream error.
  const health = await sendRawHttp({ port, reqPath: '/api/config' });
  assert.equal(health.status, 200);
});

test('DELETE /api/practice/deck moves check/*.md to .trash/ collision-safely while preserving progress and blocking traversal', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-deck-trash-'));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const checkDir = path.join(vault, 'check');
  fs.mkdirSync(checkDir, { recursive: true });
  const rel = 'check/线性代数｜测试组.md';
  const filePath = path.join(vault, rel);
  fs.writeFileSync(
    filePath,
    '#flashcards/线性代数/测试组\n\n1 + 1::2\n',
    'utf8',
  );
  const outsidePath = path.join(vault, 'outside.md');
  fs.writeFileSync(outsidePath, 'keep me', 'utf8');

  // Symlink escaping check/ must also be blocked.
  const symlinkPath = path.join(checkDir, 'escape.md');
  fs.symlinkSync(outsidePath, symlinkPath);

  const server = await createWorkbench({
    vaultDir: vault,
    configFile: path.join(vault, 'connections.json'),
    practiceStatePath: path.join(vault, 'vault-state.json'),
    mockStatePath: path.join(vault, 'mock-state.json'),
    watchVault: false,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  // Seed a real attempt on the question to confirm progress is kept after trashing.
  const boot = await (
    await fetch(`${base}/api/practice/bootstrap?source=vault`)
  ).json();
  assert.equal(boot.questions.length, 1);
  const qid = boot.questions[0].id;
  await fetch(`${base}/api/practice/attempts?source=vault`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({
      questionId: qid,
      mode: 'drill',
      outcome: 'correct',
    }),
  });

  // Reject cross-origin/missing-origin DELETE requests.
  const noOrigin = await fetch(
    `${base}/api/practice/deck?source=vault&sourcePath=${encodeURIComponent(rel)}`,
    { method: 'DELETE' },
  );
  assert.equal(noOrigin.status, 403);

  // Reject path traversal, non-check paths, symlink escapes, and mock source.
  for (const bad of [
    `source=vault&sourcePath=${encodeURIComponent('../outside.md')}`,
    `source=vault&sourcePath=${encodeURIComponent('outside.md')}`,
    `source=vault&sourcePath=${encodeURIComponent('check/escape.md')}`,
    `source=mock&sourcePath=${encodeURIComponent(rel)}`,
  ]) {
    const res = await fetch(`${base}/api/practice/deck?${bad}`, {
      method: 'DELETE',
      headers: { origin: base },
    });
    assert.equal(res.status, 400, bad);
  }
  assert.equal(fs.existsSync(outsidePath), true);

  // First delete moves file to .trash/check/线性代数｜测试组.md and keeps state.progress[qid].
  const del1 = await fetch(
    `${base}/api/practice/deck?source=vault&sourcePath=${encodeURIComponent(rel)}`,
    { method: 'DELETE', headers: { origin: base } },
  );
  assert.equal(del1.status, 200);
  const body1 = await del1.json();
  assert.equal(body1.trashedPath, '.trash/check/线性代数｜测试组.md');
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(fs.existsSync(path.join(vault, body1.trashedPath)), true);
  assert.equal(body1.questions.length, 0);
  assert.equal(body1.state.progress[qid]?.attempts?.length, 1);

  // Re-creating the same filename and deleting again must not overwrite the first trashed copy.
  fs.writeFileSync(
    filePath,
    '#flashcards/线性代数/测试组\n\n2 + 2::4\n',
    'utf8',
  );
  const del2 = await fetch(
    `${base}/api/practice/deck?source=vault&sourcePath=${encodeURIComponent(rel)}`,
    { method: 'DELETE', headers: { origin: base } },
  );
  assert.equal(del2.status, 200);
  const body2 = await del2.json();
  assert.equal(body2.trashedPath, '.trash/check/线性代数｜测试组-1.md');
  assert.equal(fs.existsSync(path.join(vault, body1.trashedPath)), true);
  assert.equal(fs.existsSync(path.join(vault, body2.trashedPath)), true);
});
