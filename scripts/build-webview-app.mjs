import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deflateRaw } from 'node:zlib';
import {
  computeWebBuildFingerprint,
  frontendCache,
} from './start-workbench.mjs';

const execFileAsync = promisify(execFile);
const deflateRawAsync = promisify(deflateRaw);
const BUNDLE_STAMP_VERSION = 1;
const INC_META_VERSION = 1;
const TOOLCHAIN_CACHE_VERSION = 1;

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

async function defaultRun(command, args, options = {}) {
  if (options.stdio === 'pipe') {
    const { stdout } = await execFileAsync(command, args, {
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    });
    return stdout;
  }
  const child = spawn(command, args, { stdio: 'inherit', ...options });
  const [code, signal] = await once(child, 'close');
  if (code !== 0) {
    throw new Error(`${command} 执行失败（${signal ?? code}）`);
  }
  return '';
}

export function isReleaseSwiftBuild(explicitRelease, env = process.env) {
  if (typeof explicitRelease === 'boolean') return explicitRelease;
  return env.WORKBENCH_RELEASE === '1' || env.CI === '1' || env.CI === 'true';
}

export function hashDirectory(dir) {
  const entries = [];
  function walk(current, prefix) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        entries.push({ type: 'dir', rel, abs });
        walk(abs, rel);
      } else if (entry.isSymbolicLink()) {
        entries.push({ type: 'link', rel, abs });
      } else if (entry.isFile()) {
        entries.push({ type: 'file', rel, abs });
      } else {
        throw new Error('无效的应用包条目：' + rel);
      }
    }
  }
  walk(dir, '');
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = createHash('sha256');
  for (const item of entries) {
    if (item.type === 'dir') {
      hash.update(`\0dir:${item.rel}`);
    } else if (item.type === 'link') {
      hash.update(`\0link:${item.rel}\0${fs.readlinkSync(item.abs)}`);
    } else {
      const stat = fs.statSync(item.abs);
      const data = fs.readFileSync(item.abs);
      const execBit = (stat.mode & 0o111) !== 0 ? '1' : '0';
      hash
        .update(`\0file:${item.rel}\0${execBit}\0${data.length}\0`)
        .update(data);
    }
  }
  return hash.digest('hex');
}

function hashFile(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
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

async function probeSwiftToolchain(root, run, useStatCache) {
  const capture = { cwd: root, encoding: 'utf8', stdio: 'pipe' };
  if (!useStatCache) {
    const [swiftVersion, sdkVersion] = await Promise.all([
      run('swiftc', ['--version'], capture),
      run('xcrun', ['--show-sdk-build-version'], capture),
    ]);
    return { swiftVersion, sdkVersion };
  }

  const cachePath = path.join(
    root,
    'node_modules/.cache/workbench/swift/toolchain.json',
  );
  const [swiftcPathRaw, sdkVersion] = await Promise.all([
    run('xcrun', ['-f', 'swiftc'], capture).catch(() => ''),
    run('xcrun', ['--show-sdk-build-version'], capture),
  ]);
  const swiftcPath = swiftcPathRaw.trim();
  const swiftcSig = swiftcPath ? statSignature(swiftcPath) : null;
  const frontendSig = swiftcSig
    ? statSignature(path.join(path.dirname(swiftcSig[0]), 'swift-frontend'))
    : null;

  if (swiftcSig) {
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          TOOLCHAIN_CACHE_VERSION,
          swiftcSig,
          frontendSig,
          process.env.SDKROOT ?? '',
          process.env.TOOLCHAINS ?? '',
          process.env.DEVELOPER_DIR ?? '',
        ]),
      )
      .digest('hex');
    const cached = readJsonSafe(cachePath);
    if (
      cached?.version === TOOLCHAIN_CACHE_VERSION &&
      typeof cached.entries?.[key] === 'string'
    ) {
      return { swiftVersion: cached.entries[key], sdkVersion };
    }
    const swiftVersion = await run('swiftc', ['--version'], capture);
    const entries =
      cached?.version === TOOLCHAIN_CACHE_VERSION && cached.entries
        ? { ...cached.entries, [key]: swiftVersion }
        : { [key]: swiftVersion };
    try {
      writeJsonAtomic(cachePath, {
        version: TOOLCHAIN_CACHE_VERSION,
        entries,
      });
    } catch {
      // Cache write failure is non-fatal; build proceeds with probed version.
    }
    return { swiftVersion, sdkVersion };
  }

  const swiftVersion = await run('swiftc', ['--version'], capture);
  return { swiftVersion, sdkVersion };
}

