import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createHandler } from './index.mjs';

function makeTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-books-'));
  const bookDir = path.join(
    dir,
    'book',
    '考研数学一_301',
    '04_辅导讲义与习题集',
  );
  const hiddenDir = path.join(dir, 'book', '.hidden');
  fs.mkdirSync(bookDir, { recursive: true });
  fs.mkdirSync(hiddenDir, { recursive: true });
  fs.writeFileSync(
    path.join(bookDir, '2027张宇《线代9讲》强化.pdf'),
    '%PDF-1.4 HELLO-WORLD',
  );
  fs.writeFileSync(
    path.join(bookDir, '2026武忠祥高等数学基础篇_含目录.pdf'),
    '%PDF-1.4 CALCULUS',
  );
  fs.writeFileSync(path.join(bookDir, '说明.md'), 'ignore');
  fs.writeFileSync(path.join(hiddenDir, 'secret.pdf'), '%PDF-1.4 HIDDEN');
  const outsideFile = path.join(dir, 'outside.pdf');
  fs.writeFileSync(outsideFile, '%PDF-1.4 OUTSIDE');
  try {
    fs.symlinkSync(outsideFile, path.join(bookDir, 'escape.pdf'));
  } catch {
    // Symlink creation may be restricted in some sandboxes.
  }
  return dir;
}

async function startServer(vaultDir) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-books-state-'));
  const handler = await createHandler({
    vaultDir,
    configFile: path.join(stateDir, 'connections.json'),
    practiceStatePath: path.join(stateDir, 'practice.json'),
    mockStatePath: path.join(stateDir, 'mock.json'),
    watchVault: false,
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    async stop() {
      handler.close();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

describe('books endpoints', { concurrency: true }, () => {
  test('lists vault PDFs safely and serves inline PDFs with byte-range and frame CSP support', async () => {
    const vaultDir = makeTempVault();
    const srv = await startServer(vaultDir);
    try {
      const listRes = await fetch(`${srv.base}/api/practice/books`);
      assert.equal(listRes.status, 200);
      const { books } = await listRes.json();
      const vaultBooks = books.filter((b) => b.path.startsWith('book/'));
      assert.deepEqual(
        vaultBooks.map((b) => b.title),
        ['张宇 线代9讲（强化）', '武忠祥 高数基础篇'],
      );
      assert.equal(vaultBooks[0].category, '数学一');
      assert.equal(vaultBooks[0].year, '2027');
      assert.equal(vaultBooks[0].kind, 'book');

      const badMathPath = await fetch(
        `${srv.base}/api/practice/books/file?path=${encodeURIComponent('math-books/../secret.pdf')}`,
      );
      assert.equal(badMathPath.status, 404);

      const target = vaultBooks[0];
      const pdfUrl = `${srv.base}/vault-assets/${target.path.split('/').map(encodeURIComponent).join('/')}`;

      const badCover = await fetch(
        `${srv.base}/api/practice/books/cover?path=${encodeURIComponent('../outside.pdf')}`,
      );
      assert.equal(badCover.status, 404);

      const full = await fetch(pdfUrl);
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('content-type'), 'application/pdf');
      assert.equal(full.headers.get('accept-ranges'), 'bytes');
      assert.equal(full.headers.get('content-disposition'), 'inline');
      assert.match(
        full.headers.get('content-security-policy') || '',
        /frame-ancestors 'self'.*tauri:\/\/localhost/,
      );
      const fullText = await full.text();
      assert.equal(fullText, '%PDF-1.4 HELLO-WORLD');

      const head = await fetch(pdfUrl, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('content-length'), String(fullText.length));
      assert.equal(await head.text(), '');

      const range1 = await fetch(pdfUrl, { headers: { range: 'bytes=0-7' } });
      assert.equal(range1.status, 206);
      assert.equal(
        range1.headers.get('content-range'),
        `bytes 0-7/${fullText.length}`,
      );
      assert.equal(await range1.text(), '%PDF-1.4');

      const range2 = await fetch(pdfUrl, { headers: { range: 'bytes=9-' } });
      assert.equal(range2.status, 206);
      assert.equal(await range2.text(), 'HELLO-WORLD');

      const range3 = await fetch(pdfUrl, { headers: { range: 'bytes=-5' } });
      assert.equal(range3.status, 206);
      assert.equal(await range3.text(), 'WORLD');

      const badRange = await fetch(pdfUrl, {
        headers: { range: 'bytes=999-' },
      });
      assert.equal(badRange.status, 416);
      assert.equal(
        badRange.headers.get('content-range'),
        `bytes */${fullText.length}`,
      );

      const etag = full.headers.get('etag');
      const notMod = await fetch(pdfUrl, {
        headers: { 'if-none-match': etag },
      });
      assert.equal(notMod.status, 304);
    } finally {
      await srv.stop();
      fs.rmSync(vaultDir, { recursive: true, force: true });
    }
  });

  test('persists and merges per-book reading progress via API', async () => {
    const vaultDir = makeTempVault();
    const srv = await startServer(vaultDir);
    try {
      const emptyRes = await fetch(`${srv.base}/api/practice/books/progress`);
      assert.equal(emptyRes.status, 200);
      assert.deepEqual(await emptyRes.json(), { progress: {} });

      const headers = { origin: srv.base, 'content-type': 'application/json' };
      const badRes = await fetch(`${srv.base}/api/practice/books/progress`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: 'local:demo.pdf', page: 3 }),
      });
      assert.equal(badRes.status, 400);

      const badPageRes = await fetch(
        `${srv.base}/api/practice/books/progress`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ path: 'math-books/线性代数.pdf', page: 0 }),
        },
      );
      assert.equal(badPageRes.status, 400);

      const saveRes = await fetch(`${srv.base}/api/practice/books/progress`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          path: 'math-books/线性代数.pdf',
          page: 126,
          offsetRatio: 0.425,
          numPages: 240,
          updatedAt: 2000,
        }),
      });
      assert.equal(saveRes.status, 200);

      // Older write must not overwrite newer reading position.
      await fetch(`${srv.base}/api/practice/books/progress`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          path: 'math-books/线性代数.pdf',
          page: 10,
          offsetRatio: 0,
          numPages: 240,
          updatedAt: 1000,
        }),
      });

      const loaded = await (
        await fetch(`${srv.base}/api/practice/books/progress`)
      ).json();
      assert.deepEqual(loaded.progress['math-books/线性代数.pdf'], {
        page: 126,
        offsetRatio: 0.425,
        numPages: 240,
        updatedAt: 2000,
      });
    } finally {
      await srv.stop();
      fs.rmSync(vaultDir, { recursive: true, force: true });
    }
  });
});
