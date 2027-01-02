import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { spawnAsync } from './fixtures/sandbox.mjs';

async function check(t, scripts, ...args) {
  const cwd = mkdtempSync(join(tmpdir(), 'workbench-check-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync('scripts/check-all.mjs', join(cwd, 'scripts/check-all.mjs'));
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({
      scripts: {
        check: 'node scripts/check-all.mjs',
        'check:syntax': 'echo syntax',
        'audit:analytics': 'echo analytics',
        'test:infra': 'echo infra',
        lint: 'echo lint',
        'format:check': 'echo format',
        typecheck: 'echo types',
        'test:server': 'echo server-tests',
        'test:web': 'echo web-tests',
        'test:quick-ink': 'echo quick-ink-tests',
        ...scripts,
      },
    }),
  );
  const result = await spawnAsync(
    process.execPath,
    ['--run', 'check', '--', ...args],
    {
      cwd,
      env: { ...process.env, CI: '' },
    },
  );
  return { ...result, cwd };
}

describe('check-all', { concurrency: true }, () => {
  test(
    '并行检查保留每项诊断，在结束时汇总全部失败和复现命令',
    { concurrency: true },
    async (t) => {
      const result = await check(t, {
        lint: 'echo bad-lint >&2 && exit 1',
        typecheck: 'echo bad-types >&2 && exit 2',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /\[lint\] bad-lint/);
      assert.match(result.stderr, /\[typecheck\] bad-types/);
      assert.match(
        result.stdout,
        new RegExp(
          `最多同时运行 ${Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)))} 项`,
        ),
      );
      assert.match(result.stderr, /\[typecheck\] 失败 .*检查进程退出码 [1-9]/);
      assert.doesNotMatch(result.stdout, /web-tests|quick-ink-tests/);
      assert.match(result.stdout, /7\/9/);
      const summary = result.stderr.split('以下检查失败')[1];
      assert.match(summary, /^ +npm run lint$/m);
      assert.match(summary, /^ +npm run typecheck$/m);
    },
  );

  test(
    '限制并发时覆盖率模式只替换前后端测试，其余检查仍执行',
    { concurrency: true },
    async (t) => {
      const result = await check(
        t,
        {
          'coverage:server': 'echo server-report',
          'coverage:web': 'echo web-report',
        },
        '--coverage',
        '--jobs',
        '1',
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /最多同时运行 1 项/);
      assert.match(result.stdout, /\[coverage:server\] server-report/);
      assert.match(result.stdout, /\[coverage:web\] web-report/);
      assert.doesNotMatch(result.stdout, /server-tests|web-tests/);
      assert.match(result.stdout, /9\/9 项检查通过/);
    },
  );

  test(
    '参数拼错或并发数无效时直接失败，不静默改跑默认检查',
    { concurrency: true },
    async (t) => {
      const results = await Promise.all(
        ['--coverge', '--jobs=0', '--jobs=1.5'].map(async (arg) => ({
          arg,
          result: await check(t, {}, arg),
        })),
      );
      for (const { arg, result } of results) {
        assert.equal(result.status, 1, arg);
        assert.match(result.stderr, /用法：npm run check/);
        assert.equal(result.stdout, '');
      }
    },
  );

  test(
    '通过时清理日志，详细模式可查看逐行输出',
    { concurrency: true },
    async (t) => {
      const [result, verbose] = await Promise.all([
        check(t, {}),
        check(t, {}, '--verbose'),
      ]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(readdirSync(join(result.cwd, 'work/agent')), []);
      assert.doesNotMatch(result.stdout, /web-tests/);
      assert.equal(verbose.status, 0, verbose.stderr);
      assert.match(verbose.stdout, /\[test:web\] web-tests/);
    },
  );

  test(
    '长输出只显示末尾，完整日志保留标准输出和错误输出',
    { concurrency: true },
    async (t) => {
      const result = await check(t, {
        'test:web': `node -e "console.log('first'); console.log('x'.repeat(10000)); console.error('last'); process.exitCode=1"`,
      });
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr, /first/);
      assert.match(result.stderr, /\[test:web\] last/);
      const [, path] = result.stderr.match(/完整日志 (.*test-web.log)/);
      const log = readFileSync(join(result.cwd, path), 'utf8');
      assert.match(log, /^first\nx{10000}\nlast\n$/);
    },
  );
});
