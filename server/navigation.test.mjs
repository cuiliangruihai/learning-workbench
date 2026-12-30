import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { startWorkbench } from './testing/http.mjs';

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
  const stream = await openSse(`${base}/api/practice/navigation`, {
    origin: 'tauri://localhost',
  });
  t.after(() => stream.close());
  assert.equal(stream.status, 200);

  // Give the server a tick to register the viewer before broadcasting.
  await new Promise((r) => setTimeout(r, 30));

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
  stream.close();
  assert.equal(event.id, sendBody.commandId);
  assert.equal(event.view, 'practice');
  assert.equal(event.source, 'vault');
  assert.equal(event.refresh, true);
  assert.equal(event.roadmapId, 'linear-algebra');
  assert.equal(event.milestoneId, 'm-1-1-mul');
});
