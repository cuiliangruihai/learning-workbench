import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, hash as hashBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const CACHE_VERSION = 1;
const RACY_MARGIN_NS = 1_000_000_000n;
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'work',
  'target',
  'docs/history',
  'web/dist',
  'web/coverage',
  'src-tauri/gen',
  '.husky/_',
]);
// Prettier built-in parsers cover JS/TS/JSON/CSS/HTML/MD/YAML/GraphQL/etc.
// Skip large/binary/non-Prettier extensions so we never hash multi-MB assets
// or feed unsupported binaries into Prettier.
const SKIP_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|eot|pdf|zip|gz|deflate|db|db-wal|db-shm|rs|swift|toml|lock|plist|sql|sh|bash|zsh|svg|xml|mp3|ogg|wav|mp4|webm|exe|dylib|o|a|rlib)$/i;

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

function walkFiles(root, dir, out) {
  const abs = dir ? path.join(root, dir) : root;
  let entries;
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || SKIP_DIRS.has(rel)) continue;
      walkFiles(root, rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

function listCandidateFiles(root) {
  try {
    const stdout = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    return stdout.split('\0').filter(Boolean).sort();
  } catch {
    const files = [];
    walkFiles(root, '', files);
    return files.sort();
  }
}

function isPrettierConfigFile(rel) {
  const base = path.posix.basename(rel);
  return (
    base === '.prettierignore' ||
    base === '.gitignore' ||
    base === '.editorconfig' ||
    base === 'package.json' ||
    /^\.prettierrc(?:\.|$)/.test(base) ||
    /^prettier\.config\./.test(base)
  );
}

function computeConfigFingerprint(root, candidateFiles, prettierPkgPath) {
  const hash = createHash('sha256');
  const pkg = readJsonSafe(prettierPkgPath);
  hash.update(`v${CACHE_VERSION}\0prettier:${pkg?.version ?? 'unknown'}\0`);
  const configFiles = new Set([
    '.prettierrc.json',
    'web/.prettierrc.json',
    '.prettierignore',
    '.gitignore',
    '.editorconfig',
  ]);
  for (const rel of candidateFiles) {
    if (isPrettierConfigFile(rel)) configFiles.add(rel);
  }
  for (const rel of [...configFiles].sort()) {
    const abs = path.join(root, rel);
    let data;
    try {
      data = fs.readFileSync(abs);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update(`\0missing:${rel}`);
      continue;
    }
    if (path.posix.basename(rel) === 'package.json') {
      // Only include the "prettier" config key from package.json so unrelated script/dep edits don't bust cache.
      const parsed = readJsonSafe(abs);
      hash.update(
        `\0pkg-prettier:${rel}\0${JSON.stringify(parsed?.prettier ?? null)}`,
      );
      continue;
    }
    hash.update(`\0cfg:${rel}\0${data.length}\0`);
    hash.update(data);
  }
  return hash.digest('hex');
}

function defaultPrettierBin(root) {
  const local = path.join(root, 'node_modules/prettier/bin/prettier.cjs');
  if (fs.existsSync(local)) return local;
  return path.join(DEFAULT_ROOT, 'node_modules/prettier/bin/prettier.cjs');
}

function defaultPrettierPkg(root) {
  const local = path.join(root, 'node_modules/prettier/package.json');
  if (fs.existsSync(local)) return local;
  return path.join(DEFAULT_ROOT, 'node_modules/prettier/package.json');
}

function defaultRunPrettier(root, files) {
  const bin = defaultPrettierBin(root);
  const chunkSize = 400;
  const failed = new Set();
  let status = 0;
  for (let i = 0; i < files.length; i += chunkSize) {
    const chunk = files.slice(i, i + chunkSize);
    const result = spawnSync(
      process.execPath,
      [bin, '--check', '--ignore-unknown', '--', ...chunk],
      { cwd: root, encoding: 'utf8' },
    );
    if (result.error) throw result.error;
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0) {
      status = result.status ?? 1;
      // Prettier prints "[warn] <path>" for each unformatted file. Only cache
      // files NOT reported when Prettier cleanly exits 1 (style issues only);
      // if exit status > 1 (parse/config error), cache nothing from this batch.
      if (result.status === 1) {
        for (const line of `${result.stdout}\n${result.stderr}`.split(
          /\r?\n/,
        )) {
          const match = /^\[warn\]\s+(.+)$/.exec(line.trim());
          if (!match) continue;
          const file = match[1].trim();
          if (!file.startsWith('Code style issues')) failed.add(file);
        }
      } else {
        for (const file of chunk) failed.add(file);
      }
    }
  }
  return { status, failed };
}

