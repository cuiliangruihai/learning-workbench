import { execFileSync, spawn } from 'node:child_process';
import { createHash, hash as hashBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { hashDirectory, quitApp, replaceBundle } from './build-webview-app.mjs';
import { ensureWebBuild } from './start-workbench.mjs';
import { resolveTscCommand } from './typecheck.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP_TARGET = '/Applications/MyWorld.app';
const BIN_NAME = 'myworld-workbench';
const RUST_STAMP_VERSION = 1;
const INSTALL_STAMP_VERSION = 1;
const RUST_TOOLCHAIN_CACHE_VERSION = 1;

const RELEVANT_RUST_ENV =
  /^(?:RUSTFLAGS|RUSTC.*|CARGO_(?:ENCODED_RUSTFLAGS|BUILD_.*|PROFILE_.*|TARGET_.*)|TAURI_CONFIG|MACOSX_DEPLOYMENT_TARGET|SDKROOT|DEVELOPER_DIR|TOOLCHAINS|CC|CXX|CFLAGS|CXXFLAGS|LDFLAGS)$/;

async function runBuild(command, args, options) {
  const child = spawn(command, args, options);
  const [code, signal] = await once(child, 'close');
  if (code !== 0) throw new Error(`${command} 构建失败（${signal ?? code}）`);
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value) + '\n');
    fs.renameSync(tmp, filePath);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function hashFile(filePath) {
  return hashBytes('sha256', fs.readFileSync(filePath), 'hex');
}

function statSignature(filePath) {
  try {
    const real = fs.realpathSync(filePath);
    const stat = fs.statSync(real);
    return [real, stat.size, Math.trunc(stat.mtimeMs), stat.ino];
  } catch {
    return null;
  }
}

function probeRustToolchain(root, env = process.env) {
  const capture = { cwd: root, env, encoding: 'utf8', stdio: 'pipe' };
  let rustcPath = env.RUSTC?.trim() || '';
  if (!rustcPath) {
    try {
      rustcPath = execFileSync('rustup', ['which', 'rustc'], {
        cwd: root,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      rustcPath = '';
    }
  }

  const rustcSig = rustcPath ? statSignature(rustcPath) : null;
  const cargoPath =
    env.CARGO?.trim() ||
    (rustcSig ? path.join(path.dirname(rustcSig[0]), 'cargo') : '');
  const cargoSig = cargoPath ? statSignature(cargoPath) : null;

  if (rustcSig && cargoSig) {
    const cachePath = path.join(
      root,
      'node_modules/.cache/workbench/rust-toolchain.json',
    );
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          RUST_TOOLCHAIN_CACHE_VERSION,
          rustcSig,
          cargoSig,
          env.RUSTC_WRAPPER ?? '',
          env.RUSTC_WORKSPACE_WRAPPER ?? '',
        ]),
      )
      .digest('hex');
    const cached = readJsonSafe(cachePath);
    if (
      cached?.version === RUST_TOOLCHAIN_CACHE_VERSION &&
      cached.entries?.[key]?.rustcVersion &&
      cached.entries?.[key]?.cargoVersion
    ) {
      return cached.entries[key];
    }
    const rustcVersion = execFileSync(rustcSig[0], ['-vV'], capture);
    const cargoVersion = execFileSync(cargoSig[0], ['--version'], capture);
    const value = { rustcVersion, cargoVersion };
    const entries =
      cached?.version === RUST_TOOLCHAIN_CACHE_VERSION && cached.entries
        ? { ...cached.entries, [key]: value }
        : { [key]: value };
    try {
      writeJsonAtomic(cachePath, {
        version: RUST_TOOLCHAIN_CACHE_VERSION,
        entries,
      });
    } catch {
      // Cache write failure is non-fatal; build proceeds with probed versions.
    }
    return value;
  }

  return {
    rustcVersion: execFileSync('rustc', ['-vV'], capture),
    cargoVersion: execFileSync('cargo', ['--version'], capture),
  };
}

