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
  normalizeMathLatex,
  normalizeMultilingualText,
  normalizeOcrMode,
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

test('normalizeMathLatex 将常见数学符号、上下标、根号与分式规范化为 LaTeX', () => {
  assert.equal(normalizeOcrMode(undefined), 'english');
  assert.equal(normalizeOcrMode('MATH'), 'math');
  assert.equal(normalizeOcrMode('multilingual'), 'multilingual');
  assert.equal(normalizeOcrMode('unknown'), 'english');

  assert.equal(normalizeMathLatex(null), '');
  assert.equal(normalizeMathLatex('   '), '');
  assert.equal(normalizeMultilingualText(null), '');
  assert.equal(normalizeMathLatex('$x^{12}$'), 'x^{12}');
  assert.equal(normalizeMathLatex('\\[a + b\\]'), 'a + b');
  assert.equal(normalizeMathLatex('\\(a - b\\)'), 'a - b');
  assert.equal(normalizeMathLatex('x²³ + y₁₂'), 'x^{23} + y_{12}');
  assert.equal(
    normalizeMathLatex('(a+b)/c + d/(e+f)'),
    '\\frac{a+b}{c} + \\frac{d}{e+f}',
  );
  assert.equal(normalizeMathLatex('x^10 + a_12'), 'x^{10} + a_{12}');
  assert.equal(
    normalizeMathLatex('xα + √x + √'),
    'x \\alpha + \\sqrt{x} + \\sqrt{}',
  );
  assert.equal(
    normalizeMathLatex('∫₀¹ x² dx = 1/3'),
    '\\int_0^1 x^2 dx = \\frac{1}{3}',
  );
  assert.equal(normalizeMathLatex('∑ αᵢ ≤ ∞'), '\\sum \\alpha_i \\le \\infty');
  assert.equal(
    normalizeMathLatex('√(a² + b²) ≠ 0'),
    '\\sqrt{a^2 + b^2} \\ne 0',
  );
  assert.equal(
    normalizeMathLatex('(x+1)/(x-1) >= 0'),
    '\\frac{x+1}{x-1} \\ge 0',
  );
  assert.equal(
    normalizeMathLatex('sin(θ) + cos(φ) = ½'),
    '\\sin(\\theta) + \\cos(\\phi) = \\frac{1}{2}',
  );
  assert.equal(
    normalizeMathLatex('$$\\frac{1}{2} + \\pi$$'),
    '\\frac{1}{2} + \\pi',
  );
  assert.equal(
    normalizeMathLatex('```latex\n\\lim_{n\\to\\infty} a_n\n```'),
    '\\lim_{n\\to\\infty} a_n',
  );
  assert.equal(
    normalizeMultilingualText('  矩阵   特征值\r\n\r\n\r\n推导 '),
    '矩阵 特征值\n\n推导',
  );
});

