import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sandbox } from './fixtures/sandbox.mjs';
import { githubRepoFromRemote, isSensitivePath } from './sync-cloud.mjs';

const execFileAsync = promisify(execFile);

async function setupRemoteRepo(t) {
  const box = sandbox(t);
  const bare = mkdtempSync(join(tmpdir(), 'workbench-remote-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  await Promise.all([
    execFileAsync(
      'git',
      ['init', '--bare', '-q', '--initial-branch=main', bare],
      { env },
    ),
    box.gitAsync('init', '-q', '--initial-branch=main'),
  ]);
  appendFileSync(
    join(box.cwd, '.git/config'),
    `[user]\n\tname = Test\n\temail = test@example.invalid\n[commit]\n\tgpgsign = false\n[core]\n\thooksPath = /dev/null\n[remote "origin"]\n\turl = ${bare}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  box.write('.gitignore', 'work/\n.env\n');
  box.write('a.txt', 'v1\n');
  box.write('b.txt', 'v1\n');
  await box.gitAsync('add', '.gitignore', 'a.txt', 'b.txt');
  await box.gitAsync('commit', '-qm', 'init');
  await box.gitAsync('push', '-qu', 'origin', 'main');

  return {
    ...box,
    bare,
    remoteHead: async () =>
      (
        await execFileAsync(
          'git',
          ['--git-dir', bare, 'rev-parse', 'refs/heads/main'],
          { encoding: 'utf8', env },
        )
      ).stdout.trim(),
    remoteFiles: async () =>
      (
        await execFileAsync(
          'git',
          [
            '--git-dir',
            bare,
            'show',
            '--name-only',
            '-z',
            '--pretty=format:',
            'main',
          ],
          { encoding: 'utf8', env },
        )
      ).stdout
        .split('\0')
        .filter(Boolean)
        .sort(),
    async pushFromPeer(filename, content, message = 'peer update') {
      const peer = mkdtempSync(join(tmpdir(), 'workbench-peer-'));
      t.after(() => rmSync(peer, { recursive: true, force: true }));
      await execFileAsync('git', ['clone', '-q', bare, peer], { env });
      appendFileSync(
        join(peer, '.git/config'),
        '[user]\n\tname = Peer\n\temail = peer@example.invalid\n[commit]\n\tgpgsign = false\n',
      );
      await execFileAsync(
        process.execPath,
        [
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(join(peer, filename))}, ${JSON.stringify(content)})`,
        ],
        { env },
      );
      await execFileAsync('git', ['add', filename], { cwd: peer, env });
      await execFileAsync('git', ['commit', '-qm', message], {
        cwd: peer,
        env,
      });
      await execFileAsync('git', ['push', '-q', 'origin', 'main'], {
        cwd: peer,
        env,
      });
    },
  };
}

