import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitFixture, sandbox } from './fixtures/sandbox.mjs';
import { createReport } from './test-report.mjs';

async function taskWorkspace(t) {
  const repo = sandbox(t);
  const { gitAsync, mkdir, write } = repo;
  await gitAsync('init', '-q');
  mkdir('server');
  write('.gitignore', 'work/\n.env\n');
  write('stryker.config.json', JSON.stringify({ mutate: [] }));
  write('server/example.test.mjs', "console.log('good');");
  write('README.md', 'original');
  await gitAsync('add', '.');
  await commitFixture(gitAsync);
  return repo;
}

describe('test-report', { concurrency: true }, () => {
  test(
    '任务快照隔离已有改动，继续编辑已暂存和未跟踪文件时仍选测',
    { concurrency: true },
    async (t) => {
      const { runAsync, gitAsync, write } = await taskWorkspace(t);
      write('unrelated.config', 'would trigger check:all');
      write('server/example.test.mjs', 'staged');
      await gitAsync('add', 'server/example.test.mjs');
      write('server/example.test.mjs', 'unstaged');
      write('guide.md', 'already here');
      const start = await runAsync('test-changed', '--snapshot');
      assert.equal(start.status, 0, start.stderr);
      const id = start.stdout.trim();
      const plan = async () => {
        const result = await runAsync('test-changed', '--since', id, '--json');
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
      };
      write('.env', 'ignored');
      assert.deepEqual((await plan()).files, []);
      write('guide.md', 'now changed');
      write('server/example.test.mjs', 'new edit');
      write('extra.md', 'new file');
      const current = await plan();
      assert.deepEqual(current.files, [
        'extra.md',
        'guide.md',
        'server/example.test.mjs',
      ]);
      assert.deepEqual(current.commands, [
        ['npm', 'run', 'check:docs'],
        ['node', '--test', '--test-reporter=spec', 'server/example.test.mjs'],
      ]);
      assert.equal(current.since, id);
      assert.equal(current.base, null);
      assert.equal(
        await gitAsync('show', ':server/example.test.mjs'),
        'staged',
      );
      await gitAsync('rm', '-q', 'README.md');
      assert.ok((await plan()).files.includes('README.md'));
    },
  );

  test(
    '任务预览标明新增、修改和删除，重命名保留旧路径并说明回退',
    { concurrency: true },
    async (t) => {
      const { runAsync, gitAsync, write } = await taskWorkspace(t);
      const id = (await runAsync('test-changed', '--snapshot')).stdout.trim();
      await gitAsync('mv', 'server/example.test.mjs', 'server/new.test.mjs');
      write('README.md', 'edited');
      const plan = JSON.parse(
        (await runAsync('test-changed', '--since', id, '--json')).stdout,
      );
      assert.deepEqual(plan.changes, {
        added: ['server/new.test.mjs'],
        modified: ['README.md'],
        deleted: ['server/example.test.mjs'],
      });
      assert.deepEqual(plan.commands, [['npm', 'run', 'check:all']]);
      assert.match(plan.fallback, /server\/example.test.mjs/);
    },
  );

  test(
    '任务快照参数错误、丢失或内容损坏时停止，避免误跑全量检查',
    { concurrency: true },
    async (t) => {
      const { runAsync, write } = await taskWorkspace(t);
      const id = (await runAsync('test-changed', '--snapshot')).stdout.trim();
      write('work/agent/snapshots/' + id + '.json', '[]');
      const cases = [
        ['--snapshot', '--json'],
        ['--since', id, '--base', 'HEAD'],
        ['--since', id, '--file', 'README.md'],
        ['--since', '../README.md'],
        ['--since', '0'.repeat(64)],
        ['--since', id],
      ];
      const results = await Promise.all(
        cases.map((args) => runAsync('test-changed', ...args)),
      );
      for (let i = 0; i < cases.length; i++) {
        const result = results[i];
        assert.equal(result.status, 1, cases[i].join(' '));
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /快照|--since/);
      }
    },
  );

  test(
    '自验报告保留失败命令、有限诊断和日志，继续跑完选中的检查',
    { concurrency: true },
    async (t) => {
      const { runAsync, write, read } = await taskWorkspace(t);
      write(
        'package.json',
        JSON.stringify({ scripts: { 'check:docs': 'node fail.mjs' } }),
      );
      write('server/unrelated.test.mjs', 'throw new Error("unrelated");');
      write(
        'fail.mjs',
        "console.log('start-' + 'x'.repeat(10000)); console.error('bad-link'); process.exitCode = 2;",
      );
      const args = [
        '--report',
        '--file',
        'README.md',
        '--file',
        'server/example.test.mjs',
      ];
      const preview = await runAsync('test-changed', ...args, '--dry-run');
      assert.equal(preview.status, 0, preview.stderr);
      const plan = JSON.parse(preview.stdout);
      assert.equal(plan.status, 'planned');
      assert.deepEqual(plan.results, []);
      const checked = await runAsync('test-changed', ...args);
      assert.equal(checked.status, 1, checked.stderr);
      const report = JSON.parse(checked.stdout);
      assert.equal(report.status, 'failed');
      assert.deepEqual(
        report.results.map((item) => item.command),
        plan.commands,
      );
      const [failed, passed] = report.results;
      assert.equal(failed.exitCode, 2);
      assert.match(failed.tail, /bad-link/);
      assert.ok(failed.tail.length <= 4096);
      assert.match(read(failed.log), /start-.*bad-link/s);
      assert.equal(passed.exitCode, 0);
      assert.equal(passed.tail, undefined);
      assert.ok(passed.durationMs >= 0);
      assert.match(read(passed.log), /good/);
    },
  );

  test(
    '并发自验按计划保留日志，启动失败后继续调度并等待所有进程退出',
    { concurrency: true },
    async (t) => {
      const { cwd } = sandbox(t);
      const ready = join(cwd, 'ready');
      const done = join(cwd, 'done');
      // The first command cannot finish until the third one runs.
      const commands = [
        [
          process.execPath,
          '--input-type=module',
          '-e',
          `import { existsSync, writeFileSync } from 'node:fs';
       import { setTimeout } from 'node:timers/promises';
       const deadline = Date.now() + 10000;
       while (!existsSync(process.argv[1])) {
         if (Date.now() > deadline) throw Error('waiting for peer');
         await setTimeout(10);
       }
       writeFileSync(process.argv[2], '');
       console.log('first');`,
          ready,
          done,
        ],
        [join(cwd, 'missing-command')],
        [
          process.execPath,
          '-e',
          "require('node:fs').writeFileSync(process.argv[1], ''); console.error('third'); process.exitCode = 2;",
          ready,
        ],
      ];
      const report = await createReport(
        { commands, files: [] },
        {
          concurrency: 2,
          current: new Map(),
          inspect: () => new Map(existsSync(done) ? [['done', '1']] : []),
        },
      );
      const [first, missing, third] = report.results;
      t.after(() =>
        rmSync(dirname(first.log), { recursive: true, force: true }),
      );
      assert.equal(report.status, 'failed');
      assert.deepEqual(report.changedDuringRun, ['done']);
      assert.deepEqual(
        report.results.map((r) => r.command),
        commands,
      );
      assert.deepEqual(
        report.results.map((r) => r.exitCode),
        [0, null, 2],
      );
      assert.match(missing.tail, /ENOENT/);
      assert.equal(readFileSync(first.log, 'utf8'), 'first\n');
      assert.equal(third.tail, 'third');
    },
  );

  test(
    '自验区分无任务、通过和验证期间工作区又发生变化',
    { concurrency: true },
    async (t) => {
      const { runAsync, write } = await taskWorkspace(t);
      write(
        'package.json',
        JSON.stringify({ scripts: { 'check:docs': 'echo passed' } }),
      );
      const id = (await runAsync('test-changed', '--snapshot')).stdout.trim();
      const verify = async (expectedStatus) => {
        const result = await runAsync(
          'test-changed',
          '--since',
          id,
          '--report',
        );
        assert.equal(
          result.status,
          expectedStatus,
          result.stdout + result.stderr,
        );
        return JSON.parse(result.stdout);
      };
      assert.equal((await verify(0)).status, 'skipped');
      write('README.md', 'edited');
      assert.equal((await verify(0)).status, 'passed');
      write(
        'server/example.test.mjs',
        "import { writeFileSync } from 'node:fs'; writeFileSync('README.md', 'later');",
      );
      const stale = await verify(1);
      assert.equal(stale.status, 'stale');
      assert.deepEqual(stale.changedDuringRun, ['README.md']);
      assert.equal(
        (await runAsync('test-changed', '--json', '--report')).status,
        1,
      );
    },
  );

  test(
    '代理预览反查现行文档和技能中指向文件或目录的行号',
    { concurrency: true },
    async (t) => {
      const { runAsync, write, mkdir } = await taskWorkspace(t);
      mkdir('docs/history');
      mkdir('.agents/skills/demo');
      write('docs/history/old.md', '[旧指南](../../server/)');
      write(
        'docs/testing.md',
        [
          '[相关检查](../server/example.test.mjs#测试)',
          '[同目录](../server/)',
          '[无关链接](../server/another.mjs)',
          '~~~md',
          '[代码样例](../server/)',
          '~~~',
        ].join('\n'),
      );
      write('.agents/skills/demo/SKILL.md', '运行 `server/example.test.mjs`。');
      const preview = await runAsync(
        'test-changed',
        '--file',
        'server/example.test.mjs',
        '--report',
        '--dry-run',
      );
      assert.equal(preview.status, 0, preview.stderr);
      assert.deepEqual(JSON.parse(preview.stdout).references, {
        'server/example.test.mjs': [
          '.agents/skills/demo/SKILL.md:1',
          'docs/testing.md:1',
        ],
        'server/': ['docs/testing.md:2'],
      });
    },
  );

  test(
    '查看选测帮助无需 Git 或依赖，不执行检查',
    { concurrency: true },
    async (t) => {
      const { runAsync } = sandbox(t);
      const help = await runAsync('test-changed', '--help');
      assert.equal(help.status, 0, help.stderr);
      for (const option of [
        '--since',
        '--snapshot',
        '--report',
        '--dry-run',
        '--file',
        '--json',
        '--base',
      ]) {
        assert.ok(help.stdout.includes(option), option);
      }
    },
  );

  test(
    '文档索引不可读时仍返回所选检查的实际结果',
    { concurrency: true },
    async (t) => {
      const { runAsync, mkdir } = await taskWorkspace(t);
      mkdir('docs/broken.md');
      const result = await runAsync(
        'test-changed',
        '--file',
        'server/example.test.mjs',
        '--report',
      );
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.ok(report.referenceError);
      assert.equal(report.status, 'passed');
      assert.equal(report.results[0].exitCode, 0);
    },
  );
});
