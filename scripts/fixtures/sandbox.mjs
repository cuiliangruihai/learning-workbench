import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function spawnAsync(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout?.on('data', (chunk) => out.push(chunk));
    child.stderr?.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (status, signal) => {
      resolvePromise({
        status,
        signal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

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
    gitAsync: async (...args) =>
      (await execFileAsync('git', args, { cwd, env, encoding: 'utf8' })).stdout,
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
    runAsync: (name, ...args) =>
      spawnAsync(
        process.execPath,
        [resolve('scripts/' + name + '.mjs'), ...args],
        { cwd, env },
      ),
  };
}

export function commitFixture(git) {
  return git(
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