describe('sync-cloud', { concurrency: true }, () => {
  test(
    '敏感路径与 GitHub 远端地址解析正确拦截高风险文件',
    { concurrency: true },
    () => {
      assert.equal(isSensitivePath('.env'), true);
      assert.equal(isSensitivePath('web/.env.local'), true);
      assert.equal(isSensitivePath('.env.example'), false);
      assert.equal(isSensitivePath('work/agent/snapshots/abc.json'), true);
      assert.equal(isSensitivePath('keys/id_ed25519'), true);
      assert.equal(isSensitivePath('certs/server.pem'), true);
      assert.equal(isSensitivePath('data/notes.db-wal'), true);
      assert.equal(isSensitivePath('docs/.DS_Store'), true);
      assert.equal(isSensitivePath('scripts/sync-cloud.mjs'), false);

      assert.equal(
        githubRepoFromRemote(
          'https://github.com/cuiliangruihai/learning-workbench.git',
        ),
        'cuiliangruihai/learning-workbench',
      );
      assert.equal(
        githubRepoFromRemote(
          'git@github.com:cuiliangruihai/learning-workbench.git',
        ),
        'cuiliangruihai/learning-workbench',
      );
      assert.equal(githubRepoFromRemote('/tmp/bare-repo'), null);
    },
  );

  test(
    '按任务快照只提交本次任务文件，跳过工作区中无关脏改动',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      // Pre-existing unrelated dirty edit and untracked file
      repo.write('b.txt', 'unrelated dirty work\n');
      repo.write('scratch.txt', 'wip\n');

      const snap = await repo.runAsync('test-changed', '--snapshot');
      assert.equal(snap.status, 0, snap.stderr);
      const snapshotId = snap.stdout.trim();

      // Task edits a.txt and adds new.txt
      repo.write('a.txt', 'v2 from agent\n');
      repo.write('new.txt', 'created by agent\n');

      const dry = await repo.runAsync(
        'sync-cloud',
        '--json',
        '--dry-run',
        '-m',
        'feat: update a and add new',
        '--since',
        snapshotId,
      );
      assert.equal(dry.status, 0, dry.stderr);
      const plan = JSON.parse(dry.stdout);
      assert.equal(plan.status, 'planned');
      assert.deepEqual(plan.files, ['a.txt', 'new.txt']);

      const synced = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'feat: update a and add new',
        '--since',
        snapshotId,
      );
      assert.equal(synced.status, 0, synced.stderr);
      const result = JSON.parse(synced.stdout);
      assert.equal(result.status, 'synced');
      assert.equal(result.committed, true);
      assert.equal(result.pushed, true);
      assert.deepEqual(result.files, ['a.txt', 'new.txt']);
      assert.equal(result.commitSha, await repo.remoteHead());
      assert.deepEqual(await repo.remoteFiles(), ['a.txt', 'new.txt']);

      // Unrelated dirty changes remain untouched in the working tree
      assert.equal(repo.read('b.txt'), 'unrelated dirty work\n');
      assert.equal(repo.read('scratch.txt'), 'wip\n');
    },
  );

  test(
    '批量核对文件时区分增删和未改动项，文件名中的通配符不会扩大提交范围',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      repo.write('draft*.txt', 'original');
      await repo.gitAsync('add', 'draft*.txt');
      await repo.gitAsync('commit', '-qm', 'literal name');
      repo.write('draft*.txt', 'edited');
      repo.write('draft-other.txt', 'keep local');
      repo.write('新 草稿.txt', 'new');
      unlinkSync(join(repo.cwd, 'b.txt'));
      const files = ['a.txt', 'b.txt', 'draft*.txt', '新 草稿.txt'];
      const result = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'batch',
        ...files.flatMap((file) => ['--file', file]),
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const expected = files.slice(1);
      assert.deepEqual(JSON.parse(result.stdout).files, expected);
      assert.deepEqual(await repo.remoteFiles(), expected);
    },
  );

  test(
    '快照前已有未提交改动的文件被编辑时拒绝混入提交，显式 --allow-mixed 才放行',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      repo.write('a.txt', 'dirty before snapshot\n');

      const snap = await repo.runAsync('test-changed', '--snapshot');
      const snapshotId = snap.stdout.trim();

      repo.write('a.txt', 'dirty before snapshot + agent edit\n');

      const blocked = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'fix: mixed file',
        '--since',
        snapshotId,
      );
      assert.equal(blocked.status, 1);
      const blockedResult = JSON.parse(blocked.stdout);
      assert.equal(blockedResult.status, 'blocked');
      assert.equal(blockedResult.reason, 'mixed_dirty_files');
      assert.deepEqual(blockedResult.mixedFiles, ['a.txt']);

      const allowed = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'fix: mixed file explicitly approved',
        '--since',
        snapshotId,
        '--allow-mixed',
      );
      assert.equal(allowed.status, 0, allowed.stderr);
      assert.equal(JSON.parse(allowed.stdout).status, 'synced');
    },
  );

  test(
    '拦截敏感文件、忽略文件、非目标分支与范围外已暂存文件',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      const preview = async (path) =>
        JSON.parse(
          (
            await repo.runAsync(
              'sync-cloud',
              '--json',
              '--dry-run',
              '-m',
              'preview',
              '--file',
              path,
            )
          ).stdout,
        );
      repo.write('.gitignore', 'work/\n.env\nlocal.txt\n');
      repo.write('local.txt', 'ignored');
      assert.equal((await preview('local.txt')).reason, 'ignored_files');
      assert.match((await preview('missing.txt')).summary, /找不到仓库内文件/);
      repo.write('.git/CHERRY_PICK_HEAD', 'pending');
      assert.match((await preview('a.txt')).summary, /cherry-pick/);
      unlinkSync(join(repo.cwd, '.git/CHERRY_PICK_HEAD'));

      // Sensitive file
      repo.write('secret.pem', 'PRIVATE');
      const sec = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'chore: secret',
        '--file',
        'secret.pem',
      );
      assert.equal(sec.status, 1);
      assert.equal(JSON.parse(sec.stdout).reason, 'sensitive_files');

      // Ignored file
      repo.write('.env', 'TOKEN=1');
      const envFile = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'chore: env',
        '--file',
        '.env',
      );
      assert.equal(envFile.status, 1);
      assert.equal(JSON.parse(envFile.stdout).reason, 'sensitive_files');

      // Unrelated staged file
      repo.write('b.txt', 'staged outside scope\n');
      await repo.gitAsync('add', 'b.txt');
      repo.write('a.txt', 'in scope\n');
      const staged = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'feat: only a',
        '--file',
        'a.txt',
      );
      assert.equal(staged.status, 1);
      const stagedResult = JSON.parse(staged.stdout);
      assert.equal(stagedResult.reason, 'unrelated_staged_files');
      assert.deepEqual(stagedResult.unrelatedStagedFiles, ['b.txt']);
      await repo.gitAsync('reset', '-q', 'HEAD', 'b.txt');

      // Wrong branch
      await repo.gitAsync('checkout', '-qb', 'feature/test');
      const wrongBranch = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'feat: branch check',
        '--file',
        'a.txt',
      );
      assert.equal(wrongBranch.status, 1);
      assert.match(
        JSON.parse(wrongBranch.stdout).summary,
        /仅允许在 main 分支/,
      );
    },
  );

  test(
    '支持通过 --file 提交已删除的受跟踪文件，远端领先时自动 rebase --autostash 并推送',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      // Advance remote with a non-conflicting file
      await repo.pushFromPeer('peer.txt', 'from github\n');

      // Keep unrelated dirty edit while deleting b.txt
      repo.write('a.txt', 'keep local wip\n');
      unlinkSync(join(repo.cwd, 'b.txt'));

      const res = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'chore: remove b',
        '--file',
        'b.txt',
      );
      assert.equal(res.status, 0, res.stderr);
      const result = JSON.parse(res.stdout);
      assert.equal(result.status, 'synced');
      assert.equal(result.rebased, true);
      assert.equal(result.commitSha, await repo.remoteHead());
      assert.equal(repo.read('peer.txt'), 'from github\n');
      assert.equal(repo.read('a.txt'), 'keep local wip\n');
    },
  );

  test(
    'rebase 冲突时自动中止并保留本地现场，支持 --push-only 补推已有提交',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      await repo.pushFromPeer('a.txt', 'remote line\n');
      repo.write('a.txt', 'local conflicting line\n');
      repo.write('b.txt', 'unrelated dirty preserved\n');

      const conflict = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'fix: conflicting change',
        '--file',
        'a.txt',
      );
      assert.equal(conflict.status, 1);
      const conflictResult = JSON.parse(conflict.stdout);
      assert.equal(conflictResult.status, 'failed');
      assert.equal(conflictResult.stage, 'rebase');
      assert.equal(conflictResult.committed, true);
      assert.equal(conflictResult.pushed, false);
      // Unrelated dirty work is restored after rebase --abort
      assert.equal(repo.read('b.txt'), 'unrelated dirty preserved\n');

      // After resolving via fresh non-conflicting state, test --push-only
      await repo.gitAsync('reset', '--hard', 'origin/main');
      repo.write('only-local.txt', 'ahead commit\n');
      await repo.gitAsync('add', 'only-local.txt');
      await repo.gitAsync('commit', '-qm', 'local ahead');

      const pushOnly = await repo.runAsync(
        'sync-cloud',
        '--json',
        '--push-only',
      );
      assert.equal(pushOnly.status, 0, pushOnly.stderr);
      const pushed = JSON.parse(pushOnly.stdout);
      assert.equal(pushed.status, 'synced');
      assert.equal(pushed.committed, false);
      assert.equal(pushed.pushed, true);
      assert.equal(pushed.commitSha, await repo.remoteHead());

      // Second --push-only is a clean noop
      const noop = await repo.runAsync('sync-cloud', '--json', '--push-only');
      assert.equal(noop.status, 0, noop.stderr);
      assert.equal(JSON.parse(noop.stdout).status, 'noop');
    },
  );

  test(
    'pre-commit 失败时回滚暂存区且不推送，--all 同步全部非忽略改动',
    { concurrency: true },
    async (t) => {
      const repo = await setupRemoteRepo(t);
      repo.mkdir('.hooks');
      repo.write('.hooks/pre-commit', '#!/bin/sh\nexit 1\n');
      await repo.gitAsync('config', 'core.hooksPath', '.hooks');
      execFileSync('chmod', ['+x', join(repo.cwd, '.hooks/pre-commit')]);

      repo.write('a.txt', 'fails hook\n');
      const failed = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'fix: should fail hook',
        '--file',
        'a.txt',
      );
      assert.equal(failed.status, 1);
      const failedResult = JSON.parse(failed.stdout);
      assert.equal(failedResult.status, 'failed');
      assert.equal(failedResult.stage, 'commit');
      assert.equal(failedResult.committed, false);
      assert.equal(failedResult.pushed, false);
      // Index must be restored (empty staged diff)
      assert.equal(
        (await repo.gitAsync('diff', '--cached', '--name-only')).trim(),
        '',
      );

      // Restore hooks and verify --all ignores work/ while syncing real changes
      await repo.gitAsync('config', 'core.hooksPath', '/dev/null');
      unlinkSync(join(repo.cwd, '.hooks/pre-commit'));
      repo.mkdir('work');
      repo.write('work/temp.log', 'ignored\n');
      repo.write('c.txt', 'brand new\n');
      const all = await repo.runAsync(
        'sync-cloud',
        '--json',
        '-m',
        'feat: sync all',
        '--all',
      );
      assert.equal(all.status, 0, all.stderr);
      const allResult = JSON.parse(all.stdout);
      assert.equal(allResult.status, 'synced');
      assert.deepEqual(allResult.files, ['a.txt', 'c.txt']);
      assert.equal(allResult.commitSha, await repo.remoteHead());
    },
  );
});
