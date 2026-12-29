import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function swiftServicePaths(name) {
  const root = path.resolve(import.meta.dirname, '..');
  const native = path.join(root, 'packages/ink-kit/native');
  return {
    corePath: path.join(native, `${name}-core.swift`),
    sourcePath: path.join(native, `mac-${name}.swift`),
    binaryPath: path.join(root, 'work/bin', `mac-${name}`),
  };
}

function onMessage(stream, receive) {
  let partial = '';
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // The helper can also print diagnostic lines.
      }
      receive(message);
    }
  });
}

// Both helpers send a ready message, then one JSON line per request in order.
export function createSwiftService(options, config) {
  const { corePath, errors } = config;
  const platform = options.platform ?? process.platform;
  const sourcePath = options.sourcePath || config.sourcePath;
  const binaryPath = options.binaryPath || config.binaryPath;
  const existsSync = options.existsSync || fs.existsSync;
  const statSync = options.statSync || fs.statSync;
  const spawnProcess = options.spawnProcess || spawn;
  const timeoutMs = Number.isFinite(options.commandTimeoutMs)
    ? options.commandTimeoutMs
    : config.commandTimeoutMs;
  let active = null;

  function isSupported() {
    return platform === 'darwin' && existsSync(sourcePath);
  }

  function isRunning() {
    const child = active?.child;
    return Boolean(child && !child.killed && child.exitCode === null);
  }

  function needsCompile(sources) {
    if (!existsSync(binaryPath)) return true;
    try {
      const built = statSync(binaryPath).mtimeMs;
      return sources.some((file) => statSync(file).mtimeMs > built);
    } catch {
      return true;
    }
  }

  async function compile(sources) {
    if (options.compile) return options.compile(sourcePath, binaryPath);
    fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
    await execFileAsync('swiftc', ['-O', ...sources, '-o', binaryPath], {
      timeout: config.compileTimeoutMs,
    });
  }

  function stop(session, error) {
    if (active !== session) return;
    active = null;
    for (const waiter of session.pending.splice(0)) waiter.reject(error);
    const { child } = session;
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      // The pipe may already be closed.
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // The process may already have exited.
    }
  }

  function nextMessage(session, line) {
    const waiter = Promise.withResolvers();
    session.pending.push(waiter);
    // A late reply must never be delivered to the next request.
    const timer = setTimeout(
      () => stop(session, new Error(errors.timeout)),
      timeoutMs,
    );
    timer.unref();
    if (line) {
      try {
        session.child.stdin.write(line);
      } catch (error) {
        stop(session, error);
      }
    }
    return waiter.promise.finally(() => clearTimeout(timer));
  }

  async function start(session) {
    const sources =
      corePath !== sourcePath && existsSync(corePath)
        ? [corePath, sourcePath]
        : [sourcePath];
    if (needsCompile(sources)) await compile(sources);
    if (active !== session) throw new Error(errors.closed);

    const child = options.spawnProcess
      ? spawnProcess(binaryPath)
      : spawn(binaryPath, { stdio: ['pipe', 'pipe', 'ignore'] });
    session.child = child;
    child.on('error', (error) => stop(session, error));
    child.on('exit', () => stop(session, new Error(errors.exited)));
    child.stdin?.on?.('error', (error) => stop(session, error));
    child.stdout?.on?.('error', (error) => stop(session, error));
    child.stderr?.on?.('error', () => {});
    child.stderr?.resume?.();
    onMessage(child.stdout, (message) =>
      session.pending.shift()?.resolve(message),
    );

    const first = await nextMessage(session);
    if (first?.type !== 'ready') throw new Error(errors.startup(first));
  }

  async function send(payload) {
    if (!isSupported()) throw errors.unsupported();
    if (active?.child && !isRunning()) stop(active, new Error(errors.exited));
    if (!active) {
      active = { pending: [] };
      active.ready = start(active);
    }
    const session = active;
    try {
      await session.ready;
      if (session !== active || !session.child.stdin) {
        throw new Error(errors.notReady);
      }
      return nextMessage(session, JSON.stringify(payload) + '\n');
    } catch (error) {
      stop(session, error);
      throw error;
    }
  }

  function close() {
    if (active) stop(active, new Error(errors.closed));
  }

  return { isSupported, isRunning, send, close };
}
