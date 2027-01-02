import assert from 'node:assert/strict';
import fs, {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildAppIcons } from './build-app-icons.mjs';
import { buildMarkdown } from './build-markdown.mjs';
import { buildQuickInk, installQuickInk } from './build-quick-ink.mjs';
import { sandbox } from './fixtures/sandbox.mjs';

const native = 'apps/quick-ink/macos';
const mdNative = 'apps/markdown/macos';
const shared = 'packages/ink-kit/native';
const developer = 'A'.repeat(40);
const installed = '/Applications/QuickInk.app';

function fixture(t) {
  t.mock.method(console, 'log', () => {});
  t.mock.property(process, 'env', {
    ...process.env,
    QUICK_INK_SIGNING_IDENTITY: '',
    WORKBENCH_FORCE_BUILD: '0',
    WORKBENCH_FORCE_SWIFT: '0',
    WORKBENCH_RELEASE: '',
    CI: '',
  });
  const { cwd, mkdir, write } = sandbox(t);
  mkdir(native);
  mkdir('apps/quick-ink/src');
  mkdir(mdNative);
  mkdir('web/src');
  mkdir('web/tests');
  mkdir('packages/mac-webview');
  write('packages/mac-webview/LocalBundleSchemeHandler.swift', 'scheme');
  mkdir(shared);
  write(native + '/Info.plist', 'plist');
  write(native + '/AppIcon.icns', 'icon');
  write(native + '/main.swift', 'app');
  write(shared + '/handwriting-ocr-core.swift', 'ocr');
  write(shared + '/tablet-mapper-core.swift', 'tablet');
  write(mdNative + '/Info.plist', 'md-plist');
  write(mdNative + '/AppIcon.icns', 'md-icon');
  write(mdNative + '/main.swift', 'md-app');
  write('web/editor.html', '<html></html>');
  write('web/src/editor.ts', 'editor');
  write('web/tests/editor.test.ts', 'test');

  const state = {
    builds: 0,
    webBuilds: 0,
    swiftArgs: [],
    swift: '6',
    sdk: '25',
    html: 'first',
    mdHtml: 'md-first',
    fail: '',
    assets: {},
    identities: `  1) ${developer} "Apple Development: Test"`,
    signatures: [],
    verifies: 0,
    plutils: 0,
    installedRule: '',
    verifiedRule: '',
  };
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (file) =>
    file === installed ? Boolean(state.installedRule) : exists(file),
  );
  function run(command, args) {
    const target = args.at(-1);
    if (command === process.execPath) {
      state.webBuilds++;
      assert.equal(args.at(-2), '--outDir');
      const isMd = args.includes('--mode') && args.includes('markdown');
      mkdirSync(join(target, 'assets'), { recursive: true });
      writeFileSync(
        join(target, isMd ? 'editor.html' : 'index.html'),
        isMd ? state.mdHtml : state.html,
      );
      for (const [file, data] of Object.entries(state.assets)) {
        writeFileSync(join(target, 'assets', file), data);
      }
    } else if (command === 'xcrun') return state.sdk;
    else if (command === 'swiftc') {
      if (args[0] === '--version') return state.swift;
      state.swiftArgs.push(args);
      writeFileSync(target, 'binary' + ++state.builds);
      if (state.fail === 'compile') throw new Error('compile');
    } else if (command === 'security') {
      assert.deepEqual(args, ['find-identity', '-v', '-p', 'codesigning']);
      return state.identities;
    } else if (command === 'codesign') {
      if (args[0] === '-d') {
        assert.equal(target, installed);
        return state.installedRule;
      }
      if (args[0] === '--verify') {
        state.verifies++;
        state.verifiedRule = args.find((arg) => arg.startsWith('-R=')) ?? '';
        if (state.verifiedRule && state.signatures.at(-1) !== developer)
          throw new Error('identity mismatch');
        if (state.fail === 'verify') throw new Error('verify');
        if (state.fail === 'replace') rmSync(target, { recursive: true });
      } else {
        state.signatures.push(args[args.indexOf('--sign') + 1]);
        const icon = readFileSync(
          join(target, 'Contents/Resources/AppIcon.icns'),
          'utf8',
        );
        assert.ok(icon === 'icon' || icon.startsWith('md-icon'));
        const binDir = join(target, 'Contents/MacOS');
        const bin = readdirSync(binDir)[0];
        appendFileSync(join(binDir, bin), '-signed');
      }
    } else {
      assert.equal(command, 'plutil');
      state.plutils++;
    }
  }

  async function build(opts) {
    const app = await buildQuickInk(cwd, opts ? { ...opts, run } : run);
    const read = (p) => readFileSync(join(app, 'Contents', p), 'utf8');
    return [
      read('Resources/web/index.html'),
      read('MacOS/QuickInk'),
      read('Info.plist'),
    ];
  }

  async function buildMd(opts) {
    const app = await buildMarkdown(cwd, opts ? { ...opts, run } : run);
    const read = (p) => readFileSync(join(app, 'Contents', p), 'utf8');
    return [
      read('Resources/web/editor.html'),
      read('MacOS/Markdown'),
      read('Info.plist'),
    ];
  }

  return { cwd, state, build, buildMd, write, run };
}

