import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';

export function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function changesSince(reference) {
  const ref = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    reference + '^{commit}',
  ).trim();
  const base = git('merge-base', 'HEAD', ref).trim();
  const untracked = new Set(
    git('ls-files', '--others', '--exclude-standard', '-z')
      .split('\0')
      .filter(Boolean),
  );
  const changed = new Set(
    git('diff', '--name-only', '--no-renames', '-z', base, '--')
      .split('\0')
      .filter(Boolean),
  );

  return { base, untracked, changed };
}

// Compare working files, including edits on top of existing staged/unstaged changes.
// Don't create Git objects or store copies of the user's files.
function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function fingerprints(paths) {
  const files =
    paths ??
    git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
      .split('\0')
      .filter(Boolean)
      .sort();
  const result = new Map();
  for (const path of files) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink())
      result.set(path, 'link:' + digest(readlinkSync(path)));
    else if (stat?.isFile())
      result.set(path, (stat.mode & 0o111) + ':' + digest(readFileSync(path)));
  }
  return result;
}

export function changedPaths(before, after) {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths]
    .filter((path) => before.get(path) !== after.get(path))
    .sort();
}

const snapshots = 'work/agent/snapshots';

export function saveSnapshot() {
  const data = JSON.stringify([...fingerprints()]);
  const id = digest(data);
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(`${snapshots}/${id}.json`, data, { mode: 0o600 });
  return id;
}

export function readSnapshot(id) {
  if (!/^[a-f0-9]{64}$/.test(id))
    throw new Error('--since 需要 --snapshot 输出的快照编号。');
  const data = readFileSync(`${snapshots}/${id}.json`, 'utf8');
  if (digest(data) !== id)
    throw new Error('快照内容已损坏，请改用 --file 选测。');
  return new Map(JSON.parse(data));
}
