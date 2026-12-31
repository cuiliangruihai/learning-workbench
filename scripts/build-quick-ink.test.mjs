import assert from 'node:assert/strict';
import {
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
import { buildQuickInk } from './build-quick-ink.mjs';
import { sandbox } from './fixtures/sandbox.mjs';

const native = 'apps/quick-ink/macos';
const shared = 'packages/ink-kit/native';

function fixture(t) {
  t.mock.method(console, 'log', () => {});
  const { cwd, mkdir, write } = sandbox(t);
  mkdir(native);
  mkdir('packages/mac-webview');
  write('packages/mac-webview/LocalBundleSchemeHandler.swift', 'scheme');
  mkdir(shared);
  write(native + '/Info.plist', 'plist');
  write(native + '/AppIcon.icns', 'icon');
  write(native + '/main.swift', 'app');
  write(shared + '/handwriting-ocr-core.swift', 'ocr');
  write(shared + '/tablet-mapper-core.swift', 'tablet');

  const state = {
    builds: 0,
    swift: '6',
    sdk: '25',
    html: 'first',
    fail: '',
    assets: {},
  };
  function run(command, args) {
    const target = args.at(-1);
    if (command === 'npm') {
      assert.equal(args.at(-2), '--outDir');
      mkdirSync(join(target, 'assets'), { recursive: true });
      writeFileSync(join(target, 'index.html'), state.html);
      for (const [file, data] of Object.entries(state.assets)) {
        writeFileSync(join(target, 'assets', file), data);
      }
    } else if (command === 'xcrun') return state.sdk;
    else if (command === 'swiftc') {
      if (args[0] === '--version') return state.swift;
      assert.ok(args.includes(native + '/main.swift'));
      writeFileSync(target, 'binary' + ++state.builds);
      if (state.fail === 'compile') throw new Error('compile');
    } else if (command === 'codesign') {
      if (args[0] === '--verify') {
        if (state.fail === 'verify') throw new Error('verify');
        if (state.fail === 'replace') rmSync(target, { recursive: true });
      } else {
        assert.equal(
          readFileSync(join(target, 'Contents/Resources/AppIcon.icns'), 'utf8'),
          'icon',
        );
        appendFileSync(join(target, 'Contents/MacOS/QuickInk'), '-signed');
      }
    } else assert.equal(command, 'plutil');
  }

  function build() {
    const app = buildQuickInk(cwd, run);
    const read = (path) => readFileSync(join(app, 'Contents', path), 'utf8');
    return [
      read('Resources/web/index.html'),
      read('MacOS/QuickInk'),
      read('Info.plist'),
    ];
  }
  return { cwd, state, build, write };
}

test('QuickInk 只保留更小的脚本和样式压缩包，解压后逐字节一致', (t) => {
  const { cwd, build, state } = fixture(t);
  state.assets = {
    'main.js': 'console.log("画板");'.repeat(100),
    'style.css': '.ink { color: red; }'.repeat(100),
    'tiny.js': '0',
    'icon.png': 'png',
  };
  build();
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

test('QuickInk 只改前端和 plist 时复用原生程序，每次独立签名', (t) => {
  const { build, state, write } = fixture(t);
  assert.deepEqual(build(), ['first', 'binary1-signed', 'plist']);
  state.html = 'next';
  write(native + '/Info.plist', 'new plist');
  assert.deepEqual(build(), ['next', 'binary1-signed', 'new plist']);
  assert.equal(state.builds, 1);
});

test('QuickInk 跟踪原生文件、共享源码、编译器和 SDK 的变更', (t) => {
  const { build, state, write } = fixture(t);
  build();
  write(native + '/Panel.swift', 'panel');
  build();
  write(shared + '/handwriting-ocr-core.swift', 'ocr2');
  build();
  state.swift = '7';
  build();
  state.sdk = '26';
  build();
  assert.equal(state.builds, 5);
});

test('QuickInk 编译、签名校验或替换失败均保留旧包，失败编译不能进入缓存', (t) => {
  const { cwd, build, state, write } = fixture(t);
  build();
  write(native + '/main.swift', 'app2');
  state.html = 'next';
  const out = join(cwd, 'work/quick-ink');
  for (const fail of ['compile', 'verify', 'replace']) {
    state.fail = fail;
    assert.throws(build, fail === 'replace' ? /ENOENT/ : new RegExp(fail));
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
  assert.deepEqual(build(), ['next', 'binary3-signed', 'plist']);
});
