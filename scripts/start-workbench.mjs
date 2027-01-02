import { spawnSync } from 'node:child_process';
import { createHash, hash as hashBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const STAMP_VERSION = 4;
const ENTRY_PAGES = ['index.html', 'editor.html', 'terminal.html'];
// Require cached files to be strictly older than the stamp on the same filesystem clock.
const RACY_MARGIN_NS = 1_000_000_000n;
const recentInputMeta = new Map();

function collectFiles(root, dir, files, skipTests = false) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (
      skipTests &&
      (entry.name === '__tests__' ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name))
    )
      continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(root, rel, files, skipTests);
    else if (entry.isFile()) files.push(rel);
    else throw new Error('无效的构建文件：' + rel);
  }
}

function readStampFile(stampPath) {
  try {
    const stat = fs.statSync(stampPath, { bigint: true });
    const data = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    if (data?.version !== STAMP_VERSION) return null;
    return { data, stampMtimeNs: stat.mtimeNs };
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

function hashFiles(
  root,
  files,
  {
    hash = createHash('sha256'),
    prevMeta = null,
    stampMtimeNs = null,
    nextMeta = null,
  } = {},
) {
  const uniqueFiles = [...new Set(files)].sort();
  for (const rel of uniqueFiles) {
    const abs = path.join(root, rel);
    let stat;
    try {
      stat = fs.statSync(abs, { bigint: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update(`\0missing:${rel}`);
      continue;
    }

    const prev = prevMeta?.[rel];
    const ino = String(stat.ino);
    const size = String(stat.size);
    const mtimeNs = String(stat.mtimeNs);
    const ctimeNs = String(stat.ctimeNs);

    if (
      Array.isArray(prev) &&
      prev.length === 5 &&
      stampMtimeNs !== null &&
      prev[0] === ino &&
      prev[1] === size &&
      prev[2] === mtimeNs &&
      prev[3] === ctimeNs &&
      stampMtimeNs - stat.mtimeNs >= RACY_MARGIN_NS &&
      stampMtimeNs - stat.ctimeNs >= RACY_MARGIN_NS
    ) {
      hash.update(`\0file:${rel}\0${size}\0${prev[4]}`);
      if (nextMeta) nextMeta[rel] = prev;
      continue;
    }

    let data;
    try {
      data = fs.readFileSync(abs);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update(`\0missing:${rel}`);
      continue;
    }
    const digest = hashBytes('sha256', data, 'hex');
    hash.update(`\0file:${rel}\0${data.length}\0${digest}`);
    if (nextMeta && BigInt(data.length) === stat.size) {
      nextMeta[rel] = [ino, String(data.length), mtimeNs, ctimeNs, digest];
    }
  }
  return hash.digest('hex');
}

function stampPathFor(root, name) {
  return path.join(
    root,
    'node_modules/.cache/workbench',
    name + '-dist.stamp.json',
  );
}

export function computeWebBuildFingerprint(
  root = DEFAULT_ROOT,
  env = process.env,
  workspace = 'web',
  options = {},
) {
  const { includeTests, entryPages, extraFiles, mode, cacheName } = options;
  const skipTests =
    typeof includeTests === 'boolean' ? !includeTests : workspace === 'web';
  const pages = Array.isArray(entryPages)
    ? entryPages
    : workspace === 'web'
      ? ENTRY_PAGES
      : ['index.html'];
  const hash = createHash('sha256');
  hash.update(`stamp-v${STAMP_VERSION}\0${process.version}\0`);
  if (mode) hash.update(`mode:${mode}\0`);
  const viteEnv = Object.entries(env)
    .filter(([key]) => key === 'NODE_ENV' || key.startsWith('VITE_'))
    .sort(([a], [b]) => a.localeCompare(b));
  hash.update(JSON.stringify(viteEnv));

  const envFiles = [
    '.env',
    '.env.local',
    '.env.production',
    '.env.production.local',
    ...(mode ? [`.env.${mode}`, `.env.${mode}.local`] : []),
  ];
  const files = [
    'tsconfig.base.json',
    'package-lock.json',
    'packages/ink-kit/package.json',
    'scripts/build-frontend.mjs',
    'scripts/typecheck.mjs',
    'scripts/vite-lucide-direct.mjs',
    ...[
      'package.json',
      'tsconfig.json',
      'vite.config.ts',
      ...envFiles,
      ...pages,
    ].map((name) => `${workspace}/${name}`),
  ];
  // QuickInk caches the typechecked build including tests and compressed assets.
  if (workspace !== 'web') files.push('scripts/build-webview-app.mjs');
  if (Array.isArray(extraFiles)) files.push(...extraFiles);
  collectFiles(root, workspace + '/public', files);
  for (const dir of [workspace + '/src', 'packages/ink-kit/src'])
    collectFiles(root, dir, files, skipTests);

  const inferredCache =
    cacheName ??
    (workspace === 'web' && !mode
      ? 'web'
      : workspace === 'apps/quick-ink'
        ? 'quick-ink'
        : mode || null);
  const stamp = inferredCache
    ? readStampFile(stampPathFor(root, inferredCache))
    : null;
  const nextMeta = {};
  const fingerprint = hashFiles(root, files, {
    hash,
    prevMeta: stamp?.data?.inputMeta ?? null,
    stampMtimeNs: stamp?.stampMtimeNs ?? null,
    nextMeta,
  });
  if (recentInputMeta.size >= 16) {
    recentInputMeta.delete(recentInputMeta.keys().next().value);
  }
  recentInputMeta.set(fingerprint, nextMeta);
  return fingerprint;
}

// Include lazy chunks and compressed files not referenced directly in HTML.
function distFingerprint(
  dist,
  { prevMeta = null, stampMtimeNs = null, nextMeta = null } = {},
) {
  const files = [];
  collectFiles(dist, '', files);
  return hashFiles(dist, files, { prevMeta, stampMtimeNs, nextMeta });
}

export function hasCompleteDist(root = DEFAULT_ROOT) {
  const distDir = path.join(root, 'web/dist');
  return ENTRY_PAGES.every(
    (name) =>
      (name !== 'index.html' && !fs.existsSync(path.join(root, 'web', name))) ||
      hasEntryAssets(distDir, name),
  );
}

function hasEntryAssets(distDir, name) {
  const indexHtml = path.join(distDir, name);
  if (!fs.existsSync(indexHtml)) return false;

  const html = fs.readFileSync(indexHtml, 'utf8');
  let matchedAsset = false;
  for (const [, rawRef] of html.matchAll(
    /(?:src|href)=["']\/?(assets\/[^"'?#]+)["']/g,
  )) {
    matchedAsset = true;
    const resolved = path.resolve(distDir, rawRef);
    const rel = path.relative(distDir, resolved);
    if (
      rel.startsWith('..') ||
      path.isAbsolute(rel) ||
      !fs.existsSync(resolved)
    ) {
      return false;
    }
  }
  return matchedAsset;
}

export function frontendCache(root, fingerprint, name = 'web') {
  const stamp = stampPathFor(root, name);
  return {
    matches(dist) {
      const previous = readStampFile(stamp);
      if (!previous || previous.data.fingerprint !== fingerprint) return false;
      try {
        return (
          previous.data.dist ===
          distFingerprint(dist, {
            prevMeta: previous.data.distMeta ?? null,
            stampMtimeNs: previous.stampMtimeNs,
          })
        );
      } catch {
        return false;
      }
    },
    write(dist) {
      const distMeta = {};
      const data = {
        version: STAMP_VERSION,
        fingerprint,
        dist: distFingerprint(dist, { nextMeta: distMeta }),
        distMeta,
        ...(recentInputMeta.has(fingerprint)
          ? { inputMeta: recentInputMeta.get(fingerprint) }
          : {}),
      };
      writeJsonAtomic(stamp, data);
    },
  };
}

export function writeWebBuildStamp(
  root = DEFAULT_ROOT,
  fingerprint = computeWebBuildFingerprint(root),
) {
  frontendCache(root, fingerprint).write(path.join(root, 'web/dist'));
  return fingerprint;
}

function defaultRunBuild(root) {
  const result = spawnSync(process.execPath, ['--run', 'build'], {
    cwd: path.join(root, 'web'),
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error('前端构建失败。'), {
      exitCode: result.status ?? 1,
    });
  }
}

export function ensureWebBuild({
  root = DEFAULT_ROOT,
  env = process.env,
  force = false,
  runBuild = defaultRunBuild,
} = {}) {
  const fingerprint = computeWebBuildFingerprint(root, env);
  if (
    !force &&
    env.WORKBENCH_FORCE_BUILD !== '1' &&
    hasCompleteDist(root) &&
    frontendCache(root, fingerprint).matches(path.join(root, 'web/dist'))
  ) {
    return { rebuilt: false, fingerprint };
  }
  runBuild(root);
  if (!hasCompleteDist(root)) throw new Error('前端构建产物不完整。');
  writeWebBuildStamp(root, fingerprint);
  return { rebuilt: true, fingerprint };
}

async function main() {
  const { values } = parseArgs({
    options: {
      rebuild: { type: 'boolean' },
      'build-only': { type: 'boolean' },
    },
  });

  const serverModule = values['build-only']
    ? null
    : import('../server/index.mjs');
  serverModule?.catch(() => {});

  ensureWebBuild({
    root: DEFAULT_ROOT,
    force: Boolean(values.rebuild),
  });

  if (values['build-only']) return;

  const { startServer } = await serverModule;
  await startServer();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    await main();
  } catch (error) {
    if (error?.exitCode) {
      process.exitCode = error.exitCode;
    } else {
      console.error(error?.message || error);
      process.exitCode = 1;
    }
  }
}