// macOS ties screen recording consent to the app's designated requirement.
// An ad hoc signature identifies just one build, even for web-only changes.
async function quickInkSigning(run) {
  const capture = { encoding: 'utf8', stdio: 'pipe' };
  const explicitIdentity = process.env.QUICK_INK_SIGNING_IDENTITY?.trim();
  const installed = '/Applications/QuickInk.app';
  const hasInstalled = fs.existsSync(installed);

  const [identity, previousRule] = await Promise.all([
    explicitIdentity
      ? Promise.resolve(explicitIdentity)
      : Promise.resolve(
          run(
            'security',
            ['find-identity', '-v', '-p', 'codesigning'],
            capture,
          ),
        ).then((listing) => {
          const matches = listing.matchAll(
            /^\s*\d+\) ([\da-f]{40}) "Apple Development: /gim,
          );
          const candidates = new Set(Array.from(matches, (match) => match[1]));
          if (candidates.size > 1) {
            throw new Error(
              '有多个 Apple Development 证书，请用 QUICK_INK_SIGNING_IDENTITY 指定签名身份。',
            );
          }
          return candidates.values().next().value ?? '-';
        }),
    hasInstalled
      ? Promise.resolve(run('codesign', ['-d', '-r-', installed], capture))
      : Promise.resolve(null),
  ]);

  const requirements = [];
  if (hasInstalled) {
    const rule = previousRule?.match(/^#?\s*designated => (.+)$/m)?.[1];
    if (!rule) throw new Error('无法读取已安装 QuickInk 的签名要求。');
    // Allow the initial migration, then require continuity on every update.
    if (!rule.startsWith('cdhash ')) requirements.push('-R=' + rule);
  }
  if (identity === '-') {
    console.warn('QuickInk 使用临时签名，更新后可能需要重新授权录屏。');
  }
  return { identity, requirements };
}

async function compressWebAssets(web) {
  const files = [];
  for (const entry of fs.readdirSync(web, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(?:m?js|css)$/.test(entry.name)) continue;
    files.push(path.join(entry.parentPath, entry.name));
  }
  await Promise.all(
    files.map(async (file) => {
      const source = await fs.promises.readFile(file);
      // Foundation's .zlib decoder expects raw DEFLATE, without a zlib header.
      const compressed = await deflateRawAsync(source, { level: 9 });
      if (compressed.length >= source.length) return;
      await fs.promises.writeFile(file + '.deflate', compressed, {
        flag: 'wx',
      });
      await fs.promises.unlink(file);
    }),
  );
}

function collectSwiftSources(root, { macos, extraSources = [], sources }) {
  if (Array.isArray(sources)) return [...sources];
  return [
    'packages/mac-webview/LocalBundleSchemeHandler.swift',
    ...extraSources,
    ...fs
      .readdirSync(path.join(root, macos))
      .filter((file) => file.endsWith('.swift'))
      .sort()
      .map((file) => path.join(macos, file)),
  ];
}

function swiftBuildPlan(root, config, toolchain) {
  const { name, frameworks = [], extraArgs = [], target } = config;
  const sources = collectSwiftSources(root, config);
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const threads = String(Math.min(8, availableParallelism()));
  const release = isReleaseSwiftBuild(config.release, process.env);
  const targetTriple = target ?? arch + '-apple-macos13.0';
  const frameworkArgs = frameworks.flatMap((fw) => ['-framework', fw]);

  const args = release
    ? [
        '-O',
        '-whole-module-optimization',
        '-num-threads',
        threads,
        '-Xlinker',
        '-dead_strip',
        '-Xlinker',
        '-x',
        '-target',
        targetTriple,
        ...extraArgs,
        ...sources,
        ...frameworkArgs,
      ]
    : [
        '-incremental',
        '-Onone',
        '-j',
        threads,
        '-module-name',
        name,
        '-target',
        targetTriple,
        ...extraArgs,
        ...sources,
        ...frameworkArgs,
      ];

  const modeTag = release ? 'release' : 'dev';
  const hash = createHash('sha256').update(
    JSON.stringify([
      modeTag,
      args,
      toolchain.swiftVersion,
      toolchain.sdkVersion,
      process.env.SDKROOT,
      process.env.TOOLCHAINS,
      process.env.DEVELOPER_DIR,
    ]),
  );
  for (const source of sources) {
    hash
      .update('\0')
      .update(source)
      .update('\0')
      .update(fs.readFileSync(path.join(root, source)));
  }
  const digest = hash.digest('hex');
  return { name, sources, args, release, modeTag, digest };
}

