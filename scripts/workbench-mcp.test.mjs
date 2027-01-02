import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { startWorkbench } from '../server/testing/http.mjs';

async function connect(t, base) {
  const child = spawn(process.execPath, ['scripts/workbench-mcp.mjs'], {
    env: {
      ...process.env,
      WORKBENCH_PORT: new URL(base).port,
      WORKBENCH_AGENT_VAULT: '0',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  function send(message) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  async function request(method, params = {}) {
    send({ id: ++id, method, params });
    const { value, done } = await lines.next();
    assert.ok(!done, 'MCP 进程意外退出');
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    assert.ok(!reply.error, JSON.stringify(reply.error));
    return reply.result;
  }
  await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0' },
  });
  send({ method: 'notifications/initialized' });
  return request;
}

test(
  '外部客户端可发现并调用所有 MCP 工具，只开放模拟库，无代答工具',
  { timeout: 15000 },
  async (t) => {
    const { base } = await startWorkbench(t);
    const request = await connect(t, base);
    const listed = (await request('tools/list')).tools;
    assert.deepEqual(listed.map((t) => t.name).sort(), [
      'workbench_get_illustration',
      'workbench_get_question',
      'workbench_get_study_context',
      'workbench_list_proposals',
      'workbench_list_questions',
      'workbench_navigate',
      'workbench_propose_learning_unit',
      'workbench_set_illustration',
    ]);
    assert.deepEqual(
      listed
        .filter((t) => !t.annotations.readOnlyHint)
        .map((t) => t.name)
        .sort(),
      [
        'workbench_navigate',
        'workbench_propose_learning_unit',
        'workbench_set_illustration',
      ],
    );
    assert.deepEqual(
      listed
        .filter((t) => t.annotations.destructiveHint)
        .map((t) => t.name)
        .sort(),
      ['workbench_set_illustration'],
    );
    const call = (name, args) =>
      request('tools/call', {
        name: 'workbench_' + name,
        arguments: name.endsWith('_illustration')
          ? args
          : { source: 'mock', ...args },
      });
    const questions = await call('list_questions', {
      query: '格林公式',
      scope: 'mistakes',
    });
    const questionId = questions.structuredContent.items[0].id;
    assert.match(
      (await call('get_question', { questionId })).structuredContent.stem,
      /正向椭圆/,
    );
    const target = { source: 'mock', questionId };
    const diagram = {
      title: '原点',
      frames: ['原区域', '挖洞后'].map((label, i) => ({
        label,
        caption: label,
        marks: [
          { kind: 'ellipse', x: 100, y: 100, rx: 5 + i * 20, ry: 5 + i * 20 },
        ],
      })),
    };
    const result = await call('set_illustration', { target, diagram });
    assert.ok(result.structuredContent.revision);
    assert.deepEqual(
      (await call('get_illustration', { target })).structuredContent.diagram,
      diagram,
    );
    for (const name of ['get_illustration', 'set_illustration']) {
      const blocked = await call(name, {
        target: { ...target, source: 'vault' },
        ...(name === 'set_illustration' ? { diagram } : {}),
      });
      assert.equal(blocked.isError, true);
      assert.match(blocked.content[0].text, /WORKBENCH_AGENT_VAULT/);
    }
    assert.equal(
      (await call('list_questions', { source: 'vault' })).isError,
      true,
    );
    assert.equal(
      (await call('get_question', { questionId: 'unknown' })).isError,
      true,
    );
    const navOk = await request('tools/call', {
      name: 'workbench_navigate',
      arguments: {
        view: 'practice',
        source: 'mock',
        roadmapId: 'linear-algebra',
      },
    });
    assert.ok(!navOk.isError);
    assert.equal(navOk.structuredContent.viewers, 0);
    assert.ok(navOk.structuredContent.commandId);
    const navBlocked = await request('tools/call', {
      name: 'workbench_navigate',
      arguments: { view: 'practice', source: 'vault' },
    });
    assert.equal(navBlocked.isError, true);
    assert.match(navBlocked.content[0].text, /WORKBENCH_AGENT_VAULT/);

    const pageTarget = { pageId: 'linear-eigen' };
    const pageSet = await call('set_illustration', {
      target: pageTarget,
      diagram,
    });
    assert.ok(!pageSet.isError);
    assert.ok(pageSet.structuredContent.revision);
    assert.deepEqual(
      (await call('get_illustration', { target: pageTarget })).structuredContent
        .diagram,
      diagram,
    );
    const navPage = await request('tools/call', {
      name: 'workbench_navigate',
      arguments: { view: 'illustration', pageId: 'linear-eigen' },
    });
    assert.ok(!navPage.isError);
    assert.equal(navPage.structuredContent.viewers, 0);
    const navPageMissing = await request('tools/call', {
      name: 'workbench_navigate',
      arguments: { view: 'illustration' },
    });
    assert.equal(navPageMissing.isError, true);

    // New V2 tools: get_study_context, propose_learning_unit, list_proposals & vault isolation
    const studyCtx = await call('get_study_context', {});
    assert.ok(!studyCtx.isError);
    assert.equal(studyCtx.structuredContent.source, 'mock');
    assert.ok(
      Array.isArray(studyCtx.structuredContent.mistakeClusters.byReason),
    );

    const blockedCtx = await call('get_study_context', { source: 'vault' });
    assert.equal(blockedCtx.isError, true);
    assert.match(blockedCtx.content[0].text, /WORKBENCH_AGENT_VAULT/);

    const proposed = await call('propose_learning_unit', {
      kind: 'learning_unit',
      title: '格林公式奇点挖洞',
      subject: '数学',
      deck: '多元微积分',
      mentalModel: '闭曲线包围原点奇点时须挖去小圆并注意内边界定向。',
      triggerSignals: ['分母含 x^2+y^2'],
      preconditions: ['区域内偏导连续'],
      recommendedStrategy: 'fsrs',
      confidence: 'high',
      draftQuestions: [
        {
          kind: 'judge',
          role: 'counterexample',
          stem: '包围奇点时只要偏导相等积分就一定为 0',
          correctAnswer: '错',
        },
      ],
    });
    assert.ok(!proposed.isError);
    assert.equal(proposed.structuredContent.proposal.status, 'pending');

    const listedProposals = await call('list_proposals', { status: 'pending' });
    assert.ok(!listedProposals.isError);
    assert.equal(listedProposals.structuredContent.pendingCount, 1);
    assert.equal(
      listedProposals.structuredContent.items[0].title,
      '格林公式奇点挖洞',
    );

    const blockedProposal = await call('propose_learning_unit', {
      source: 'vault',
      kind: 'learning_unit',
      title: '越权测试',
      mentalModel: 'm',
    });
    assert.equal(blockedProposal.isError, true);
    assert.match(blockedProposal.content[0].text, /WORKBENCH_AGENT_VAULT/);

    // Parametric diagram via set_illustration
    const paramSet = await call('set_illustration', {
      target: { pageId: 'param-wave' },
      diagram: {
        mode: 'parametric',
        title: '正弦波调参',
        params: [
          { name: 'a', label: '频率 a', min: 1, max: 5, step: 0.5, initial: 2 },
        ],
        plots: [{ fn: 'sin(a * x)', color: 'blue' }],
      },
    });
    assert.ok(!paramSet.isError);
    assert.ok(paramSet.structuredContent.revision);
  },
);
