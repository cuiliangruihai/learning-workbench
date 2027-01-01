import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { changedPaths, fingerprints, git, readSnapshot } from './changes.mjs';

const SENSITIVE_PATTERNS = [
  /(?:^|\/)\.env(?:\..+)?$/i,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i,
  /(?:^|\/)\.npmrc$/i,
  /^work\//,
  /^node_modules\//,
  /\.(?:db|db-wal|db-shm)$/i,
  /(?:^|\/)\.DS_Store$/,
];

const ALLOWED_ENV_EXAMPLES = /(?:^|\/)\.env\.example$/i;

export function isSensitivePath(path) {
  const normalized = path.split(sep).join('/');
  if (ALLOWED_ENV_EXAMPLES.test(normalized)) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function githubRepoFromRemote(url) {
  if (!url) return null;
  const trimmed = url.trim();
  const httpsMatch =
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(trimmed);
  if (httpsMatch) return `${httpsMatch[1]}/${httpsMatch[2]}`;
  const sshMatch = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(
    trimmed,
  );
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;
  return null;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function gitRun(args, { inherit = false } = {}) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function activeGitOperation() {
  // These operation markers all belong to the current worktree's Git directory.
  const gitDir = git('rev-parse', '--absolute-git-dir').trimEnd();
  const checks = [
    ['MERGE_HEAD', '合并（merge）'],
    ['rebase-merge', '变基（rebase）'],
    ['rebase-apply', '变基或补丁应用（rebase/am）'],
    ['CHERRY_PICK_HEAD', '拣选（cherry-pick）'],
    ['REVERT_HEAD', '回退（revert）'],
  ];
  for (const [entry, label] of checks) {
    if (existsSync(resolve(gitDir, entry))) return label;
  }
  return null;
}

function headTreeEntries(paths) {
  const entries = new Map();
  if (!paths.length) return entries;
  const output = git(
    '--literal-pathspecs',
    'ls-tree',
    '-z',
    'HEAD',
    '--',
    ...paths,
  );
  for (const record of output.split('\0').filter(Boolean)) {
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    entries.set(path, { mode, type, oid });
  }
  return entries;
}

function headBlobDigest(oid) {
  const content = execFileSync('git', ['cat-file', 'blob', oid], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return sha256(content);
}

function snapshotMatchesHead(path, beforeEntry, headEntry) {
  if (!headEntry) return beforeEntry === undefined;
  if (beforeEntry === undefined) return false;
  const colon = beforeEntry.indexOf(':');
  if (colon === -1) return false;
  const prefix = beforeEntry.slice(0, colon);
  const hash = beforeEntry.slice(colon + 1);
  if (headEntry.mode === '120000') {
    if (prefix !== 'link') return false;
  } else {
    if (prefix === 'link') return false;
    const executable = (Number(prefix) & 0o100) !== 0;
    const headExecutable = headEntry.mode === '100755';
    if (executable !== headExecutable) return false;
  }
  return hash === headBlobDigest(headEntry.oid);
}

function normalizeSelectedFiles(inputs) {
  const files = new Set();
  for (const input of inputs) {
    const rel = relative(process.cwd(), input);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
      throw new Error(`--file 必须是仓库内路径，收到 ${input}`);
    }
    files.add(rel.split(sep).join('/'));
  }
  return [...files].sort();
}

function trackedChanges(paths) {
  return git(
    '--literal-pathspecs',
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    'HEAD',
    '--',
    ...paths,
  )
    .split('\0')
    .filter(Boolean);
}

function allWorkingTreeChanges() {
  const tracked = trackedChanges([]);
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
    .split('\0')
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function stagedFiles() {
  return git('diff', '--cached', '--name-only', '--no-renames', '-z')
    .split('\0')
    .filter(Boolean)
    .sort();
}

function effectiveChangedFiles(candidates, head) {
  if (!candidates.length) return [];
  const changed = new Set(trackedChanges(candidates));
  return candidates.filter((path) =>
    head.has(path)
      ? changed.has(path)
      : lstatSync(path, { throwIfNoEntry: false }),
  );
}

function ignoredUntracked(files, head) {
  const untracked = files.filter((path) => !head.has(path));
  if (!untracked.length) return [];
  const result = spawnSync('git', ['check-ignore', '-z', '--stdin'], {
    input: untracked.join('\0') + '\0',
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`无法核对忽略文件：${result.stderr || result.signal}`);
  return (result.stdout ?? '').split('\0').filter(Boolean).sort();
}

function remoteTrackingRef(remote, branch) {
  const ref = `refs/remotes/${remote}/${branch}`;
  const check = gitRun(['rev-parse', '--verify', '--quiet', ref]);
  return check.status === 0 ? `${remote}/${branch}` : null;
}

function aheadBehind(remoteRef) {
  if (!remoteRef) return { behind: 0, ahead: 0, tracked: false };
  const [behind, ahead] = git(
    'rev-list',
    '--left-right',
    '--count',
    `${remoteRef}...HEAD`,
  )
    .trim()
    .split(/\s+/)
    .map(Number);
  return { behind, ahead, tracked: true };
}

function options(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', short: 'h' },
      message: { type: 'string', short: 'm' },
      since: { type: 'string' },
      file: { type: 'string', multiple: true },
      all: { type: 'boolean' },
      'push-only': { type: 'boolean' },
      'allow-mixed': { type: 'boolean' },
      remote: { type: 'string' },
      branch: { type: 'string' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });

  if (values.help) return values;

  const modes = [
    values.since !== undefined,
    Boolean(values.file?.length),
    Boolean(values.all),
    Boolean(values['push-only']),
  ].filter(Boolean).length;
  if (modes !== 1) {
    throw new Error(
      '必须且只能指定一种范围：--since、--file、--all 或 --push-only。',
    );
  }
  if (values['push-only']) {
    if (values.message !== undefined) {
      throw new Error('--push-only 不能与 -m / --message 同时使用。');
    }
    if (values['allow-mixed']) {
      throw new Error('--push-only 不能与 --allow-mixed 同时使用。');
    }
  } else {
    if (!values.message?.trim()) {
      throw new Error('提交模式必须通过 -m / --message 提供非空提交说明。');
    }
  }
  if (values['allow-mixed'] && values.since === undefined) {
    throw new Error('--allow-mixed 仅可配合 --since 使用。');
  }
  return values;
}

function helpText() {
  return `用法  npm run --silent sync:cloud -- -m "提交说明" [范围] [选项]
  -m, --message 说明    提交说明（提交模式必填，与 --push-only 互斥）
  --since 编号          只同步该任务快照之后变化的文件（先用 test:changed --snapshot）
  --file 路径           只同步指定文件，可重复（支持新增、修改和删除）
  --all                 同步全部未提交改动（含未忽略新文件，共享脏工作区慎用）
  --push-only           不创建新提交，仅在同步远端后推送本地领先的提交
  --allow-mixed         仅配合 --since：允许提交快照前已有未提交改动的文件
  --remote 名称         目标远端，默认 origin
  --branch 名称         允许同步的分支，默认 main
  --dry-run             只检查并预览计划，不执行暂存、提交、变基或推送
  --json                以 JSON 输出结果
示例  npm run --silent sync:cloud -- -m "fix: 修正计数边界" --since "$snapshot" --dry-run`;
}

function emit(payload, json, exitCode = 0) {
  if (json) {
    console.log(JSON.stringify(payload));
  } else if (payload.summary) {
    const out = exitCode === 0 ? console.log : console.error;
    out(payload.summary);
    if (payload.files?.length) {
      out(`文件（${payload.files.length}）：${payload.files.join(', ')}`);
    }
    if (payload.commitSha) {
      out(`提交：${payload.commitSha.slice(0, 7)}`);
    }
    if (payload.commitUrl) {
      out(`云端提交：${payload.commitUrl}`);
    }
    if (payload.actionsUrl) {
      out(`云端检查：${payload.actionsUrl}`);
    }
  }
  if (exitCode !== 0) process.exitCode = exitCode;
}

function runSync(values) {
  if (values.help) {
    console.log(helpText());
    return;
  }

  const remote = values.remote || 'origin';
  const expectedBranch = values.branch || 'main';
  const dryRun = Boolean(values['dry-run']);
  const json = Boolean(values.json);
  const pushOnly = Boolean(values['push-only']);

  const operation = activeGitOperation();
  if (operation) {
    throw new Error(`仓库正在进行${operation}，请先完成或中止后再同步云端。`);
  }

  const currentBranch = git('branch', '--show-current').trim();
  if (!currentBranch) {
    throw new Error(
      `当前处于游离 HEAD 状态，仅允许在 ${expectedBranch} 分支同步云端。`,
    );
  }
  if (currentBranch !== expectedBranch) {
    throw new Error(
      `当前分支为 ${currentBranch}，仅允许在 ${expectedBranch} 分支同步云端。`,
    );
  }

  const remoteCheck = gitRun(['remote', 'get-url', remote]);
  if (remoteCheck.status !== 0) {
    throw new Error(`找不到 Git 远端 ${remote}。`);
  }
  const remoteUrl = remoteCheck.stdout.trim();
  const githubRepo = githubRepoFromRemote(remoteUrl);

  let mode = 'push-only';
  let candidates = [];
  let mixedFiles = [];
  let head;

  if (values.since !== undefined) {
    mode = 'since';
    const before = readSnapshot(values.since);
    const after = fingerprints();
    candidates = changedPaths(before, after);
    if (candidates.length) {
      head = headTreeEntries(candidates);
      mixedFiles = candidates.filter(
        (path) => !snapshotMatchesHead(path, before.get(path), head.get(path)),
      );
      if (mixedFiles.length && !values['allow-mixed']) {
        const message =
          `以下文件在快照前已有未提交改动，为避免误提交无关内容已中止：${mixedFiles.join(', ')}。` +
          '请核对 git diff 后改用 --file 或追加 --allow-mixed。';
        emit(
          {
            status: 'blocked',
            reason: 'mixed_dirty_files',
            mode,
            branch: currentBranch,
            remote,
            files: candidates,
            mixedFiles,
            summary: message,
          },
          json,
          1,
        );
        return;
      }
    }
  } else if (values.file) {
    mode = 'file';
    candidates = normalizeSelectedFiles(values.file);
    head = headTreeEntries(candidates);
    for (const path of candidates) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory())
        throw new Error(`--file 只接受文件路径，不接受目录：${path}`);
      if (!stat && !head.has(path))
        throw new Error(`--file 找不到仓库内文件或已删除的受跟踪文件：${path}`);
    }
  } else if (values.all) {
    mode = 'all';
    candidates = allWorkingTreeChanges();
  }

  if (!pushOnly) {
    const sensitive = candidates.filter(isSensitivePath);
    if (sensitive.length) {
      const message = `检测到敏感或运行产物路径，已拒绝同步：${sensitive.join(', ')}`;
      emit(
        {
          status: 'blocked',
          reason: 'sensitive_files',
          mode,
          branch: currentBranch,
          remote,
          files: candidates,
          sensitiveFiles: sensitive,
          summary: message,
        },
        json,
        1,
      );
      return;
    }

    head ??= headTreeEntries(candidates);
    const ignored = ignoredUntracked(candidates, head);
    if (ignored.length) {
      const message = `以下路径被 .gitignore 忽略，已拒绝同步：${ignored.join(', ')}`;
      emit(
        {
          status: 'blocked',
          reason: 'ignored_files',
          mode,
          branch: currentBranch,
          remote,
          files: candidates,
          ignoredFiles: ignored,
          summary: message,
        },
        json,
        1,
      );
      return;
    }
  }

  const targetFiles =
    pushOnly || mode === 'all'
      ? candidates
      : effectiveChangedFiles(candidates, head);

  if (!pushOnly) {
    const targetSet = new Set(targetFiles);
    const outsideStaged = stagedFiles().filter((path) => !targetSet.has(path));
    if (outsideStaged.length) {
      const message = `暂存区已有本次范围之外的文件，已中止以避免误提交：${outsideStaged.join(', ')}`;
      emit(
        {
          status: 'blocked',
          reason: 'unrelated_staged_files',
          mode,
          branch: currentBranch,
          remote,
          files: targetFiles,
          unrelatedStagedFiles: outsideStaged,
          summary: message,
        },
        json,
        1,
      );
      return;
    }
  }

  if (dryRun) {
    const trackingBefore = aheadBehind(
      remoteTrackingRef(remote, expectedBranch),
    );
    let status = 'planned';
    let summary;
    if (pushOnly) {
      if (trackingBefore.tracked && trackingBefore.ahead === 0) {
        status = trackingBefore.behind > 0 ? 'behind' : 'noop';
        summary =
          trackingBefore.behind > 0
            ? `预览：本地落后 ${remote}/${expectedBranch} ${trackingBefore.behind} 个提交，且没有待推送的本地提交。`
            : `预览：本地 ${expectedBranch} 与 ${remote}/${expectedBranch} 已同步，无需推送。`;
      } else {
        summary = `预览：将同步远端并推送 ${trackingBefore.ahead || '本地'} 个提交到 ${remote}/${expectedBranch}。`;
      }
    } else if (!targetFiles.length) {
      status = 'noop';
      summary =
        trackingBefore.ahead > 0
          ? `预览：指定范围内没有可提交的新改动（本地已领先远端 ${trackingBefore.ahead} 个提交，如需仅推送请使用 --push-only）。`
          : '预览：指定范围内没有可提交的新改动。';
    } else {
      summary = `预览：将提交 ${targetFiles.length} 个文件并推送到 ${remote}/${expectedBranch}（提交说明：${values.message.trim()}）。`;
    }
    emit(
      {
        status,
        dryRun: true,
        mode,
        branch: currentBranch,
        remote,
        files: targetFiles,
        mixedFiles,
        aheadBefore: trackingBefore.ahead,
        behindBefore: trackingBefore.behind,
        message: values.message?.trim() ?? null,
        summary,
      },
      json,
    );
    return;
  }

  if (!pushOnly && !targetFiles.length) {
    const trackingBefore = aheadBehind(
      remoteTrackingRef(remote, expectedBranch),
    );
    const summary =
      trackingBefore.ahead > 0
        ? `指定范围内没有可提交的新改动；本地已领先远端 ${trackingBefore.ahead} 个提交，如需仅推送请使用 --push-only。`
        : '指定范围内没有可提交的新改动，已跳过同步。';
    emit(
      {
        status: 'noop',
        mode,
        branch: currentBranch,
        remote,
        files: [],
        committed: false,
        pushed: false,
        aheadBefore: trackingBefore.ahead,
        behindBefore: trackingBefore.behind,
        summary,
      },
      json,
    );
    return;
  }

  // Preflight fetch before mutating index or creating a commit.
  const fetchRes = gitRun(['fetch', remote, expectedBranch]);
  if (fetchRes.status !== 0) {
    const detail = (fetchRes.stderr || fetchRes.stdout || '').trim();
    throw new Error(
      `无法连接远端 ${remote}/${expectedBranch}，未执行提交。${detail ? `\n${detail}` : ''}`,
    );
  }

  let committed = false;
  let commitSha = null;

  if (!pushOnly) {
    const addRes = gitRun([
      '--literal-pathspecs',
      'add',
      '-A',
      '--',
      ...targetFiles,
    ]);
    if (addRes.status !== 0) {
      const detail = (addRes.stderr || addRes.stdout || '').trim();
      throw new Error(`暂存文件失败：${detail}`);
    }

    const actuallyStaged = stagedFiles();
    if (!actuallyStaged.length) {
      emit(
        {
          status: 'noop',
          mode,
          branch: currentBranch,
          remote,
          files: [],
          committed: false,
          pushed: false,
          summary: '暂存后没有实际差异，已跳过提交与推送。',
        },
        json,
      );
      return;
    }

    const commitRes = gitRun(['commit', '-m', values.message.trim()], {
      inherit: !json,
    });
    if (commitRes.status !== 0) {
      gitRun([
        '--literal-pathspecs',
        'reset',
        '-q',
        'HEAD',
        '--',
        ...targetFiles,
      ]);
      const detail = (commitRes.stderr || commitRes.stdout || '').trim();
      emit(
        {
          status: 'failed',
          stage: 'commit',
          mode,
          branch: currentBranch,
          remote,
          files: targetFiles,
          committed: false,
          pushed: false,
          detail: json ? detail.slice(-4096) : undefined,
          summary:
            '提交未通过（通常是 pre-commit 或 npm run check 失败），已撤销本次暂存；请修复后重试。',
        },
        json,
        1,
      );
      return;
    }
    committed = true;
    commitSha = git('rev-parse', 'HEAD').trim();

    // The remote may have advanced during pre-commit. Push-only already fetched.
    const refreshRes = gitRun(['fetch', remote, expectedBranch]);
    if (refreshRes.status !== 0) {
      const detail = (refreshRes.stderr || refreshRes.stdout || '').trim();
      emit(
        {
          status: 'failed',
          stage: 'fetch',
          mode,
          branch: currentBranch,
          remote,
          files: targetFiles,
          committed,
          pushed: false,
          commitSha,
          detail: detail.slice(-2048),
          summary: `本地提交已创建（${commitSha.slice(0, 7)}），但推送前拉取远端失败；恢复网络后可执行 npm run sync:cloud -- --push-only。`,
        },
        json,
        1,
      );
      return;
    }
  }

  const latestRef = remoteTrackingRef(remote, expectedBranch);
  const tracking = aheadBehind(latestRef);

  if (pushOnly && tracking.tracked && tracking.ahead === 0) {
    const status = tracking.behind > 0 ? 'behind' : 'noop';
    const summary =
      tracking.behind > 0
        ? `本地分支落后 ${remote}/${expectedBranch} ${tracking.behind} 个提交，且没有待推送的本地提交。`
        : `本地 ${expectedBranch} 与 ${remote}/${expectedBranch} 已同步，无需推送。`;
    emit(
      {
        status,
        mode,
        branch: currentBranch,
        remote,
        files: [],
        committed: false,
        pushed: false,
        aheadBefore: tracking.ahead,
        behindBefore: tracking.behind,
        summary,
      },
      json,
      status === 'behind' ? 1 : 0,
    );
    return;
  }

  let rebased = false;

  if (latestRef && tracking.behind > 0) {
    const rebaseRes = gitRun(['rebase', '--autostash', latestRef]);
    if (rebaseRes.status !== 0) {
      gitRun(['rebase', '--abort']);
      const detail = (rebaseRes.stderr || rebaseRes.stdout || '').trim();
      emit(
        {
          status: 'failed',
          stage: 'rebase',
          mode,
          branch: currentBranch,
          remote,
          files: targetFiles,
          committed,
          pushed: false,
          rebased: false,
          commitSha,
          detail: detail.slice(-2048),
          summary:
            '同步远端最新提交时发生变基冲突，已自动执行 rebase --abort 恢复现场；请手动解决冲突后再用 npm run sync:cloud -- --push-only 推送。',
        },
        json,
        1,
      );
      return;
    }
    rebased = true;
    commitSha = git('rev-parse', 'HEAD').trim();
  }

  const pushRes = gitRun(['push', remote, expectedBranch]);
  if (pushRes.status !== 0) {
    const detail = (pushRes.stderr || pushRes.stdout || '').trim();
    emit(
      {
        status: 'failed',
        stage: 'push',
        mode,
        branch: currentBranch,
        remote,
        files: targetFiles,
        committed,
        pushed: false,
        rebased,
        commitSha,
        detail: detail.slice(-2048),
        summary: committed
          ? `本地提交已创建（${commitSha.slice(0, 7)}），但推送失败；请排查后运行 npm run sync:cloud -- --push-only。`
          : `推送到 ${remote}/${expectedBranch} 失败：${detail}`,
      },
      json,
      1,
    );
    return;
  }

  const headSha = git('rev-parse', 'HEAD').trim();
  const commitUrl = githubRepo
    ? `https://github.com/${githubRepo}/commit/${headSha}`
    : null;
  const actionsUrl = githubRepo
    ? `https://github.com/${githubRepo}/actions`
    : null;

  emit(
    {
      status: 'synced',
      mode,
      branch: currentBranch,
      remote,
      files: targetFiles,
      committed,
      pushed: true,
      rebased,
      commitSha: headSha,
      commitUrl,
      actionsUrl,
      summary: committed
        ? `已提交并同步 ${targetFiles.length} 个文件到 ${remote}/${expectedBranch}（${headSha.slice(0, 7)}）。`
        : `已将本地领先提交同步到 ${remote}/${expectedBranch}（${headSha.slice(0, 7)}）。`,
    },
    json,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    runSync(options(process.argv.slice(2)));
  } catch (error) {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ status: 'error', summary: error.message }));
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  }
}
