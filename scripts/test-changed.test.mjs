import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { commitFixture, sandbox } from './fixtures/sandbox.mjs';

function planForFiles(t, ...files) {
  const { write, mkdir, runAsync } = sandbox(t);
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  return async (...extra) => {
    const args = [...files, ...extra].flatMap((file) => {
      mkdir(dirname(file));
      write(file, '');
      return ['--file', file];
    });
    const result = await runAsync('test-changed', '--json', ...args);
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.fallback, null);
    return plan.commands;
  };
}

describe('test-changed', { concurrency: true }, () => {
  test(
    '增量选择读取变异范围，包含未跟踪文件，遇到删除或未知基准回退',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      mkdir('server');
      write(
        'stryker.config.json',
        JSON.stringify({ mutate: ['server/new.mjs'] }),
      );
      write('server/existing.mjs', '');
      await gitAsync('add', '.');
      await commitFixture(gitAsync);
      const plan = async (...args) => {
        const result = await runAsync('test-changed', '--dry-run', ...args);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout
          .split('\n')
          .filter((line) => line.startsWith('npm run'));
      };
      write('README.md', 'docs');
      assert.deepEqual(await plan(), ['npm run check:docs']);
      write('server/new.mjs', '');
      assert.deepEqual(await plan(), [
        'npm run check:docs',
        'npm run test:server',
        'npm run test:e2e',
        'npm run test:mutation',
      ]);
      assert.deepEqual(await plan('--base', 'no-such-base'), [
        'npm run check:all',
      ]);
      await gitAsync('rm', '-q', 'server/existing.mjs');
      assert.deepEqual(await plan(), ['npm run check:all']);
    },
  );

  test(
    '按文件预览只选择指定路径，去重且不执行命令',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      mkdir('server');
      write('stryker.config.json', JSON.stringify({ mutate: [] }));
      write('server/example.test.mjs', '');
      await gitAsync('add', '.');
      await commitFixture(gitAsync);
      write('unrelated.config', '');
      write('AGENTS.md', '');
      const [result, allRes] = await Promise.all([
        runAsync(
          'test-changed',
          '--json',
          '--file',
          'server/example.test.mjs',
          '--file',
          './AGENTS.md',
          '--file',
          'AGENTS.md',
        ),
        runAsync('test-changed', '--json'),
      ]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        base: null,
        files: ['AGENTS.md', 'server/example.test.mjs'],
        commands: [
          ['npm', 'run', 'check:docs'],
          ['node', '--test', '--test-reporter=spec', 'server/example.test.mjs'],
        ],
        fallback: null,
      });
      const all = JSON.parse(allRes.stdout);
      assert.equal(all.base, 'HEAD');
      assert.deepEqual(all.commands, [['npm', 'run', 'check:all']]);
      assert.match(all.fallback, /unrelated\.config/);
    },
  );

  test(
    '只改用例时直跑指定文件，公共初始化或服务实现变更仍跑全套',
    { concurrency: true },
    async (t) => {
      const files = [
        'web/src/a.test.ts',
        'web/tests/b.test.tsx',
        'e2e/home.spec.mjs',
        'e2e/learning.spec.mjs',
      ];
      const plan = planForFiles(t, ...files);
      const web = [
        'npm',
        'run',
        'test:web',
        '--',
        'src/a.test.ts',
        'tests/b.test.tsx',
      ];
      const e2e = ['npm', 'run', 'test:e2e'];
      assert.deepEqual(await plan(), [web, [...e2e, '--', ...files.slice(2)]]);
      assert.deepEqual(await plan('e2e/fixtures.mjs', 'web/tests/setup.ts'), [
        ['npm', 'run', 'test:web'],
        e2e,
      ]);
      assert.deepEqual(await plan('server/index.mjs'), [
        web,
        ['npm', 'run', 'test:server'],
        e2e,
      ]);
    },
  );

  test(
    '指定文件时拒绝混用基准、越界、目录和拼错的文件名',
    { concurrency: true },
    async (t) => {
      const { runAsync, write, mkdir } = sandbox(t);
      write('README.md', '');
      mkdir('docs');
      const results = await Promise.all(
        [
          ['README.md', '--base', 'HEAD'],
          ['../README.md'],
          ['docs'],
          ['missing.md'],
        ].map((args) =>
          runAsync('test-changed', '--dry-run', '--file', ...args),
        ),
      );
      for (const result of results) {
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /--file (和 --base 不能同时使用|需要仓库内已有的文件)/,
        );
        assert.equal(result.stdout, '');
      }
    },
  );

  test(
    'Web 测试配置触发整套覆盖率检查，与常规检查合并后保留浏览器测试',
    { concurrency: true },
    async (t) => {
      const plan = planForFiles(t, 'web/vitest.config.ts', 'web/src/a.test.ts');
      const [r1, r2, r3] = await Promise.all([
        plan(),
        planForFiles(t)('scripts/web-coverage.mjs'),
        plan('web/src/App.tsx', 'scripts/check-all.mjs'),
      ]);
      assert.deepEqual(r1, [['npm', 'run', 'coverage:web']]);
      assert.deepEqual(r2, [
        ['npm', 'run', 'coverage:web'],
        ['npm', 'run', 'test:infra'],
      ]);
      assert.deepEqual(r3, [
        ['npm', 'run', 'check', '--', '--coverage'],
        ['npm', 'run', 'test:e2e'],
      ]);
    },
  );

  test(
    '服务端和工具用例合并执行，改共享文件时只扩大对应组的范围',
    { concurrency: true },
    async (t) => {
      const infra = 'scripts/check-all.test.mjs';
      const server = 'server/config.model.test.mjs';
      const node = ['node', '--test', '--test-reporter=spec'];
      const plan = planForFiles(t, server, infra, server);
      assert.deepEqual(await plan(), [[...node, infra, server]]);
      assert.deepEqual(await plan('scripts/changes.mjs'), [
        ['npm', 'run', 'test:infra'],
        [...node, server],
      ]);
      assert.deepEqual(await plan('server/testing/http.mjs'), [
        ['npm', 'run', 'test:server'],
        ['npm', 'run', 'test:e2e'],
        [...node, infra],
      ]);
      assert.deepEqual(await plan('scripts/check-all.mjs'), [
        ['npm', 'run', 'check'],
      ]);
    },
  );

  test(
    '文档和技能只选一次文档检查，埋点说明另选审计',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      mkdir('scripts');
      write('scripts/analytics-audit.mjs', '');
      write('stryker.config.json', JSON.stringify({ mutate: [] }));
      await gitAsync('add', '.');
      await commitFixture(gitAsync);
      mkdir('.agents/skills/demo');
      mkdir('docs/agents');
      write('.agents/skills/demo/SKILL.md', '');
      write('docs/agents/capture.md', '');
      write('docs/analytics.md', '');
      const result = await runAsync('test-changed', '--dry-run');
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.match(/^npm run .*$/gm), [
        'npm run check:docs',
        'npm run audit:analytics',
      ]);
      await gitAsync('rm', '-q', 'scripts/analytics-audit.mjs');
      const deleted = JSON.parse(
        (await runAsync('test-changed', '--json')).stdout,
      );
      assert.deepEqual(deleted.commands, [['npm', 'run', 'check:all']]);
      assert.match(deleted.fallback, /analytics-audit\.mjs/);
    },
  );

  test(
    '归档跳过选测，删除现行文档仍检查引用，工具自检覆盖文档检查',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      mkdir('docs/adr');
      mkdir('docs/history');
      mkdir('scripts');
      write('stryker.config.json', JSON.stringify({ mutate: [] }));
      write('docs/adr/old.md', '');
      await gitAsync('add', '.');
      await commitFixture(gitAsync);
      const plan = async () =>
        JSON.parse((await runAsync('test-changed', '--json')).stdout).commands;
      write('docs/history/old.md', '');
      assert.deepEqual(await plan(), []);
      await gitAsync('rm', '-q', 'docs/adr/old.md');
      assert.deepEqual(await plan(), [['npm', 'run', 'check:docs']]);
      write('scripts/agent-docs.mjs', '');
      assert.deepEqual(await plan(), [['npm', 'run', 'test:infra']]);
    },
  );

  test(
    '指定语法检查和合并脚本时只选对应的本地检查',
    { concurrency: true },
    async (t) => {
      const plan = planForFiles(t);
      assert.deepEqual(
        await plan(
          'scripts/check.mjs',
          'scripts/merge-patches.mjs',
          'scripts/sync-cloud.mjs',
        ),
        [
          ['npm', 'run', 'check:syntax'],
          ['npm', 'run', 'test:infra'],
        ],
      );
    },
  );

  test(
    '检查入口与源码一起改动时，常规检查只跑一次并保留额外测试',
    { concurrency: true },
    async (t) => {
      const { write, mkdir, runAsync } = sandbox(t);
      const files = [
        'README.md',
        'scripts/check-all.mjs',
        'scripts/check-all.test.mjs',
        'scripts/check.mjs',
        'scripts/analytics-audit.mjs',
        'server/projects.mjs',
        'web/tests/example.test.ts',
        'Cargo.toml',
      ];
      write(
        'stryker.config.json',
        JSON.stringify({ mutate: ['server/projects.mjs'] }),
      );
      for (const dir of ['scripts', 'server', 'web/tests']) mkdir(dir);
      for (const file of files) write(file, '');
      const result = await runAsync(
        'test-changed',
        '--json',
        ...files.flatMap((file) => ['--file', file]),
      );
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).commands, [
        ['npm', 'run', 'check'],
        ['npm', 'run', 'test:rust'],
        ['npm', 'run', 'test:e2e'],
        ['npm', 'run', 'test:mutation'],
      ]);
    },
  );

  test(
    '工作区 ink-kit、quick-ink 与运维脚本精准选测，不再盲目回退',
    { concurrency: true },
    async (t) => {
      const plan = planForFiles(t);
      assert.deepEqual(await plan('apps/quick-ink/src/App.tsx'), [
        ['npm', 'run', 'test:quick-ink'],
      ]);
      assert.deepEqual(
        await plan('packages/ink-kit/native/tablet-mapper-core.swift'),
        [['npm', 'run', 'test:server']],
      );
      assert.deepEqual(
        await plan('scripts/ci-scope.mjs', 'scripts/test-tablet.mjs'),
        [
          ['npm', 'run', 'test:infra'],
          ['npm', 'run', 'check:syntax'],
        ],
      );
      assert.deepEqual(
        await plan(
          'scripts/build-desktop.mjs',
          'scripts/build-webview-app.mjs',
          'scripts/build-markdown.mjs',
          'scripts/build-app-icons.mjs',
          'scripts/typecheck.mjs',
          'scripts/format-check.mjs',
          'scripts/run-e2e.mjs',
          'scripts/run-mutation.mjs',
          'scripts/test-ipc.mjs',
        ),
        [
          ['npm', 'run', 'test:infra'],
          ['npm', 'run', 'format:check'],
          ['npm', 'run', 'test:e2e'],
          ['npm', 'run', 'test:mutation'],
          ['npm', 'run', 'test:ipc'],
          ['npm', 'run', 'typecheck'],
        ],
      );
    },
  );
});
