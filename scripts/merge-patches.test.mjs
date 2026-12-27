import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePatches, onlyPatches } from './merge-patches.mjs';

function lock(version = '1.2.4') {
  return {
    lockfileVersion: 3,
    packages: {
      '': { name: 'demo' },
      'node_modules/@org/lib': {
        version,
        resolved: `https://registry.npmjs.org/@org/lib/-/lib-${version}.tgz`,
        integrity:
          'sha512-' + (version === '1.2.3' ? 'a' : 'b').repeat(86) + '==',
      },
    },
  };
}

test('只接受原 npm 包的稳定补丁，不改变依赖树、来源或安装逻辑', () => {
  const before = lock('1.2.3');
  assert.ok(onlyPatches(before, lock()));
  for (const version of ['1.2.1', '1.2.3', '1.3.0', '2.0.0', '1.2.4-beta.1'])
    assert.ok(!onlyPatches(before, lock(version)));
  for (const change of [
    { hasInstallScript: true },
    { resolved: 'https://example.org/lib-1.2.4.tgz' },
    { integrity: 'none' },
    { dependencies: { other: '*' } },
  ]) {
    const after = lock();
    Object.assign(after.packages['node_modules/@org/lib'], change);
    assert.ok(!onlyPatches(before, after));
  }
  const added = lock();
  added.packages.extra = {};
  assert.ok(!onlyPatches(before, added));
  assert.ok(!onlyPatches(added, before));
});

function fixture() {
  const bot = { login: 'dependabot[bot]' };
  const base = { ref: 'main', sha: 'base' };
  const head = {
    sha: 'head',
    repo: { full_name: 'org/repo' },
    ref: 'dependabot/npm_and_yarn/lib',
  };
  const run = {
    path: '.github/workflows/ci.yml',
    event: 'pull_request',
    actor: bot,
    head_repository: head.repo,
    head_sha: 'head',
    id: 7,
    conclusion: 'success',
    pull_requests: [{ number: 2, head, base }],
  };
  const pr = {
    state: 'open',
    draft: false,
    user: bot,
    head,
    base,
    mergeable_state: 'clean',
    commits: 1,
    changed_files: 1,
    labels: [],
  };
  const commit = {
    author: bot,
    commit: { verification: { verified: true } },
    parents: [base],
  };
  const file = { filename: 'package-lock.json', status: 'modified' };
  const jobs = ['check', 'contracts', 'desktop'].map((name) => ({
    name,
    conclusion: 'success',
  }));
  const content = (version) =>
    Buffer.from(JSON.stringify(lock(version))).toString('base64');
  const branch = { sha: 'base' };
  const responses = {
    '/pulls/2': pr,
    '/pulls/2/files': [file],
    '/commits/head': commit,
    '/actions/runs/7/jobs': { jobs },
    '/git/ref/heads/main': { object: branch },
    '/contents/package-lock.json?ref=base': { content: content('1.2.3') },
    '/contents/package-lock.json?ref=head': { content: content('1.2.4') },
  };
  const writes = [];
  const api = async (path, body) => {
    if (body) {
      writes.push({ path, body });
      return { merged: true, sha: 'merged' };
    }
    assert.ok(Object.hasOwn(responses, path), path);
    return responses[path];
  };
  return {
    run,
    pr,
    file,
    jobs,
    commit,
    branch,
    writes,
    execute: () => mergePatches(run, 'org/repo', 'base', api),
  };
}

test('三项检查通过后，只向对应 PR 提交一次绑定测试版本的合并请求', async () => {
  const f = fixture();
  await f.execute();
  assert.deepEqual(f.writes, [
    { path: '/pulls/2/merge', body: { sha: 'head', merge_method: 'squash' } },
  ]);
});

test('来源、签名、检查、文件、版本或人工暂停条件不符时不发写请求', async () => {
  for (const modify of [
    (f) => (f.run.event = 'push'),
    (f) => (f.run.path = 'other.yml'),
    (f) => (f.run.conclusion = 'failure'),
    (f) => (f.run.pull_requests = []),
    (f) => (f.pr.head.repo.full_name = 'fork/repo'),
    (f) => (f.pr.user = { login: 'alice' }),
    (f) => (f.pr.head = { ...f.pr.head, sha: 'next' }),
    (f) => f.pr.labels.push({ name: 'hold' }),
    (f) => (f.pr.draft = true),
    (f) => (f.pr.changed_files = 2),
    (f) => (f.file.filename = 'package.json'),
    (f) => (f.commit.commit.verification.verified = false),
    (f) => (f.commit.parents = []),
    (f) => f.jobs.pop(),
    (f) => (f.jobs[0].conclusion = 'skipped'),
    (f) => (f.branch.sha = 'new-main'),
  ]) {
    const f = fixture();
    modify(f);
    await f.execute();
    assert.deepEqual(f.writes, [], String(modify));
  }
});
