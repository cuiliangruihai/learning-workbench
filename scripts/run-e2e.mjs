import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeWebBuildFingerprint,
  frontendCache,
} from './start-workbench.mjs';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const ENTRY_PAGES = ['index.html', 'editor.html', 'terminal.html'];

function hasEntryAssets(distDir, name) {
  const entryHtml = path.join(distDir, name);
  if (!fs.existsSync(entryHtml)) return false;

  const html = fs.readFileSync(entryHtml, 'utf8');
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

export function hasCompleteDistDir(root, distDir) {
  return ENTRY_PAGES.every(
    (name) =>
      (name !== 'index.html' && !fs.existsSync(path.join(root, 'web', name))) ||
      hasEntryAssets(distDir, name),
  );
}

function defaultBuildE2e(root, outDir) {
  const viteBin = fs.existsSync(
    path.join(root, 'node_modules/vite/bin/vite.js'),
  )
    ? path.join(root, 'node_modules/vite/bin/vite.js')
    : path.join(DEFAULT_ROOT, 'node_modules/vite/bin/vite.js');
  const relOut = path.relative(path.join(root, 'web'), outDir);
  const result = spawnSync(
    process.execPath,
    [viteBin, 'build', 'web', '--outDir', relOut, '--emptyOutDir'],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error('E2E 前端构建失败。'), {
      exitCode: result.status ?? 1,
    });
  }
}

function swapDir(srcDir, targetDir) {
  const backup = `${targetDir}.old.${process.pid}.${randomUUID()}`;
  const hadTarget = fs.existsSync(targetDir);
  if (hadTarget) fs.renameSync(targetDir, backup);
  try {
    fs.renameSync(srcDir, targetDir);
  } catch (error) {
    if (hadTarget && !fs.existsSync(targetDir) && fs.existsSync(backup)) {
      fs.renameSync(backup, targetDir);
    }
    throw error;
  } finally {
    if (hadTarget) fs.rmSync(backup, { recursive: true, force: true });
  }
}

export function ensureE2eDist({
  root = DEFAULT_ROOT,
  env = process.env,
  force = false,
  runBuild = defaultBuildE2e,
} = {}) {
  const e2eDist = path.join(root, 'work/e2e-dist');
  const webDist = path.join(root, 'web/dist');
  const fingerprint = computeWebBuildFingerprint(root, env, 'web', {
    cacheName: 'e2e',
  });
  const e2eCache = frontendCache(root, fingerprint, 'e2e');
  const forced = force || env.WORKBENCH_FORCE_BUILD === '1';

  if (
    !forced &&
    hasCompleteDistDir(root, e2eDist) &&
    e2eCache.matches(e2eDist)
  ) {
    return { rebuilt: false, copiedFromWeb: false, fingerprint };
  }

  // Reuse an already-verified web/dist built from the exact same fingerprint/env.
  if (
    !forced &&
    hasCompleteDistDir(root, webDist) &&
    frontendCache(root, fingerprint, 'web').matches(webDist)
  ) {
    fs.mkdirSync(path.dirname(e2eDist), { recursive: true });
    const stage = `${e2eDist}.stage.${process.pid}.${randomUUID()}`;
    try {
      fs.cpSync(webDist, stage, { recursive: true });
      if (!hasCompleteDistDir(root, stage)) {
        throw new Error('复制的 E2E 前端产物不完整。');
      }
      swapDir(stage, e2eDist);
      e2eCache.write(e2eDist);
      return { rebuilt: false, copiedFromWeb: true, fingerprint };
    } catch {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  runBuild(root, e2eDist);
  if (!hasCompleteDistDir(root, e2eDist)) {
    throw new Error('E2E 前端构建产物不完整。');
  }
  e2eCache.write(e2eDist);
  return { rebuilt: true, copiedFromWeb: false, fingerprint };
}

function runPlaywright(root, args) {
  const pwBin = fs.existsSync(
    path.join(root, 'node_modules/@playwright/test/cli.js'),
  )
    ? path.join(root, 'node_modules/@playwright/test/cli.js')
    : path.join(DEFAULT_ROOT, 'node_modules/@playwright/test/cli.js');
  const result = spawnSync(process.execPath, [pwBin, 'test', ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    ensureE2eDist({ root: DEFAULT_ROOT });
    process.exitCode = runPlaywright(DEFAULT_ROOT, process.argv.slice(2));
  } catch (error) {
    if (error?.exitCode) {
      process.exitCode = error.exitCode;
    } else {
      console.error(error?.message || error);
      process.exitCode = 1;
    }
  }
}
