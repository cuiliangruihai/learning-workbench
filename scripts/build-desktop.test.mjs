import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildDesktopBinary,
  computeRustBuildFingerprint,
  installDesktopBinary,
} from './build-desktop.mjs';
import { writeWebBuildStamp } from './start-workbench.mjs';

function makeDesktopWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-desktop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  write('tsconfig.base.json', '{}');
  write('package-lock.json', '{}');
  write(
    'web/package.json',
    JSON.stringify({ scripts: { build: 'node -e ""' } }),
  );
  write('web/tsconfig.json', '{}');
  write('web/vite.config.ts', 'export default {};');
  write(
    'web/index.html',
    '<script type="module" src="/src/main.tsx"></script>',
  );
  write('web/src/main.tsx', 'console.log("v1");');
  write('packages/ink-kit/package.json', '{}');
  write('packages/ink-kit/src/index.ts', 'export const ink = 1;');
  write(
    'web/dist/index.html',
    '<!doctype html><script type="module" src="/assets/index-12345678.js"></script>',
  );
  write('web/dist/assets/index-12345678.js', 'console.log(1);');
  writeWebBuildStamp(root);

  write('Cargo.toml', '[workspace]\nmembers = ["crates/mw-core", "src-tauri"]');
  write('Cargo.lock', 'version = 4');
  write('scripts/build-desktop.mjs', '// build script v1');
  write('crates/mw-core/Cargo.toml', '[package]\nname = "mw-core"');
  write('crates/mw-core/src/lib.rs', 'pub fn core() -> u32 { 1 }');
  write('src-tauri/Cargo.toml', '[package]\nname = "myworld-workbench"');
  write('src-tauri/build.rs', 'fn main() {}');
  write('src-tauri/tauri.conf.json', '{"productName":"MyWorld"}');
  write('src-tauri/tauri.macos.conf.json', '{"bundle":{"icon":[]}}');
  write('src-tauri/capabilities/default.json', '{"identifier":"default"}');
  write('src-tauri/icons/icon.icns', 'icns-v1');
  write('src-tauri/icons/icon.png', 'png-v1');
  write('src-tauri/src/main.rs', 'fn main() {}');
  write('src-tauri/src/lib.rs', 'pub fn run() {}');
  return { root, write };
}

const FIXED_TOOLCHAIN = () => ({
  rustcVersion: 'rustc 1.94.0\n',
  cargoVersion: 'cargo 1.94.0\n',
});

test('Rust 构建缓存复用 bundle-assets 产物并在前端改动时不重跑 Cargo，但仍执行 Web 类型检查', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { root, write } = makeDesktopWorkspace(t);
  const calls = [];
  let binContent = 'native-bundle-v1';
  const run = async (command, args) => {
    calls.push([command, args]);
    if (command === 'cargo') {
      const profile = args[args.indexOf('--profile') + 1];
      write(`target/${profile}/myworld-workbench`, binContent);
    }
  };

  const built1 = await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(built1, path.join(root, 'target/desktop/myworld-workbench'));
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 1);
  assert.equal(calls.filter(([cmd]) => cmd === process.execPath).length, 1);

  // Second run: Rust skipped, Web typecheck still runs.
  calls.length = 0;
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 0);
  assert.equal(calls.filter(([cmd]) => cmd === process.execPath).length, 1);

  // Frontend dist update does NOT invalidate bundle-assets Rust binary.
  write('web/dist/assets/index-12345678.js', 'console.log(2);');
  writeWebBuildStamp(root);
  calls.length = 0;
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 0);

  // Standalone custom-protocol build embeds web/dist, so dist edits DO invalidate it.
  binContent = 'native-embed-v1';
  calls.length = 0;
  await buildDesktopBinary(root, {
    install: false,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 1);

  calls.length = 0;
  await buildDesktopBinary(root, {
    install: false,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 0);

  write('web/dist/assets/index-12345678.js', 'console.log(3);');
  writeWebBuildStamp(root);
  calls.length = 0;
  await buildDesktopBinary(root, {
    install: false,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 1);

  // Switching back to bundle-assets detects target/desktop/myworld-workbench hash mismatch!
  binContent = 'native-bundle-v2';
  calls.length = 0;
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'cargo').length, 1);
});

test('Rust 构建指纹覆盖源码、配置、图标、脚本、环境、工具链、产物篡改与强制重建', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { root, write } = makeDesktopWorkspace(t);
  const fp = (extra = {}) =>
    computeRustBuildFingerprint(root, {
      profile: 'desktop',
      features: 'bundle-assets',
      env: {},
      toolchain: FIXED_TOOLCHAIN(),
      ...extra,
    });

  const base = fp();
  for (const [rel, content] of [
    ['crates/mw-core/src/lib.rs', 'pub fn core() -> u32 { 2 }'],
    ['src-tauri/src/lib.rs', 'pub fn run() { /* edit */ }'],
    ['src-tauri/tauri.conf.json', '{"productName":"MyWorld2"}'],
    ['src-tauri/capabilities/default.json', '{"identifier":"v2"}'],
    ['src-tauri/icons/icon.png', 'png-v2'],
    ['scripts/build-desktop.mjs', '// build script v2'],
    ['Cargo.toml', '[workspace]\nmembers = ["crates/mw-core", "src-tauri"]\n'],
  ]) {
    const prev = fp();
    write(rel, content);
    assert.notEqual(fp(), prev, `expected ${rel} edit to change fingerprint`);
  }
  assert.notEqual(fp({ env: { RUSTFLAGS: '-C target-cpu=native' } }), base);
  assert.notEqual(
    fp({
      toolchain: {
        rustcVersion: 'rustc 1.95.0\n',
        cargoVersion: 'cargo 1.95.0\n',
      },
    }),
    fp(),
  );

  // Build failure must not write a valid cache stamp; tamper & WORKBENCH_FORCE_BUILD=1 must rebuild.
  let cargoCalls = 0;
  let shouldFail = true;
  const run = async (command, args) => {
    if (command !== 'cargo') return;
    cargoCalls++;
    if (shouldFail) throw new Error('cargo failed');
    const profile = args[args.indexOf('--profile') + 1];
    write(`target/${profile}/myworld-workbench`, `bin-${cargoCalls}`);
  };
  await assert.rejects(
    buildDesktopBinary(root, {
      install: true,
      useCache: true,
      run,
      env: {},
      probeToolchain: FIXED_TOOLCHAIN,
    }),
    /cargo failed/,
  );
  shouldFail = false;
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(cargoCalls, 2);

  // Tamper binary on disk -> cache miss -> rebuild.
  write('target/desktop/myworld-workbench', 'tampered');
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: {},
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(cargoCalls, 3);

  // WORKBENCH_FORCE_BUILD=1 always bypasses Rust cache.
  await buildDesktopBinary(root, {
    install: true,
    useCache: true,
    run,
    env: { WORKBENCH_FORCE_BUILD: '1' },
    probeToolchain: FIXED_TOOLCHAIN,
  });
  assert.equal(cargoCalls, 4);
});

