import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

function options() {
  try {
    const { values } = parseArgs({
      options: {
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
    console.error('用法：npm run check -- [--coverage] [--jobs N]');
    process.exit(1);
  }
}

const { coverage, jobs } = options();
const checks = [
  coverage ? 'coverage:web' : 'test:web',
  'test:quick-ink',
  'typecheck',
  'test:infra',
  'format:check',
  'check:syntax',
  coverage ? 'coverage:server' : 'test:server',
  'lint',
  'audit:analytics',
];
const defaultJobs = Math.max(
  2,
  Math.min(checks.length, availableParallelism()),
);
const concurrency = Math.min(Number(jobs ?? defaultJobs), checks.length);
const failures = [];

function elapsed(start) {
  return ((performance.now() - start) / 1000).toFixed(2) + 's';
}

async function run(name) {
  const start = performance.now();
  try {
    const child = spawn(process.execPath, ['--run', name], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of ['stdout', 'stderr']) {
      const lines = createInterface({
        input: child[stream],
        crlfDelay: Infinity,
      });
      lines.on('line', (line) => {
        if (line) process[stream].write(`[${name}] ${line}\n`);
      });
    }
    const [code, signal] = await once(child, 'close');
    if (code === 0) {
      console.log(`[${name}] 通过 ${elapsed(start)}`);
      return;
    }
    if (signal) console.error(`[${name}] ${signal}`);
  } catch (error) {
    console.error(`[${name}] ${error.message}`);
  }
  console.error(`[${name}] 失败 ${elapsed(start)}`);
  failures.push(name);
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
  for (const name of failures) console.error(`  npm run ${name}`);
  process.exitCode = 1;
}
