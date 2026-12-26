import { spawn } from 'node:child_process';
import { once } from 'node:events';

const coverage = process.argv.includes('--coverage');
const checks = [
  'check:syntax',
  'audit:analytics',
  'test:infra',
  'lint',
  'format:check',
  'typecheck',
  coverage ? 'coverage:server' : 'test:server',
  coverage ? 'coverage:web' : 'test:web',
];

async function run(name) {
  const start = performance.now();
  const child = spawn(process.execPath, ['--run', name], { stdio: 'inherit' });
  const [code, signal] = await once(child, 'close');
  console.log(`[${name}] ${((performance.now() - start) / 1000).toFixed(2)}s`);
  if (code !== 0) {
    console.error(
      `检查失败（${signal ?? code}），单独复现请运行 npm run ${name}`,
    );
    process.exitCode = 1;
  }
}

await Promise.all(checks.map(run));
