import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { commitFixture, sandbox } from './fixtures/sandbox.mjs';

function planForFiles(t, ...files) {
  const { write, mkdir, run } = sandbox(t);
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  return (...extra) => {
    const args = [...files, ...extra].flatMap((file) => {
      mkdir(dirname(file));
      write(file, '');
      return ['--file', file];
    });
    const result = run('test-changed', '--json', ...args);
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.fallback, null);
    return plan.commands;
  };
}

test('增量选择读取变异范围，包含未跟踪文件，遇到删除或未知基准回退', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  mkdir('server');
  write('stryker.config.json', JSON.stringify({ mutate: ['server/new.mjs'] }));
  write('server/existing.mjs', '');
  git('add', '.');
  commitFixture(git);
  const plan = (...args) => {
    const result = run('test-changed', '--dry-run', ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout
      .split('\n')
      .filter((line) => line.startsWith('npm run'));
  };
  write('README.md', 'docs');
  assert.deepEqual(plan(), ['npm run check:docs']);
  write('server/new.mjs', '');
  assert.deepEqual(plan(), [
    'npm run check:docs',
    'npm run test:server',
    'npm run test:e2e',
    'npm run test:mutation',
  ]);
  assert.deepEqual(plan('--base', 'no-such-base'), ['npm run check:all']);
  git('rm', '-q', 'server/existing.mjs');
  assert.deepEqual(plan(), ['npm run check:all']);
});

test('按文件预览只选择指定路径，去重且不执行命令', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  mkdir('server');
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  write('server/example.test.mjs', '');
  git('add', '.');
  commitFixture(git);
  write('unrelated.config', '');
  write('AGENTS.md', '');
  const result = run(
    'test-changed',
    '--json',
    '--file',
    'server/example.test.mjs',
    '--file',
    './AGENTS.md',
    '--file',
    'AGENTS.md',
  );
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
  const all = JSON.parse(run('test-changed', '--json').stdout);
  assert.equal(all.base, 'HEAD');
  assert.deepEqual(all.commands, [['npm', 'run', 'check:all']]);
  assert.match(all.fallback, /unrelated\.config/);
});

test('只改用例时直跑指定文件，公共初始化或服务实现变更仍跑全套', (t) => {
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
  assert.deepEqual(plan(), [web, [...e2e, '--', ...files.slice(2)]]);
  assert.deepEqual(plan('e2e/fixtures.mjs', 'web/tests/setup.ts'), [
    ['npm', 'run', 'test:web'],
    e2e,
  ]);
  assert.deepEqual(plan('server/index.mjs'), [
    web,
    ['npm', 'run', 'test:server'],
    e2e,
  ]);
});

test('指定文件时拒绝混用基准、越界、目录和拼错的文件名', (t) => {
  const { run, write, mkdir } = sandbox(t);
  write('README.md', '');
  mkdir('docs');
  for (const args of [
    ['README.md', '--base', 'HEAD'],
    ['../README.md'],
    ['docs'],
    ['missing.md'],
  ]) {
    const result = run('test-changed', '--dry-run', '--file', ...args);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /--file (和 --base 不能同时使用|需要仓库内已有的文件)/,
    );
    assert.equal(result.stdout, '');
  }
});

test('Web 测试配置触发整套覆盖率检查，与常规检查合并后保留浏览器测试', (t) => {
  const plan = planForFiles(t, 'web/vitest.config.ts', 'web/src/a.test.ts');
  assert.deepEqual(plan(), [['npm', 'run', 'coverage:web']]);
  assert.deepEqual(planForFiles(t)('scripts/web-coverage.mjs'), [
    ['npm', 'run', 'coverage:web'],
    ['npm', 'run', 'test:infra'],
  ]);
  assert.deepEqual(plan('web/src/App.tsx', 'scripts/check-all.mjs'), [
    ['npm', 'run', 'check', '--', '--coverage'],
    ['npm', 'run', 'test:e2e'],
  ]);
});

test('服务端和工具用例合并执行，改共享文件时只扩大对应组的范围', (t) => {
  const infra = 'scripts/check-all.test.mjs';
  const server = 'server/config.model.test.mjs';
  const node = ['node', '--test', '--test-reporter=spec'];
  const plan = planForFiles(t, server, infra, server);
  assert.deepEqual(plan(), [[...node, infra, server]]);
  assert.deepEqual(plan('scripts/changes.mjs'), [
    ['npm', 'run', 'test:infra'],
    [...node, server],
  ]);
  assert.deepEqual(plan('server/testing/http.mjs'), [
    ['npm', 'run', 'test:server'],
    ['npm', 'run', 'test:e2e'],
    [...node, infra],
  ]);
  assert.deepEqual(plan('scripts/check-all.mjs'), [['npm', 'run', 'check']]);
});

test('文档和技能只选一次文档检查，埋点说明另选审计', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  mkdir('scripts');
  write('scripts/analytics-audit.mjs', '');
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  git('add', '.');
  commitFixture(git);
  mkdir('.agents/skills/demo');
  mkdir('docs/agents');
  write('.agents/skills/demo/SKILL.md', '');
  write('docs/agents/capture.md', '');
  write('docs/analytics.md', '');
  const result = run('test-changed', '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.match(/^npm run .*$/gm), [
    'npm run check:docs',
    'npm run audit:analytics',
  ]);
  git('rm', '-q', 'scripts/analytics-audit.mjs');
  const deleted = JSON.parse(run('test-changed', '--json').stdout);
  assert.deepEqual(deleted.commands, [['npm', 'run', 'check:all']]);
  assert.match(deleted.fallback, /analytics-audit\.mjs/);
});

test('归档跳过选测，删除现行文档仍检查引用，工具自检覆盖文档检查', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  mkdir('docs/adr');
  mkdir('docs/history');
  mkdir('scripts');
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  write('docs/adr/old.md', '');
  git('add', '.');
  commitFixture(git);
  const plan = () => JSON.parse(run('test-changed', '--json').stdout).commands;
  write('docs/history/old.md', '');
  assert.deepEqual(plan(), []);
  git('rm', '-q', 'docs/adr/old.md');
  assert.deepEqual(plan(), [['npm', 'run', 'check:docs']]);
  write('scripts/agent-docs.mjs', '');
  assert.deepEqual(plan(), [['npm', 'run', 'test:infra']]);
});

test('指定语法检查和合并脚本时只选对应的本地检查', (t) => {
  const plan = planForFiles(t);
  assert.deepEqual(
    plan(
      'scripts/check.mjs',
      'scripts/merge-patches.mjs',
      'scripts/sync-cloud.mjs',
    ),
    [
      ['npm', 'run', 'check:syntax'],
      ['npm', 'run', 'test:infra'],
    ],
  );
});

test('检查入口与源码一起改动时，常规检查只跑一次并保留额外测试', (t) => {
  const { write, mkdir, run } = sandbox(t);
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
  const result = run(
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
});

test('工作区 ink-kit、quick-ink 与运维脚本精准选测，不再盲目回退', (t) => {
  const plan = planForFiles(t);
  assert.deepEqual(plan('apps/quick-ink/src/App.tsx'), [
    ['npm', 'run', 'test:quick-ink'],
  ]);
  assert.deepEqual(plan('packages/ink-kit/native/tablet-mapper-core.swift'), [
    ['npm', 'run', 'test:server'],
  ]);
  assert.deepEqual(plan('scripts/ci-scope.mjs', 'scripts/test-tablet.mjs'), [
    ['npm', 'run', 'test:infra'],
    ['npm', 'run', 'check:syntax'],
  ]);
});
