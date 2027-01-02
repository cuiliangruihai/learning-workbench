import { globSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fingerprints } from './changes.mjs';
import { createReport } from './test-report.mjs';

mkdirSync('work/tablet', { recursive: true });
const dir = mkdtempSync('work/tablet/run-');
const output = dir + '/browser';
const native = process.platform === 'darwin';
const stages = {
  driver: [
    'node',
    '--test',
    '--test-reporter=spec',
    'server/practice.test.mjs',
    'server/tablet.test.mjs',
  ],
  ...(native
    ? {
        bluetooth: [
          'node',
          '--test',
          '--test-reporter=spec',
          'server/tablet-native.test.mjs',
        ],
      }
    : {}),
  ocr: [
    'node',
    '--test',
    '--test-reporter=spec',
    'server/handwriting-ocr.test.mjs',
  ],
  ink: [
    'npm',
    'run',
    'test:web',
    '--',
    'src/practice/ink',
    'src/tablet/__tests__',
    'tests/practice',
    'src/practice/__tests__/adapters.test.tsx',
    'src/english/__tests__',
  ],
  browser: [
    'npm',
    'run',
    'test:e2e',
    '--',
    'e2e/math-practice.spec.mjs',
    'e2e/tablet-spelling.spec.mjs',
    '--fully-parallel',
    '--workers=3',
    '--retries=0',
    '--reporter=list',
    '--output=' + output,
  ],
};
const inspect = () =>
  fingerprints(
    globSync([
      'packages/ink-kit/**/*.{ts,tsx,css,swift}',
      'server/swift-service.mjs',
      'server/practice/**/*.{mjs,swift}',
      'server/testing/*',
      'server/tablet*.test.mjs',
      'server/practice.test.mjs',
      'web/src/practice/**/*.{ts,tsx,css}',
      'web/src/tablet/**/*.{ts,tsx}',
      'web/tests/practice/*.tsx',
      'e2e/fixtures.mjs',
      'e2e/tablet*.mjs',
      'e2e/math-practice.spec.mjs',
      'web/src/english/**/*',
      'server/english/*',
      'server/handwriting-ocr.test.mjs',
      'scripts/test-tablet.mjs',
      'package.json',
    ]),
  );
const current = inspect();
// Vitest and Playwright already use several workers of their own.
const concurrency = Math.min(
  3,
  Math.max(1, Math.floor(availableParallelism() / 3)),
);
const stageEntries = Object.entries(stages);
// Schedule longest stages first (browser/ink) so the critical path starts at t=0,
// then restore canonical stage order in the final report.
const priority = ['browser', 'ink', 'bluetooth', 'ocr', 'driver'];
const scheduled = [...stageEntries].sort(
  ([a], [b]) => priority.indexOf(a) - priority.indexOf(b),
);
const report = await createReport(
  {
    files: [...current.keys()].sort(),
    commands: scheduled.map(([, command]) => command),
    skipped: native ? [] : ['蓝牙 Swift 映射与 Vision 识别仅在 macOS 执行'],
  },
  { current, inspect, concurrency },
);
// Playwright clears its output directory on startup. Preserve the evidence on reruns.
const byStage = new Map();
for (const [i, result] of report.results.entries()) {
  const stage = scheduled[i][0];
  result.stage = stage;
  result.rerun = result.command
    .filter((arg) => !arg.startsWith('--output='))
    .join(' ');
  byStage.set(stage, result);
}
report.commands = stageEntries.map(([, command]) => command);
report.results = stageEntries.map(([stage]) => byStage.get(stage));
report.artifacts = globSync(
  output + '/*/{tablet.json,*.png,trace.zip,error-context.md}',
).sort();
report.path = dir + '/report.json';
writeFileSync(report.path, JSON.stringify(report, null, 2));
if (process.argv.includes('--json')) console.log(JSON.stringify(report));
else {
  for (const { stage, exitCode, durationMs, log, tail } of report.results) {
    console.log(exitCode === 0 ? '✓' : '✗', stage, durationMs + 'ms', log);
    if (tail) console.error(tail);
  }
  for (const reason of report.skipped) console.warn('跳过', reason);
  if (report.changedDuringRun)
    console.warn('运行期间有改动', report.changedDuringRun);
  console.log(report.status, report.path);
}
if (report.status !== 'passed') process.exitCode = 1;
