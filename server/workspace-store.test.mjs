import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLanAuth } from './auth.mjs';
import { createHandler } from './index.mjs';
import { listVaultBooks, resolveExtraBookSources } from './practice/books.mjs';
import { WorkspaceStore } from './practice/workspace-store.mjs';
import { startWorkbench } from './testing/http.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('WorkspaceStore persists PDF highlights, JSON/binary annotations, workspace state, and tool sessions across restarts', async (t) => {
  const { base, restart } = await startWorkbench(t);
  const headers = { origin: base, 'content-type': 'application/json' };
  const bookKey = 'book/考研数学一_301/线代9讲.pdf';

  // 1) PDF Highlights
  const emptyHl = await (
    await fetch(
      `${base}/api/practice/books/highlights?bookKey=${encodeURIComponent(bookKey)}`,
    )
  ).json();
  assert.deepEqual(emptyHl.items, []);
  assert.equal(emptyHl.revision, 0);

  const saveHl = await fetch(
    `${base}/api/practice/books/highlights?bookKey=${encodeURIComponent(bookKey)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        items: [
          {
            id: 'hl_1',
            page: 12,
            kind: 'text',
            color: 'yellow',
            rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.04 }],
            text: '实对称矩阵必可正交对角化',
            createdAt: 1700000000000,
          },
        ],
      }),
    },
  );
  assert.equal(saveHl.status, 200);
  const hlSaved = await saveHl.json();
  assert.equal(hlSaved.revision, 1);
  assert.equal(hlSaved.items.length, 1);

  // Invalid highlight request returns 400
  const badHl = await fetch(`${base}/api/practice/books/highlights`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ bookKey, items: 'not-array' }),
  });
  assert.equal(badHl.status, 400);

  // 2) PDF Annotations (JSON notes, binary-v1 notes, and scratchpad scope)
  const saveAnnJson = await fetch(
    `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        encoding: 'json',
        baseSize: { w: 600, h: 850 },
        annotations: {
          12: [
            {
              id: 's1',
              tool: 'pen',
              color: 'ink',
              width: 2,
              points: [1, 2, 0.5, 10, 20, 0.6],
            },
          ],
        },
      }),
    },
  );
  assert.equal(saveAnnJson.status, 200);
  const loadedAnn = await (
    await fetch(
      `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    )
  ).json();
  assert.equal(loadedAnn.encoding, 'json');
  assert.equal(loadedAnn.annotations['12'].length, 1);
  assert.deepEqual(loadedAnn.baseSize, { w: 600, h: 850 });

  // Binary-v1 compact ink payload (includes 0xfb/0xff bytes that produce + / = in standard base64)
  const rawBytes = Buffer.from([
    1, 2, 3, 4, 0xfb, 0xff, 0xfe, 0xef, 128, 0, 42,
  ]);
  const saveBin = await fetch(
    `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        encoding: 'binary-v1',
        binaryData: rawBytes.toString('base64url'),
      }),
    },
  );
  assert.equal(saveBin.status, 200);
  const loadedBin = await (
    await fetch(
      `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    )
  ).json();
  assert.equal(loadedBin.encoding, 'binary-v1');
  assert.doesNotMatch(loadedBin.binaryData, /[+/=]/);
  assert.deepEqual(Buffer.from(loadedBin.binaryData, 'base64url'), rawBytes);

  // Standard base64 input on PUT also normalizes cleanly to base64url on GET
  const saveStdB64 = await fetch(
    `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        encoding: 'binary-v1',
        binaryData: rawBytes.toString('base64'),
      }),
    },
  );
  assert.equal(saveStdB64.status, 200);
  const loadedFromStdB64 = await (
    await fetch(
      `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}`,
    )
  ).json();
  assert.doesNotMatch(loadedFromStdB64.binaryData, /[+/=]/);
  assert.deepEqual(
    Buffer.from(loadedFromStdB64.binaryData, 'base64url'),
    rawBytes,
  );

  // Scratchpad scope
  const saveScratch = await fetch(
    `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}&scope=scratchpad`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        scratchpad: { version: 1, activePageId: 'p1', pages: [] },
      }),
    },
  );
  assert.equal(saveScratch.status, 200);
  const loadedScratch = await (
    await fetch(
      `${base}/api/practice/books/annotations?bookKey=${encodeURIComponent(bookKey)}&scope=scratchpad`,
    )
  ).json();
  assert.equal(loadedScratch.scratchpad.activePageId, 'p1');

  // 3) Workspace state (manual todos + timeline + optimistic revision conflict)
  const wsPut = await fetch(`${base}/api/practice/workspace/state`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      expectedRevision: 0,
      manualTodos: [
        { id: 't1', text: '复盘线代错题', done: false, createdAt: 1700000 },
      ],
      timeline: {
        version: 1,
        date: '2026-06-15',
        nodes: [
          {
            id: 'manual:t1',
            ref: { kind: 'manual', todoId: 't1' },
            parentId: null,
            minuteOfDay: 540,
            branchOrder: 0,
          },
        ],
      },
      subjectChecks: { vault: ['数学'] },
      englishCheckedDate: '2026-06-15',
    }),
  });
  assert.equal(wsPut.status, 200);
  const wsSaved = await wsPut.json();
  assert.equal(wsSaved.revision, 1);

  // Stale expectedRevision returns 409 with current snapshot
  const wsConflict = await fetch(`${base}/api/practice/workspace/state`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ expectedRevision: 0, manualTodos: [] }),
  });
  assert.equal(wsConflict.status, 409);
  const conflictBody = await wsConflict.json();
  assert.equal(conflictBody.current.revision, 1);

  // 4) Dockable Tool Sessions (PUT, GET single, GET list, 409 conflict, DELETE)
  const sessPut = await fetch(
    `${base}/api/practice/sessions/sync?sessionId=md-note-1`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        kind: 'markdown',
        title: '格林公式笔记',
        payload: {
          path: 'knowledge/格林公式.md',
          text: '# 格林公式',
          dirty: true,
        },
      }),
    },
  );
  assert.equal(sessPut.status, 200);
  const { session } = await sessPut.json();
  assert.equal(session.revision, 1);

  const sessConflict = await fetch(`${base}/api/practice/sessions/sync`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      sessionId: 'md-note-1',
      kind: 'markdown',
      payload: { text: 'stale' },
      expectedRevision: 0,
    }),
  });
  assert.equal(sessConflict.status, 409);

  // Restart server and verify persistence across daemon restarts!
  const nextBase = await restart();
  const afterHl = await (
    await fetch(
      `${nextBase}/api/practice/books/highlights?bookKey=${encodeURIComponent(bookKey)}`,
    )
  ).json();
  assert.equal(afterHl.items[0].text, '实对称矩阵必可正交对角化');

  const afterWs = await (
    await fetch(`${nextBase}/api/practice/workspace/state`)
  ).json();
  assert.equal(afterWs.manualTodos[0].id, 't1');
  assert.equal(afterWs.timeline.nodes.length, 1);

  const afterSessList = await (
    await fetch(`${nextBase}/api/practice/sessions/sync?kind=markdown`)
  ).json();
  assert.equal(afterSessList.sessions.length, 1);

  const afterSess = await (
    await fetch(`${nextBase}/api/practice/sessions/sync?sessionId=md-note-1`)
  ).json();
  assert.equal(afterSess.session.payload.text, '# 格林公式');

  const delRes = await fetch(
    `${nextBase}/api/practice/sessions/sync?sessionId=md-note-1`,
    { method: 'DELETE', headers: { origin: nextBase } },
  );
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).deleted, true);

  const missingSess = await fetch(
    `${nextBase}/api/practice/sessions/sync?sessionId=md-note-1`,
  );
  assert.equal(missingSess.status, 404);
});