test('multi-mode OCR 在 math/multilingual 模式下启用 Neural Engine、中英语言与本地 VLM 回退', async (t) => {
  const sentPayloads = [];
  const spawnProcess = () => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
    child.stdin.on('data', (chunk) => {
      const payload = JSON.parse(chunk);
      sentPayloads.push(payload);
      if (payload.pngBase64 === 'empty-math') {
        child.stdout.write(
          JSON.stringify({
            type: 'result',
            id: payload.id,
            rawText: '',
            candidates: [],
          }) + '\n',
        );
        return;
      }
      const rawText =
        payload.mode === 'math'
          ? '∫ x² dx ≤ ∞'
          : payload.mode === 'multilingual'
            ? '特征值 λ = 2'
            : 'aproach';
      child.stdout.write(
        JSON.stringify({
          type: 'result',
          id: payload.id,
          rawText,
          candidates: [rawText],
          confidence: 0.92,
          latencyMs: 14,
        }) + '\n',
      );
    });
    return child;
  };

  // 1. Local VLM hook supports OpenAI string/array choices, direct latex/text payloads, non-ok & empty fallbacks.
  let vlmCalls = 0;
  const vlmPayloads = [
    {
      ok: true,
      json: async () => ({
        choices: [
          { message: { content: '$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$' } },
        ],
        confidence: 0.99,
      }),
    },
    {
      ok: true,
      json: async () => ({ latex: '\\alpha + \\beta' }),
    },
    {
      ok: true,
      json: async () => ({ text: 'x² + 1' }),
    },
    {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: [{ text: '∑' }, { type: 'x' }, { text: 'aᵢ' }],
            },
          },
        ],
      }),
    },
  ];
  const vlmOcr = createHandwritingOcr({
    platform: 'linux',
    mathOcrUrl: 'http://127.0.0.1:11434/v1/chat/completions',
    mathOcrModel: 'qwen2.5-vl-math',
    mathOcrApiKey: 'local-key',
    mathOcrTimeoutMs: 5000,
    fetch: async (url, init) => {
      const idx = vlmCalls++;
      assert.equal(url, 'http://127.0.0.1:11434/v1/chat/completions');
      assert.equal(init.headers.authorization, 'Bearer local-key');
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'qwen2.5-vl-math');
      return vlmPayloads[idx];
    },
  });
  assert.equal(vlmOcr.isSupported('math'), true);
  assert.equal(vlmOcr.isSupported('english'), false);
  const vlmRes = await vlmOcr.recognizeHandwriting('AAAA', { mode: 'math' });
  assert.equal(vlmCalls, 1);
  assert.equal(vlmRes.engine, 'local-vlm');
  assert.equal(vlmRes.mode, 'math');
  assert.equal(vlmRes.confidence, 0.99);
  assert.equal(vlmRes.latex, '\\int_0^1 x^2 \\, dx = \\frac{1}{3}');
  assert.equal(vlmRes.text, '\\int_0^1 x^2 \\, dx = \\frac{1}{3}');

  const vlmLatex = await vlmOcr.recognizeHandwriting(
    'data:image/png;base64,BBBB',
    { mode: 'math' },
  );
  assert.equal(vlmLatex.latex, '\\alpha + \\beta');
  const vlmText = await vlmOcr.recognizeHandwriting('CCCC', { mode: 'math' });
  assert.equal(vlmText.latex, 'x^2 + 1');
  const vlmParts = await vlmOcr.recognizeHandwriting('DDDD', { mode: 'math' });
  assert.equal(vlmParts.latex, '\\sum a_i');

  // 2. When local VLM returns non-ok, empty, null, or throws, math mode falls back to Apple Vision.
  let fbStep = 0;
  const fallbackOcr = createHandwritingOcr({
    platform: 'darwin',
    existsSync: () => true,
    statSync: () => ({ mtimeMs: 1 }),
    spawnProcess,
    mathOcrUrl: 'http://127.0.0.1:11434/v1/chat/completions',
    fetch: async () => {
      const step = fbStep++;
      if (step === 0) throw new Error('connection refused');
      if (step === 1) return { ok: false };
      if (step === 2) return { ok: true, json: async () => null };
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '   ' } }] }),
      };
    },
  });
  t.after(() => fallbackOcr.close());

  const mathRes = await fallbackOcr.recognizePngBase64('img-math', {
    mode: 'math',
    languages: ['en-US'],
    usesLanguageCorrection: true,
  });
  assert.equal(mathRes.engine, 'apple-vision');
  assert.equal(mathRes.mode, 'math');
  assert.equal(mathRes.latex, '\\int x^2 dx \\le \\infty');
  assert.equal(mathRes.text, '\\int x^2 dx \\le \\infty');
  assert.deepEqual(sentPayloads[0].languages, ['en-US']);
  assert.equal(sentPayloads[0].usesLanguageCorrection, true);
  assert.equal(sentPayloads[0].preferCpuOnly, false);

  const mathDefaultOpts = await fallbackOcr.recognizePngBase64('empty-math', {
    mode: 'math',
  });
  assert.equal(mathDefaultOpts.text, '');
  assert.deepEqual(sentPayloads[1].languages, ['zh-Hans', 'en-US']);
  assert.equal(sentPayloads[1].usesLanguageCorrection, false);

  await fallbackOcr.recognizePngBase64('img-math-3', { mode: 'math' });
  await fallbackOcr.recognizePngBase64('img-math-4', { mode: 'math' });

  const multiRes = await fallbackOcr.recognizePngBase64('img-zh', {
    mode: 'multilingual',
  });
  assert.equal(multiRes.mode, 'multilingual');
  assert.equal(multiRes.text, '特征值 λ = 2');
  assert.equal(sentPayloads[4].usesLanguageCorrection, true);
  assert.equal(sentPayloads[4].preferCpuOnly, false);

  const multiEmpty = await fallbackOcr.recognizePngBase64('empty-math', {
    mode: 'multilingual',
  });
  assert.equal(multiEmpty.text, '');

  const enRes = await fallbackOcr.recognizePngBase64('img-en');
  assert.equal(enRes.mode, 'english');
  assert.equal(enRes.text, 'aproach');
  assert.equal(sentPayloads[6].mode, undefined);
  assert.equal(sentPayloads[6].preferCpuOnly, undefined);
});