export function runFormatCheck({
  root = DEFAULT_ROOT,
  env = process.env,
  force = false,
  runPrettier = defaultRunPrettier,
  quiet = false,
} = {}) {
  const cachePath = path.join(
    root,
    'node_modules/.cache/workbench/prettier-fast.json',
  );
  const candidates = listCandidateFiles(root);
  const configHash = computeConfigFingerprint(
    root,
    candidates,
    defaultPrettierPkg(root),
  );

  let prevEntries = null;
  let cacheMtimeNs = null;
  const bypass = force || env.WORKBENCH_FORCE_BUILD === '1';
  if (!bypass) {
    try {
      const stat = fs.statSync(cachePath, { bigint: true });
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (
        cached?.version === CACHE_VERSION &&
        cached.configHash === configHash &&
        cached.files &&
        typeof cached.files === 'object'
      ) {
        prevEntries = cached.files;
        cacheMtimeNs = stat.mtimeNs;
      }
    } catch {
      prevEntries = null;
    }
  }

  const nextClean = {};
  const dirty = [];
  const dirtyMeta = new Map();

  for (const rel of candidates) {
    if (
      rel === 'package-lock.json' ||
      rel.startsWith('docs/history/') ||
      rel.startsWith('work/') ||
      rel.startsWith('target/') ||
      rel.startsWith('node_modules/') ||
      rel.startsWith('web/dist/') ||
      rel.startsWith('web/coverage/') ||
      rel.startsWith('src-tauri/gen/') ||
      SKIP_EXT_RE.test(rel)
    ) {
      continue;
    }

    const abs = path.join(root, rel);
    let stat;
    try {
      stat = fs.lstatSync(abs, { bigint: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      continue;
    }
    if (!stat.isFile()) continue;

    const ino = String(stat.ino);
    const size = String(stat.size);
    const mtimeNs = String(stat.mtimeNs);
    const ctimeNs = String(stat.ctimeNs);
    const prev = prevEntries?.[rel];

    if (
      Array.isArray(prev) &&
      prev.length === 5 &&
      cacheMtimeNs !== null &&
      prev[0] === ino &&
      prev[1] === size &&
      prev[2] === mtimeNs &&
      prev[3] === ctimeNs &&
      cacheMtimeNs - stat.mtimeNs >= RACY_MARGIN_NS &&
      cacheMtimeNs - stat.ctimeNs >= RACY_MARGIN_NS
    ) {
      nextClean[rel] = prev;
      continue;
    }

    let data;
    try {
      data = fs.readFileSync(abs);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      continue;
    }
    const digest = hashBytes('sha256', data, 'hex');
    const meta = [ino, String(data.length), mtimeNs, ctimeNs, digest];
    if (Array.isArray(prev) && prev.length === 5 && prev[4] === digest) {
      nextClean[rel] = meta;
    } else {
      dirty.push(rel);
      dirtyMeta.set(rel, meta);
    }
  }

  if (dirty.length === 0) {
    if (!quiet) {
      console.log(
        `All matched files use Prettier code style! (cached: ${Object.keys(nextClean).length})`,
      );
    }
    return { status: 0, checked: 0, cached: Object.keys(nextClean).length };
  }

  const rawResult = runPrettier(root, dirty);
  const status =
    typeof rawResult === 'number' ? rawResult : (rawResult?.status ?? 1);
  const failed =
    typeof rawResult === 'number'
      ? new Set(status === 0 ? [] : dirty)
      : (rawResult?.failed ?? new Set(status === 0 ? [] : dirty));

  const previouslyCached = Object.keys(nextClean).length;
  if (status === 0) {
    for (const rel of dirty) nextClean[rel] = dirtyMeta.get(rel);
    writeJsonAtomic(cachePath, {
      version: CACHE_VERSION,
      configHash,
      files: nextClean,
    });
  } else if (status === 1 && failed.size > 0) {
    // Only cache files that passed in this Prettier run; never cache reported failures.
    for (const rel of dirty) {
      if (!failed.has(rel)) nextClean[rel] = dirtyMeta.get(rel);
    }
    writeJsonAtomic(cachePath, {
      version: CACHE_VERSION,
      configHash,
      files: nextClean,
    });
  } else if (prevEntries) {
    writeJsonAtomic(cachePath, {
      version: CACHE_VERSION,
      configHash,
      files: nextClean,
    });
  }

  return {
    status,
    checked: dirty.length,
    cached: previouslyCached,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const force = args.includes('--no-cache') || args.includes('--force');
  const result = runFormatCheck({ force });
  process.exitCode = result.status;
}
