import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import url, { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKSPACES = ['web', 'packages/ink-kit', 'apps/quick-ink'];

let cachedTscCommand;

/**
 * Resolve TypeScript 7's native `tsc` binary directly (skipping `node --run`
 * and `typescript/bin/tsc` Node wrapper startup). Falls back safely to the JS
 * CLI bin when the native helper is unavailable.
 */
export async function resolveTscCommand() {
  if (cachedTscCommand) return cachedTscCommand;

  const require = module.createRequire(import.meta.url);
  const tsPkgDir = path.dirname(require.resolve('typescript/package.json'));
  try {
    const helperPath = path.join(tsPkgDir, 'lib/getExePath.js');
    const { default: getExePath } = await import(
      pathToFileURL(helperPath).href
    );
    const exe = getExePath({ fs, module, path, url });
    if (exe && fs.existsSync(exe)) {
      cachedTscCommand = { command: exe, prefixArgs: [] };
      return cachedTscCommand;
    }
  } catch {
    // Fall back to the standard tsc wrapper below.
  }

  const tscBin = path.join(tsPkgDir, 'bin/tsc');
  cachedTscCommand = { command: process.execPath, prefixArgs: [tscBin] };
  return cachedTscCommand;
}

export async function runProjectTypecheck(workspace, extraArgs = [], tsc) {
  const compiler = tsc ?? (await resolveTscCommand());
  const tsconfig = path.join(ROOT, workspace, 'tsconfig.json');
  const child = spawn(
    compiler.command,
    [...compiler.prefixArgs, '-p', tsconfig, '--noEmit', ...extraArgs],
    {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

  const [code, signal] = await once(child, 'close');
  return {
    workspace,
    code: code ?? 1,
    signal,
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
  };
}

export async function runAllTypechecks(extraArgs = []) {
  const tsc = await resolveTscCommand();
  const results = await Promise.all(
    WORKSPACES.map((workspace) =>
      runProjectTypecheck(workspace, extraArgs, tsc),
    ),
  );
  let exitCode = 0;
  for (const result of results) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.code !== 0 || result.signal) {
      exitCode = result.code || 1;
    }
  }
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  process.exitCode = await runAllTypechecks(process.argv.slice(2));
}