test('QuickInk 从临时签名迁移后，更新时沿用开发签名并核对已安装版的身份要求', async (t) => {
  const { build, state, write } = fixture(t);
  state.installedRule = '# designated => cdhash H"012345"\n';
  await build();
  assert.equal(state.verifiedRule, '');
  const rule = 'identifier "com.reha.quickink" and anchor apple generic';
  state.installedRule = 'designated => ' + rule + '\n';
  state.html = 'changed';
  write('apps/quick-ink/src/main.ts', 'changed');
  await build();
  assert.deepEqual(state.signatures, [developer, developer]);
  assert.equal(state.verifiedRule, '-R=' + rule);
});

test('QuickInk 无证书时允许临时构建，但不能意外覆盖已有开发签名', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { build, state } = fixture(t);
  state.identities = `1) ${developer} "Apple Distribution: Test"`;
  await build();
  assert.deepEqual(state.signatures, ['-']);
  state.installedRule =
    'designated => identifier "com.reha.quickink" and anchor apple generic';
  await assert.rejects(build, /identity mismatch/);
});

test('QuickInk 存在多个开发签名时要求指定证书', async (t) => {
  const { build, state } = fixture(t);
  const second = 'B'.repeat(40);
  state.identities += `\n  2) ${second} "Apple Development: Another"`;
  await assert.rejects(build, /QUICK_INK_SIGNING_IDENTITY/);
  process.env.QUICK_INK_SIGNING_IDENTITY = second;
  await build();
  assert.deepEqual(state.signatures, [second]);
});

test('QuickInk 只保留更小的脚本和样式压缩包，解压后逐字节一致', async (t) => {
  const { cwd, build, state } = fixture(t);
  state.assets = {
    'main.js': 'console.log("画板");'.repeat(100),
    'style.css': '.ink { color: red; }'.repeat(100),
    'tiny.js': '0',
    'icon.png': 'png',
  };
  await build();
  const assets = join(
    cwd,
    'work/quick-ink/QuickInk.app/Contents/Resources/web/assets',
  );
  assert.deepEqual(readdirSync(assets).sort(), [
    'icon.png',
    'main.js.deflate',
    'style.css.deflate',
    'tiny.js',
  ]);
  for (const file of ['main.js', 'style.css']) {
    const compressed = readFileSync(join(assets, file + '.deflate'));
    const source = Buffer.from(state.assets[file]);
    assert.ok(compressed.length < source.length);
    assert.deepEqual(inflateRawSync(compressed), source);
  }
});

