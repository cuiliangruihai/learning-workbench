import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandbox } from './fixtures/sandbox.mjs';
import { githubRepoFromRemote, isSensitivePath } from './sync-cloud.mjs';

function setupRemoteRepo(t) {
  const box = sandbox(t);
  const bare = mkdtempSync(join(tmpdir(), 'workbench-remote-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  execFileSync('git', ['init', '--bare', '-q', '--initial-branch=main', bare], {
    env,
  });

  box.git('init', '-q', '--initial-branch=main');
  box.git('config', 'user.name', 'Test');
  box.git('config', 'user.email', 'test@example.invalid');
  box.git('config', 'commit.gpgsign', 'false');
  box.git('config', 'core.hooksPath', '/dev/null');
  box.git('remote', 'add', 'origin', bare);
  box.write('.gitignore', 'work/\n.env\n');
  box.write('a.txt', 'v1\n');
  box.write('b.txt', 'v1\n');
  box.git('add', '.gitignore', 'a.txt', 'b.txt');
  box.git('commit', '-qm', 'init');
  box.git('push', '-qu', 'origin', 'main');

  return {
    ...box,
    bare,
    remoteHead: () =>
      execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], {
        encoding: 'utf8',
        env,
      }).trim(),
    remoteFiles: () =>
      execFileSync(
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
        .split('\0')
        .filter(Boolean)
        .sort(),
    pushFromPeer(filename, content, message = 'peer update') {
      const peer = mkdtempSync(join(tmpdir(), 'workbench-peer-'));
      t.after(() => rmSync(peer, { recursive: true, force: true }));
      execFileSync('git', ['clone', '-q', bare, peer], { env });
      execFileSync('git', ['config', 'user.name', 'Peer'], { cwd: peer, env });
      execFileSync('git', ['config', 'user.email', 'peer@example.invalid'], {
        cwd: peer,
        env,
      });
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], {
        cwd: peer,
        env,
      });
      execFileSync(
        process.execPath,
        [
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(join(peer, filename))}, ${JSON.stringify(content)})`,
        ],
        { env },
      );
      execFileSync('git', ['add', filename], { cwd: peer, env });
      execFileSync('git', ['commit', '-qm', message], { cwd: peer, env });
      execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: peer, env });
    },
  };
}

test('敏感路径与 GitHub 远端地址解析正确拦截高风险文件', () => {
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
});

test('按任务快照只提交本次任务文件，跳过工作区中无关脏改动', (t) => {
  const repo = setupRemoteRepo(t);
  // Pre-existing unrelated dirty edit and untracked file
  repo.write('b.txt', 'unrelated dirty work\n');
  repo.write('scratch.txt', 'wip\n');

  const snap = repo.run('test-changed', '--snapshot');
  assert.equal(snap.status, 0, snap.stderr);
  const snapshotId = snap.stdout.trim();

  // Task edits a.txt and adds new.txt
  repo.write('a.txt', 'v2 from agent\n');
  repo.write('new.txt', 'created by agent\n');

  const dry = repo.run(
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

  const synced = repo.run(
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
  assert.equal(result.commitSha, repo.remoteHead());
  assert.deepEqual(repo.remoteFiles(), ['a.txt', 'new.txt']);

  // Unrelated dirty changes remain untouched in the working tree
  assert.equal(repo.read('b.txt'), 'unrelated dirty work\n');
  assert.equal(repo.read('scratch.txt'), 'wip\n');
});

test('批量核对文件时区分增删和未改动项，文件名中的通配符不会扩大提交范围', (t) => {
  const repo = setupRemoteRepo(t);
  repo.write('draft*.txt', 'original');
  repo.git('add', 'draft*.txt');
  repo.git('commit', '-qm', 'literal name');
  repo.write('draft*.txt', 'edited');
  repo.write('draft-other.txt', 'keep local');
  repo.write('新 草稿.txt', 'new');
  unlinkSync(join(repo.cwd, 'b.txt'));
  const files = ['a.txt', 'b.txt', 'draft*.txt', '新 草稿.txt'];
  const result = repo.run(
    'sync-cloud',
    '--json',
    '-m',
    'batch',
    ...files.flatMap((file) => ['--file', file]),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const expected = files.slice(1);
  assert.deepEqual(JSON.parse(result.stdout).files, expected);
  assert.deepEqual(repo.remoteFiles(), expected);
});

test('快照前已有未提交改动的文件被编辑时拒绝混入提交，显式 --allow-mixed 才放行', (t) => {
  const repo = setupRemoteRepo(t);
  repo.write('a.txt', 'dirty before snapshot\n');

  const snap = repo.run('test-changed', '--snapshot');
  const snapshotId = snap.stdout.trim();

  repo.write('a.txt', 'dirty before snapshot + agent edit\n');

  const blocked = repo.run(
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

  const allowed = repo.run(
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
});

test('拦截敏感文件、忽略文件、非目标分支与范围外已暂存文件', (t) => {
  const repo = setupRemoteRepo(t);
  const preview = (path) =>
    JSON.parse(
      repo.run(
        'sync-cloud',
        '--json',
        '--dry-run',
        '-m',
        'preview',
        '--file',
        path,
      ).stdout,
    );
  repo.write('.gitignore', 'work/\n.env\nlocal.txt\n');
  repo.write('local.txt', 'ignored');
  assert.equal(preview('local.txt').reason, 'ignored_files');
  assert.match(preview('missing.txt').summary, /找不到仓库内文件/);
  repo.write('.git/CHERRY_PICK_HEAD', 'pending');
  assert.match(preview('a.txt').summary, /cherry-pick/);
  unlinkSync(join(repo.cwd, '.git/CHERRY_PICK_HEAD'));

  // Sensitive file
  repo.write('secret.pem', 'PRIVATE');
  const sec = repo.run(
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
  const envFile = repo.run(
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
  repo.git('add', 'b.txt');
  repo.write('a.txt', 'in scope\n');
  const staged = repo.run(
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
  repo.git('reset', '-q', 'HEAD', 'b.txt');

  // Wrong branch
  repo.git('checkout', '-qb', 'feature/test');
  const wrongBranch = repo.run(
    'sync-cloud',
    '--json',
    '-m',
    'feat: branch check',
    '--file',
    'a.txt',
  );
  assert.equal(wrongBranch.status, 1);
  assert.match(JSON.parse(wrongBranch.stdout).summary, /仅允许在 main 分支/);
});

test('支持通过 --file 提交已删除的受跟踪文件，远端领先时自动 rebase --autostash 并推送', (t) => {
  const repo = setupRemoteRepo(t);
  // Advance remote with a non-conflicting file
  repo.pushFromPeer('peer.txt', 'from github\n');

  // Keep unrelated dirty edit while deleting b.txt
  repo.write('a.txt', 'keep local wip\n');
  unlinkSync(join(repo.cwd, 'b.txt'));

  const res = repo.run(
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
  assert.equal(result.commitSha, repo.remoteHead());
  assert.equal(repo.read('peer.txt'), 'from github\n');
  assert.equal(repo.read('a.txt'), 'keep local wip\n');
});

test('rebase 冲突时自动中止并保留本地现场，支持 --push-only 补推已有提交', (t) => {
  const repo = setupRemoteRepo(t);
  repo.pushFromPeer('a.txt', 'remote line\n');
  repo.write('a.txt', 'local conflicting line\n');
  repo.write('b.txt', 'unrelated dirty preserved\n');

  const conflict = repo.run(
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
  repo.git('reset', '--hard', 'origin/main');
  repo.write('only-local.txt', 'ahead commit\n');
  repo.git('add', 'only-local.txt');
  repo.git('commit', '-qm', 'local ahead');

  const pushOnly = repo.run('sync-cloud', '--json', '--push-only');
  assert.equal(pushOnly.status, 0, pushOnly.stderr);
  const pushed = JSON.parse(pushOnly.stdout);
  assert.equal(pushed.status, 'synced');
  assert.equal(pushed.committed, false);
  assert.equal(pushed.pushed, true);
  assert.equal(pushed.commitSha, repo.remoteHead());

  // Second --push-only is a clean noop
  const noop = repo.run('sync-cloud', '--json', '--push-only');
  assert.equal(noop.status, 0, noop.stderr);
  assert.equal(JSON.parse(noop.stdout).status, 'noop');
});

test('pre-commit 失败时回滚暂存区且不推送，--all 同步全部非忽略改动', (t) => {
  const repo = setupRemoteRepo(t);
  repo.mkdir('.hooks');
  repo.write('.hooks/pre-commit', '#!/bin/sh\nexit 1\n');
  repo.git('config', 'core.hooksPath', '.hooks');
  execFileSync('chmod', ['+x', join(repo.cwd, '.hooks/pre-commit')]);

  repo.write('a.txt', 'fails hook\n');
  const failed = repo.run(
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
    repo.git('diff', '--cached', '--name-only').toString().trim(),
    '',
  );

  // Restore hooks and verify --all ignores work/ while syncing real changes
  repo.git('config', 'core.hooksPath', '/dev/null');
  unlinkSync(join(repo.cwd, '.hooks/pre-commit'));
  repo.mkdir('work');
  repo.write('work/temp.log', 'ignored\n');
  repo.write('c.txt', 'brand new\n');
  const all = repo.run('sync-cloud', '--json', '-m', 'feat: sync all', '--all');
  assert.equal(all.status, 0, all.stderr);
  const allResult = JSON.parse(all.stdout);
  assert.equal(allResult.status, 'synced');
  assert.deepEqual(allResult.files, ['a.txt', 'c.txt']);
  assert.equal(allResult.commitSha, repo.remoteHead());
});
