import assert from 'node:assert/strict';
import test from 'node:test';
import {
  englishToday,
  normalizeToday,
  probeProject,
  projectState,
} from './projects.mjs';

const root = 'http://127.0.0.1:4321/';
const today = (pending, completed, total) => ({
  review_count: pending,
  new_item_count: 2,
  review_item_count: 8,
  overdue_review_count: 1,
  plan_progress: { today_items: { completed, total } },
});

for (const [pending, completed, total, percent, nextAction] of [
  [0, 0, 0, 0, '安排学习计划'],
  [0, 10, 10, 100, '查看今日成果'],
  [0, 2, 3, 67, '安排学习计划'],
  [1, 1, 1, 100, '继续今日练习'],
  [1, 1, 8, 13, '继续今日练习'],
]) {
  test(`英语计划 ${completed}/${total}，待练 ${pending} 时可以${nextAction}`, () => {
    assert.deepEqual(normalizeToday(today(pending, completed, total)), {
      pending,
      completed,
      total,
      percent,
      nextAction,
      newCount: 2,
      reviewCount: 8,
      overdue: 1,
      skills: [],
    });
  });
}

test('拒绝缺失、超额或无效的任务计数，不把损坏的计划显示成零进度', () => {
  const valid = today(0, 0, 0);
  const invalid = [null, {}, { ...valid, plan_progress: {} }, today(1, 2, 1)];
  for (const n of [-1, 0.5, '1', null, undefined, 2 ** 53]) {
    for (const key of [
      'review_count',
      'new_item_count',
      'review_item_count',
      'overdue_review_count',
    ])
      invalid.push({ ...valid, [key]: n });
    invalid.push(today(0, n, 2), today(0, 0, n));
  }
  for (const input of invalid)
    assert.throws(
      () => normalizeToday(input),
      /数据格式不匹配/,
      JSON.stringify(input),
    );
});

test('只显示有效的正整数技能数，课程卡不替代待练数', () => {
  const result = normalizeToday({
    ...today(0, 0, 0),
    skill_counts: {
      usage: 3,
      spelling: 0,
      speaking: -1,
      listening: '2',
      reading: 0.5,
      course: 7,
    },
    course_tasks: { pending_card_count: 1 },
  });
  assert.deepEqual(result.skills, [
    { key: 'usage', label: '使用', count: 3 },
    { key: 'course', label: '课程卡', count: 1 },
  ]);
  assert.equal(result.pending, 0);
});

function response(body, type = 'text/html', status = 200) {
  return new Response(body, { status, headers: { 'content-type': type } });
}

test('按 HTML 标题识别三种项目和别名，忽略换行、空白及标签大小写', async (t) => {
  let html;
  let type = 'text/html';
  t.mock.method(globalThis, 'fetch', async () => response(html, type));
  for (const [id, title] of [
    ['math', '纸上  数学作答'],
    ['math', '纸上数学作答'],
    ['computer', '软件开发基础课'],
    ['english', '英语学习工作台'],
    ['english', '词汇内化'],
  ]) {
    html = '<TITLE lang="zh">  \n' + title + '  </TITLE>';
    const state = await probeProject(id, root);
    assert.deepEqual(state, {
      status: 'available',
      detectedTitle: title.replace('  ', ' '),
      message: '项目正在运行。',
    });
  }
  assert.match((await probeProject('math', root)).message, /另一个学习项目/);
  type = 'text/plain';
  assert.match((await probeProject('english', root)).message, /未识别/);
  type = 'text/html';
  html = '<titleExtra>词汇内化</title><h1>词汇内化</h1>';
  assert.equal((await probeProject('english', root)).detectedTitle, '');
  html = '<title>' + '长'.repeat(125) + '</title><title>词汇内化</title>';
  const state = await probeProject('english', root);
  assert.equal(state.detectedTitle, '长'.repeat(120));
  assert.match(state.message, /未识别/);
});

