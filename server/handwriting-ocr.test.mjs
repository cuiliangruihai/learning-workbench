import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  createHandwritingOcr,
  normalizeEnglishSpelling,
} from './english/handwriting-ocr.mjs';
import { startWorkbench } from './testing/http.mjs';

test('normalizeEnglishSpelling 折叠手写重音符与多余标点，同时保留拼写错误', () => {
  assert.equal(normalizeEnglishSpelling('  recíeve. '), 'recieve');
  assert.equal(normalizeEnglishSpelling('aproach,'), 'aproach');
  assert.equal(normalizeEnglishSpelling('co\u2013op\u2019s!'), "co-op's");
  assert.equal(normalizeEnglishSpelling('  in   spite  of '), 'in spite of');
  assert.equal(normalizeEnglishSpelling(null), '');
});

test('POST /api/english/handwriting-ocr 拒绝跨站请求和空载荷，并转发识别结果', async (t) => {
  const calls = [];
  const fakeOcr = {
    isSupported: () => true,
    recognizePngBase64: async (png) => {
      calls.push(png);
      return {
        text: 'approach',
        rawText: 'approach',
        candidates: ['approach'],
        confidence: 0.99,
        latencyMs: 18,
        engine: 'apple-vision',
      };
    },
    close: () => {},
  };
  const { base } = await startWorkbench(t, { handwritingOcr: fakeOcr });

  const badOrigin = await fetch(base + '/api/english/handwriting-ocr', {
    method: 'POST',
    headers: {
      origin: 'http://localhost:9999',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ pngBase64: 'abc' }),
  });
  assert.equal(badOrigin.status, 403);

  const ok = await fetch(base + '/api/english/handwriting-ocr', {
    method: 'POST',
    headers: {
      origin: base,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ pngBase64: 'data:image/png;base64,AAAA' }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.text, 'approach');
  assert.equal(calls.length, 1);
});

test('非 macOS 环境通过 HTTP 返回不支持手写识别', async (t) => {
  const handwritingOcr = createHandwritingOcr({ platform: 'linux' });
  const { base } = await startWorkbench(t, { handwritingOcr });
  const response = await fetch(base + '/api/english/handwriting-ocr', {
    method: 'POST',
    headers: {
      origin: 'tauri://localhost',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ pngBase64: 'AAAA' }),
  });
  assert.equal(response.status, 501);
  assert.match((await response.json()).error, /不支持/);
});

test('识别失败不阻塞下一张图片，进程退出后重新启动并去重候选词', async (t) => {
  let starts = 0;
  function spawnProcess() {
    starts++;
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => child.emit('exit');
    queueMicrotask(() => child.stdout.write('log\n{"type":"ready"}\n'));
    child.stdin.on('data', (chunk) => {
      const { pngBase64 } = JSON.parse(chunk);
      if (pngBase64 === 'exit') return child.emit('exit');
      const result =
        pngBase64 === 'bad'
          ? { type: 'error', message: '图片无效' }
          : { rawText: 'recíeve.', candidates: ['Recieve', '', 'receive'] };
      child.stdout.write(JSON.stringify(result) + '\n');
    });
    return child;
  }
  const ocr = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess,
  });
  t.after(() => ocr.close());
  const failed = assert.rejects(ocr.recognizePngBase64('bad'), { status: 422 });
  const next = ocr.recognizePngBase64('good');
  await failed;
  assert.deepEqual((await next).candidates, ['recieve', 'receive']);
  assert.equal(starts, 1);
  await assert.rejects(ocr.recognizePngBase64('exit'), /退出/);
  assert.equal((await ocr.recognizePngBase64('good')).text, 'recieve');
  assert.equal(starts, 2);
});

test('识别进程在最后一张图片处理完一分钟后退出，下次识别按需启动', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = [];
  const ocr = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess() {
      const child = new EventEmitter();
      children.push(child);
      child.exitCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = t.mock.fn();
      queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
      child.stdin.on('data', () => {
        // A request spanning the previous idle deadline must finish normally.
        t.mock.timers.tick(200);
        child.stdout.write('{"rawText":"test"}\n');
      });
      return child;
    },
  });
  t.after(() => ocr.close());
  await ocr.recognizePngBase64('first');
  t.mock.timers.tick(59_900);
  await ocr.recognizePngBase64('second');
  t.mock.timers.tick(59_999);
  assert.equal(children.length, 1);
  assert.equal(children[0].kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(children[0].kill.mock.callCount(), 1);
  assert.equal((await ocr.recognizePngBase64('third')).text, 'test');
  assert.equal(children.length, 2);
  ocr.close();
  t.mock.timers.tick(60_000);
  assert.equal(children[1].kill.mock.callCount(), 1);
});

