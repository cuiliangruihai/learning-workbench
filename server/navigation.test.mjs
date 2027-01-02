import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { closeServerStreams } from './practice/event-stream.mjs';
import { createIllustrations } from './practice/illustrations.mjs';
import { createNavigation } from './practice/navigation.mjs';
import { startWorkbench } from './testing/http.mjs';

test('导航与图解共享保活计时器，空闲时减少写入，关闭时及时断开', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const start = t.mock.method(globalThis, 'setInterval');
  const stop = t.mock.method(globalThis, 'clearInterval');
  const server = { listening: true };
  function response() {
    return Object.assign(new EventEmitter(), {
      socket: { server },
      writeHead() {},
      write: t.mock.fn(),
      end: t.mock.fn(),
    });
  }
  const navigation = createNavigation();
  const illustrations = createIllustrations();
  const nav = response();
  const home = response();
  navigation.subscribe(nav);
  illustrations.subscribe(new URLSearchParams(), home);
  assert.equal(start.mock.callCount(), 1);
  t.mock.timers.tick(29_999);
  assert.equal(nav.write.mock.callCount(), 1);
  assert.equal(home.write.mock.callCount(), 1);
  assert.equal(navigation.dispatch({ view: 'home' }).viewers, 1);
  assert.equal(nav.write.mock.callCount(), 2);
  t.mock.timers.tick(1);
  assert.equal(nav.write.mock.calls.at(-1).arguments[0], ': keepalive\n\n');
  assert.equal(home.write.mock.callCount(), 2);
  nav.emit('error', new Error('disconnected'));
  nav.emit('close');
  assert.equal(stop.mock.callCount(), 0);
  assert.equal(navigation.dispatch({ view: 'practice' }).viewers, 0);
  server.listening = false;
  t.mock.timers.tick(5_000);
  assert.equal(home.end.mock.callCount(), 1);
  assert.equal(stop.mock.callCount(), 1);
  home.emit('close');
  assert.equal(stop.mock.callCount(), 1);
});

function openSse(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let buffer = '';
      const events = [];
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let sep;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          if (frame.startsWith('data: ')) {
            const payload = JSON.parse(frame.slice(6));
            const nextWaiter = waiters.shift();
            if (nextWaiter) nextWaiter(payload);
            else events.push(payload);
          }
        }
      });
      resolve({
        status: res.statusCode,
        close: () => {
          req.destroy();
          res.destroy();
        },
        nextEvent: () =>
          events.length
            ? Promise.resolve(events.shift())
            : new Promise((resWait) => waiters.push(resWait)),
      });
    });
    req.on('error', reject);
  });
}

test('remote navigation SSE broadcasts commands to connected clients and validates input', async (t) => {
  const { base } = await startWorkbench(t);
  const headers = {
    origin: base,
    'content-type': 'application/json',
  };

  // No viewers yet.
  const emptyRes = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'practice', source: 'mock' }),
  });
  assert.equal(emptyRes.status, 200);
  const emptyBody = await emptyRes.json();
  assert.equal(emptyBody.viewers, 0);
  assert.ok(emptyBody.commandId);

  // Invalid payload rejected.
  const badRes = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'practice', roadmapId: '../bad' }),
  });
  assert.equal(badRes.status, 400);

  // Cross-origin rejected.
  const badOrigin = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers: {
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ view: 'home' }),
  });
  assert.equal(badOrigin.status, 403);

  // Connected SSE client receives command.
  // subscribeStream registers the viewer synchronously before writing status 200.
  const stream = await openSse(`${base}/api/practice/navigation`, {
    origin: 'tauri://localhost',
  });
  t.after(() => stream.close());
  assert.equal(stream.status, 200);

  const sendRes = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      view: 'practice',
      source: 'vault',
      refresh: true,
      roadmapId: 'linear-algebra',
      milestoneId: 'm-1-1-mul',
    }),
  });
  assert.equal(sendRes.status, 200);
  const sendBody = await sendRes.json();
  assert.equal(sendBody.viewers, 1);

  const event = await stream.nextEvent();
  assert.equal(event.id, sendBody.commandId);
  assert.equal(event.view, 'practice');
  assert.equal(event.source, 'vault');
  assert.equal(event.refresh, true);
  assert.equal(event.roadmapId, 'linear-algebra');
  assert.equal(event.milestoneId, 'm-1-1-mul');

  const missingPageId = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'illustration' }),
  });
  assert.equal(missingPageId.status, 400);

  const badPageId = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'illustration', pageId: '../bad' }),
  });
  assert.equal(badPageId.status, 400);

  const illRes = await fetch(`${base}/api/practice/agent/navigate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'illustration', pageId: 'linear-eigen' }),
  });
  assert.equal(illRes.status, 200);
  const illBody = await illRes.json();
  assert.equal(illBody.viewers, 1);
  const illEvent = await stream.nextEvent();
  stream.close();
  assert.equal(illEvent.id, illBody.commandId);
  assert.equal(illEvent.view, 'illustration');
  assert.equal(illEvent.pageId, 'linear-eigen');
});

test('收到 SIGTERM 时即使有活跃 SSE 连接也能立即退出', async (t) => {
  const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sse-sigterm-'));
  const port = 15288 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env,
      WORKBENCH_PORT: String(port),
      WORKBENCH_OTD_DISABLED: '1',
      WORKBENCH_VAULT_DIR: tmpVault,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stream;
  t.after(() => {
    stream?.close();
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(
      () => reject(new Error(`boot timeout: ${out}`)),
      5000,
    );
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes(`http://127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      out += chunk;
    });
  });

  stream = await openSse(`http://127.0.0.1:${port}/api/practice/navigation`);
  assert.equal(stream.status, 200);

  const killAt = Date.now();
  child.kill('SIGTERM');
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('SIGTERM hung > 2s')),
      2000,
    );
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, elapsed: Date.now() - killAt });
    });
  });
  assert.equal(exit.code, 0);
  assert.ok(
    exit.elapsed < 1500,
    `expected fast shutdown, got ${exit.elapsed}ms`,
  );

  // closeServerStreams also stops timers synchronously without waiting 5s.
  const server = { listening: true };
  const fakeRes = Object.assign(new EventEmitter(), {
    socket: { server },
    writeHead() {},
    write() {},
    end: t.mock.fn(),
  });
  createNavigation().subscribe(fakeRes);
  closeServerStreams(server);
  assert.equal(fakeRes.end.mock.callCount(), 1);
});
