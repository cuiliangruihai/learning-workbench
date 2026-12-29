import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { get } from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { createIllustrations } from './practice/illustrations.mjs';
import { startWorkbench } from './testing/http.mjs';

const os = 'mock_408_os_choice_state';
const green = 'mock_m1_qa_green';
async function post(base, path, body, status = 200, origin = base) {
  const response = await fetch(base + '/api/practice/' + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result).slice(0, 200));
  return result;
}

test('外部 Agent 按错题、关键词和分页浏览，明确选题后才取得题目详情', async (t) => {
  const { base } = await startWorkbench(t);
  const page = await post(base, 'agent/list_questions', {
    source: 'mock',
    scope: 'mistakes',
    limit: 1,
  });
  assert.equal(page.total, 3);
  assert.equal(page.items.length, 1);
  assert.equal(page.nextOffset, 1);
  assert.equal(page.items[0].id, green);
  const next = await post(base, 'agent/list_questions', {
    source: 'mock',
    scope: 'mistakes',
    offset: page.nextOffset,
  });
  assert.equal(next.items.length, 2);
  assert.equal(next.nextOffset, null);
  const matches = await post(base, 'agent/list_questions', {
    source: 'mock',
    query: '格林公式',
    scope: 'unattempted',
  });
  assert.ok(matches.items.some((q) => q.id === 'mock_m1_qa_green_transfer'));
  const detail = await post(base, 'agent/get_question', {
    source: 'mock',
    questionId: green,
  });
  assert.match(detail.stem, /正向椭圆/);
  assert.match(detail.correctAnswer, /格林公式/);
  assert.equal(detail.attempts[0].outcome, 'partial');
  assert.doesNotMatch(
    JSON.stringify([page, detail]),
    /sourcePath|userAnswer|sketchDataUrl|inkSnapshot|mock_att|忘了原点|反思|vaultDir/,
  );
});

const target = { source: 'mock', questionId: os };
const diagram = {
  title: '一次 I/O 的前后',
  frames: ['等待读取', '数据到达'].map((label, i) => ({
    label,
    caption: i ? '可调度' : '等待中',
    marks: [{ kind: 'text', x: 80 + i * 100, y: 100, text: label }],
  })),
};

test('图解可以按题插入、更新和移除，首页独立，旧版本不能覆盖新内容', async (t) => {
  const { base } = await startWorkbench(t);
  const put = (args, status) =>
    post(base, 'agent/set_illustration', args, status);
  const read = (target) => post(base, 'agent/get_illustration', { target });
  assert.deepEqual(await read(target), { revision: null, diagram: null });
  const { revision } = await put({ target, diagram });
  assert.ok(revision);
  assert.deepEqual(await read(target), { revision, diagram });
  assert.equal((await read('home')).diagram, null);
  const current = await put({
    target,
    diagram: { ...diagram, title: 'I/O 完成' },
    revision,
  });
  await put({ target, diagram: null, revision }, 409);
  await put({ target, diagram }, 409);
  assert.equal((await read(target)).diagram.title, 'I/O 完成');
  await put({ target, diagram: null, revision: current.revision });
  assert.equal((await read(target)).diagram, null);
  await put({ target: 'home', diagram });
  await put({ target, diagram });
  await post(base, 'mock/reset', {});
  assert.equal((await read(target)).diagram, null);
  assert.deepEqual((await read('home')).diagram, diagram);
});

test('图解不接受外部资源、非法坐标、无效题目或跨站写入', async (t) => {
  const { base } = await startWorkbench(t);
  for (const invalid of [
    { ...diagram, html: '<script>' },
    { ...diagram, base: [{ kind: 'image', src: 'https://example.org/' }] },
    { ...diagram, base: [{ kind: 'text', x: 999, y: 20, text: 'x' }] },
    { ...diagram, frames: [] },
  ])
    await post(
      base,
      'agent/set_illustration',
      { target, diagram: invalid },
      400,
    );
  await post(
    base,
    'agent/set_illustration',
    { target: { ...target, source: 'vault' }, diagram },
    404,
  );
  await post(
    base,
    'agent/set_illustration',
    { target, diagram },
    403,
    'https://example.org',
  );
  await post(base, 'agent/constructor', {}, 404);
});

