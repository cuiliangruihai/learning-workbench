import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { createInterface } from 'node:readline';
import { parseArgs, stripVTControlCharacters } from 'node:util';

function options() {
  try {
    const { values } = parseArgs({
      options: {
        verbose: { type: 'boolean' },
        coverage: { type: 'boolean' },
        jobs: { type: 'string', short: 'j' },
      },
    });
    if (values.jobs !== undefined && !/^[1-9]\d*$/.test(values.jobs)) {
      throw new Error('--jobs 需要正整数。');
    }
    return values;
  } catch (error) {
    console.error(error.message);
    console.error('用法：npm run check -- [--verbose] [--coverage] [--jobs N]');
    process.exit(1);
  }
}

const { coverage, jobs, verbose } = options();
// Start the longest multi-worker suites first while one slot zips through fast
// single-core checks (typecheck, lint, format, syntax, analytics) before quick-ink.
const checks = [
  coverage ? 'coverage:web' : 'test:web',
  'test:infra',
  coverage ? 'coverage:server' : 'test:server',
  'typecheck',
  'lint',
  'format:check',
  'check:syntax',
  'audit:analytics',
  'test:quick-ink',
];
// Cap top-level concurrency so nested Vitest / node:test / TS7 workers don't
// oversubscribe CPU & RAM (e.g., 4 on a 10-core host, 2 on 4-core CI runners).
const defaultJobs = Math.max(
  2,
  Math.min(4, Math.floor(availableParallelism() / 2)),
);
const concurrency = Math.min(Number(jobs ?? defaultJobs), checks.length);
const failures = [];

function elapsed(start) {
  return ((performance.now() - start) / 1000).toFixed(2) + 's';
}

let logDir;
function openLog(name) {
  if (!logDir) {
    mkdirSync('work/agent', { recursive: true });
    logDir = mkdtempSync('work/agent/check-');
  }
  const path = logDir + '/' + name.replaceAll(':', '-') + '.log';
  return { path, fd: openSync(path, 'wx+', 0o600) };
}

function diagnostics(fd, name) {
  const size = fstatSync(fd).size;
  const bytes = Buffer.alloc(process.env.CI ? size : Math.min(size, 8192));
  readSync(fd, bytes, 0, bytes.length, size - bytes.length);
  const lines = stripVTControlCharacters(bytes.toString())
    .trimEnd()
    .split(/\r?\n/);
  if (bytes.length < size) lines[0] = '…' + lines[0].replace(/^�/, '');
  return lines
    .filter(Boolean)
    .map((line) => `[${name}] ${line}`)
    .join('\n');
}

async function run(name) {
  const start = performance.now();
  let log;
  let reason;
  try {
    if (!verbose && !name.startsWith('coverage:')) log = openLog(name);
    const child = spawn(process.execPath, ['--run', name], {
      stdio: ['ignore', log?.fd ?? 'pipe', log?.fd ?? 'pipe'],
    });
    if (!log) {
      for (const stream of ['stdout', 'stderr']) {
        const lines = createInterface({
          input: child[stream],
          crlfDelay: Infinity,
        });
        lines.on('line', (line) => {
          if (line) process[stream].write(`[${name}] ${line}\n`);
        });
      }
    }
    const [code, signal] = await once(child, 'close');
    if (code === 0) {
      if (log) unlinkSync(log.path);
      console.log(`[${name}] 通过 ${elapsed(start)}`);
      return;
    }
    reason = signal ?? `检查进程退出码 ${code}`;
    if (log) {
      const output = diagnostics(log.fd, name);
      if (output) console.error(output);
    }
  } catch (error) {
    reason = error.message;
  } finally {
    if (log) closeSync(log.fd);
  }
  console.error(`[${name}] 失败 ${elapsed(start)}（${reason}）`);
  failures.push({ name, path: log?.path });
}

const start = performance.now();
const queue = checks.slice();
async function worker() {
  while (queue.length) await run(queue.shift());
}

console.log(`运行 ${checks.length} 项检查，最多同时运行 ${concurrency} 项。`);
await Promise.all(Array.from({ length: concurrency }, worker));
const passed = checks.length - failures.length;
console.log(
  `${passed}/${checks.length} 项检查通过，总耗时 ${elapsed(start)}。`,
);
if (failures.length) {
  console.error('以下检查失败，可单独复现：');
  for (const { name, path } of failures) {
    console.error(`  npm run ${name}`);
    if (path) console.error(`    完整日志 ${path}`);
  }
  process.exitCode = 1;
} else if (logDir) rmdirSync(logDir);
