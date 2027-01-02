import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { buildDesktopBinary, installDesktopBinary } from './build-desktop.mjs';
import {
  computeWebBuildFingerprint,
  ensureWebBuild,
  hasCompleteDist,
  writeWebBuildStamp,
} from './start-workbench.mjs';

const execFileAsync = promisify(execFile);

async function runNode(args, options) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      args,
      options,
    );
    return { status: 0, stdout, stderr };
  } catch (error) {
    return {
      status: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    };
  }
}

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
  write(
    'web/index.html',
    '<script type="module" src="/src/main.tsx"></script>',
  );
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

describe('subprocess build & startup checks', { concurrency: true }, () => {
  test('根构建始终执行 Web 工作区脚本，启动时只复用成功的构建', async (t) => {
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
      runNode(args, {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, WORKBENCH_FORCE_BUILD: '0' },
      });
    for (const args of [
      ['--run', 'build'],
      ['--run', 'build'],
      ['scripts/start-workbench.mjs', '--build-only'],
    ]) {
      const result = await run(...args);
      assert.equal(result.status, 0, result.stderr);
    }
    assert.equal(fs.readFileSync(path.join(root, 'web/runs'), 'utf8'), '11');
    write('web/src/main.tsx', 'changed');
    write('web/build.mjs', 'process.exit(1);');
    assert.equal((await run('--run', 'build')).status, 1);
    assert.equal(
      (await run('scripts/start-workbench.mjs', '--build-only')).status,
      1,
    );
  });

  test('并行类型检查失败时保留之前的 Vite 产物', async (t) => {
    const { root, write } = makeWorkspace(t);
    write(
      'web/package.json',
      JSON.stringify({ scripts: { typecheck: 'node -e "process.exit(2)"' } }),
    );
    write('web/dist/last-good.txt', 'ok');
    const result = await runNode([path.resolve('scripts/build-frontend.mjs')], {
      cwd: path.join(root, 'web'),
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /类型检查失败/);
    assert.ok(fs.existsSync(path.join(root, 'web/dist/last-good.txt')));
  });

  test('自定义 Vite 命令行参数继续传到构建器', async (t) => {
    const { root, write } = makeWorkspace(t);
    write(
      'web/package.json',
      JSON.stringify({ scripts: { typecheck: 'node -v' } }),
    );
    const result = await runNode(
      [
        path.resolve('scripts/build-frontend.mjs'),
        '--base',
        '/custom/',
        '--outDir',
        'custom',
      ],
      {
        cwd: path.join(root, 'web'),
        encoding: 'utf8',
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      fs.readFileSync(path.join(root, 'web/custom/index.html'), 'utf8'),
      /src="\/custom\/assets\//,
    );
  });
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

for (const entry of ['editor', 'terminal']) {
  test(`${entry} 入口及其资源参与构建缓存检查`, (t) => {
    const { root, write } = makeWorkspace(t);
    writeFakeDist(write);
    const previous = computeWebBuildFingerprint(root, {});
    write(`web/${entry}.html`, `<script src="/src/${entry}.tsx"></script>`);
    assert.notEqual(computeWebBuildFingerprint(root, {}), previous);
    assert.equal(hasCompleteDist(root), false);
    write(
      `web/dist/${entry}.html`,
      `<script src="/assets/${entry}.js"></script>`,
    );
    assert.equal(hasCompleteDist(root), false);
    write(`web/dist/assets/${entry}.js`, 'export {};');
    assert.equal(hasCompleteDist(root), true);
  });
}

test('按需加载的资源被修改或删除、构建环境改变时不复用旧产物', (t) => {
  const { root, write } = makeWorkspace(t);
  const chunk = 'web/dist/assets/lazy.js';
  function build(env = {}) {
    return ensureWebBuild({
      root,
      env,
      runBuild() {
        writeFakeDist(write);
        write(chunk, 'export default 1');
      },
    }).rebuilt;
  }
  assert.equal(build(), true);
  assert.equal(build(), false);
  write(chunk, 'export default 2');
  assert.equal(build(), true);
  fs.unlinkSync(path.join(root, chunk));
  assert.equal(build(), true);
  assert.equal(build({ NODE_ENV: 'development' }), true);
});

test('桌面端复用前端产物时仍检查类型，安装程序取自选定的 Cargo 配置', async (t) => {
  const { root, write } = makeWorkspace(t);
  writeFakeDist(write);
  writeWebBuildStamp(root);
  write('web/src/main.test.tsx', 'test("typecheck me");');
  const binary = 'myworld-workbench';
  for (const profile of ['desktop', 'release']) {
    const calls = [];
    function run(command, args, { cwd, env }) {
      calls.push([command, args, cwd]);
      if (command === 'cargo') {
        assert.equal(env.REMOVE_UNUSED_COMMANDS, path.join(root, 'src-tauri'));
        assert.equal(env.PATH, process.env.PATH);
        write(`target/${profile}/${binary}`, 'app');
      }
    }
    const built = await buildDesktopBinary(root, {
      run,
      ...(profile === 'release' && { release: true }),
    });
    assert.equal(built, path.join(root, 'target', profile, binary));
    assert.deepEqual(calls[0], [
      process.execPath,
      ['--run', 'typecheck'],
      path.join(root, 'web'),
    ]);
    const [command, args, cwd] = calls[1];
    assert.equal(command, 'cargo');
    assert.equal(cwd, root);
    assert.equal(args[args.indexOf('--profile') + 1], profile);
    assert.equal(args[args.indexOf('--bin') + 1], binary);
    assert.equal(args[args.indexOf('--features') + 1], 'custom-protocol');
    assert.ok(args.includes('--locked'));
  }
});

test('桌面本地安装并行编译 Rust 和检查 Web，任一失败都中止', async (t) => {
  const { root, write } = makeWorkspace(t);
  writeFakeDist(write);
  writeWebBuildStamp(root);
  write('target/desktop/myworld-workbench', 'old');
  for (const failure of ['cargo', process.execPath, null]) {
    const native = Promise.withResolvers();
    const calls = [];
    const build = buildDesktopBinary(root, {
      install: true,
      async run(command, args) {
        calls.push(command);
        if (command === 'cargo') {
          assert.equal(args[args.indexOf('--features') + 1], 'bundle-assets');
          await native.promise;
        }
        if (command === failure) throw new Error('failed');
      },
    });
    assert.deepEqual(calls, ['cargo', process.execPath]);
    native.resolve();
    if (failure) await assert.rejects(build, /failed/);
    else
      assert.equal(
        await build,
        path.join(root, 'target/desktop/myworld-workbench'),
      );
  }
});

test('本地安装更新整套资源，签名成功才退出并重开应用，release 清理外置资源', (t) => {
  t.mock.method(console, 'log', () => {});
  const { root, write } = makeWorkspace(t);
  const target = path.join(root, 'MyWorld.app');
  const built = path.join(root, 'built');
  const web = path.join(target, 'Contents/Resources/web');
  writeFakeDist(write);
  write('web/dist/assets/lazy.js', 'lazy');
  write('src-tauri/icons/icon.icns', 'icon');
  write('MyWorld.app/Contents/MacOS/myworld-mcp', 'helper');
  write('MyWorld.app/Contents/Resources/web/obsolete.js', 'old');
  write('built', 'native');
  const calls = [];
  let fail = 'verify';
  function run(command, args) {
    calls.push(command);
    if (command === 'ditto') fs.cpSync(args[0], args[1], { recursive: true });
    if (
      command === 'codesign' &&
      args.includes('--verify') &&
      fail === 'verify'
    )
      throw new Error('verify');
    if (command === 'osascript') {
      if (fail === 'quit') throw new Error('quit');
      return '1\n';
    }
  }
  const install = (options) =>
    installDesktopBinary(built, { target, root, run, ...options });
  assert.throws(() => install(), /verify/);
  assert.ok(!calls.includes('osascript'));
  fail = 'quit';
  assert.throws(() => install(), /quit/);
  assert.ok(fs.existsSync(path.join(web, 'obsolete.js')));
  assert.ok(!calls.includes('open'));
  fail = '';
  install();
  assert.deepEqual(calls.slice(-3), ['codesign', 'osascript', 'open']);
  assert.ok(!fs.existsSync(path.join(web, 'obsolete.js')));
  assert.equal(
    fs.readFileSync(path.join(web, 'assets/lazy.js'), 'utf8'),
    'lazy',
  );
  assert.ok(fs.existsSync(path.join(target, 'Contents/MacOS/myworld-mcp')));
  calls.length = 0;
  install({ release: true, keepRunning: true });
  assert.ok(!fs.existsSync(web));
  assert.ok(!calls.includes('osascript') && !calls.includes('open'));
});

test(
  'computeWebBuildFingerprint 支持 mode/entryPages/includeTests/extraFiles 及共享构建脚本失效',
  { concurrency: true },
  (t) => {
    const { root, write } = makeWorkspace(t);
    write('web/editor.html', '<script src="/src/editor.tsx"></script>');
    write('scripts/vite-lucide-direct.mjs', 'export const v = 1;');
    write('scripts/typecheck.mjs', 'export const t = 1;');

    const baseMd = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: false,
      extraFiles: ['scripts/build-markdown.mjs'],
    });
    // Mode change invalidates fingerprint.
    const otherMode = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'production',
      entryPages: ['editor.html'],
      includeTests: false,
      extraFiles: ['scripts/build-markdown.mjs'],
    });
    assert.notEqual(otherMode, baseMd);

    // includeTests: true picks up test file changes.
    const withTests1 = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: true,
    });
    write('web/src/main.test.tsx', 'test("updated");');
    const withTests2 = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: true,
    });
    assert.notEqual(withTests2, withTests1);
    assert.equal(
      computeWebBuildFingerprint(root, {}, 'web', {
        mode: 'markdown',
        entryPages: ['editor.html'],
        includeTests: false,
        extraFiles: ['scripts/build-markdown.mjs'],
      }),
      baseMd,
    );

    // Shared build helpers (vite-lucide-direct / typecheck / extraFiles) invalidate cache.
    write('scripts/vite-lucide-direct.mjs', 'export const v = 2;');
    const afterLucide = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: false,
      extraFiles: ['scripts/build-markdown.mjs'],
    });
    assert.notEqual(afterLucide, baseMd);

    write('scripts/typecheck.mjs', 'export const t = 2;');
    const afterTypecheck = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: false,
      extraFiles: ['scripts/build-markdown.mjs'],
    });
    assert.notEqual(afterTypecheck, afterLucide);

    write('scripts/build-markdown.mjs', '// changed');
    const afterExtra = computeWebBuildFingerprint(root, {}, 'web', {
      mode: 'markdown',
      entryPages: ['editor.html'],
      includeTests: false,
      extraFiles: ['scripts/build-markdown.mjs'],
    });
    assert.notEqual(afterExtra, afterTypecheck);
  },
);

