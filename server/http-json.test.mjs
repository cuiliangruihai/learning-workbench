import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { acceptsGzip, readJsonBody, sendJson } from './http-json.mjs';
import { startWorkbench } from './testing/http.mjs';

test('acceptsGzip 解析编码列表、大小写与权重边界', () => {
  assert.equal(acceptsGzip(), false);
  assert.equal(acceptsGzip(''), false);
  assert.equal(acceptsGzip('br, deflate'), false);
  assert.equal(acceptsGzip('GZip'), true);
  assert.equal(acceptsGzip('br, gzip , deflate'), true);
  assert.equal(acceptsGzip('gzip;q=1'), true);
  assert.equal(acceptsGzip('gzip;q=1.000'), true);
  assert.equal(acceptsGzip('gzip; q = 0.001 '), true);
  assert.equal(acceptsGzip('gzip;foo q=1'), false);
  assert.equal(acceptsGzip('gzip;q=0'), false);
  assert.equal(acceptsGzip('gzip;q=0.000'), false);
  assert.equal(acceptsGzip('gzip;q=1.5'), false);
  assert.equal(acceptsGzip('gzip;q=0.1234'), false);
  assert.equal(acceptsGzip('gzip;q=bad'), false);
  assert.equal(acceptsGzip('gzip;level=1'), false);
});

test('sendJson 仅在达到 2048 字节且客户端接受 gzip 时压缩，并始终设置 no-store', () => {
  function capture(payload, req) {
    let statusCode;
    let headers;
    let body;
    const res = {
      req,
      writeHead(code, hdrs) {
        statusCode = code;
        headers = hdrs;
      },
      end(buf) {
        body = buf;
      },
    };
    sendJson(res, 201, payload);
    return { statusCode, headers, body };
  }

  const gzipReq = { headers: { 'accept-encoding': 'gzip' } };
  const below = 'a'.repeat(2047 - '""'.length);
  assert.equal(Buffer.byteLength(JSON.stringify(below), 'utf8'), 2047);
  const plain = capture(below, gzipReq);
  assert.equal(plain.statusCode, 201);
  assert.equal(
    plain.headers['content-type'],
    'application/json; charset=utf-8',
  );
  assert.equal(plain.headers['content-length'], 2047);
  assert.equal(plain.headers['cache-control'], 'no-store');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, undefined);
  assert.equal(JSON.parse(plain.body.toString('utf8')), below);

  const exact = 'a'.repeat(2048 - '""'.length);
  assert.equal(Buffer.byteLength(JSON.stringify(exact), 'utf8'), 2048);
  const zipped = capture(exact, gzipReq);
  assert.equal(zipped.statusCode, 201);
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.equal(zipped.headers.vary, 'Accept-Encoding');
  assert.equal(zipped.headers['content-length'], zipped.body.length);
  assert.equal(zipped.headers['cache-control'], 'no-store');
  assert.ok(zipped.body.length < 2048);
  assert.equal(JSON.parse(gunzipSync(zipped.body).toString('utf8')), exact);

  // Verify fast compression level (level: 1) differs from default gzip level.
  const structured = Array.from({ length: 120 }, (_, i) => ({
    id: `q_${i}`,
    text: `题目 ${i}：设矩阵 A 满足 det(A) = ${i % 7}`,
  }));
  const rawStructured = Buffer.from(JSON.stringify(structured), 'utf8');
  const fastZipped = capture(structured, gzipReq);
  assert.deepEqual(fastZipped.body, gzipSync(rawStructured, { level: 1 }));
  assert.notDeepEqual(fastZipped.body, gzipSync(rawStructured));

  assert.equal(
    capture(exact, undefined).headers['content-encoding'],
    undefined,
  );
  assert.equal(capture(exact, {}).headers['content-encoding'], undefined);
});

test('JSON 按实际字节限流，支持字符串分块、空请求策略与自定义标签', async () => {
  const payload = { text: '拼写🖊' };
  const bytes = Buffer.from(JSON.stringify(payload));
  const chunks = Array.from(bytes, (byte) => Buffer.from([byte]));
  assert.deepEqual(
    await readJsonBody(chunks, { maxBytes: bytes.length }),
    payload,
  );
  assert.deepEqual(await readJsonBody(['{"ok":', 'true}'], { maxBytes: 32 }), {
    ok: true,
  });
  await assert.rejects(readJsonBody(chunks, { maxBytes: bytes.length - 1 }), {
    status: 413,
    message: '请求内容过大。',
  });
  await assert.rejects(
    readJsonBody(chunks, { maxBytes: bytes.length - 1, label: '草稿' }),
    { status: 413, message: '草稿过大。' },
  );
  assert.deepEqual(
    await readJsonBody([], { maxBytes: 32, empty: 'allow' }),
    {},
  );
  await assert.rejects(
    readJsonBody(['   '], { maxBytes: 32, empty: 'allow', label: '载荷' }),
    { status: 400, message: '载荷须为 JSON。' },
  );
  assert.deepEqual(
    await readJsonBody([' \n\t '], { maxBytes: 32, empty: 'allow-blank' }),
    {},
  );
  await assert.rejects(readJsonBody([], { maxBytes: 32 }), {
    status: 400,
    message: '请求体须为 JSON。',
  });
});

test('配置、识别与练习接口各自保留空请求规则和错误提示', async (t) => {
  const { base } = await startWorkbench(t);
  const headers = { origin: base, 'content-type': 'application/json' };
  for (const [path, body, error] of [
    ['config', '', '连接配置须为 JSON。'],
    ['config', '文'.repeat(4001), '连接配置过大。'],
    ['english/handwriting-ocr', '', '手写图片须为 JSON。'],
    ['english/handwriting-ocr', '{}', '缺少手写图片数据。'],
    ['practice/drafts', '', 'Missing questionId'],
    ['practice/drafts', '  ', '请求体须为 JSON。'],
    ['practice/attempts', 'null', 'Missing questionId or outcome'],
    ['english/tasks/id/submit', '{', '请求体须为 JSON。'],
  ]) {
    const response = await fetch(base + '/api/' + path, {
      method: path === 'config' ? 'PUT' : 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 400, path);
    assert.deepEqual(await response.json(), { error }, path);
  }
});

test('较大的 JSON 响应按客户端能力 gzip 压缩，不支持时原样返回', async (t) => {
  const { base } = await startWorkbench(t);
  const compressed = await fetch(base + '/api/practice/bootstrap?source=mock', {
    headers: { 'accept-encoding': 'gzip' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
  const compressedLength = Number(compressed.headers.get('content-length'));
  const decoded = await compressed.json();
  assert.equal(decoded.source, 'mock');
  assert.ok(decoded.questions.length > 0);

  const plain = await fetch(base + '/api/practice/bootstrap?source=mock', {
    headers: { 'accept-encoding': 'identity' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('content-encoding'), null);
  const plainLength = Number(plain.headers.get('content-length'));
  assert.ok(compressedLength > 0 && compressedLength < plainLength);
  assert.deepEqual(await plain.json(), decoded);
});