test('QuickInk 只改前端和 plist 时复用原生程序，每次独立签名，输入未变时整包复用', async (t) => {
  const { cwd, build, state, write } = fixture(t);
  assert.deepEqual(await build(), ['first', 'binary1-signed', 'plist']);
  assert.equal(state.signatures.length, 1);

  // Full bundle cache hit skips plutil, codesign, and rebuilds.
  assert.deepEqual(await build(), ['first', 'binary1-signed', 'plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 1);
  assert.equal(state.plutils, 1);

  // Tampering with the signed binary inside .app invalidates the bundle cache.
  const bin = join(cwd, 'work/quick-ink/QuickInk.app/Contents/MacOS/QuickInk');
  writeFileSync(bin, 'tampered');
  assert.deepEqual(await build(), ['first', 'binary1-signed', 'plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 2);

  state.html = 'next';
  write('apps/quick-ink/src/main.ts', 'next');
  write(native + '/Info.plist', 'new plist');
  assert.deepEqual(await build(), ['next', 'binary1-signed', 'new plist']);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 3);
});

test('QuickInk 默认使用增量开发编译，--release / CI 使用优化发布编译，并跟踪源码与工具链变更', async (t) => {
  const { build, state, write } = fixture(t);
  await build();
  assert.ok(state.swiftArgs[0].includes('-incremental'));
  assert.ok(state.swiftArgs[0].includes('-Onone'));
  assert.ok(state.swiftArgs[0].includes(native + '/main.swift'));

  write(native + '/Panel.swift', 'panel');
  await build();
  write(shared + '/handwriting-ocr-core.swift', 'ocr2');
  await build();
  state.swift = '7';
  await build();
  state.sdk = '26';
  await build();
  assert.equal(state.builds, 5);

  // Release mode compiles separately with -O -whole-module-optimization.
  await build({ release: true });
  assert.equal(state.builds, 6);
  const relArgs = state.swiftArgs.at(-1);
  assert.ok(relArgs.includes('-O'));
  assert.ok(relArgs.includes('-whole-module-optimization'));
  assert.ok(!relArgs.includes('-incremental'));
});

test('QuickInk 编译、签名校验或替换失败均保留旧包，失败编译不能进入缓存', async (t) => {
  const { cwd, build, state, write } = fixture(t);
  await build();
  write(native + '/main.swift', 'app2');
  state.html = 'next';
  write('apps/quick-ink/src/main.ts', 'next');
  const out = join(cwd, 'work/quick-ink');
  for (const fail of ['compile', 'verify', 'replace']) {
    state.fail = fail;
    await assert.rejects(
      build,
      fail === 'replace' ? /ENOENT/ : new RegExp(fail),
    );
    assert.deepEqual(readdirSync(out), ['QuickInk.app']);
    assert.equal(
      readFileSync(
        join(out, 'QuickInk.app/Contents/Resources/web/index.html'),
        'utf8',
      ),
      'first',
    );
  }
  state.fail = '';
  assert.deepEqual(await build(), ['next', 'binary3-signed', 'plist']);
});

test('QuickInk 复用完整的压缩资源，跟踪共享源码、类型检查输入、环境和强制构建', async (t) => {
  const { cwd, build, write, state } = fixture(t);
  state.assets = { 'lazy.js': 'console.log(1);'.repeat(100) };
  await build();
  write(native + '/main.swift', 'changed');
  await build();
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 2);
  const lazy = join(
    cwd,
    'work/quick-ink/QuickInk.app/Contents/Resources/web/assets/lazy.js.deflate',
  );
  writeFileSync(lazy, 'broken');
  await build();
  assert.equal(
    inflateRawSync(readFileSync(lazy)).toString(),
    state.assets['lazy.js'],
  );
  rmSync(lazy);
  await build();
  assert.equal(state.webBuilds, 3);
  mkdirSync(join(cwd, 'packages/ink-kit/src'));
  write('packages/ink-kit/src/pen.ts', 'ink');
  await build();
  write('apps/quick-ink/src/main.test.ts', 'typecheck');
  await build();
  process.env.VITE_REBUILD_TEST = 'changed';
  await build();
  process.env.WORKBENCH_FORCE_BUILD = '1';
  await build();
  assert.equal(state.webBuilds, 7);
  assert.equal(state.builds, 2);
});

test('Markdown.app 支持前端与整包内容哈希缓存，并跟踪编辑器、测试、图标和强制构建', async (t) => {
  const { cwd, buildMd, write, state } = fixture(t);
  state.assets = { 'editor.js': 'export const a = 1;'.repeat(80) };
  assert.deepEqual(await buildMd(), ['md-first', 'binary1-signed', 'md-plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 1);

  // Immediate rerun hits full bundle cache.
  assert.deepEqual(await buildMd(), ['md-first', 'binary1-signed', 'md-plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 1);

  // Editing web/tests invalidates Markdown web cache (build-frontend runs web tsc).
  write('web/tests/editor.test.ts', 'test-updated');
  state.mdHtml = 'md-second';
  assert.deepEqual(await buildMd(), [
    'md-second',
    'binary1-signed',
    'md-plist',
  ]);
  assert.equal(state.webBuilds, 2);
  assert.equal(state.builds, 1);

  // Editing icon re-signs without rebuilding web or Swift.
  write(mdNative + '/AppIcon.icns', 'md-icon-v2');
  await buildMd();
  assert.equal(state.webBuilds, 2);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 3);
  assert.equal(
    readFileSync(
      join(cwd, 'work/markdown/Markdown.app/Contents/Resources/AppIcon.icns'),
      'utf8',
    ),
    'md-icon-v2',
  );
  // Deleting compressed asset invalidates both bundle and web cache.
  rmSync(
    join(
      cwd,
      'work/markdown/Markdown.app/Contents/Resources/web/assets/editor.js.deflate',
    ),
  );
  await buildMd();
  assert.equal(state.webBuilds, 3);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 4);

  process.env.WORKBENCH_FORCE_BUILD = '1';
  await buildMd();
  assert.equal(state.webBuilds, 4);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 5);
});

test('WORKBENCH_FORCE_SWIFT=1 绕过整包缓存并重编原生程序，同时复用未变前端', async (t) => {
  const { build, state } = fixture(t);
  assert.deepEqual(await build(), ['first', 'binary1-signed', 'plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 1);
  assert.equal(state.signatures.length, 1);

  process.env.WORKBENCH_FORCE_SWIFT = '1';
  assert.deepEqual(await build(), ['first', 'binary2-signed', 'plist']);
  assert.equal(state.webBuilds, 1);
  assert.equal(state.builds, 2);
  assert.equal(state.signatures.length, 2);
});

test('installQuickInk 在已安装内容一致时跳过替换与退出，变动或强制构建时重新安装', (t) => {
  t.mock.method(console, 'log', () => {});
  const { cwd, mkdir, write } = sandbox(t);
  mkdir('src/QuickInk.app/Contents/MacOS');
  write('src/QuickInk.app/Contents/MacOS/QuickInk', 'bin-v1');
  write('src/QuickInk.app/Contents/Info.plist', 'plist');
  const srcApp = join(cwd, 'src/QuickInk.app');
  const destApp = join(cwd, 'dest/QuickInk.app');

  const calls = [];
  const fakeRun = (cmd, args) => {
    calls.push([cmd, args[0]]);
    if (cmd === 'osascript') return '0\n';
    return '';
  };

  const first = installQuickInk(srcApp, {
    target: destApp,
    open: true,
    run: fakeRun,
    force: false,
  });
  assert.equal(first.installed, true);
  assert.deepEqual(calls, [
    ['codesign', '--verify'],
    ['osascript', '-l'],
    ['open', destApp],
  ]);

  calls.length = 0;
  const second = installQuickInk(srcApp, {
    target: destApp,
    open: true,
    run: fakeRun,
    force: false,
  });
  assert.equal(second.installed, false);
  assert.deepEqual(calls, [['open', destApp]]);

  // Mutating built app triggers reinstall.
  calls.length = 0;
  write('src/QuickInk.app/Contents/MacOS/QuickInk', 'bin-v2');
  const third = installQuickInk(srcApp, {
    target: destApp,
    open: false,
    run: fakeRun,
    force: false,
  });
  assert.equal(third.installed, true);
  assert.deepEqual(calls, [
    ['codesign', '--verify'],
    ['osascript', '-l'],
  ]);
  assert.equal(
    readFileSync(join(destApp, 'Contents/MacOS/QuickInk'), 'utf8'),
    'bin-v2',
  );
});

test('buildAppIcons 按单个 SVG 哈希缓存，跳过未改图标并响应强制重建', async (t) => {
  const { cwd, mkdir, write } = sandbox(t);
  mkdir('src-tauri/icons');
  mkdir('apps/quick-ink/macos');
  mkdir('apps/markdown/macos');
  write('src-tauri/icons/icon.svg', '<svg>mw</svg>');
  write('apps/quick-ink/macos/AppIcon.svg', '<svg>qi</svg>');
  write('apps/markdown/macos/AppIcon.svg', '<svg>md</svg>');

  const runs = [];
  async function fakeRun(cmd, args) {
    runs.push(cmd);
    if (cmd === 'rsvg-convert') {
      writeFileSync(args[args.indexOf('-o') + 1], 'master-png');
    } else if (cmd === 'sips') {
      writeFileSync(args[args.indexOf('--out') + 1], 'sized-png');
    } else if (cmd === 'iconutil') {
      writeFileSync(args[args.indexOf('-o') + 1], 'icns-bytes');
    }
  }

  const first = await buildAppIcons(cwd, { force: false, run: fakeRun });
  assert.equal(first.rebuilt.length, 3);
  assert.equal(runs.filter((c) => c === 'iconutil').length, 3);

  // Unchanged inputs skip all work.
  runs.length = 0;
  const second = await buildAppIcons(cwd, { force: false, run: fakeRun });
  assert.deepEqual(second.rebuilt, []);
  assert.equal(runs.length, 0);

  // Single SVG edit rebuilds only that icon.
  write('apps/quick-ink/macos/AppIcon.svg', '<svg>qi-v2</svg>');
  const third = await buildAppIcons(cwd, { force: false, run: fakeRun });
  assert.deepEqual(third.rebuilt, ['apps/quick-ink/macos/AppIcon']);
  assert.equal(runs.filter((c) => c === 'iconutil').length, 1);

  // Force rebuilds all 3 icons.
  runs.length = 0;
  const forced = await buildAppIcons(cwd, { force: true, run: fakeRun });
  assert.equal(forced.rebuilt.length, 3);
});
