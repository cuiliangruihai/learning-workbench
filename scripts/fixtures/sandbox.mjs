import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'workbench-infra-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Git hooks export the parent repository's index and working directory.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  // A nested Node test runner otherwise skips every file and exits successfully.
  delete env.NODE_TEST_CONTEXT;
  return {
    cwd,
    git: (...args) => execFileSync('git', args, { cwd, env }),
    read: (path) => readFileSync(join(cwd, path), 'utf8'),
    write(path, content) {
      writeFileSync(join(cwd, path), content);
    },
    mkdir(path) {
      mkdirSync(join(cwd, path), { recursive: true });
    },
    run: (name, ...args) =>
      spawnSync(
        process.execPath,
        [resolve('scripts/' + name + '.mjs'), ...args],
        { cwd, env, encoding: 'utf8' },
      ),
  };
}

export function commitFixture(git) {
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '-qm',
    'fixture',
  );
}
