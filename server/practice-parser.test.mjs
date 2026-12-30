import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdownPracticeFile } from './practice/parser.mjs';

// 已保存的进度用这些编号关联题目，测试保留重构前的实际值。
test('混排卡片和表格按源文件行号返回，章节笔记只合并到本节题目', () => {
  const questions = parseMarkdownPracticeFile(
    [
      '---',
      'knowledge:',
      '  - "[[knowledge/序列.md#栈|顺序表]]"',
      '---',
      '#flashcards/计算机/结构/栈',
      '## 选择',
      '〔统考〕栈的顺序？ 先进先出 / 后进先出::后进先出（提纲：顺序(基础)）',
      '```fill:table',
      'stem: 栈操作 [[操作]]',
      'headers: 名称 | 复杂度',
      'row: push | [常数]',
      '```',
      '【判断】队列先进先出（ ）::对 ^sr-id-queue',
      '> [!note] 复习',
      '> [[序列]] 与 [[栈]]',
      '## 原题',
      '这里只是说明。',
      '## 填空',
      '栈顶指针是 ____::top',
    ].join('\r\n'),
    'check\\结构.md',
  );
  assert.deepEqual(
    questions.map((q) => [q.id, q.kind, q.lineNo]),
    [
      ['q_8bca46b0210e', 'choice', 7],
      ['q_3a69f9e63f5b', 'fill', 8],
      ['^sr-id-queue', 'judge', 13],
      ['q_f4d9fd73f03f', 'fill', 19],
    ],
  );
  for (const q of questions) {
    assert.equal(q.sourcePath, 'check/结构.md');
    assert.equal(q.subject, '计算机');
    assert.equal(q.deck, '结构 / 栈');
  }
  const [choice, table, judge, fill] = questions;
  const note = '**复习**\n\n[[序列]] 与 [[栈]]';
  assert.equal(choice.stem, '栈的顺序？');
  assert.equal(choice.referenceNote, '提纲：顺序(基础)\n\n' + note);
  assert.equal(table.referenceNote, note);
  assert.deepEqual(table.knowledgeLinks, ['序列', '操作', '栈']);
  assert.equal(judge.referenceNote, note);
  assert.deepEqual(judge.knowledgeLinks, ['序列', '栈']);
  assert.equal(fill.referenceNote, undefined);
  assert.deepEqual(fill.knowledgeLinks, ['序列']);
});

test('同一案例的小问共用题干、知识链接和章节编号', () => {
  const questions = parseMarkdownPracticeFile(
    [
      '## 案例',
      '请求 [[甲]] 到达。',
      '',
      '〔来源〕谁先？::甲（提纲：次序）',
      '谁后？::[[乙]]',
      '> [!note]',
      '> [[甲]] 和 [[丙]]',
    ].join('\n'),
    'check/案例.md',
  );
  assert.equal(questions.length, 1);
  const [item] = questions;
  assert.equal(item.id, 'q_a476eb0099f5');
  assert.equal(item.stem, '请求 [[甲]] 到达。');
  assert.equal(item.referenceNote, '[[甲]] 和 [[丙]]');
  assert.deepEqual(item.knowledgeLinks, ['甲', '乙', '丙']);
  assert.deepEqual(item.payload.subQuestions, [
    { id: 'sub_1', prompt: '谁先？', answer: '甲' },
    { id: 'sub_2', prompt: '谁后？', answer: '[[乙]]' },
  ]);
  assert.equal(item.defaultInFsrs, false);
});

test('原题、记录中的换题和独立变式各自保留编号、答案和复习策略', () => {
  const questions = parseMarkdownPracticeFile(
    [
      '---',
      'subject: 线性代数',
      '---',
      '先看矩阵。',
      '## 原题',
      '求秩。',
      '> [!note]',
      '> 随后换题为 求行列式。用户答 2。',
      '## 练习',
      '### 第一小题',
      '题目：求迹。用户答 3。',
      '',
      '参考步骤。',
      '## 作答记录',
      '要复习 [[消元]]。',
    ].join('\n'),
    'check/期末｜矩阵.md',
  );
  assert.deepEqual(
    questions.map((q) => [q.id, q.lineNo, q.correctAnswer, q.defaultInFsrs]),
    [
      ['q_6bdf94129dfc', 5, '先看矩阵。', true],
      ['q_c2f725cf99ba', 5, '2', false],
      ['q_f9f1f7b29104', 10, '参考步骤。', false],
    ],
  );
  const [primary, embedded, variant] = questions;
  assert.match(primary.priorRecord, /要复习/);
  assert.equal(embedded.priorRecord, '用户答 2。');
  assert.equal(variant.section, '第一小题');
  assert.equal(variant.priorRecord, '用户答 3。');
  for (const q of questions) assert.deepEqual(q.knowledgeLinks, ['消元']);
});

test('代码围栏里的分隔符和标题保留在多行答案中，文件末尾仍能收题', () => {
  const questions = parseMarkdownPracticeFile(
    [
      '## 代码',
      '给出示例',
      '?',
      '~~~ts',
      '## 原题',
      'x::y',
      '',
      '> 代码',
      '~~~',
      '> 参考 [[示例]]',
    ].join('\n'),
    'check/代码.md',
  );
  assert.equal(questions.length, 1);
  const [item] = questions;
  assert.equal(item.correctAnswer, '~~~ts\n## 原题\nx::y\n\n> 代码\n~~~');
  assert.equal(item.referenceNote, '参考 [[示例]]');
  assert.equal(item.lineNo, 2);
});

test('填空章节仍先判断题型，代码补空、输出和带单位的答案分别解析', () => {
  const [cloze, output, judge, length, code] = parseMarkdownPracticeFile(
    [
      '## 填空',
      '补全：[1] + [2]::[2]: `b`, [1]: `a`',
      '写出输出：`x + 1`::`2`（加一）',
      '【判断】____ 表示空缺（ ）::对',
      '长度 ____::20（mm）',
      '## 代码',
      '写出 ____::示例',
    ].join('\n'),
    'check/题型.md',
  );
  assert.equal(cloze.payload.variant, 'code');
  assert.equal(cloze.payload.inlineMode, true);
  assert.deepEqual(
    cloze.payload.slots.map((slot) => slot.expected),
    ['a', 'b'],
  );
  assert.equal(output.payload.variant, 'output');
  assert.equal(output.correctAnswer, '2');
  assert.equal(output.explanation, '加一');
  assert.equal(judge.kind, 'judge');
  assert.deepEqual(length.payload.expectedBlanks, ['20（mm）']);
  assert.equal(code.kind, 'qa');
  assert.equal(code.payload.preferredWorkspace, 'code');
});

test('未闭合的表格不产生题目，也不吞掉此前的卡片', () => {
  const questions = parseMarkdownPracticeFile(
    [
      '栈的访问顺序::后进先出',
      '```fill:table',
      'stem: 操作',
      'headers: 名称',
      'row: [push]',
      '忽略::忽略',
    ].join('\n'),
    'check/栈.md',
  );
  assert.deepEqual(
    questions.map((q) => q.stem),
    ['栈的访问顺序'],
  );
});