test('WorkspaceStore standalone dbPath validates inputs cleanly', (t) => {
  const dir = makeTempDir(t, 'mw-ws-unit-');
  const ws = new WorkspaceStore({ dbPath: path.join(dir, 'ws.sqlite') });
  t.after(() => ws.close());

  assert.throws(() => ws.getBookHighlights(''), { status: 400 });
  assert.throws(() => ws.saveBookAnnotations('k', { encoding: 'binary-v1' }), {
    status: 400,
  });
  assert.throws(
    () => ws.saveBookAnnotations('k', { annotations: [] }, 'notes'),
    { status: 400 },
  );
  assert.throws(
    () => ws.saveBookAnnotations('k', { scratchpad: [] }, 'scratchpad'),
    { status: 400 },
  );
  assert.throws(() => ws.saveWorkspaceState([]), { status: 400 });
  assert.throws(() => ws.saveWorkspaceState({ manualTodos: 'bad' }), {
    status: 400,
  });
  assert.throws(() => ws.saveWorkspaceState({ timeline: 'bad' }), {
    status: 400,
  });
  assert.throws(() => ws.saveWorkspaceState({ subjectChecks: [] }), {
    status: 400,
  });
  assert.throws(() => ws.getToolSession('bad id!'), { status: 400 });
  assert.throws(() => ws.saveToolSession({ sessionId: 'ok', payload: null }), {
    status: 400,
  });
  assert.throws(() => ws.deleteToolSession('bad id!'), { status: 400 });
});

