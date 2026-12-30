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
  '外部客户端可发现并调用四个 MCP 工具，只开放模拟库，无代答工具',
  { timeout: 15000 },
  async (t) => {
    const { base } = await startWorkbench(t);
    const request = await connect(t, base);
    const listed = (await request('tools/list')).tools;
    assert.deepEqual(listed.map((t) => t.name).sort(), [
      'workbench_get_illustration',
      'workbench_get_question',
      'workbench_list_questions',
      'workbench_navigate',
      'workbench_set_illustration',
    ]);
    assert.deepEqual(
      listed
        .filter((t) => !t.annotations.readOnlyHint)
        .map((t) => t.name)
        .sort(),
      ['workbench_navigate', 'workbench_set_illustration'],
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
  },
);