function collectFilesRecursive(root, dir, files) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(root, rel, files);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      files.push(rel);
    } else {
      throw new Error('无效的构建文件：' + rel);
    }
  }
}

export function computeRustBuildFingerprint(
  root,
  { profile, features, env = process.env, toolchain },
) {
  const relevantEnv = Object.entries(env)
    .filter(([key]) => RELEVANT_RUST_ENV.test(key))
    .sort(([a], [b]) => a.localeCompare(b));

  const hash = createHash('sha256');
  hash.update(
    JSON.stringify([
      RUST_STAMP_VERSION,
      process.platform,
      process.arch,
      profile,
      features,
      path.resolve(root, 'src-tauri'),
      toolchain.rustcVersion,
      toolchain.cargoVersion,
      relevantEnv,
    ]),
  );

  const files = [
    'Cargo.toml',
    'Cargo.lock',
    '.cargo/config.toml',
    '.cargo/config',
    'rust-toolchain',
    'rust-toolchain.toml',
    'scripts/build-desktop.mjs',
    'src-tauri/Cargo.toml',
    'src-tauri/build.rs',
    'src-tauri/tauri.conf.json',
    'src-tauri/tauri.macos.conf.json',
  ];

  const cratesDir = path.join(root, 'crates');
  if (fs.existsSync(cratesDir)) {
    for (const entry of fs.readdirSync(cratesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const crateDir = path.join('crates', entry.name);
      files.push(
        path.join(crateDir, 'Cargo.toml'),
        path.join(crateDir, 'build.rs'),
      );
      collectFilesRecursive(root, path.join(crateDir, 'src'), files);
    }
  }

  for (const dir of [
    'src-tauri/src',
    'src-tauri/capabilities',
    'src-tauri/icons',
  ]) {
    collectFilesRecursive(root, dir, files);
  }

  for (const rel of [...new Set(files)].sort()) {
    const abs = path.join(root, rel);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update(`\0missing:${rel}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      hash.update(`\0link:${rel}\0${fs.readlinkSync(abs)}`);
      continue;
    }
    if (!stat.isFile()) {
      throw new Error('无效的构建文件：' + rel);
    }
    const data = fs.readFileSync(abs);
    hash.update(`\0file:${rel}\0${data.length}\0`).update(data);
  }

  // Standalone and release builds embed web/dist at compile time.
  if (features !== 'bundle-assets') {
    const distDir = path.join(root, 'web/dist');
    if (fs.existsSync(distDir)) {
      hash.update(`\0dist:${hashDirectory(distDir)}`);
    } else {
      hash.update('\0missing:web/dist');
    }
  }

  return hash.digest('hex');
}

function rustStampPath(root, profile, features) {
  return path.join(
    root,
    'node_modules/.cache/workbench',
    `desktop-rust-${profile}-${features}.stamp.json`,
  );
}

function canUseDirectTsc(root) {
  const tsconfig = path.join(root, 'web/tsconfig.json');
  const pkgPath = path.join(root, 'web/package.json');
  if (!fs.existsSync(tsconfig) || !fs.existsSync(pkgPath)) return false;
  const pkg = readJsonSafe(pkgPath);
  return pkg?.scripts?.typecheck === 'tsc --noEmit';
}

function hashStrictWebDir(dir) {
  for (const entry of fs.readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    const abs = path.join(entry.parentPath, entry.name);
    const stat = fs.lstatSync(abs);
    if (!stat.isDirectory() && !stat.isFile()) {
      throw new Error('无效的前端资源：' + abs);
    }
  }
  return hashDirectory(dir);
}

function installStampPath(root) {
  return path.join(
    root,
    'node_modules/.cache/workbench/desktop-install.stamp.json',
  );
}

function computeInstallInputHash({ builtBin, release, root }) {
  const srcIcon = path.join(root, 'src-tauri/icons/icon.icns');
  const webHash = release
    ? null
    : hashStrictWebDir(path.join(root, 'web/dist'));
  return createHash('sha256')
    .update(
      JSON.stringify([
        INSTALL_STAMP_VERSION,
        Boolean(release),
        hashFile(builtBin),
        webHash,
        hashFile(srcIcon),
      ]),
    )
    .digest('hex');
}

function targetStampKey(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function isInstalledBundleUpToDate({ inputHash, release, root, target, run }) {
  const stamp = readJsonSafe(installStampPath(root));
  const entry =
    stamp?.version === INSTALL_STAMP_VERSION
      ? stamp.entries?.[targetStampKey(target)]
      : null;
  if (!entry || entry.input !== inputHash) return false;

  const installedWeb = path.join(target, 'Contents/Resources/web');
  if (release ? fs.existsSync(installedWeb) : !fs.existsSync(installedWeb)) {
    return false;
  }

  try {
    if (hashDirectory(target) !== entry.bundle) return false;
    run('codesign', ['--verify', '--deep', '--strict', target], {
      stdio: 'ignore',
    });
  } catch {
    return false;
  }

  return true;
}

function writeInstallStamp({ inputHash, root, target }) {
  const stampFile = installStampPath(root);
  const existing = readJsonSafe(stampFile);
  const entries =
    existing?.version === INSTALL_STAMP_VERSION && existing.entries
      ? { ...existing.entries }
      : {};
  entries[targetStampKey(target)] = {
    input: inputHash,
    bundle: hashDirectory(target),
  };
  writeJsonAtomic(stampFile, {
    version: INSTALL_STAMP_VERSION,
    entries,
  });
}

export async function buildDesktopBinary(
  root,
  {
    release = false,
    install = false,
    run = runBuild,
    useCache = run === runBuild,
    env = process.env,
    probeToolchain = probeRustToolchain,
  } = {},
) {
  const profile = release ? 'release' : 'desktop';
  const bundleAssets = install && !release;
  const features = bundleAssets ? 'bundle-assets' : 'custom-protocol';
  const builtBin = path.join(root, 'target', profile, BIN_NAME);
  const force = env.WORKBENCH_FORCE_BUILD === '1';

  async function buildWeb() {
    const { rebuilt } = ensureWebBuild({ root, env });
    if (!rebuilt) {
      // Tests are typechecked but deliberately excluded from the bundle cache key.
      if (run === runBuild && canUseDirectTsc(root)) {
        const tsc = await resolveTscCommand();
        await runBuild(
          tsc.command,
          [
            ...tsc.prefixArgs,
            '-p',
            path.join(root, 'web/tsconfig.json'),
            '--noEmit',
          ],
          { cwd: root, stdio: 'inherit', env },
        );
      } else {
        await run(process.execPath, ['--run', 'typecheck'], {
          cwd: path.join(root, 'web'),
          stdio: 'inherit',
        });
      }
    }
  }

  function buildNative() {
    let fingerprint = null;
    const stampFile = rustStampPath(root, profile, features);
    if (useCache) {
      const toolchain = probeToolchain(root, env);
      fingerprint = computeRustBuildFingerprint(root, {
        profile,
        features,
        env,
        toolchain,
      });
      if (!force && fs.existsSync(builtBin)) {
        const prev = readJsonSafe(stampFile);
        if (
          prev?.version === RUST_STAMP_VERSION &&
          prev.input === fingerprint &&
          hashFile(builtBin) === prev.binary
        ) {
          console.log(`复用 MyWorld 原生程序（${profile}）。`);
          return Promise.resolve();
        }
      }
    }

    // Spawn cargo synchronously before awaiting so Promise.all overlaps it
    // with ensureWebBuild's synchronous frontend build when bundleAssets=true.
    const cargoRun = Promise.resolve(
      run(
        'cargo',
        [
          'build',
          '--profile',
          profile,
          '-p',
          BIN_NAME,
          '--bin',
          BIN_NAME,
          '--features',
          features,
          '--locked',
        ],
        {
          cwd: root,
          stdio: 'inherit',
          // Mirror tauri.macos.conf.json when bypassing the CLI. All grants are static.
          env: {
            ...env,
            REMOVE_UNUSED_COMMANDS: path.resolve(root, 'src-tauri'),
          },
        },
      ),
    );

    return cargoRun.then(() => {
      if (!fs.existsSync(builtBin)) {
        throw new Error('未找到编译产物：' + builtBin);
      }
      if (useCache && fingerprint) {
        writeJsonAtomic(stampFile, {
          version: RUST_STAMP_VERSION,
          input: fingerprint,
          binary: hashFile(builtBin),
        });
      }
    });
  }

  // Standalone binaries and release builds embed dist at compile time.
  if (bundleAssets) {
    await Promise.all([buildNative(), buildWeb()]);
  } else {
    await buildWeb();
    await buildNative();
  }
  if (!fs.existsSync(builtBin)) {
    throw new Error('未找到编译产物：' + builtBin);
  }
  return builtBin;
}

export function installDesktopBinary(
  builtBin,
  {
    open,
    keepRunning,
    release,
    root = ROOT,
    target = APP_TARGET,
    run = execFileSync,
    useCache = run === execFileSync,
    env = process.env,
  },
) {
  if (!fs.existsSync(target)) {
    throw new Error(
      `未找到现有 ${target}，请先使用 Tauri 打包生成初始应用包。`,
    );
  }
  let inputHash = null;
  if (useCache) {
    inputHash = computeInstallInputHash({ builtBin, release, root });
    if (
      env.WORKBENCH_FORCE_BUILD !== '1' &&
      isInstalledBundleUpToDate({ inputHash, release, root, target, run })
    ) {
      console.log('已更新并校验（无需重建）：' + target);
      if (open) {
        run('open', [target], { stdio: 'inherit' });
      }
      return;
    }
  }
  let wasRunning = false;
  replaceBundle(target, (next) => {
    // Preserve sibling binaries (e.g. myworld-mcp) and sign the entire update
    // before touching the installed app or any running sessions.
    run('ditto', [target, next]);
    const contents = path.join(next, 'Contents');
    const binary = path.join(contents, 'MacOS', BIN_NAME);
    fs.copyFileSync(builtBin, binary);
    fs.chmodSync(binary, 0o755);
    const web = path.join(contents, 'Resources/web');
    fs.mkdirSync(path.dirname(web), { recursive: true });
    fs.rmSync(web, { recursive: true, force: true });
    if (!release) {
      fs.cpSync(path.join(root, 'web/dist'), web, {
        recursive: true,
        filter(file) {
          const stat = fs.lstatSync(file);
          if (!stat.isDirectory() && !stat.isFile())
            throw new Error('无效的前端资源：' + file);
          return true;
        },
      });
    }
    fs.copyFileSync(
      path.join(root, 'src-tauri/icons/icon.icns'),
      path.join(contents, 'Resources/icon.icns'),
    );
    run('plutil', [
      '-replace',
      'CFBundleIconFile',
      '-string',
      'icon.icns',
      path.join(contents, 'Info.plist'),
    ]);
    run('codesign', ['--force', '--deep', '--sign', '-', next], {
      stdio: 'inherit',
    });
    run('codesign', ['--verify', '--deep', '--strict', next], {
      stdio: 'inherit',
    });
    if (!keepRunning) wasRunning = quitApp('com.reha.myworld.workbench', run);
  });
  if (useCache && inputHash) {
    writeInstallStamp({ inputHash, root, target });
  }
  console.log('已更新并校验：' + target);
  if (open || wasRunning) {
    run('open', [target], { stdio: 'inherit' });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      install: { type: 'boolean' },
      open: { type: 'boolean' },
      'keep-running': { type: 'boolean' },
      release: { type: 'boolean' },
    },
  });
  if (process.platform !== 'darwin') {
    console.error('MyWorld.app 仅支持在 macOS 上打包更新。');
    process.exit(1);
  }
  const built = await buildDesktopBinary(ROOT, {
    install: values.install,
    release: values.release,
  });
  if (values.install)
    installDesktopBinary(built, {
      release: values.release,
      open: values.open,
      keepRunning: values['keep-running'],
    });
}
