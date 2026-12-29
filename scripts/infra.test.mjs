import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitFixture, sandbox } from './fixtures/sandbox.mjs';
import { stageWebCoverage } from './web-coverage.mjs';

test('并发 Web 覆盖率各自收集，未完成的检查不覆盖上次报告', (t) => {
  const { cwd, read } = sandbox(t);
  const output = join(cwd, 'work/coverage/web');
  const first = stageWebCoverage(output);
  const second = stageWebCoverage(output);
  function complete(run, name) {
    writeFileSync(join(run.directory, 'lcov.info'), name);
    writeFileSync(join(run.directory, 'coverage-summary.json'), name);
    run.finish();
  }
  complete(second, 'second');
  assert.equal(read('work/coverage/web/lcov.info'), 'second');
  complete(first, 'first');
  const interrupted = stageWebCoverage(output);
  writeFileSync(join(interrupted.directory, 'lcov.info'), 'partial');
  interrupted.finish();
  assert.equal(read('work/coverage/web/lcov.info'), 'first');
  assert.equal(read('work/coverage/web/coverage-summary.json'), 'first');
  assert.deepEqual(readdirSync(join(cwd, 'work/coverage')), ['web']);
});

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

test('服务端覆盖率分组设限，嵌套源码漏报或被高分掩盖时失败', (t) => {
  const { write, mkdir, run } = sandbox(t);
  mkdir('work/coverage');
  mkdir('server/practice/adapters');
  mkdir('server/testing');
  write('server/index.mjs', '');
  write('server/practice/adapters/index.mjs', '');
  write('server/practice.test.mjs', '');
  write('server/testing/http.mjs', '');
  const record = (path, branches) =>
    `SF:server/${path}.mjs\nLF:100\nLH:90\nBRF:100\nBRH:${branches}\nFNF:100\nFNH:85\nend_of_record\n`;
  function verify(core, practice) {
    write('work/coverage/server.info', record('index', core) + practice);
    return run('verify-server-coverage');
  }
  const adapter = (hits) => record('practice/adapters/index', hits);
  const pass = verify(90, adapter(75));
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(verify(89, adapter(100)).status, 1);
  assert.equal(verify(100, adapter(74)).status, 1);
  assert.match(verify(100, '').stderr, /practice\/adapters\/index\.mjs/);
  assert.equal(verify(100, adapter(101)).status, 1);
  assert.equal(verify(100, adapter(100).replace('LH:90', '')).status, 1);
});

test('变异被识别后停止，未被识别时每个服务端测试文件恰好运行一次', (t) => {
  const { cwd, mkdir, write, read } = sandbox(t);
  const { commandRunner } = JSON.parse(readFileSync('stryker.config.json'));
  const run = () =>
    spawnSync(commandRunner.command, {
      cwd,
      shell: true,
      encoding: 'utf8',
      // Run a fresh Node test runner in the fixture.
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
  mkdir('server');
  const files = ['projects', 'workbench', 'projects.extra', 'new'];
  for (const file of files) {
    write(
      `server/${file}.test.mjs`,
      `import { appendFileSync } from 'node:fs';
       appendFileSync('ran', '${file}\\n');`,
    );
  }
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(read('ran').trim().split('\n').sort(), files.toSorted());

  write('ran', '');
  write('server/projects.test.mjs', 'throw new Error("detected");');
  assert.equal(run().status, 1);
  assert.equal(read('ran'), '');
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

test('CI 按提交范围合并检查，保留重命名前的路径和 npm 补丁的全部检查', (t) => {
  const { git, write, mkdir, run } = sandbox(t);
  git('init', '-q');
  for (const dir of [
    'web/tests',
    'web/src',
    'docs',
    'server',
    'server/english',
    'packages/ink-kit/src/engine',
    'packages/ink-kit/native',
    'apps/quick-ink/src',
    'apps/quick-ink/macos',
  ])
    mkdir(dir);
  const commit = (path) => {
    write(path, 'fixture');
    git('add', path);
    commitFixture(git);
  };
  const checks = (base = 'HEAD~1') => {
    const result = run('ci-scope', base);
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split('\n');
    assert.deepEqual(
      lines.map((line) => line.split('=')[0]),
      ['code', 'browser', 'contracts', 'rust', 'native'],
    );
    return lines.filter((line) => !line.endsWith('=false'));
  };
  const full = [
    'code=true',
    'browser=true',
    'contracts=true',
    'rust=true',
    'native=true',
  ];
  commit('README.md');
  commit('Cargo.lock');
  assert.deepEqual(checks(), ['rust=true']);
  commit('docs/analytics.md');
  assert.deepEqual(checks(), []);
  assert.deepEqual(checks('HEAD~2'), ['rust=true']);
  commit('web/src/App.tsx');
  assert.deepEqual(checks(), ['code=true', 'browser=true']);
  commit('web/tests/App.test.tsx');
  assert.deepEqual(checks(), ['code=true']);
  commit('web/tests/desktop-commands.json');
  assert.deepEqual(checks(), ['code=true', 'rust=true']);
  commit('apps/quick-ink/src/App.tsx');
  assert.deepEqual(checks(), ['code=true']);
  commit('apps/quick-ink/macos/QuickInkApp.swift');
  assert.deepEqual(checks(), ['native=true']);
  commit('packages/ink-kit/src/engine/engine.ts');
  assert.deepEqual(checks(), ['code=true', 'browser=true']);
  commit('packages/ink-kit/native/tablet-mapper-core.swift');
  assert.deepEqual(checks(), ['code=true', 'native=true']);
  commit('server/config.model.test.mjs');
  assert.deepEqual(checks(), ['code=true', 'contracts=true']);
  for (const file of [
    'server/english/handwriting-ocr.mjs',
    'server/swift-service.mjs',
  ]) {
    commit(file);
    assert.deepEqual(checks(), [
      'code=true',
      'browser=true',
      'contracts=true',
      'native=true',
    ]);
  }
  commit('server/index.mjs');
  assert.deepEqual(checks(), ['code=true', 'browser=true', 'contracts=true']);
  git('mv', 'server/index.mjs', 'docs/moved.md');
  commitFixture(git);
  assert.deepEqual(checks(), ['code=true', 'browser=true', 'contracts=true']);
  commit('package-lock.json');
  assert.deepEqual(checks(), full);
  commit('unknown.config');
  assert.deepEqual(checks(), full);
  assert.deepEqual(checks(''), full);
  assert.deepEqual(checks('missing-base'), full);
});
