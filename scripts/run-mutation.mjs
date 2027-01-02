import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const STAMP_VERSION = 1;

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

function collectFiles(root, dir, out) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) collectFiles(root, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
}

export function computeMutationEnvFingerprint(root = DEFAULT_ROOT) {
  const config = JSON.parse(
    fs.readFileSync(path.join(root, 'stryker.config.json'), 'utf8'),
  );
  const mutated = new Set(config.mutate ?? []);
  const files = [
    'stryker.config.json',
    'package.json',
    'package-lock.json',
    'scripts/verify-mutation.mjs',
    'scripts/run-mutation.mjs',
    'crates/mw-learn/tests/fixtures/fsrs7_golden_1050.json',
  ];
  const serverFiles = [];
  collectFiles(root, 'server', serverFiles);
  for (const rel of serverFiles) {
    // Mutated sources are diffed by Stryker's AST incremental engine itself;
    // every test, fixture, and non-mutated helper invalidates the whole cache.
    if (!mutated.has(rel)) files.push(rel);
  }

  const hash = createHash('sha256');
  hash.update(`stryker-env-v${STAMP_VERSION}\0${process.version}\0`);
  for (const rel of [...new Set(files)].sort()) {
    const abs = path.join(root, rel);
    let data;
    try {
      data = fs.readFileSync(abs);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update(`\0missing:${rel}`);
      continue;
    }
    hash.update(`\0file:${rel}\0${data.length}\0`);
    hash.update(data);
  }
  return hash.digest('hex');
}

export function planMutationRun({
  root = DEFAULT_ROOT,
  env = process.env,
  cliArgs = [],
  cpus = availableParallelism(),
} = {}) {
  const cacheDir = path.join(root, 'node_modules/.cache/workbench');
  const incrementalFile = path.join(cacheDir, 'stryker-incremental.json');
  const stampFile = path.join(cacheDir, 'stryker-env.stamp.json');
  const envFingerprint = computeMutationEnvFingerprint(root);

  let previousFingerprint = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
    if (parsed?.version === STAMP_VERSION) {
      previousFingerprint = parsed.envFingerprint ?? null;
    }
  } catch {
    previousFingerprint = null;
  }

  const hasExplicitConcurrency = cliArgs.some(
    (arg) =>
      arg === '--concurrency' ||
      arg.startsWith('--concurrency=') ||
      arg === '-c',
  );
  const concurrency = env.CI
    ? Math.max(2, cpus)
    : Math.max(2, Math.min(8, cpus - 2));

  const forceFull =
    env.WORKBENCH_FORCE_BUILD === '1' ||
    cliArgs.includes('--force') ||
    !fs.existsSync(incrementalFile) ||
    previousFingerprint !== envFingerprint;

  const strykerArgs = [
    'run',
    '--incremental',
    '--incrementalFile',
    incrementalFile,
    ...(forceFull && !cliArgs.includes('--force') ? ['--force'] : []),
    ...(!hasExplicitConcurrency ? ['--concurrency', String(concurrency)] : []),
    ...cliArgs,
  ];

  return {
    incrementalFile,
    stampFile,
    envFingerprint,
    forceFull,
    concurrency,
    strykerArgs,
  };
}

function runMutation(root, cliArgs) {
  const plan = planMutationRun({ root, cliArgs });
  fs.mkdirSync(path.dirname(plan.incrementalFile), { recursive: true });

  const strykerBin = fs.existsSync(
    path.join(root, 'node_modules/@stryker-mutator/core/bin/stryker'),
  )
    ? path.join(root, 'node_modules/@stryker-mutator/core/bin/stryker')
    : path.join(DEFAULT_ROOT, 'node_modules/@stryker-mutator/core/bin/stryker');

  const stryker = spawnSync(
    process.execPath,
    [strykerBin, ...plan.strykerArgs],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
  if (stryker.error) throw stryker.error;
  if (stryker.status !== 0) return stryker.status ?? 1;

  const verify = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/verify-mutation.mjs')],
    { cwd: root, stdio: 'inherit' },
  );
  if (verify.error) throw verify.error;
  if (verify.status !== 0) return verify.status ?? 1;

  writeJsonAtomic(plan.stampFile, {
    version: STAMP_VERSION,
    envFingerprint: plan.envFingerprint,
  });
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = runMutation(DEFAULT_ROOT, process.argv.slice(2));
  } catch (error) {
    console.error(error?.message || error);
    process.exitCode = 1;
  }
}
