import { spawn } from 'node:child_process';
import { once } from 'node:events';

const stages = [
  [
    'web',
    process.execPath,
    ['--run', 'test:web', '--', 'tests/desktop.test.ts'],
  ],
  [
    'rust',
    'cargo',
    ['test', '--locked', '-p', 'myworld-workbench', '--lib', 'ipc_tests'],
  ],
];

async function runStage([name, bin, args]) {
  const child = spawn(bin, args, { stdio: 'inherit' });
  const [code, signal] = await once(child, 'close');
  if (code !== 0) {
    console.error(`[test:ipc:${name}] 失败（${signal ?? `退出码 ${code}`}）`);
    return code ?? 1;
  }
  return 0;
}

const codes = await Promise.all(stages.map(runStage));
process.exitCode = codes.find((code) => code !== 0) ?? 0;