test('手写识别拒绝空白输入、检测源码更新重编译并处理异常启动与超时', async (t) => {
  const ocrBlank = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
  });
  await assert.rejects(ocrBlank.recognizePngBase64('   '), { status: 400 });

  // mtime mismatch triggers compile; bad ready message fails start cleanly.
  let compiled = 0;
  const badReady = createHandwritingOcr({
    platform: 'darwin',
    sourcePath: '/fake/ocr.swift',
    binaryPath: '/fake/ocr-bin',
    existsSync: () => true,
    statSync: (p) => ({ mtimeMs: p === '/fake/ocr-bin' ? 10 : 20 }),
    compile: async () => {
      compiled += 1;
    },
    spawnProcess: () => {
      const child = new EventEmitter();
      child.exitCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() =>
        child.stdout.write('{"type":"error","message":"模型加载失败"}\n'),
      );
      return child;
    },
  });
  await assert.rejects(badReady.recognizePngBase64('img'), /模型加载失败/);
  assert.equal(compiled, 1);

  // Process spawn error rejects pending request cleanly.
  const spawnErr = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess: () => {
      const child = new EventEmitter();
      child.exitCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child;
    },
  });
  await assert.rejects(spawnErr.recognizePngBase64('img'), /ENOENT/);

  // stdout/stderr stream errors and diagnostic stderr output never crash the host process.
  const streamErr = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess: () => {
      const child = new EventEmitter();
      child.exitCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stderr.write('diagnostic warning\n');
        child.stderr.emit('error', new Error('stderr pipe closed'));
        child.stdout.emit('error', new Error('stdout read failed'));
      });
      return child;
    },
  });
  await assert.rejects(
    streamErr.recognizePngBase64('img'),
    /stdout read failed/,
  );

  // A late reply or exit from a timed-out helper cannot interrupt the retry.
  let previous;
  const slow = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => {
      throw new Error('stat failed');
    },
    compile: async () => {},
    commandTimeoutMs: 25,
    spawnProcess: () => {
      const child = new EventEmitter();
      child.exitCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
      child.stdin.on('data', () => {
        if (!previous) {
          previous = child;
          return;
        }
        previous.stdout.write('{"rawText":"old"}\n');
        previous.emit('exit');
        child.stdout.write('{"rawText":"new"}\n');
      });
      return child;
    },
  });
  t.after(() => slow.close());
  // nextMessage() unrefs its timeout handle; keep the event loop alive while awaiting timeout.
  const hold = setInterval(() => {}, 10);
  try {
    await assert.rejects(slow.recognizePngBase64('img'), /超时/);
    assert.equal((await slow.recognizePngBase64('retry')).text, 'new');
  } finally {
    clearInterval(hold);
  }
});

test(
  'macOS Apple Vision 原生手写识别保留真实拼写错误且延迟低于 2 秒',
  { skip: process.platform !== 'darwin' && '需要 macOS Vision 框架' },
  async (t) => {
    const ocr = createHandwritingOcr();
    t.after(() => ocr.close());

    const swiftGen = `
import AppKit
import Foundation
for word in CommandLine.arguments.dropFirst() {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: 480, pixelsHigh: 140,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
  )!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSColor.white.setFill()
  NSRect(x: 0, y: 0, width: 480, height: 140).fill()
  let font = NSFont(name: "Bradley Hand", size: 72) ?? NSFont.systemFont(ofSize: 68)
  (word as NSString).draw(at: NSPoint(x: 32, y: 28), withAttributes: [.font: font, .foregroundColor: NSColor.black])
  NSGraphicsContext.restoreGraphicsState()
  print(rep.representation(using: .png, properties: [:])!.base64EncodedString())
}
`;
    const words = ['approach', 'aproach', 'recieve'];
    const cacheDir = existsSync('node_modules')
      ? 'node_modules/.cache/workbench/swift'
      : join(tmpdir(), 'workbench-swift-cache');
    mkdirSync(cacheDir, { recursive: true });
    const fixtureHash = createHash('sha256')
      .update(release())
      .update('\0')
      .update(swiftGen)
      .update('\0')
      .update(words.join(','))
      .digest('hex')
      .slice(0, 16);
    const cacheFile = join(cacheDir, `ocr-words-${fixtureHash}.json`);
    let rendered;
    if (existsSync(cacheFile)) {
      rendered = JSON.parse(readFileSync(cacheFile, 'utf8'));
    } else {
      const lines = execFileSync('swift', ['-e', swiftGen, ...words], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n');
      rendered = Object.fromEntries(
        words.map((word, index) => [
          word,
          'data:image/png;base64,' + lines[index],
        ]),
      );
      const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
      try {
        writeFileSync(tmpFile, JSON.stringify(rendered));
        renameSync(tmpFile, cacheFile);
      } catch {
        rmSync(tmpFile, { force: true });
      }
    }

    const exact = await ocr.recognizePngBase64(rendered.approach);
    assert.equal(exact.text.toLowerCase(), 'approach');

    const misspelled = await ocr.recognizePngBase64(rendered.aproach);
    assert.equal(misspelled.text.toLowerCase(), 'aproach');

    const accentDot = await ocr.recognizePngBase64(rendered.recieve);
    assert.equal(accentDot.text.toLowerCase(), 'recieve');
    assert.ok(accentDot.latencyMs < 2000, JSON.stringify(accentDot));
  },
);