test('installDesktopBinary 在应用包内容与签名一致时跳过重建和重启，改动或签名损坏时原子替换', (t) => {
  t.mock.method(console, 'log', () => {});
  const { root, write } = makeDesktopWorkspace(t);
  const target = path.join(root, 'MyWorld.app');
  const built = path.join(root, 'target/desktop/myworld-workbench');
  write('target/desktop/myworld-workbench', 'native-v1');
  write('MyWorld.app/Contents/MacOS/myworld-mcp', 'helper');
  write('MyWorld.app/Contents/Info.plist', '<plist/>');

  const calls = [];
  let verifyShouldFail = false;
  function run(command, args) {
    calls.push([command, ...args]);
    if (command === 'ditto') fs.cpSync(args[0], args[1], { recursive: true });
    // Mirror real macOS codesign, which rewrites the executable in place.
    if (command === 'codesign' && args.includes('--force')) {
      const appPath = args.at(-1);
      const binPath = path.join(appPath, 'Contents/MacOS/myworld-workbench');
      fs.appendFileSync(binPath, '-signed');
    }
    if (command === 'codesign' && args.includes('--verify')) {
      if (verifyShouldFail) throw new Error('invalid signature');
    }
    if (command === 'osascript') return '0\n';
    return '';
  }

  // 1. Initial install (bundle missing binary/web/icon -> full replace).
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: {},
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));
  assert.ok(calls.some(([cmd, a]) => cmd === 'codesign' && a === '--force'));
  assert.equal(
    fs.readFileSync(path.join(target, 'Contents/MacOS/myworld-mcp'), 'utf8'),
    'helper',
  );

  // 2. Identical second install -> skips ditto, codesign --force, and quitApp!
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: {},
  });
  assert.ok(!calls.some(([cmd]) => cmd === 'ditto'));
  assert.ok(!calls.some(([cmd, a]) => cmd === 'codesign' && a === '--force'));
  assert.ok(!calls.some(([cmd]) => cmd === 'osascript'));
  assert.ok(!calls.some(([cmd]) => cmd === 'open'));

  // 3. Up-to-date install with --open still calls open without rebuilding.
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    open: true,
    env: {},
  });
  assert.ok(!calls.some(([cmd]) => cmd === 'ditto'));
  assert.ok(calls.some(([cmd]) => cmd === 'open'));

  // 4. Web dist change triggers full atomic update.
  write('web/dist/assets/index-12345678.js', 'console.log("updated");');
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: {},
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));
  assert.equal(
    fs.readFileSync(
      path.join(target, 'Contents/Resources/web/assets/index-12345678.js'),
      'utf8',
    ),
    'console.log("updated");',
  );

  // 5. Binary change triggers full update.
  write('target/desktop/myworld-workbench', 'native-v2');
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: {},
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));

  // 6. Signature verification failure invalidates up-to-date check and re-signs.
  verifyShouldFail = true;
  calls.length = 0;
  assert.throws(
    () =>
      installDesktopBinary(built, {
        target,
        root,
        run,
        useCache: true,
        env: {},
      }),
    /invalid signature/,
  );
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));
  verifyShouldFail = false;

  // 7. Bundle Info.plist tamper or WORKBENCH_FORCE_BUILD=1 triggers rebuild.
  fs.writeFileSync(
    path.join(target, 'Contents/Info.plist'),
    '<plist>tampered</plist>',
  );
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: {},
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));

  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    env: { WORKBENCH_FORCE_BUILD: '1' },
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));

  // 8. Release mode notices leftover Resources/web and strips it, then skips on repeat.
  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    release: true,
    keepRunning: true,
    env: {},
  });
  assert.ok(calls.some(([cmd]) => cmd === 'ditto'));
  assert.ok(!fs.existsSync(path.join(target, 'Contents/Resources/web')));

  calls.length = 0;
  installDesktopBinary(built, {
    target,
    root,
    run,
    useCache: true,
    release: true,
    keepRunning: true,
    env: {},
  });
  assert.ok(!calls.some(([cmd]) => cmd === 'ditto'));

  // 9. Symlink inside web/dist is rejected even on cache check.
  fs.symlinkSync('/etc/hosts', path.join(root, 'web/dist/escape'));
  assert.throws(
    () =>
      installDesktopBinary(built, {
        target,
        root,
        run,
        useCache: true,
        env: {},
      }),
    /无效的前端资源/,
  );
});