test(
  'stat 加速缓存对超过宽限期的未变文件复用摘要，修改内容时仍能失效',
  { concurrency: true },
  (t) => {
    const { root, write } = makeWorkspace(t);
    writeFakeDist(write);
    // Backdate files by 5 seconds so they qualify for stat-accelerated cache reuse.
    const oldTime = new Date(Date.now() - 5000);
    for (const rel of [
      'tsconfig.base.json',
      'package-lock.json',
      'web/package.json',
      'web/tsconfig.json',
      'web/vite.config.ts',
      'web/index.html',
      'web/src/main.tsx',
      'packages/ink-kit/package.json',
      'packages/ink-kit/src/index.ts',
      'web/dist/index.html',
      'web/dist/assets/index-12345678.js',
      'web/dist/assets/index-12345678.css',
    ]) {
      fs.utimesSync(path.join(root, rel), oldTime, oldTime);
    }
    const fp = computeWebBuildFingerprint(root, {});
    writeWebBuildStamp(root, fp);
    assert.equal(
      ensureWebBuild({ root, env: {}, runBuild() {} }).rebuilt,
      false,
    );
    // Same-length edit updates mtime/ctime and invalidates immediately.
    write('web/src/main.tsx', 'console.log("v2");');
    let rebuilt = false;
    assert.equal(
      ensureWebBuild({
        root,
        env: {},
        runBuild() {
          rebuilt = true;
          writeFakeDist(write);
        },
      }).rebuilt,
      true,
    );
    assert.equal(rebuilt, true);
  },
);