test('Configurable WORKBENCH_BOOKS_DIRS discovers custom external PDF directories and serves safely', async (t) => {
  const dir = makeTempDir(t, 'mw-books-cfg-');
  const vaultDir = path.join(dir, 'vault');
  const extraDir = path.join(dir, 'custom-pdfs');
  fs.mkdirSync(path.join(vaultDir, 'book'), { recursive: true });
  fs.mkdirSync(path.join(extraDir, '408专题'), { recursive: true });
  fs.writeFileSync(
    path.join(extraDir, '408专题', '2027王道《操作系统》考研复习指导.pdf'),
    '%PDF-1.4 CUSTOM-OS',
  );

  const sources = resolveExtraBookSources({
    extraBooksDirs: [`408资料=${extraDir}`],
  });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].prefix, 'extra-books/408资料/');

  const prevEnv = process.env.WORKBENCH_BOOKS_DIRS;
  process.env.WORKBENCH_BOOKS_DIRS = `408资料=${extraDir}`;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.WORKBENCH_BOOKS_DIRS;
    else process.env.WORKBENCH_BOOKS_DIRS = prevEnv;
  });

  const { books } = listVaultBooks(vaultDir);
  assert.equal(books.length, 1);
  assert.equal(books[0].title, '王道 操作系统');
  assert.equal(
    books[0].path,
    'extra-books/408资料/408专题/2027王道《操作系统》考研复习指导.pdf',
  );

  // Verify HTTP serving of configured extra-books path + traversal protection.
  const { base } = await startWorkbench(t, { vaultDir });
  const served = await fetch(
    `${base}/api/practice/books/file?path=${encodeURIComponent(books[0].path)}`,
  );
  assert.equal(served.status, 200);
  assert.equal(await served.text(), '%PDF-1.4 CUSTOM-OS');

  const traversal = await fetch(
    `${base}/api/practice/books/file?path=${encodeURIComponent('extra-books/408资料/../../secret.pdf')}`,
  );
  assert.equal(traversal.status, 404);
});

