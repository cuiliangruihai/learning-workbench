import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const STAMP_VERSION = 2;
const STAMP_REL_PATH = 'node_modules/.cache/workbench/web-dist.stamp.json';

const ENTRY_PAGES = ['index.html', 'editor.html', 'terminal.html'];
const STATIC_INPUT_FILES = [
  'tsconfig.base.json',
  'package-lock.json',
  'web/package.json',
  'web/tsconfig.json',
  'web/vite.config.ts',
  ...ENTRY_PAGES.map((name) => `web/${name}`),
  'web/.env',
  'web/.env.local',
  'web/.env.production',
  'web/.env.production.local',
  'packages/ink-kit/package.json',
];

const SOURCE_DIRS = ['web/public', 'web/src', 'packages/ink-kit/src'];

function isTestPath(name) {
  return (
    name === '__tests__' || /\.(?:test|spec)\.(?:[cm]?[jt]sx?|mjs)$/.test(name)
  );
}

function collectFiles(root, relDir, out, skipTests = false) {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return;
  const entries = fs
    .readdirSync(absDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (skipTests && (entry.name.startsWith('.') || isTestPath(entry.name)))
      continue;
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      collectFiles(root, rel, out, skipTests);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

export function computeWebBuildFingerprint(
  root = DEFAULT_ROOT,
  env = process.env,
) {
  const hash = createHash('sha256');
  hash.update(`stamp-v${STAMP_VERSION}\0`);

  const viteEnv = Object.entries(env)
    .filter(([key]) => key === 'NODE_ENV' || key.startsWith('VITE_'))
    .sort(([a], [b]) => a.localeCompare(b));
  hash.update(JSON.stringify(viteEnv));

  const files = [...STATIC_INPUT_FILES];
  for (const dir of SOURCE_DIRS) {
    collectFiles(root, dir, files, dir !== 'web/public');
  }

  return hashFiles(root, files, hash);
}

// Tauri embeds the whole directory, including lazy chunks absent from HTML.
function distFingerprint(root) {
  const files = [];
  collectFiles(root, 'web/dist', files);
  return hashFiles(root, files, createHash('sha256'));
}

function hashFiles(root, files, hash) {
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      hash.update(`\0missing:${rel}`);
      continue;
    }
    hash.update(`\0file:${rel}\0`);
    hash.update(fs.readFileSync(abs));
  }

  return hash.digest('hex');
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

function matchesStamp(root, fingerprint) {
  const stampPath = path.join(root, STAMP_REL_PATH);
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    return (
      parsed?.version === STAMP_VERSION &&
      parsed.fingerprint === fingerprint &&
      parsed.dist === distFingerprint(root)
    );
  } catch {
    // Missing or corrupt cache stamp simply triggers a fresh build.
    return false;
  }
}

export function writeWebBuildStamp(
  root = DEFAULT_ROOT,
  fingerprint = computeWebBuildFingerprint(root),
) {
  const stampPath = path.join(root, STAMP_REL_PATH);
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  const stamp = {
    version: STAMP_VERSION,
    fingerprint,
    dist: distFingerprint(root),
  };
  fs.writeFileSync(stampPath, `${JSON.stringify(stamp)}\n`, 'utf8');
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
    matchesStamp(root, fingerprint)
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

  ensureWebBuild({
    root: DEFAULT_ROOT,
    force: Boolean(values.rebuild),
  });

  if (values['build-only']) return;

  const { startServer } = await import('../server/index.mjs');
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
