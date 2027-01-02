import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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

let cachedToolchainFingerprint;

export function swiftToolchainFingerprint(
  probes = [
    '/usr/bin/swiftc',
    '/Applications/Xcode.app/Contents/version.plist',
    '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/SDKSettings.json',
  ],
) {
  const defaultProbes = probes.length === 3 && probes[0] === '/usr/bin/swiftc';
  if (defaultProbes && cachedToolchainFingerprint) {
    return cachedToolchainFingerprint;
  }
  const parts = [
    process.arch,
    process.env.DEVELOPER_DIR || '',
    process.env.TOOLCHAINS || '',
    process.env.SDKROOT || '',
  ];
  for (const probe of probes) {
    try {
      const stat = fs.statSync(probe);
      parts.push(`${probe}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
    } catch {
      // Optional toolchain metadata file may not exist on every host.
    }
  }
  if (parts.length === 4) {
    try {
      parts.push(
        execFileSync('swiftc', ['--version'], {
          encoding: 'utf8',
          timeout: 15_000,
        }).trim(),
      );
    } catch {
      // Fall back to env/arch parts when swiftc cannot be queried.
    }
  }
  const value = parts.join('|');
  if (defaultProbes) cachedToolchainFingerprint = value;
  return value;
}

function swiftCacheDir() {
  const root = path.resolve(import.meta.dirname, '..');
  const modules = path.join(root, 'node_modules');
  return fs.existsSync(modules)
    ? path.join(modules, '.cache/workbench/swift')
    : path.join(root, 'work/bin/.cache');
}

function computeSourcesHash(sources, compileFlags) {
  const hash = createHash('sha256')
    .update('swift-service-v1\0')
    .update(swiftToolchainFingerprint())
    .update('\0')
    .update(compileFlags.join(' '));
  for (const file of sources) {
    hash.update('\0').update(file).update('\0').update(fs.readFileSync(file));
  }
  return hash.digest('hex').slice(0, 24);
}

function readStamp(stampPath) {
  try {
    return JSON.parse(fs.readFileSync(stampPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function copyBinaryAtomic(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.copyFileSync(src, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function compileAtomic(
  sources,
  compileFlags,
  binaryPath,
  timeout,
  runCompile = (args) => execFileAsync('swiftc', args, { timeout }),
) {
  const dir = path.dirname(binaryPath);
  fs.mkdirSync(dir, { recursive: true });
  // Compile inside a temp directory using the final basename so the Mach-O
  // linker-signed CodeDirectory Identifier stays stable (never "*.tmp").
  const stagingDir = fs.mkdtempSync(path.join(dir, '.swift-build-'));
  const stagedBinary = path.join(stagingDir, path.basename(binaryPath));
  try {
    await runCompile([...compileFlags, ...sources, '-o', stagedBinary]);
    fs.renameSync(stagedBinary, binaryPath);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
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
  const useContentCache =
    !options.compile && !options.existsSync && !options.statSync;
  const runCompile = options.runCompile;
  const compileFlags = ['-O'];
  const stampPath = `${binaryPath}.stamp.json`;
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

  async function ensureCompiled(sources) {
    if (!useContentCache) {
      if (needsCompile(sources)) await compile(sources);
      return;
    }
    const force = process.env.WORKBENCH_FORCE_BUILD === '1';
    const hash = computeSourcesHash(sources, compileFlags);
    const cacheDir = options.cacheDir || swiftCacheDir();
    const cachedBinary = path.join(
      cacheDir,
      `${path.basename(binaryPath)}-${hash}`,
    );

    if (!force && fs.existsSync(binaryPath)) {
      const stamp = readStamp(stampPath);
      if (stamp?.hash === hash) {
        const stat = fs.statSync(binaryPath);
        if (
          stat.size === stamp.size &&
          Math.trunc(stat.mtimeMs) === stamp.mtimeMs
        ) {
          return;
        }
      } else if (!stamp && !needsCompile(sources)) {
        // Adopt an existing up-to-date binary without replacing its inode/cdhash.
        const stat = fs.statSync(binaryPath);
        writeFileAtomic(
          stampPath,
          JSON.stringify({
            hash,
            size: stat.size,
            mtimeMs: Math.trunc(stat.mtimeMs),
          }),
        );
        return;
      }
    }

    if (!force && fs.existsSync(cachedBinary)) {
      copyBinaryAtomic(cachedBinary, binaryPath);
    } else {
      await compileAtomic(
        sources,
        compileFlags,
        binaryPath,
        config.compileTimeoutMs,
        runCompile,
      );
      copyBinaryAtomic(binaryPath, cachedBinary);
    }

    const stat = fs.statSync(binaryPath);
    writeFileAtomic(
      stampPath,
      JSON.stringify({
        hash,
        size: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs),
      }),
    );
  }

  async function compile(sources) {
    if (options.compile) return options.compile(sourcePath, binaryPath);
    await compileAtomic(
      sources,
      compileFlags,
      binaryPath,
      config.compileTimeoutMs,
      runCompile,
    );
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
    await ensureCompiled(sources);
    if (active !== session) throw new Error(errors.closed);

    const child = options.spawnProcess
      ? options.spawnProcess(binaryPath)
      : spawn(binaryPath, { stdio: ['pipe', 'pipe', 'ignore'] });
    session.child = child;
    const fail = (error) => stop(session, error);
    child.on('error', fail);
    child.on('exit', () => fail(new Error(errors.exited)));
    child.stdin?.on?.('error', fail);
    child.stdout?.on?.('error', fail);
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
