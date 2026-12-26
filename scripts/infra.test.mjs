import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'workbench-infra-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Git hooks export the parent repository's index and working directory.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return {
    git: (...args) => execFileSync('git', args, { cwd, env }),
    write(path, content) {
      writeFileSync(join(cwd, path), content);
    },
    mkdir(path) {
      mkdirSync(join(cwd, path), { recursive: true });
    },
    run: (name, ...args) =>
      spawnSync(
        process.execPath,
        [resolve('scripts/' + name + '.mjs'), ...args],
        { cwd, env, encoding: 'utf8' },
      ),
  };
}

test('增量覆盖率只统计变更后的可执行行，包含未跟踪文件和删除块', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  mkdir('work/coverage/web');
  mkdir('web/src');
  write('a.mjs', 'one\ntwo\nthree\nfour\n');
  git('add', 'a.mjs');
  commitFixture(git);
  write('a.mjs', 'changed\ntwo\nfour\n');
  write('web/src/b.ts', 'one\ntwo\n');
  write(
    'work/coverage/server.info',
    'SF:a.mjs\nDA:1,0\nDA:2,1\nDA:3,1\nLF:3\nLH:2\nend_of_record\n',
  );
  write(
    'work/coverage/web/lcov.info',
    'SF:src/b.ts\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n',
  );
  const result = run('coverage-changed');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('| Node | 66.67% (2/3) | 0.00% (0/1) |'));
  assert.ok(result.stdout.includes('| Web | 50.00% (1/2) | 50.00% (1/2) |'));
  write('work/coverage/web/lcov.info', '');
  assert.equal(run('coverage-changed').status, 1);
});

test('总分合格仍逐模块检查，拒绝缺失、超时和低分结果', (t) => {
  const { write, run } = sandbox(t);
  write(
    'stryker.config.json',
    JSON.stringify({
      mutate: ['a', 'b'],
      jsonReporter: { fileName: 'report.json' },
      thresholds: { break: 95 },
    }),
  );
  const killed = { status: 'Killed', location: { start: { line: 1 } } };
  function verify(extra) {
    const files = {
      a: { mutants: Array(100).fill(killed) },
      b: { mutants: extra },
    };
    write('report.json', JSON.stringify({ files }));
    return run('verify-mutation').status;
  }
  assert.equal(verify([killed]), 0);
  assert.equal(verify([]), 1);
  assert.equal(verify([{ ...killed, status: 'Survived' }]), 1);
  assert.equal(
    verify([...Array(99).fill(killed), { ...killed, status: 'Timeout' }]),
    1,
  );
});

function commitFixture(git) {
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '-qm',
    'fixture',
  );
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
  assert.deepEqual(plan(), []);
  write('server/new.mjs', '');
  assert.deepEqual(plan(), [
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
      ['npm', 'run', 'test:infra'],
      ['npm', 'run', 'test:server'],
    ],
    fallback: null,
  });
  const all = JSON.parse(run('test-changed', '--json').stdout);
  assert.equal(all.base, 'HEAD');
  assert.deepEqual(all.commands, [['npm', 'run', 'check:all']]);
  assert.match(all.fallback, /unrelated\.config/);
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

test('技能和导航触发工具自检，埋点说明触发审计', (t) => {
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
    'npm run test:infra',
    'npm run audit:analytics',
  ]);
  git('rm', '-q', 'scripts/analytics-audit.mjs');
  const deleted = JSON.parse(run('test-changed', '--json').stdout);
  assert.deepEqual(deleted.commands, [['npm', 'run', 'check:all']]);
  assert.match(deleted.fallback, /analytics-audit\.mjs/);
});
