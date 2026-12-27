import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

function patchOnly(name, before, after) {
  const {
    version: from,
    resolved: oldUrl,
    integrity: oldHash,
    ...oldMeta
  } = before;
  const {
    version: to,
    resolved: newUrl,
    integrity: newHash,
    ...newMeta
  } = after;
  const version = /^(\d+\.\d+)\.(\d+)$/;
  const a = version.exec(from);
  const b = version.exec(to);
  if (!a || !b || a[1] !== b[1] || Number(a[2]) >= Number(b[2])) return false;
  const pkg = name.split('node_modules/').at(-1);
  const tarball = (v) =>
    `https://registry.npmjs.org/${pkg}/-/${pkg.split('/').at(-1)}-${v}.tgz`;
  return (
    name.includes('node_modules/') &&
    oldUrl === tarball(from) &&
    newUrl === tarball(to) &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(newHash) &&
    newHash !== oldHash &&
    !after.hasInstallScript &&
    isDeepStrictEqual(oldMeta, newMeta)
  );
}

export function onlyPatches(before, after) {
  const { packages: oldPackages, ...oldHeader } = before;
  const { packages: newPackages, ...newHeader } = after;
  if (
    !isDeepStrictEqual(oldHeader, newHeader) ||
    !isDeepStrictEqual(
      Object.keys(oldPackages).sort(),
      Object.keys(newPackages).sort(),
    )
  )
    return false;
  const changed = Object.keys(newPackages).filter(
    (name) => !isDeepStrictEqual(oldPackages[name], newPackages[name]),
  );
  return (
    changed.length > 0 &&
    changed.every((name) =>
      patchOnly(name, oldPackages[name], newPackages[name]),
    )
  );
}

export async function mergePatches(run, repo, main, api) {
  const bot = 'dependabot[bot]';
  if (
    run.path !== '.github/workflows/ci.yml' ||
    run.event !== 'pull_request' ||
    run.actor.login !== bot ||
    run.conclusion !== 'success' ||
    run.head_repository.full_name !== repo ||
    run.pull_requests.length !== 1
  )
    return '跳过非目标运行';
  const [tested] = run.pull_requests;
  if (
    tested.base.ref !== 'main' ||
    tested.base.sha !== main ||
    tested.head.sha !== run.head_sha
  )
    return '测试对应的版本已变化';
  const path = `/pulls/${tested.number}`;
  const pr = await api(path);
  if (
    pr.state !== 'open' ||
    pr.draft ||
    pr.user.login !== bot ||
    pr.head.repo.full_name !== repo ||
    !pr.head.ref.startsWith('dependabot/npm_and_yarn/') ||
    pr.head.sha !== run.head_sha ||
    pr.base.ref !== 'main' ||
    pr.base.sha !== main ||
    pr.mergeable_state !== 'clean' ||
    pr.commits !== 1 ||
    pr.changed_files !== 1 ||
    pr.labels.some(({ name }) => name === 'hold')
  )
    return '保留 PR 等待人工处理';

  const [file] = await api(path + '/files');
  if (file?.filename !== 'package-lock.json' || file.status !== 'modified')
    return '仅合并 npm 锁文件补丁';
  const commit = await api('/commits/' + run.head_sha);
  if (
    commit.author?.login !== bot ||
    !commit.commit.verification.verified ||
    commit.parents.length !== 1 ||
    commit.parents[0].sha !== main
  )
    return '提交签名或父版本不匹配';
  const { jobs } = await api(`/actions/runs/${run.id}/jobs`);
  if (
    !['check', 'contracts', 'desktop'].every((name) =>
      jobs.some((job) => job.name === name && job.conclusion === 'success'),
    )
  )
    return '缺少通过的检查';

  const lock = async (sha) => {
    const { content } = await api('/contents/package-lock.json?ref=' + sha);
    return JSON.parse(Buffer.from(content, 'base64').toString());
  };
  if (!onlyPatches(await lock(main), await lock(run.head_sha)))
    return '存在补丁以外的改动';
  if ((await api('/git/ref/heads/main')).object.sha !== main)
    return '主分支已更新';
  const result = await api(path + '/merge', {
    sha: run.head_sha,
    merge_method: 'squash',
  });
  if (!result.merged) throw new Error('GitHub 未完成合并');
  return `已合并 #${tested.number} · ${result.sha}`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_PATH,
    GITHUB_SHA,
    GITHUB_TOKEN,
  } = process.env;
  const { workflow_run: run } = JSON.parse(
    readFileSync(GITHUB_EVENT_PATH, 'utf8'),
  );
  const api = async (path, body) => {
    const response = await fetch(
      'https://api.github.com/repos/' + repo + path,
      {
        method: body ? 'PUT' : 'GET',
        headers: {
          Authorization: 'Bearer ' + GITHUB_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok)
      throw new Error(`GitHub API ${path} 返回 ${response.status}`);
    return response.json();
  };
  console.log(await mergePatches(run, repo, GITHUB_SHA, api));
}