test('当前核对的题目只在视图连接期间、在对应题库可见，移除图解时推送空值', async (t) => {
  const { base } = await startWorkbench(t);
  const reviewing = (source = 'mock') =>
    post(base, 'agent/list_questions', { source, scope: 'reviewing' });
  assert.equal((await reviewing()).total, 0);
  const request = get(
    base + '/api/practice/illustration?' + new URLSearchParams(target),
  );
  const [response] = await once(request, 'response');
  assert.match(response.headers['content-type'], /event-stream/);
  const lines = createInterface({ input: response })[Symbol.asyncIterator]();
  try {
    async function next() {
      for (;;) {
        const { value, done } = await lines.next();
        assert.ok(!done, '图解连接提前关闭');
        if (value.startsWith('data: ')) return JSON.parse(value.slice(6));
      }
    }
    assert.equal((await next()).diagram, null);
    assert.deepEqual(
      (await reviewing()).items.map((q) => q.id),
      [os],
    );
    assert.equal((await reviewing('vault')).total, 0);
    const { revision } = await post(base, 'agent/set_illustration', {
      target,
      diagram,
    });
    assert.deepEqual(await next(), { revision, diagram });
    await post(base, 'agent/set_illustration', {
      target,
      diagram: null,
      revision,
    });
    assert.equal((await next()).diagram, null);
  } finally {
    response.destroy();
  }
  await t.waitFor(async () => assert.equal((await reviewing()).total, 0));

  for (const badQuery of [
    '?source=other&questionId=q1',
    '?source=mock&questionId=q1&extra=1',
    '?source=mock&questionId=',
  ]) {
    const bad = await fetch(base + '/api/practice/illustration' + badQuery);
    assert.equal(bad.status, 204);
  }
});

test('图解订阅在断开 socket、背压关闭或写入失败时不会抛出未捕获异常', async () => {
  const illustrations = createIllustrations(() => ({
    questions: [],
    questionsById: new Map(),
    progress: {},
  }));

  // 1. Socket already detached before subscribe runs.
  let detachedEnded = false;
  const detachedRes = {
    socket: null,
    writableEnded: false,
    destroyed: false,
    end() {
      detachedEnded = true;
      this.writableEnded = true;
    },
  };
  assert.doesNotThrow(() =>
    illustrations.subscribe(new URLSearchParams(), detachedRes),
  );
  assert.equal(detachedEnded, true);

  // 2. Backpressured response is evicted on update so subsequent updates never write after end.
  const slowRes = new EventEmitter();
  slowRes.socket = { server: { listening: true } };
  slowRes.writableEnded = false;
  slowRes.destroyed = false;
  slowRes.writableNeedDrain = false;
  slowRes.writes = 0;
  slowRes.writeHead = () => slowRes;
  slowRes.write = () => {
    if (slowRes.writableEnded) {
      throw Object.assign(new Error('write after end'), {
        code: 'ERR_STREAM_WRITE_AFTER_END',
      });
    }
    slowRes.writes += 1;
    return true;
  };
  slowRes.end = () => {
    slowRes.writableEnded = true;
  };
  slowRes.destroy = () => {
    slowRes.destroyed = true;
  };

  illustrations.subscribe(new URLSearchParams(), slowRes);
  assert.equal(slowRes.writes, 1);

  slowRes.writableNeedDrain = true;
  const first = await illustrations.call('set_illustration', {
    target: 'home',
    diagram,
  });
  assert.equal(slowRes.writableEnded, true);

  // Second update must not attempt to write to the already-ended response.
  await illustrations.call('set_illustration', {
    target: 'home',
    diagram: { ...diagram, title: '二次更新' },
    revision: first.revision,
  });
  assert.equal(slowRes.writes, 1);

  // 3. Synchronous write error detaches and destroys viewer safely.
  const failingRes = new EventEmitter();
  failingRes.socket = { server: { listening: true } };
  failingRes.writableEnded = false;
  failingRes.destroyed = false;
  failingRes.writableNeedDrain = false;
  let calls = 0;
  failingRes.writeHead = () => failingRes;
  failingRes.write = () => {
    calls += 1;
    if (calls > 1) throw new Error('broken pipe');
    return true;
  };
  failingRes.end = () => {
    failingRes.writableEnded = true;
  };
  failingRes.destroy = () => {
    failingRes.destroyed = true;
  };
  illustrations.subscribe(new URLSearchParams(), failingRes);
  await illustrations.call('set_illustration', {
    target: 'home',
    diagram: null,
    revision: (await illustrations.call('get_illustration', { target: 'home' }))
      .revision,
  });
  assert.equal(failingRes.destroyed, true);
});
