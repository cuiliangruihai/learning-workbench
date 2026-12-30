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
const STAMP_VERSION = 1;
const STAMP_REL_PATH = 'node_modules/.cache/workbench/web-dist.stamp.json';

const STATIC_INPUT_FILES = [
  'tsconfig.base.json',
  'package-lock.json',
  'web/package.json',
  'web/tsconfig.json',
  'web/vite.config.ts',
  'web/index.html',
  'web/editor.html',
  'web/terminal.html',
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

function collectFiles(root, relDir, out) {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return;
  const entries = fs
    .readdirSync(absDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.') || isTestPath(entry.name)) continue;
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      collectFiles(root, rel, out);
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
    .filter(([key]) => key.startsWith('VITE_'))
    .sort(([a], [b]) => a.localeCompare(b));
  hash.update(JSON.stringify(viteEnv));

  const files = [...STATIC_INPUT_FILES];
  for (const dir of SOURCE_DIRS) {
    collectFiles(root, dir, files);
  }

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
  const entries = ['index.html'];
  if (fs.existsSync(path.join(root, 'web/editor.html')))
    entries.push('editor.html');
  return entries.every((name) => hasEntryAssets(distDir, name));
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

function readStamp(root) {
  const stampPath = path.join(root, STAMP_REL_PATH);
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    if (
      parsed?.version === STAMP_VERSION &&
      typeof parsed.fingerprint === 'string'
    ) {
      return parsed.fingerprint;
    }
  } catch {
    // Missing or corrupt cache stamp simply triggers a fresh build.
  }
  return null;
}

export function writeWebBuildStamp(
  root = DEFAULT_ROOT,
  fingerprint = computeWebBuildFingerprint(root),
) {
  const stampPath = path.join(root, STAMP_REL_PATH);
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(
    stampPath,
    `${JSON.stringify({ version: STAMP_VERSION, fingerprint })}\n`,
    'utf8',
  );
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
    readStamp(root) === fingerprint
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
