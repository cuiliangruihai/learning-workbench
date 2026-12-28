import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../');

export const DEFAULT_OCR_CORE = path.resolve(
  root,
  'packages/ink-kit/native/handwriting-ocr-core.swift',
);
export const DEFAULT_OCR_SOURCE = path.resolve(
  root,
  'packages/ink-kit/native/mac-handwriting-ocr.swift',
);
export const DEFAULT_OCR_BINARY = path.resolve(
  root,
  'work/bin/mac-handwriting-ocr',
);

export function normalizeEnglishSpelling(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.,;:!?]+|[.,;:!?]+$/g, '')
    .trim();
}

async function defaultCompile(
  sourcePath,
  binaryPath,
  corePath = DEFAULT_OCR_CORE,
) {
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  const files =
    corePath && fs.existsSync(corePath) && corePath !== sourcePath
      ? [corePath, sourcePath]
      : [sourcePath];
  await execFileAsync('swiftc', ['-O', ...files, '-o', binaryPath], {
    timeout: 45_000,
    encoding: 'utf8',
  });
}

function defaultSpawn(binaryPath) {
  return spawn(binaryPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function createHandwritingOcr(options = {}) {
  const platform = options.platform ?? process.platform;
  const sourcePath = options.sourcePath || DEFAULT_OCR_SOURCE;
  const binaryPath = options.binaryPath || DEFAULT_OCR_BINARY;
  const existsSync = options.existsSync || fs.existsSync;
  const statSync = options.statSync || fs.statSync;
  const compile = options.compile || defaultCompile;
  const spawnProcess = options.spawnProcess || defaultSpawn;
  const commandTimeoutMs = Number.isFinite(options.commandTimeoutMs)
    ? options.commandTimeoutMs
    : 8_000;

  let proc = null;
  let startPromise = null;
  let stdoutBuffer = '';
  let lineWaiters = [];
  let queueTail = Promise.resolve();

  function isSupported() {
    return platform === 'darwin' && existsSync(sourcePath);
  }

  function needsCompile() {
    if (!existsSync(binaryPath)) return true;
    try {
      const binMtime = statSync(binaryPath).mtimeMs;
      if (statSync(sourcePath).mtimeMs > binMtime) return true;
      if (
        existsSync(DEFAULT_OCR_CORE) &&
        statSync(DEFAULT_OCR_CORE).mtimeMs > binMtime
      ) {
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  function rejectAllWaiters(error) {
    const pending = lineWaiters;
    lineWaiters = [];
    for (const waiter of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  function handleStdoutChunk(chunk) {
    stdoutBuffer += String(chunk || '');
    let newlineIndex = stdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = stdoutBuffer.slice(0, newlineIndex).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      newlineIndex = stdoutBuffer.indexOf('\n');
      if (!rawLine) continue;
      let parsed;
      try {
        parsed = JSON.parse(rawLine);
      } catch {
        continue;
      }
      const waiter = lineWaiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      }
    }
  }

  function nextMessage() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        lineWaiters = lineWaiters.filter((w) => w.resolve !== resolve);
        reject(new Error('本机手写识别响应超时，请重试。'));
      }, commandTimeoutMs);
      timer.unref?.();
      lineWaiters.push({ resolve, reject, timer });
    });
  }

  function cleanupProcess() {
    const active = proc;
    proc = null;
    startPromise = null;
    stdoutBuffer = '';
    rejectAllWaiters(new Error('本机手写识别进程已退出。'));
    if (active) {
      try {
        active.stdin?.end();
      } catch {
        // Ignore pipe close errors.
      }
      try {
        active.kill('SIGTERM');
      } catch {
        // Ignore already exited errors.
      }
    }
  }

  async function ensureStarted() {
    if (!isSupported()) {
      throw Object.assign(
        new Error('当前系统不支持 macOS Apple Vision 手写识别。'),
        {
          status: 501,
        },
      );
    }
    if (proc && !proc.killed && proc.exitCode === null) {
      return;
    }
    if (startPromise) {
      await startPromise;
      return;
    }

    startPromise = (async () => {
      if (needsCompile()) {
        await compile(sourcePath, binaryPath);
      }
      const child = spawnProcess(binaryPath);
      proc = child;
      stdoutBuffer = '';

      child.stdout?.setEncoding?.('utf8');
      child.stdout?.on('data', handleStdoutChunk);
      child.on('error', (err) => {
        if (proc === child) {
          proc = null;
          startPromise = null;
        }
        rejectAllWaiters(err);
      });
      child.on('exit', () => {
        if (proc === child) {
          proc = null;
          startPromise = null;
        }
        rejectAllWaiters(new Error('本机手写识别进程意外退出。'));
      });

      const readyMsg = await nextMessage();
      if (readyMsg?.type !== 'ready') {
        cleanupProcess();
        throw new Error(readyMsg?.message || '本机手写识别服务启动失败。');
      }
    })();

    try {
      await startPromise;
    } catch (error) {
      startPromise = null;
      throw error;
    }
  }

  async function recognizePngBase64(pngBase64) {
    if (typeof pngBase64 !== 'string' || !pngBase64.trim()) {
      throw Object.assign(new Error('缺少手写图片数据。'), { status: 400 });
    }
    const run = queueTail.then(async () => {
      await ensureStarted();
      if (!proc || !proc.stdin) {
        throw new Error('本机手写识别服务未就绪。');
      }
      const id = randomUUID();
      const wait = nextMessage();
      proc.stdin.write(`${JSON.stringify({ id, pngBase64 })}\n`);
      const response = await wait;
      if (response?.type === 'error') {
        throw Object.assign(
          new Error(response.message || '手写识别失败，请重试。'),
          { status: 422 },
        );
      }
      const rawText =
        typeof response?.rawText === 'string' ? response.rawText : '';
      const rawCandidates = Array.isArray(response?.candidates)
        ? response.candidates
        : [];
      const seen = new Set();
      const candidates = [];
      for (const item of [rawText, ...rawCandidates]) {
        const cleaned = normalizeEnglishSpelling(item);
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(cleaned);
      }
      return {
        text: candidates[0] || '',
        rawText,
        candidates: candidates.slice(0, 4),
        confidence:
          typeof response?.confidence === 'number' ? response.confidence : 0,
        latencyMs:
          typeof response?.latencyMs === 'number' ? response.latencyMs : 0,
        engine: 'apple-vision',
      };
    });
    queueTail = run.catch(() => {});
    return run;
  }

  function close() {
    cleanupProcess();
  }

  return {
    isSupported,
    recognizePngBase64,
    close,
  };
}