test('swift-service 内容哈希缓存支持命中复用、源码变更失效、缓存还原与强制重编译', async (t) => {
  const dir = join(tmpdir(), `swift-cache-test-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const sourcePath = join(dir, 'mac-demo.swift');
  const binaryPath = join(dir, 'bin', 'mac-demo');
  const cacheDir = join(dir, 'cache');
  writeFileSync(sourcePath, '// v1\n');

  let compiles = 0;
  let lastStagedBasename = '';
  const makeChild = () => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
    child.stdin.on('data', () => {
      child.stdout.write('{"rawText":"cached"}\n');
    });
    return child;
  };
  const makeOcr = () =>
    createHandwritingOcr({
      platform: 'darwin',
      sourcePath,
      binaryPath,
      cacheDir,
      runCompile: async (args) => {
        compiles += 1;
        const outPath = args.at(-1);
        lastStagedBasename = outPath.split('/').at(-1);
        writeFileSync(outPath, `binary-v${compiles}`);
      },
      spawnProcess: makeChild,
    });

  // 1. Cold build compiles into staging dir with clean basename and mirrors into cacheDir.
  const first = makeOcr();
  assert.equal((await first.recognizePngBase64('a')).text, 'cached');
  first.close();
  assert.equal(compiles, 1);
  assert.equal(lastStagedBasename, 'mac-demo');
  assert.equal(existsSync(`${binaryPath}.stamp.json`), true);

  // 2. Warm hit skips compilation completely.
  const second = makeOcr();
  assert.equal((await second.recognizePngBase64('b')).text, 'cached');
  second.close();
  assert.equal(compiles, 1);

  // 3. Deleting binaryPath restores directly from cacheDir without recompiling.
  rmSync(binaryPath);
  const restored = makeOcr();
  assert.equal((await restored.recognizePngBase64('c')).text, 'cached');
  restored.close();
  assert.equal(compiles, 1);
  assert.equal(readFileSync(binaryPath, 'utf8'), 'binary-v1');

  // 4. Editing source invalidates stamp & cache and triggers recompile.
  writeFileSync(sourcePath, '// v2\n');
  const edited = makeOcr();
  assert.equal((await edited.recognizePngBase64('d')).text, 'cached');
  edited.close();
  assert.equal(compiles, 2);

  // 5. Existing up-to-date binary without stamp is adopted in place without recompile.
  rmSync(`${binaryPath}.stamp.json`);
  const adopted = makeOcr();
  assert.equal((await adopted.recognizePngBase64('e')).text, 'cached');
  adopted.close();
  assert.equal(compiles, 2);
  assert.equal(existsSync(`${binaryPath}.stamp.json`), true);

  // 6. WORKBENCH_FORCE_BUILD=1 bypasses both stamp and cacheDir.
  const prevForce = process.env.WORKBENCH_FORCE_BUILD;
  process.env.WORKBENCH_FORCE_BUILD = '1';
  try {
    const forced = makeOcr();
    assert.equal((await forced.recognizePngBase64('f')).text, 'cached');
    forced.close();
    assert.equal(compiles, 3);
  } finally {
    if (prevForce === undefined) delete process.env.WORKBENCH_FORCE_BUILD;
    else process.env.WORKBENCH_FORCE_BUILD = prevForce;
  }
});
