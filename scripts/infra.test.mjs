import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitFixture, sandbox, spawnAsync } from './fixtures/sandbox.mjs';
import { runFormatCheck } from './format-check.mjs';
import { ensureE2eDist } from './run-e2e.mjs';
import { planMutationRun } from './run-mutation.mjs';
import { writeWebBuildStamp } from './start-workbench.mjs';
import { stageWebCoverage } from './web-coverage.mjs';

describe('infra', { concurrency: true }, () => {
  test(
    '并发 Web 覆盖率各自收集，未完成的检查不覆盖上次报告',
    { concurrency: true },
    (t) => {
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
    },
  );

  test(
    '增量覆盖率只统计变更后的可执行行，包含未跟踪文件和删除块',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      mkdir('work/coverage/web');
      mkdir('web/src');
      write('a.mjs', 'one\ntwo\nthree\nfour\n');
      await gitAsync('add', 'a.mjs');
      await commitFixture(gitAsync);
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
      const result = await runAsync('coverage-changed');
      assert.equal(result.status, 0, result.stderr);
      assert.ok(
        result.stdout.includes('| Node | 66.67% (2/3) | 0.00% (0/1) |'),
      );
      assert.ok(
        result.stdout.includes('| Web | 50.00% (1/2) | 50.00% (1/2) |'),
      );
      write('work/coverage/web/lcov.info', '');
      assert.equal((await runAsync('coverage-changed')).status, 1);
    },
  );

  test(
    '服务端覆盖率分组设限，嵌套源码漏报或被高分掩盖时失败',
    { concurrency: true },
    async (t) => {
      const { write, mkdir, runAsync } = sandbox(t);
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
        return runAsync('verify-server-coverage');
      }
      const adapter = (hits) => record('practice/adapters/index', hits);
      const pass = await verify(90, adapter(75));
      assert.equal(pass.status, 0, pass.stderr);
      assert.equal((await verify(89, adapter(100))).status, 1);
      assert.equal((await verify(100, adapter(74))).status, 1);
      assert.match(
        (await verify(100, '')).stderr,
        /practice\/adapters\/index\.mjs/,
      );
      assert.equal((await verify(100, adapter(101))).status, 1);
      assert.equal(
        (await verify(100, adapter(100).replace('LH:90', ''))).status,
        1,
      );
    },
  );

  test(
    '变异被识别后停止，未被识别时每个服务端测试文件恰好运行一次',
    { concurrency: true },
    async (t) => {
      const { cwd, mkdir, write, read } = sandbox(t);
      const { commandRunner } = JSON.parse(readFileSync('stryker.config.json'));
      const run = () =>
        spawnAsync(commandRunner.command, [], {
          cwd,
          shell: true,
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
      const result = await run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(read('ran').trim().split('\n').sort(), files.toSorted());

      write('ran', '');
      write('server/projects.test.mjs', 'throw new Error("detected");');
      assert.equal((await run()).status, 1);
      assert.equal(read('ran'), '');
    },
  );

  test(
    '总分合格仍逐模块检查，拒绝缺失、超时和低分结果',
    { concurrency: true },
    async (t) => {
      const { write, runAsync } = sandbox(t);
      write(
        'stryker.config.json',
        JSON.stringify({
          mutate: ['a', 'b'],
          jsonReporter: { fileName: 'report.json' },
          thresholds: { break: 95 },
        }),
      );
      const killed = { status: 'Killed', location: { start: { line: 1 } } };
      async function verify(extra) {
        const files = {
          a: { mutants: Array(100).fill(killed) },
          b: { mutants: extra },
        };
        write('report.json', JSON.stringify({ files }));
        return (await runAsync('verify-mutation')).status;
      }
      assert.equal(await verify([killed]), 0);
      assert.equal(await verify([]), 1);
      assert.equal(await verify([{ ...killed, status: 'Survived' }]), 1);
      assert.equal(
        await verify([
          ...Array(99).fill(killed),
          { ...killed, status: 'Timeout' },
        ]),
        1,
      );
    },
  );

  test(
    'CI 按提交范围合并检查，保留重命名前的路径和 npm 补丁的全部检查',
    { concurrency: true },
    async (t) => {
      const { gitAsync, write, mkdir, runAsync } = sandbox(t);
      await gitAsync('init', '-q');
      for (const dir of [
        'web/tests',
        'web/src',
        'docs',
        'server',
        'server/english',
        'scripts',
        'packages/ink-kit/src/engine',
        'packages/ink-kit/native',
        'apps/quick-ink/src',
        'apps/quick-ink/macos',
      ])
        mkdir(dir);
      const commit = async (path) => {
        write(path, 'fixture');
        await gitAsync('add', path);
        await commitFixture(gitAsync);
      };
      const checks = async (base = 'HEAD~1') => {
        const result = await runAsync('ci-scope', base);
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
      await commit('README.md');
      await commit('Cargo.lock');
      assert.deepEqual(await checks(), ['rust=true']);
      await commit('docs/analytics.md');
      assert.deepEqual(await checks(), []);
      assert.deepEqual(await checks('HEAD~2'), ['rust=true']);
      await commit('web/src/App.tsx');
      assert.deepEqual(await checks(), ['code=true', 'browser=true']);
      await commit('web/tests/App.test.tsx');
      assert.deepEqual(await checks(), ['code=true']);
      await commit('web/tests/desktop-commands.json');
      assert.deepEqual(await checks(), ['code=true', 'rust=true']);
      await commit('apps/quick-ink/src/App.tsx');
      assert.deepEqual(await checks(), ['code=true']);
      await commit('apps/quick-ink/macos/QuickInkApp.swift');
      assert.deepEqual(await checks(), ['native=true']);
      await commit('packages/ink-kit/src/engine/engine.ts');
      assert.deepEqual(await checks(), ['code=true', 'browser=true']);
      await commit('packages/ink-kit/native/tablet-mapper-core.swift');
      assert.deepEqual(await checks(), ['code=true', 'native=true']);
      await commit('scripts/format-check.mjs');
      assert.deepEqual(await checks(), ['code=true']);
      await commit('scripts/run-e2e.mjs');
      assert.deepEqual(await checks(), ['code=true', 'browser=true']);
      await commit('scripts/run-mutation.mjs');
      assert.deepEqual(await checks(), ['code=true', 'contracts=true']);
      await commit('scripts/build-desktop.mjs');
      assert.deepEqual(await checks(), ['code=true', 'rust=true']);
      await commit('server/config.model.test.mjs');
      assert.deepEqual(await checks(), ['code=true', 'contracts=true']);
      for (const file of [
        'server/english/handwriting-ocr.mjs',
        'server/swift-service.mjs',
      ]) {
        await commit(file);
        assert.deepEqual(await checks(), [
          'code=true',
          'browser=true',
          'contracts=true',
          'native=true',
        ]);
      }
      await commit('server/index.mjs');
      assert.deepEqual(await checks(), [
        'code=true',
        'browser=true',
        'contracts=true',
      ]);
      await gitAsync('mv', 'server/index.mjs', 'docs/moved.md');
      await commitFixture(gitAsync);
      assert.deepEqual(await checks(), [
        'code=true',
        'browser=true',
        'contracts=true',
      ]);
      await commit('package-lock.json');
      assert.deepEqual(await checks(), full);
      await commit('unknown.config');
      assert.deepEqual(await checks(), full);
      assert.deepEqual(await checks(''), full);
      assert.deepEqual(await checks('missing-base'), full);
    },
  );

  test(
    '快速格式检查缓存命中、内容或配置变化失效、失败文件永不入缓存',
    { concurrency: true },
    (t) => {
      const { cwd, write, mkdir } = sandbox(t);
      write('.prettierrc.json', '{"singleQuote":true}\n');
      mkdir('web');
      write('web/.prettierrc.json', '{"singleQuote":false}\n');
      write('a.mjs', 'export const a = 1;\n');
      write('bad.mjs', 'export const b=2;\n');

      const calls = [];
      let failBad = true;
      const runPrettier = (_root, files) => {
        calls.push([...files]);
        return failBad && files.includes('bad.mjs')
          ? { status: 1, failed: new Set(['bad.mjs']) }
          : { status: 0, failed: new Set() };
      };

      // Failing batch caches passing files, but NEVER caches bad.mjs
      assert.equal(
        runFormatCheck({ root: cwd, runPrettier, quiet: true }).status,
        1,
      );
      assert.deepEqual(calls.at(-1).sort(), [
        '.prettierrc.json',
        'a.mjs',
        'bad.mjs',
        'web/.prettierrc.json',
      ]);
      assert.equal(
        runFormatCheck({ root: cwd, runPrettier, quiet: true }).status,
        1,
      );
      assert.deepEqual(calls.at(-1), ['bad.mjs']);

      // Once fixed, all files are cached and next run checks 0 files
      failBad = false;
      write('bad.mjs', 'export const b = 2;\n');
      assert.equal(
        runFormatCheck({ root: cwd, runPrettier, quiet: true }).status,
        0,
      );
      const hit = runFormatCheck({ root: cwd, runPrettier, quiet: true });
      assert.equal(hit.status, 0);
      assert.equal(hit.checked, 0);

      // Editing one file only re-checks that file
      write('a.mjs', 'export const a = 2;\n');
      const one = runFormatCheck({ root: cwd, runPrettier, quiet: true });
      assert.equal(one.status, 0);
      assert.deepEqual(calls.at(-1), ['a.mjs']);

      // Editing Prettier config invalidates all files
      write('.prettierrc.json', '{"singleQuote":false}\n');
      const cfg = runFormatCheck({ root: cwd, runPrettier, quiet: true });
      assert.equal(cfg.status, 0);
      assert.ok(cfg.checked >= 4);

      // WORKBENCH_FORCE_BUILD=1 bypasses cache
      const forced = runFormatCheck({
        root: cwd,
        env: { WORKBENCH_FORCE_BUILD: '1' },
        runPrettier,
        quiet: true,
      });
      assert.equal(forced.status, 0);
      assert.ok(forced.checked >= 4);
    },
  );

  test(
    'E2E 前端缓存复用同指纹 web/dist，源码或产物改动时重新构建',
    { concurrency: true },
    (t) => {
      const { cwd, write, mkdir } = sandbox(t);
      for (const dir of ['web/src', 'packages/ink-kit/src']) mkdir(dir);
      write('tsconfig.base.json', '{}');
      write('package-lock.json', '{}');
      write('web/package.json', '{}');
      write('web/tsconfig.json', '{}');
      write('web/vite.config.ts', 'export default {};');
      write('web/index.html', '<script src="/src/main.tsx"></script>');
      write('web/src/main.tsx', 'console.log(1);');
      write('packages/ink-kit/package.json', '{}');
      write('packages/ink-kit/src/index.ts', 'export const x = 1;');

      const writeDist = (dir, tag = 'v1') => {
        mkdir(dir + '/assets');
        write(
          dir + '/index.html',
          `<!doctype html><script src="/assets/app-${tag}.js"></script>`,
        );
        write(dir + `/assets/app-${tag}.js`, `console.log("${tag}");`);
      };

      // Pre-existing valid web/dist with matching stamp is copied without rebuilding
      writeDist('web/dist', 'web');
      writeWebBuildStamp(cwd);
      let builds = 0;
      const runBuild = () => {
        builds++;
        writeDist('work/e2e-dist', `b${builds}`);
      };
      const copied = ensureE2eDist({ root: cwd, env: {}, runBuild });
      assert.equal(copied.rebuilt, false);
      assert.equal(copied.copiedFromWeb, true);
      assert.equal(builds, 0);

      // Second run hits e2e cache directly
      const hit = ensureE2eDist({ root: cwd, env: {}, runBuild });
      assert.equal(hit.rebuilt, false);
      assert.equal(hit.copiedFromWeb, false);
      assert.equal(builds, 0);

      // Editing source invalidates both caches and rebuilds
      write('web/src/main.tsx', 'console.log(2);');
      const edited = ensureE2eDist({ root: cwd, env: {}, runBuild });
      assert.equal(edited.rebuilt, true);
      assert.equal(builds, 1);

      // Deleting an e2e-dist asset triggers rebuild
      rmSync(join(cwd, 'work/e2e-dist/assets/app-b1.js'));
      const tampered = ensureE2eDist({ root: cwd, env: {}, runBuild });
      assert.equal(tampered.rebuilt, true);
      assert.equal(builds, 2);

      // WORKBENCH_FORCE_BUILD=1 always rebuilds
      const forced = ensureE2eDist({
        root: cwd,
        env: { WORKBENCH_FORCE_BUILD: '1' },
        runBuild,
      });
      assert.equal(forced.rebuilt, true);
      assert.equal(builds, 3);
    },
  );

  test(
    '变异测试规划器按测试/配置指纹决定增量复用或强制全跑',
    { concurrency: true },
    (t) => {
      const { cwd, write, mkdir } = sandbox(t);
      mkdir('server');
      mkdir('node_modules/.cache/workbench');
      write(
        'stryker.config.json',
        JSON.stringify({ mutate: ['server/target.mjs'] }),
      );
      write('package.json', '{}');
      write('package-lock.json', '{}');
      write('server/target.mjs', 'export const x = 1;');
      write('server/target.test.mjs', 'test');

      // Missing incremental file forces full run
      const first = planMutationRun({ root: cwd, env: {}, cpus: 10 });
      assert.equal(first.forceFull, true);
      assert.equal(first.concurrency, 8);
      assert.ok(first.strykerArgs.includes('--force'));

      // Matching stamp + existing incremental file allows incremental reuse even if mutated target edits
      write('node_modules/.cache/workbench/stryker-incremental.json', '{}');
      write(
        'node_modules/.cache/workbench/stryker-env.stamp.json',
        JSON.stringify({ version: 1, envFingerprint: first.envFingerprint }),
      );
      write('server/target.mjs', 'export const x = 2;');
      const warm = planMutationRun({ root: cwd, env: {}, cpus: 10 });
      assert.equal(warm.forceFull, false);
      assert.ok(!warm.strykerArgs.includes('--force'));

      // Editing any test file invalidates env stamp and forces full run
      write('server/target.test.mjs', 'test v2');
      const testEdited = planMutationRun({ root: cwd, env: {}, cpus: 10 });
      assert.equal(testEdited.forceFull, true);
      assert.ok(testEdited.strykerArgs.includes('--force'));

      // WORKBENCH_FORCE_BUILD=1 always forces full run
      const forced = planMutationRun({
        root: cwd,
        env: { WORKBENCH_FORCE_BUILD: '1' },
        cpus: 10,
      });
      assert.equal(forced.forceFull, true);
    },
  );
});