export async function buildSwiftBinary(
  root,
  config,
  {
    run = defaultRun,
    toolchain = null,
    forceIncrementalClean = process.env.WORKBENCH_FORCE_BUILD === '1',
    quiet = false,
  } = {},
) {
  const isDefault = run === defaultRun;
  const resolvedToolchain =
    toolchain ?? (await probeSwiftToolchain(root, run, isDefault));
  const plan = swiftBuildPlan(root, config, resolvedToolchain);
  const cacheDir = path.join(root, 'node_modules/.cache/workbench/swift');
  const cached = path.join(
    cacheDir,
    `${plan.name}-${plan.modeTag}-${plan.digest}`,
  );

  if (process.env.WORKBENCH_FORCE_SWIFT !== '1' && fs.existsSync(cached)) {
    if (!quiet) console.log('复用 ' + plan.name + ' 原生程序。');
    return { binary: cached, digest: plan.digest, cached: true };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  if (plan.release) {
    const tmp = fs.mkdtempSync(path.join(cacheDir, 'build-'));
    try {
      // Keep the executable name stable for Swift's inferred module name.
      const output = path.join(tmp, plan.name);
      await run('swiftc', [...plan.args, '-o', output], {
        cwd: root,
        stdio: 'inherit',
      });
      fs.renameSync(output, cached);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    const incDir = path.join(cacheDir, 'inc-' + plan.name);
    const metaPath = path.join(incDir, 'meta.json');
    const ofmPath = path.join(incDir, 'output-file-map.json');
    const metaKey = createHash('sha256')
      .update(
        JSON.stringify([
          INC_META_VERSION,
          plan.name,
          plan.args,
          resolvedToolchain.swiftVersion,
          resolvedToolchain.sdkVersion,
          process.env.SDKROOT,
          process.env.TOOLCHAINS,
          process.env.DEVELOPER_DIR,
        ]),
      )
      .digest('hex');

    const prevMeta = readJsonSafe(metaPath);
    if (
      forceIncrementalClean ||
      prevMeta?.version !== INC_META_VERSION ||
      prevMeta?.key !== metaKey ||
      !fs.existsSync(ofmPath)
    ) {
      fs.rmSync(incDir, { recursive: true, force: true });
      fs.mkdirSync(incDir, { recursive: true });
      const ofm = {
        '': { 'swift-dependencies': path.join(incDir, 'master.swiftdeps') },
      };
      for (const source of plan.sources) {
        const key = createHash('sha256')
          .update(source)
          .digest('hex')
          .slice(0, 16);
        ofm[source] = {
          object: path.join(incDir, `${key}.o`),
          'swift-dependencies': path.join(incDir, `${key}.swiftdeps`),
          swiftmodule: path.join(incDir, `${key}.swiftmodule`),
        };
      }
      fs.writeFileSync(ofmPath, JSON.stringify(ofm, null, 2) + '\n');
      writeJsonAtomic(metaPath, { version: INC_META_VERSION, key: metaKey });
    }

    // Keep -o stable across incremental runs so swift-driver reuses .o files.
    const stableOut = path.join(incDir, plan.name);
    await run(
      'swiftc',
      [...plan.args, '-output-file-map', ofmPath, '-o', stableOut],
      { cwd: root, stdio: 'inherit' },
    );
    const tmpCopy = `${cached}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.copyFileSync(stableOut, tmpCopy);
      fs.renameSync(tmpCopy, cached);
    } catch (error) {
      fs.rmSync(tmpCopy, { force: true });
      throw error;
    }
  }

  return { binary: cached, digest: plan.digest, cached: false };
}

// Ask AppKit to close the old sessions normally (QuickInk restores its tablet
// mapping on termination). Run the loop until AppKit observes the actual exit.
export function quitApp(identifier, run = execFileSync) {
  if (run === execFileSync) {
    try {
      const found = execFileSync(
        'lsappinfo',
        ['find', `bundleid=${identifier}`],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ).trim();
      if (!found) return false;
    } catch {
      // Fall back to AppKit query if lsappinfo is unavailable.
    }
  }
  const script = `
    ObjC.import("AppKit")
    function run([identifier]) {
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(identifier)
      const running = Array.from({length: apps.count}, (_, i) => apps.objectAtIndex(i))
      for (const app of running) app.terminate
      const deadline = Date.now() + 12000
      while (running.some(app => !app.isTerminated)) {
        if (Date.now() >= deadline) throw Error(identifier + " 尚未退出，请手动退出后重试安装")
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.02))
      }
      return String(running.length)
    }`;
  const count = run(
    'osascript',
    ['-l', 'JavaScript', '-e', script, identifier],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  return Number(count) > 0;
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

export async function replaceBundleAsync(destination, prepare) {
  const dir = path.dirname(destination);
  fs.mkdirSync(dir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dir, '.staging-'));
  const next = path.join(staging, path.basename(destination));
  const previous = path.join(staging, 'previous.app');
  try {
    await prepare(next);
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

export function collectRelativeFiles(root, dir) {
  const files = [];
  function walk(relDir) {
    const abs = path.join(root, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files.push(rel);
    }
  }
  walk(dir);
  return files;
}

export async function buildWebViewApp(root, config, run = defaultRun) {
  const {
    name,
    macos,
    out,
    webWorkspace,
    webArgs = [],
    webFingerprintOptions = {},
    entry,
  } = config;
  const isDefault = run === defaultRun;
  const force = process.env.WORKBENCH_FORCE_BUILD === '1';
  const forceSwift = process.env.WORKBENCH_FORCE_SWIFT === '1';

  const [{ identity, requirements }, toolchain] = await Promise.all([
    name === 'QuickInk'
      ? quickInkSigning(run)
      : Promise.resolve({ identity: '-', requirements: [] }),
    probeSwiftToolchain(root, run, isDefault),
  ]);

  const webFingerprint = computeWebBuildFingerprint(
    root,
    process.env,
    webWorkspace,
    { cacheName: out, ...webFingerprintOptions },
  );
  const webCache = frontendCache(root, webFingerprint, out);
  const nativePlan = swiftBuildPlan(root, config, toolchain);
  const plistSrc = path.join(root, macos, 'Info.plist');
  const iconSrc = path.join(root, macos, 'AppIcon.icns');
  const bundleInputHash = createHash('sha256')
    .update(
      JSON.stringify([
        BUNDLE_STAMP_VERSION,
        name,
        entry,
        webFingerprint,
        nativePlan.modeTag,
        nativePlan.digest,
        identity,
        requirements,
        hashFile(plistSrc),
        hashFile(iconSrc),
      ]),
    )
    .digest('hex');

  const app = path.join(root, 'work', out, name + '.app');
  const bundleStampPath = path.join(
    root,
    'node_modules/.cache/workbench',
    out + '-app.stamp.json',
  );

  if (!force && !forceSwift && fs.existsSync(app)) {
    const prevStamp = readJsonSafe(bundleStampPath);
    if (
      prevStamp?.version === BUNDLE_STAMP_VERSION &&
      prevStamp.input === bundleInputHash &&
      hashDirectory(app) === prevStamp.bundle
    ) {
      console.log('复用已签名的 ' + name + '.app。');
      return app;
    }
  }

  const options = { cwd: root, stdio: 'inherit' };
  const previousWeb = path.join(app, 'Contents/Resources/web');
  const reuseWeb = !force && webCache.matches(previousWeb);
  const frontendScript = path.join(root, 'scripts/build-frontend.mjs');

  await replaceBundleAsync(app, async (next) => {
    const contents = path.join(next, 'Contents');
    const web = path.join(contents, 'Resources/web');
    const bin = path.join(contents, 'MacOS');
    const resources = path.join(contents, 'Resources');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(resources, { recursive: true });

    const webTask = (async () => {
      if (reuseWeb) {
        console.log('1/3 复用 ' + name + ' 前端。');
        fs.cpSync(previousWeb, web, { recursive: true });
      } else {
        console.log('1/3 构建 ' + name + ' 前端…');
        await run(
          process.execPath,
          [frontendScript, ...webArgs, '--outDir', web],
          { cwd: path.join(root, webWorkspace), stdio: 'inherit' },
        );
        await compressWebAssets(web);
      }
      fs.accessSync(path.join(web, entry));
    })();

    const nativeTask = (async () => {
      console.log('2/3 检查 Swift 构建输入…');
      const { binary: cachedBinary } = await buildSwiftBinary(root, config, {
        run,
        toolchain,
        forceIncrementalClean: force || forceSwift,
      });
      // codesign rewrites the executable. Never sign a hard link to the cache.
      fs.copyFileSync(cachedBinary, path.join(bin, name));
    })();

    const staticTask = (async () => {
      const plist = path.join(contents, 'Info.plist');
      fs.copyFileSync(plistSrc, plist);
      fs.copyFileSync(iconSrc, path.join(resources, 'AppIcon.icns'));
      await run('plutil', ['-lint', plist], options);
    })();

    // Wait for all concurrent tasks to settle before staging cleanup can run.
    const settled = await Promise.allSettled([webTask, nativeTask, staticTask]);
    const failure = settled.find((item) => item.status === 'rejected');
    if (failure) throw failure.reason;

    console.log('3/3 组装 ' + name + '.app 并验证签名…');
    await run(
      'codesign',
      ['--force', '--deep', '--sign', identity, next],
      options,
    );
    await run(
      'codesign',
      ['--verify', '--deep', '--strict', ...requirements, next],
      options,
    );
  });

  if (!reuseWeb) webCache.write(previousWeb);
  writeJsonAtomic(bundleStampPath, {
    version: BUNDLE_STAMP_VERSION,
    input: bundleInputHash,
    bundle: hashDirectory(app),
  });
  console.log('构建完成：' + app);
  return app;
}
