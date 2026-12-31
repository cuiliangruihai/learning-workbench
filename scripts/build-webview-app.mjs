import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

function compressWebAssets(web) {
  for (const entry of fs.readdirSync(web, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(?:m?js|css)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const source = fs.readFileSync(file);
    // Foundation's .zlib decoder expects raw DEFLATE, without a zlib header.
    const compressed = deflateRawSync(source, { level: 9 });
    if (compressed.length >= source.length) continue;
    fs.writeFileSync(file + '.deflate', compressed, { flag: 'wx' });
    fs.unlinkSync(file);
  }
}

function buildNative(
  root,
  binary,
  run,
  { name, macos, frameworks, extraSources = [] },
) {
  const sources = [
    'packages/mac-webview/LocalBundleSchemeHandler.swift',
    ...extraSources,
    ...fs
      .readdirSync(path.join(root, macos))
      .filter((file) => file.endsWith('.swift'))
      .sort()
      .map((file) => path.join(macos, file)),
  ];
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const args = [
    '-Osize',
    '-whole-module-optimization',
    '-Xlinker',
    '-dead_strip',
    '-Xlinker',
    '-x',
    '-target',
    arch + '-apple-macos13.0',
    ...sources,
    ...frameworks.flatMap((name) => ['-framework', name]),
  ];

  const capture = { cwd: root, encoding: 'utf8', stdio: 'pipe' };
  const hash = createHash('sha256').update(
    JSON.stringify([
      args,
      run('swiftc', ['--version'], capture),
      run('xcrun', ['--show-sdk-build-version'], capture),
      process.env.SDKROOT,
      process.env.TOOLCHAINS,
      process.env.DEVELOPER_DIR,
    ]),
  );
  for (const source of sources) {
    hash.update('\0').update(fs.readFileSync(path.join(root, source)));
  }
  const cacheDir = path.join(root, 'node_modules/.cache/workbench/swift');
  const cached = path.join(cacheDir, name + '-' + hash.digest('hex'));
  if (fs.existsSync(cached)) {
    console.log('复用 ' + name + ' 原生程序。');
  } else {
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(cacheDir, 'build-'));
    try {
      // Keep the executable name stable for Swift's inferred module name.
      const output = path.join(tmp, name);
      run('swiftc', [...args, '-o', output], { cwd: root, stdio: 'inherit' });
      fs.renameSync(output, cached);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  // codesign rewrites the executable. Never sign a hard link to the cache.
  fs.copyFileSync(cached, binary);
}

// Stage on the destination volume. Leave the last working app in place until
// the replacement is complete, including when installing into /Applications.
export function replaceBundle(destination, prepare) {
  const dir = path.dirname(destination);
  fs.mkdirSync(dir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dir, '.staging-'));
  const next = path.join(staging, path.basename(destination));
  const previous = path.join(staging, 'previous.app');
  try {
    prepare(next);
    if (fs.existsSync(destination)) fs.renameSync(destination, previous);
    try {
      fs.renameSync(next, destination);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, destination);
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
  } finally {
    // Keep the backup for manual recovery if even rollback failed.
    if (!fs.existsSync(previous))
      fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function buildWebViewApp(root, config, run = execFileSync) {
  const { name, macos, out, webBuild, entry } = config;
  const app = path.join(root, 'work', out, name + '.app');
  const options = { cwd: root, stdio: 'inherit' };
  replaceBundle(app, (next) => {
    const contents = path.join(next, 'Contents');
    const web = path.join(contents, 'Resources/web');
    const bin = path.join(contents, 'MacOS');
    fs.mkdirSync(bin, { recursive: true });

    console.log('1/3 构建 ' + name + ' 前端…');
    run('npm', [...webBuild, '--outDir', web], options);
    fs.accessSync(path.join(web, entry));
    compressWebAssets(web);

    console.log('2/3 检查 Swift 构建输入…');
    buildNative(root, path.join(bin, name), run, config);

    console.log('3/3 组装 ' + name + '.app 并验证签名…');
    const plist = path.join(contents, 'Info.plist');
    fs.copyFileSync(path.join(root, macos, 'Info.plist'), plist);
    fs.copyFileSync(
      path.join(root, macos, 'AppIcon.icns'),
      path.join(contents, 'Resources/AppIcon.icns'),
    );
    run('plutil', ['-lint', plist], options);
    run('codesign', ['--force', '--deep', '--sign', '-', next], options);
    run('codesign', ['--verify', '--deep', '--strict', next], options);
  });
  console.log('构建完成：' + app);
  return app;
}
