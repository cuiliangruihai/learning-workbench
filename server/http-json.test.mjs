import assert from 'node:assert/strict';
import test from 'node:test';
import { readJsonBody } from './http-json.mjs';
import { startWorkbench } from './testing/http.mjs';

test('JSON 按实际字节限流，跨数据块的多字节字符只解码一次', async () => {
  const payload = { text: '拼写🖊' };
  const bytes = Buffer.from(JSON.stringify(payload));
  const chunks = Array.from(bytes, (byte) => Buffer.from([byte]));
  assert.deepEqual(
    await readJsonBody(chunks, { maxBytes: bytes.length }),
    payload,
  );
  await assert.rejects(readJsonBody(chunks, { maxBytes: bytes.length - 1 }), {
    status: 413,
    message: '请求内容过大。',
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
    });
    assert.equal(response.status, 400, path);
    assert.deepEqual(await response.json(), { error }, path);
  }
});

test('较大的 JSON 响应按客户端能力 gzip 压缩，不支持时原样返回', async (t) => {
  const { base } = await startWorkbench(t);
  const compressed = await fetch(base + '/api/practice/bootstrap?source=mock', {
    headers: { 'accept-encoding': 'gzip' },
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
  });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('content-encoding'), null);
  const plainLength = Number(plain.headers.get('content-length'));
  assert.ok(compressedLength > 0 && compressedLength < plainLength);
  assert.deepEqual(await plain.json(), decoded);
});