test('LAN pairing auth enforces Bearer/cookie on non-loopback requests while keeping loopback & Tauri open', async (t) => {
  // Unit-level non-loopback simulation via createLanAuth.
  const auth = createLanAuth({ allowLan: true, lanToken: 'secret-pair-token' });
  assert.equal(auth.enabled, true);

  const makeReq = (remoteAddress, headers = {}) => ({
    socket: { remoteAddress },
    headers,
    method: 'GET',
  });
  const makeRes = () => {
    const headers = {};
    let status = 200;
    let body = '';
    return {
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      writeHead(code, h = {}) {
        status = code;
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      },
      end(chunk) {
        if (chunk) body += chunk.toString();
      },
      get status() {
        return status;
      },
      get headers() {
        return headers;
      },
      get json() {
        return body ? JSON.parse(body) : null;
      },
    };
  };

  // Loopback is always exempt.
  assert.equal(auth.isRequestAuthenticated(makeReq('127.0.0.1')), true);
  // Tauri origin is exempt.
  assert.equal(
    auth.isRequestAuthenticated(
      makeReq('192.168.1.20', { origin: 'tauri://localhost' }),
    ),
    true,
  );
  // Unauthenticated LAN request is blocked on /api/* and /vault-assets/*, allowed on /health and static shell.
  const lanReq = makeReq('192.168.1.20');
  assert.equal(auth.getStatus(lanReq).pairingRequired, true);
  const blockedRes = makeRes();
  assert.equal(
    auth.enforce(lanReq, blockedRes, '/api/practice/bootstrap'),
    false,
  );
  assert.equal(blockedRes.status, 401);
  assert.equal(blockedRes.json.pairingRequired, true);
  assert.equal(auth.enforce(lanReq, makeRes(), '/api/health'), true);
  assert.equal(auth.enforce(lanReq, makeRes(), '/'), true);

  // Valid Bearer token passes.
  assert.equal(
    auth.isRequestAuthenticated(
      makeReq('192.168.1.20', { authorization: 'Bearer secret-pair-token' }),
    ),
    true,
  );
  assert.equal(
    auth.isRequestAuthenticated(
      makeReq('192.168.1.20', { authorization: 'Bearer wrong-token' }),
    ),
    false,
  );
  // Malformed cookies and auto-generated token branch
  assert.equal(
    auth.isRequestAuthenticated(
      makeReq('192.168.1.20', {
        cookie: 'badpart; =noval; mw_lan_pair=%E0%A4%A; other=1',
      }),
    ),
    false,
  );
  assert.equal(
    auth.isRequestAuthenticated(
      makeReq('192.168.1.20', { cookie: 'mw_lan_pair=nodot' }),
    ),
    false,
  );
  const autoAuth = createLanAuth({ allowLan: true, lanAuthEnabled: true });
  assert.equal(autoAuth.enabled, true);
  assert.ok(autoAuth.token.length >= 16);
  const disabledAuth = createLanAuth({ allowLan: false, lanToken: 'x' });
  assert.equal(disabledAuth.enabled, false);
  assert.equal(disabledAuth.isRequestAuthenticated(lanReq), true);
  assert.equal(disabledAuth.enforce(lanReq, makeRes(), '/api/config'), true);
  const pairOffRes = makeRes();
  assert.equal(
    await disabledAuth.handleAuthRoute(
      { method: 'POST', headers: {} },
      pairOffRes,
      '/api/auth/pair',
    ),
    true,
  );
  assert.equal(pairOffRes.status, 200);
  assert.equal(
    await disabledAuth.handleAuthRoute(
      { method: 'GET', headers: {} },
      makeRes(),
      '/api/auth/unknown',
    ),
    false,
  );

  // Integration through full HTTP handler (/api/auth/status, /pair, /logout).
  const dir = makeTempDir(t, 'mw-lan-auth-');
  const handler = await createHandler({
    assetDir: dir,
    configFile: path.join(dir, 'connections.json'),
    vaultDir: path.join(dir, 'vault'),
    practiceStatePath: path.join(dir, 'state.json'),
    mockStatePath: path.join(dir, 'mock.json'),
    watchVault: false,
    allowLan: true,
    host: '0.0.0.0',
    lanToken: 'pair-123456',
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    handler.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const statusRes = await (await fetch(`${base}/api/auth/status`)).json();
  assert.equal(statusRes.enabled, true);
  assert.equal(statusRes.isLoopback, true);
  assert.equal(statusRes.authenticated, true);

  const badPair = await fetch(`${base}/api/auth/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'wrong' }),
  });
  assert.equal(badPair.status, 401);

  const malformedPair = await fetch(`${base}/api/auth/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(malformedPair.status, 400);

  const okPair = await fetch(`${base}/api/auth/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'pair-123456' }),
  });
  assert.equal(okPair.status, 200);
  const setCookie = okPair.headers.get('set-cookie');
  assert.match(setCookie, /mw_lan_pair=/);
  assert.match(setCookie, /HttpOnly/);

  // Cookie issued by /api/auth/pair authenticates a non-loopback request!
  const cookiePair = setCookie.split(';')[0];
  assert.equal(
    handler.lanAuth.isRequestAuthenticated(
      makeReq('192.168.1.99', { cookie: cookiePair }),
    ),
    true,
  );

  const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST' });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
});
