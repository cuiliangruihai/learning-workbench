import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../');

export const DEFAULT_MAPPER_CORE = path.resolve(
  root,
  'packages/ink-kit/native/tablet-mapper-core.swift',
);
export const DEFAULT_MAPPER_SOURCE = path.resolve(
  root,
  'packages/ink-kit/native/mac-tablet-mapper.swift',
);
export const DEFAULT_MAPPER_BINARY = path.resolve(
  root,
  'work/bin/mac-tablet-mapper',
);

async function defaultCompile(
  sourcePath,
  binaryPath,
  corePath = DEFAULT_MAPPER_CORE,
) {
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  const files =
    corePath && fs.existsSync(corePath) && corePath !== sourcePath
      ? [corePath, sourcePath]
      : [sourcePath];
  await execFileAsync('swiftc', ['-O', ...files, '-o', binaryPath], {
    timeout: 30_000,
    encoding: 'utf8',
  });
}

function defaultSpawn(binaryPath) {
  return spawn(binaryPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function createMacTabletMapper(options = {}) {
  const platform = options.platform ?? process.platform;
  const sourcePath = options.sourcePath || DEFAULT_MAPPER_SOURCE;
  const binaryPath = options.binaryPath || DEFAULT_MAPPER_BINARY;
  const existsSync = options.existsSync || fs.existsSync;
  const statSync = options.statSync || fs.statSync;
  const compile = options.compile || defaultCompile;
  const spawnProcess = options.spawnProcess || defaultSpawn;
  const commandTimeoutMs = Number.isFinite(options.commandTimeoutMs)
    ? options.commandTimeoutMs
    : 5000;

  let proc = null;
  let startPromise = null;
  let stdoutBuffer = '';
  let lineWaiters = [];

  function isSupported() {
    return platform === 'darwin' && existsSync(sourcePath);
  }

  function needsCompile() {
    if (!existsSync(binaryPath)) return true;
    try {
      const binMtime = statSync(binaryPath).mtimeMs;
      if (statSync(sourcePath).mtimeMs > binMtime) return true;
      if (
        existsSync(DEFAULT_MAPPER_CORE) &&
        statSync(DEFAULT_MAPPER_CORE).mtimeMs > binMtime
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
        reject(new Error('macOS 蓝牙手绘板映射服务响应超时'));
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
    rejectAllWaiters(new Error('macOS 蓝牙手绘板映射服务已退出'));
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
      throw new Error('当前系统不支持 macOS 蓝牙手绘板区域映射');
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
        rejectAllWaiters(new Error('macOS 蓝牙手绘板映射服务意外退出'));
      });

      const readyMsg = await nextMessage();
      if (readyMsg?.type === 'error') {
        const message =
          readyMsg.message ||
          '需要开启 macOS「辅助功能」权限以锁定蓝牙手绘板区域';
        cleanupProcess();
        throw new Error(message);
      }
      if (readyMsg?.type !== 'ready') {
        cleanupProcess();
        throw new Error('macOS 蓝牙手绘板映射服务启动失败');
      }
    })();

    try {
      await startPromise;
    } catch (error) {
      startPromise = null;
      throw error;
    }
  }

  async function sendCommand(payload) {
    await ensureStarted();
    if (!proc || !proc.stdin) {
      throw new Error('macOS 蓝牙手绘板映射服务未就绪');
    }
    const wait = nextMessage();
    proc.stdin.write(`${JSON.stringify(payload)}\n`);
    const response = await wait;
    if (response?.type === 'error') {
      throw new Error(response.message || response.error || '蓝牙映射命令失败');
    }
    return response;
  }

  async function lock({
    left,
    top,
    width,
    height,
    rotation = 0,
    lockAspectRatio = true,
  }) {
    return sendCommand({
      cmd: 'lock',
      left,
      top,
      width,
      height,
      rotation,
      lockAspectRatio: Boolean(lockAspectRatio),
    });
  }

  async function unlock() {
    if (!proc || proc.killed || proc.exitCode !== null) return;
    try {
      await sendCommand({ cmd: 'unlock' });
    } catch {
      cleanupProcess();
    }
  }

  function close() {
    cleanupProcess();
  }

  return {
    isSupported,
    lock,
    unlock,
    close,
  };
}
