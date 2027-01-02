import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { get } from 'node:http';
import { createInterface } from 'node:readline';
import { describe, test } from 'node:test';
import { createPracticeService } from './practice/handler.mjs';
import { createIllustrations } from './practice/illustrations.mjs';
import { startWorkbench } from './testing/http.mjs';

const os = 'mock_408_os_choice_state';
const green = 'mock_m1_qa_green';
const target = { source: 'mock', questionId: os };
const diagram = {
  title: '一次 I/O 的前后',
  frames: ['等待读取', '数据到达'].map((label, i) => ({
    label,
    caption: i ? '可调度' : '等待中',
    marks: [{ kind: 'text', x: 80 + i * 100, y: 100, text: label }],
  })),
};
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

describe('illustrations endpoints', { concurrency: true }, () => {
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

  test(
    '图解不接受外部资源、非法坐标、无效题目或跨站写入',
    { concurrency: true },
    async (t) => {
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
    },
  );

  test(
    '当前核对的题目只在视图连接期间、在对应题库可见，移除图解时推送空值',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const reviewing = (source = 'mock') =>
        post(base, 'agent/list_questions', { source, scope: 'reviewing' });
      assert.equal((await reviewing()).total, 0);
      const request = get(
        base + '/api/practice/illustration?' + new URLSearchParams(target),
      );
      const [response] = await once(request, 'response');
      assert.match(response.headers['content-type'], /event-stream/);
      const lines = createInterface({ input: response })[
        Symbol.asyncIterator
      ]();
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
    },
  );

  test(
    '图解订阅在断开 socket、背压关闭或写入失败时不会抛出未捕获异常',
    { concurrency: true },
    async () => {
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
        revision: (
          await illustrations.call('get_illustration', { target: 'home' })
        ).revision,
      });
      assert.equal(failingRes.destroyed, true);
    },
  );

  test(
    '临时图解页独立于首页与题目，支持 SSE 推送、DELETE 关闭与本机边界',
    { concurrency: true },
    async (t) => {
      const { base, vaultDir, mockStatePath } = await startWorkbench(t);
      const tempTarget = { pageId: 'linear-eigen' };
      const put = (args, status) =>
        post(base, 'agent/set_illustration', args, status);
      const read = (target) => post(base, 'agent/get_illustration', { target });
      const reviewing = () =>
        post(base, 'agent/list_questions', {
          source: 'mock',
          scope: 'reviewing',
        });

      // Open SSE stream for the temporary page.
      const request = get(
        base + '/api/practice/illustration?' + new URLSearchParams(tempTarget),
      );
      const [response] = await once(request, 'response');
      assert.equal(response.statusCode, 200);
      assert.match(response.headers['content-type'], /event-stream/);
      const lines = createInterface({ input: response })[
        Symbol.asyncIterator
      ]();
      try {
        async function next() {
          for (;;) {
            const { value, done } = await lines.next();
            assert.ok(!done, '临时图解连接提前关闭');
            if (value.startsWith('data: ')) return JSON.parse(value.slice(6));
          }
        }
        assert.deepEqual(await next(), { revision: null, diagram: null });
        assert.equal((await reviewing()).total, 0);

        // Writing to temp page leaves home untouched and survives mock reset.
        const { revision } = await put({ target: tempTarget, diagram });
        assert.deepEqual(await next(), { revision, diagram });
        assert.equal((await read('home')).diagram, null);
        await post(base, 'mock/reset', {});
        assert.deepEqual(await read(tempTarget), { revision, diagram });

        // Stale revision rejected, matching revision updates in place.
        await put({ target: tempTarget, diagram, revision: 'stale' }, 400);
        const updated = await put({
          target: tempTarget,
          diagram: { ...diagram, title: '特征空间' },
          revision,
        });
        await put({ target: tempTarget, diagram, revision }, 409);
        assert.equal((await next()).diagram.title, '特征空间');

        // Invalid pageIds and cross-origin DELETE are rejected.
        await put({ target: { pageId: '../bad' }, diagram }, 400);
        const badDelete = await fetch(
          base + '/api/practice/illustration?pageId=../bad',
          { method: 'DELETE', headers: { origin: base } },
        );
        assert.equal(badDelete.status, 400);
        const crossOriginDelete = await fetch(
          base + '/api/practice/illustration?pageId=linear-eigen',
          { method: 'DELETE', headers: { origin: 'https://example.org' } },
        );
        assert.equal(crossOriginDelete.status, 403);

        // Valid DELETE removes the temp page and broadcasts null.
        const del = await fetch(
          base + '/api/practice/illustration?pageId=linear-eigen',
          { method: 'DELETE', headers: { origin: base } },
        );
        assert.equal(del.status, 200);
        assert.deepEqual(await del.json(), { revision: null });
        assert.deepEqual(await next(), { revision: null, diagram: null });
        assert.deepEqual(await read(tempTarget), {
          revision: null,
          diagram: null,
        });
        assert.equal((await read(tempTarget)).revision, null);
        assert.equal(updated.revision !== revision, true);
      } finally {
        response.destroy();
      }

      for (const badQuery of [
        '?pageId=../bad',
        '?pageId=ok&extra=1',
        '?pageId=',
      ]) {
        const bad = await fetch(base + '/api/practice/illustration' + badQuery);
        assert.equal(bad.status, 204);
      }

      // LAN (non-loopback) clients cannot subscribe to or delete temp pages.
      const service = createPracticeService({
        vaultDir,
        mockStatePath,
        watchVault: false,
      });
      t.after(() => service.close());
      function callService(method, rawUrl, remoteAddress) {
        let status = 0;
        let body = '';
        const req = {
          method,
          headers: { host: '127.0.0.1:5188', origin: 'http://127.0.0.1:5188' },
          socket: { remoteAddress, localPort: 5188 },
        };
        const res = {
          writeHead(code) {
            status = code;
            return res;
          },
          end(chunk) {
            if (chunk) body += String(chunk);
          },
        };
        const parsed = new URL(rawUrl, 'http://127.0.0.1:5188');
        return service.handle(req, res, parsed).then(() => ({ status, body }));
      }
      const lanSse = await callService(
        'GET',
        '/api/practice/illustration?pageId=linear-eigen',
        '192.168.1.20',
      );
      assert.equal(lanSse.status, 204);
      const lanDelete = await callService(
        'DELETE',
        '/api/practice/illustration?pageId=linear-eigen',
        '192.168.1.20',
      );
      assert.equal(lanDelete.status, 403);
    },
  );

  test('支持 parametric 连续数学/矩阵变换模式与 graph 状态机模式校验，拒绝不安全表达式与非法图引用', async (t) => {
    const { base } = await startWorkbench(t);
    const put = (args, status = 200) =>
      post(base, 'agent/set_illustration', args, status);
    const read = (target) => post(base, 'agent/get_illustration', { target });

    const parametricDiagram = {
      mode: 'parametric',
      title: '2x2 线性变换与特征方向',
      tex: 'A = \\begin{pmatrix} a & b \\\\ 0 & 1 \\end{pmatrix}',
      viewport: {
        xMin: -4,
        xMax: 4,
        yMin: -3,
        yMax: 3,
        grid: true,
        axes: true,
      },
      params: [
        {
          name: 'a',
          label: '缩放 a',
          min: -2,
          max: 3,
          step: 0.1,
          initial: 1.5,
        },
        {
          name: 'b',
          label: '错切 b',
          min: -2,
          max: 2,
          step: 0.1,
          initial: 0.5,
        },
      ],
      plots: [
        {
          fn: 'sin(a * x) + b',
          label: '正弦波',
          color: 'blue',
          tex: 'y = \\sin(ax)+b',
        },
        {
          parametric: ['cos(t)', 'sin(t)', 0, 6.283],
          label: '单位圆',
          color: 'muted',
          dashed: true,
        },
      ],
      vectors: [{ from: [0, 0], to: ['a', 'b'], label: 'v', color: 'orange' }],
      points: [{ x: 'a', y: 'b', label: 'P', color: 'green' }],
      matrix2d: {
        entries: [
          ['a', 'b'],
          [0, 1],
        ],
        showGrid: true,
        showBasis: true,
        showEigenvectors: true,
      },
      caption: '拖动 a 与 b 观察基向量、面积缩放与特征方向变化。',
    };
    const r1 = await put({ target: 'home', diagram: parametricDiagram });
    assert.ok(r1.revision);
    assert.deepEqual((await read('home')).diagram, parametricDiagram);

    const graphDiagram = {
      mode: 'graph',
      title: 'TCP 三次握手',
      layout: 'auto',
      graph: {
        nodes: [
          { id: 'closed', label: 'CLOSED', state: 'muted' },
          { id: 'syn_sent', label: 'SYN_SENT' },
          { id: 'established', label: 'ESTABLISHED', state: 'success' },
        ],
        edges: [
          { from: 'closed', to: 'syn_sent', label: 'SYN' },
          { from: 'syn_sent', to: 'established', label: 'ACK', active: true },
        ],
      },
      steps: [
        {
          label: '发送 SYN',
          caption: '客户端发送连接请求进入 SYN_SENT。',
          nodeStates: { closed: 'visited', syn_sent: 'active' },
          activeEdges: ['closed->syn_sent'],
        },
        {
          label: '建立连接',
          caption: '收到 SYN+ACK 并回复 ACK 后进入 ESTABLISHED。',
          nodeStates: {
            closed: 'visited',
            syn_sent: 'visited',
            established: 'success',
          },
          activeEdges: ['syn_sent->established'],
        },
      ],
    };
    const r2 = await put({
      target: 'home',
      revision: r1.revision,
      diagram: graphDiagram,
    });
    assert.ok(r2.revision);
    assert.deepEqual((await read('home')).diagram, graphDiagram);

    // Reject unsafe identifiers, undeclared vars, invalid param ranges, empty visual, bad graph edges.
    for (const invalid of [
      {
        mode: 'parametric',
        title: '注入尝试',
        plots: [{ fn: 'eval("1+1")' }],
      },
      {
        mode: 'parametric',
        title: '未声明变量',
        plots: [{ fn: 'k * x' }],
      },
      {
        mode: 'parametric',
        title: '空图形',
      },
      {
        mode: 'parametric',
        title: '参数区间倒挂',
        params: [
          { name: 'a', label: 'a', min: 2, max: 1, step: 0.1, initial: 1.5 },
        ],
        plots: [{ fn: 'a * x' }],
      },
      {
        mode: 'parametric',
        title: '保留名参数',
        params: [
          {
            name: 'sin',
            label: 'sin',
            min: 0,
            max: 1,
            step: 0.1,
            initial: 0.5,
          },
        ],
        plots: [{ fn: 'x' }],
      },
      {
        mode: 'graph',
        title: '悬空边',
        graph: {
          nodes: [{ id: 'a', label: 'A' }],
          edges: [{ from: 'a', to: 'missing' }],
        },
      },
      {
        mode: 'graph',
        title: '重复节点',
        graph: {
          nodes: [
            { id: 'a', label: 'A' },
            { id: 'a', label: 'A2' },
          ],
          edges: [],
        },
      },
    ]) {
      await put(
        { target: 'home', revision: r2.revision, diagram: invalid },
        400,
      );
    }
  });

  test('图解支持 persistPath 持久化重载，clear(mock) 清空模拟图解、上下文与提案并保留 home', async (t) => {
    const fs = await import('node:fs');
    const osMod = await import('node:os');
    const path = await import('node:path');
    const tmpDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'workbench-ill-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const persistPath = path.join(tmpDir, 'illustrations.json');
    const proposalsPersistPath = path.join(tmpDir, 'proposals.json');

    const bank = {
      questions: [
        {
          id: 'q1',
          subject: '数学',
          deck: '多元微积分',
          kind: 'qa',
          stem: '验证原点奇点',
          correctAnswer: '-2pi',
          explanation: '挖洞法',
          payload: {},
          knowledgeLinks: ['格林公式'],
        },
      ],
      questionsById: new Map(),
      progress: {
        q1: {
          mistakeActive: true,
          attempts: [
            {
              id: 'att_1',
              outcome: 'wrong',
              usedHint: true,
              mistakeReasons: ['条件遗漏'],
              note: '忘记检查原点是否在区域内',
              timestamp: '2027-01-01T10:00:00.000Z',
            },
          ],
        },
      },
    };
    bank.questionsById.set('q1', bank.questions[0]);

    const ill1 = createIllustrations(() => bank, {
      persistPath,
      proposalsPersistPath,
    });
    const homeRes = await ill1.call('set_illustration', {
      target: 'home',
      diagram,
    });
    const qRes = await ill1.call('set_illustration', {
      target: { source: 'mock', questionId: 'q1' },
      diagram,
    });
    const pageRes = await ill1.call('set_illustration', {
      target: { pageId: 'eigen' },
      diagram,
    });

    // Push study context and submit proposal
    ill1.updateStudyContext({
      source: 'mock',
      view: 'practice',
      questionId: 'q1',
      phase: 'reviewing',
      book: {
        title: 'Linear Algebra Done Right',
        bookKey: '/Users/reha/books/ladr.pdf',
        page: 42,
        totalPages: 340,
        selectedText:
          'Every operator on a finite-dimensional complex vector space has an eigenvalue.',
      },
    });
    const proposed = await ill1.call('propose_learning_unit', {
      source: 'mock',
      kind: 'learning_unit',
      title: '格林公式奇点检查',
      mentalModel: '先查定义域奇点再决定是否挖洞。',
      confidence: 'high',
    });
    assert.equal(proposed.proposal.status, 'pending');

    // Verify get_question with includeContext: false (default) vs true
    const qDefault = await ill1.call('get_question', {
      source: 'mock',
      questionId: 'q1',
    });
    assert.equal(qDefault.context, undefined);
    assert.doesNotMatch(JSON.stringify(qDefault), /忘记检查原点/);

    const qWithCtx = await ill1.call('get_question', {
      source: 'mock',
      questionId: 'q1',
      includeContext: true,
    });
    assert.deepEqual(qWithCtx.context.mistakeReasons, ['条件遗漏']);
    assert.deepEqual(qWithCtx.context.recentNotes, [
      '忘记检查原点是否在区域内',
    ]);
    assert.equal(qWithCtx.context.relatedMistakeCluster[0].link, '格林公式');

    // Verify get_study_context returns active question, sanitized bookKey, recent notes, clusters, pending proposals
    const ctx = await ill1.call('get_study_context', { source: 'mock' });
    assert.equal(ctx.activeView, 'practice');
    assert.equal(ctx.activeQuestion.id, 'q1');
    assert.equal(ctx.activeQuestion.phase, 'reviewing');
    assert.deepEqual(ctx.activeQuestion.mistakeReasons, ['条件遗漏']);
    assert.equal(ctx.activeBook.title, 'Linear Algebra Done Right');
    assert.equal(ctx.activeBook.page, 42);
    assert.doesNotMatch(ctx.activeBook.bookKey, /^\/Users/);
    assert.equal(ctx.mistakeClusters.byReason[0].reason, '条件遗漏');
    assert.equal(ctx.pendingProposalCount, 1);

    // Restart simulation: reload from persistPath & proposalsPersistPath
    const ill2 = createIllustrations(() => bank, {
      persistPath,
      proposalsPersistPath,
    });
    assert.equal(
      (await ill2.call('get_illustration', { target: 'home' })).revision,
      homeRes.revision,
    );
    assert.equal(
      (
        await ill2.call('get_illustration', {
          target: { source: 'mock', questionId: 'q1' },
        })
      ).revision,
      qRes.revision,
    );
    assert.equal(
      (await ill2.call('get_illustration', { target: { pageId: 'eigen' } }))
        .revision,
      pageRes.revision,
    );
    assert.equal(
      (await ill2.call('list_proposals', { source: 'mock', status: 'pending' }))
        .pendingCount,
      1,
    );

    // clear('mock') clears mock question diagram, study context, and mock proposals, keeping home and page
    ill2.clear('mock');
    assert.equal(
      (
        await ill2.call('get_illustration', {
          target: { source: 'mock', questionId: 'q1' },
        })
      ).diagram,
      null,
    );
    assert.equal(
      (await ill2.call('get_illustration', { target: 'home' })).revision,
      homeRes.revision,
    );
    assert.equal(
      (await ill2.call('get_illustration', { target: { pageId: 'eigen' } }))
        .revision,
      pageRes.revision,
    );
    assert.equal(
      (await ill2.call('list_proposals', { source: 'mock', status: 'all' }))
        .total,
      0,
    );

    // Invalid study context updates rejected with 400
    assert.throws(
      () => ill2.updateStudyContext(null),
      (err) => err.status === 400,
    );
    assert.throws(
      () => ill2.updateStudyContext({ view: 'invalid' }),
      (err) => err.status === 400,
    );
    assert.throws(
      () => ill2.updateStudyContext({ phase: 'invalid' }),
      (err) => err.status === 400,
    );
    assert.throws(
      () => ill2.updateStudyContext({ questionId: 123 }),
      (err) => err.status === 400,
    );
    assert.throws(
      () => ill2.getStudyContext('invalid'),
      (err) => err.status === 400,
    );
  });
});