test('项目未配置时不请求外部服务，非英语项目不请求任务', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => response(''));
  const empty = await projectState('english', { url: '', apiUrl: '' });
  assert.deepEqual(empty.availability, {
    status: 'unconfigured',
    message: '填写项目运行网址后即可连接。',
  });
  assert.deepEqual(empty.today, {
    status: 'unconfigured',
    message: '填写英语 API 服务地址以读取今日任务。',
    data: null,
  });
  assert.equal(fetch.mock.callCount(), 0);
  const math = await projectState('math', { url: root, apiUrl: root });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(math.today, null);
  assert.equal(math.id, 'math');
  assert.equal(math.url, root);
  assert.ok(Number.isFinite(Date.parse(math.checkedAt)));
});

test('拒绝跳转和异常响应，API 故障不能生成虚假进度', async (t) => {
  let reply;
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply());
  for (const [factory, reason] of [
    [() => response('', 'text/html', 300), /重定向/],
    [() => response('', 'text/html', 399), /重定向/],
    [() => response(null, 'text/html', 400), /HTTP 400/],
    [() => response('{}'), /没有返回英语任务数据/],
    [() => response('{', 'application/json'), /未返回有效数据/],
    [() => response('{}', 'application/json'), /格式不匹配/],
    [
      () => {
        throw new TypeError('fetch failed');
      },
      /无法连接/,
    ],
    [
      () => {
        throw new DOMException('timeout', 'AbortError');
      },
      /连接超时/,
    ],
  ]) {
    reply = factory;
    const result = await englishToday(root);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.data, null);
    assert.match(result.message, reason);
  }
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, root + 'api/practice/today?include_tasks=false');
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers.accept, 'text/html, application/json');
  assert.ok(options.signal instanceof AbortSignal);
});

test('响应限制按字节计算，正好达到上限时允许读取', async (t) => {
  let body;
  const fetch = t.mock.method(globalThis, 'fetch', async (url) =>
    response(body, url === root ? 'text/html' : 'application/json'),
  );
  body = '<title>词汇内化</title>';
  body += ' '.repeat(512000 - Buffer.byteLength(body));
  assert.equal((await probeProject('english', root)).status, 'available');
  body += 'x';
  assert.deepEqual(await probeProject('english', root), {
    status: 'offline',
    message: '服务响应超过大小限制。',
  });
  assert.ok(fetch.mock.calls.at(-1).arguments[1].signal.aborted);
  body = JSON.stringify(today(0, 10, 10)).padEnd(256000);
  const result = await englishToday(root);
  assert.equal(result.status, 'available');
  assert.equal(result.message, '今日任务已同步。');
  assert.equal(result.data.percent, 100);
  body += ' ';
  assert.match((await englishToday(root)).message, /大小限制/);
});

test('网址不合规时在发出项目和 API 请求前就报错', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => response(''));
  assert.match((await englishToday(root + 'sub/')).message, /只需主机和端口/);
  assert.match(
    (await probeProject('math', 'https://example.org/')).message,
    /本机网址/,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('页面和任务各自超时，先完成的请求不再触发中止', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === root + 'ready') return response('<title>词汇内化</title>');
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    });
  });
  const completed = await probeProject('english', root + 'ready');
  assert.equal(completed.status, 'available');
  const pending = projectState('english', { url: root, apiUrl: root });
  const [finished, page, api] = fetch.mock.calls.map(
    (c) => c.arguments[1].signal,
  );
  t.mock.timers.tick(3999);
  assert.ok(!page.aborted);
  t.mock.timers.tick(1);
  assert.ok(page.aborted);
  t.mock.timers.tick(10999);
  assert.ok(!api.aborted);
  t.mock.timers.tick(1);
  assert.ok(api.aborted);
  assert.ok(!finished.aborted);
  const state = await pending;
  assert.match(state.availability.message, /连接超时/);
  assert.match(state.today.message, /连接超时/);
});
