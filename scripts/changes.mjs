import { execFileSync } from 'node:child_process';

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
