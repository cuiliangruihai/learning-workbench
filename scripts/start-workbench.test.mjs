import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeWebBuildFingerprint,
  ensureWebBuild,
  hasCompleteDist,
  writeWebBuildStamp,
} from './start-workbench.mjs';

function makeWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-start-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  write('tsconfig.base.json', '{}');
  write('package-lock.json', '{}');
  write('web/package.json', '{}');
  write('web/tsconfig.json', '{}');
  write('web/vite.config.ts', 'export default {};');
  write('web/index.html', '<script src="/src/main.tsx"></script>');
  write('web/src/main.tsx', 'console.log("v1");');
  write('web/src/main.test.tsx', 'test("ignored");');
  write('packages/ink-kit/package.json', '{}');
  write('packages/ink-kit/src/index.ts', 'export const ink = 1;');
  return { root, write };
}

function writeFakeDist(write) {
  write(
    'web/dist/index.html',
    '<!doctype html><script type="module" src="/assets/index-12345678.js"></script><link rel="stylesheet" href="/assets/index-12345678.css">',
  );
  write('web/dist/assets/index-12345678.js', 'console.log(1);');
  write('web/dist/assets/index-12345678.css', 'body{}');
}

test('根构建始终执行 Web 工作区脚本，启动时只复用成功的构建', (t) => {
  const { root, write } = makeWorkspace(t);
  const { build } = JSON.parse(fs.readFileSync('package.json')).scripts;
  write('package.json', JSON.stringify({ scripts: { build } }));
  write(
    'scripts/start-workbench.mjs',
    fs.readFileSync('scripts/start-workbench.mjs'),
  );
  write(
    'web/package.json',
    JSON.stringify({ scripts: { build: 'node build.mjs' } }),
  );
  write(
    'web/build.mjs',
    "import { appendFileSync } from 'node:fs'; appendFileSync('runs', '1');",
  );
  writeFakeDist(write);
  const run = (...args) =>
    spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, WORKBENCH_FORCE_BUILD: '0' },
    });
  for (const args of [
    ['--run', 'build'],
    ['--run', 'build'],
    ['scripts/start-workbench.mjs', '--build-only'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(fs.readFileSync(path.join(root, 'web/runs'), 'utf8'), '11');
  write('web/src/main.tsx', 'changed');
  write('web/build.mjs', 'process.exit(1);');
  assert.equal(run('--run', 'build').status, 1);
  assert.equal(run('scripts/start-workbench.mjs', '--build-only').status, 1);
});

test('构建命令成功但缺少入口文件时不写入缓存', (t) => {
  const { root, write } = makeWorkspace(t);
  assert.throws(
    () => ensureWebBuild({ root, env: {}, runBuild() {} }),
    /构建产物不完整/,
  );
  writeFakeDist(write);
  assert.equal(ensureWebBuild({ root, env: {}, runBuild() {} }).rebuilt, true);
});

test('前端构建输入未变且产物完整时跳过重复构建，改动源码、环境变量或缺少产物时重新构建', (t) => {
  const { root, write } = makeWorkspace(t);
  let builds = 0;
  const runBuild = () => {
    builds++;
    writeFakeDist(write);
  };

  assert.equal(hasCompleteDist(root), false);
  assert.equal(ensureWebBuild({ root, env: {}, runBuild }).rebuilt, true);
  assert.equal(builds, 1);
  assert.equal(hasCompleteDist(root), true);

  // Unchanged inputs skip rebuild.
  assert.equal(ensureWebBuild({ root, env: {}, runBuild }).rebuilt, false);
  assert.equal(builds, 1);

  // Test-only edits do not invalidate production build cache.
  write('web/src/main.test.tsx', 'test("still ignored");');
  assert.equal(ensureWebBuild({ root, env: {}, runBuild }).rebuilt, false);
  assert.equal(builds, 1);

  // Source edits invalidate cache and trigger rebuild.
  write('web/src/main.tsx', 'console.log("v2");');
  assert.equal(ensureWebBuild({ root, env: {}, runBuild }).rebuilt, true);
  assert.equal(builds, 2);

  // VITE_* env changes invalidate cache.
  assert.equal(
    ensureWebBuild({
      root,
      env: { VITE_PUBLIC_POSTHOG_KEY: 'phc_demo' },
      runBuild,
    }).rebuilt,
    true,
  );
  assert.equal(builds, 3);

  // Deleting a referenced asset invalidates dist completeness.
  fs.unlinkSync(path.join(root, 'web/dist/assets/index-12345678.css'));
  assert.equal(hasCompleteDist(root), false);
  assert.equal(
    ensureWebBuild({
      root,
      env: { VITE_PUBLIC_POSTHOG_KEY: 'phc_demo' },
      runBuild,
    }).rebuilt,
    true,
  );
  assert.equal(builds, 4);

  // Force flag always rebuilds.
  assert.equal(
    ensureWebBuild({
      root,
      env: { VITE_PUBLIC_POSTHOG_KEY: 'phc_demo' },
      force: true,
      runBuild,
    }).rebuilt,
    true,
  );
  assert.equal(builds, 5);
});

test('writeWebBuildStamp 写入的指纹可被后续启动直接复用，且路径越界产物被拒绝', (t) => {
  const { root, write } = makeWorkspace(t);
  writeFakeDist(write);
  const fp = computeWebBuildFingerprint(root, {});
  writeWebBuildStamp(root, fp);

  let builds = 0;
  const result = ensureWebBuild({
    root,
    env: {},
    runBuild: () => {
      builds++;
    },
  });
  assert.deepEqual(result, { rebuilt: false, fingerprint: fp });
  assert.equal(builds, 0);

  write(
    'web/dist/index.html',
    '<script src="/assets/../../secret.js"></script>',
  );
  assert.equal(hasCompleteDist(root), false);
});

test('独立编辑器入口及其资源参与构建缓存检查', (t) => {
  const { root, write } = makeWorkspace(t);
  writeFakeDist(write);
  const previous = computeWebBuildFingerprint(root, {});
  write(
    'web/editor.html',
    '<script src="/src/editor/standalone.tsx"></script>',
  );
  assert.notEqual(computeWebBuildFingerprint(root, {}), previous);
  assert.equal(hasCompleteDist(root), false);
  write('web/dist/editor.html', '<script src="/assets/editor.js"></script>');
  assert.equal(hasCompleteDist(root), false);
  write('web/dist/assets/editor.js', 'export {};');
  assert.equal(hasCompleteDist(root), true);
});
