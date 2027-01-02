import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveTscCommand } from './typecheck.mjs';

function projectOptions() {
  try {
    return parseArgs({
      options: {
        mode: { type: 'string', short: 'm' },
        outDir: { type: 'string' },
        emptyOutDir: { type: 'boolean' },
      },
    }).values;
  } catch (error) {
    // Let Vite parse other CLI options, including watch mode and custom configs.
    if (!error.code?.startsWith('ERR_PARSE_ARGS_')) throw error;
    return null;
  }
}

async function spawnTypecheck() {
  // Fast-path standard `tsc --noEmit` workspaces directly to the native TS7
  // binary, while still running custom `scripts.typecheck` commands verbatim.
  try {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    if (
      pkg?.scripts?.typecheck?.trim() === 'tsc --noEmit' &&
      fs.existsSync('tsconfig.json')
    ) {
      const tsc = await resolveTscCommand();
      return spawn(
        tsc.command,
        [...tsc.prefixArgs, '-p', path.resolve('tsconfig.json'), '--noEmit'],
        { stdio: 'inherit', windowsHide: true },
      );
    }
  } catch {
    // Fall back to `node --run typecheck` below.
  }
  return spawn(process.execPath, ['--run', 'typecheck'], {
    stdio: 'inherit',
  });
}

const options = projectOptions();
const child = await spawnTypecheck();
const checked = once(child, 'close').catch((error) => [null, error]);
async function checkTypes() {
  const [code, signal] = await checked;
  if (code !== 0) throw new Error(`类型检查失败（${signal ?? code}）`);
}

if (options) {
  // Overlap tsc with Vite startup and transforms. buildEnd runs before Vite
  // empties the destination, preserving the last good build on a type error.
  const { build } = await import('vite');
  await build({
    mode: options.mode,
    build: {
      outDir: options.outDir,
      emptyOutDir: options.emptyOutDir,
      reportCompressedSize: false,
    },
    plugins: [{ name: 'workbench-typecheck', buildEnd: checkTypes }],
  });
} else {
  await checkTypes();
  const cli = new URL('bin/vite.js', import.meta.resolve('vite/package.json'));
  const vite = spawn(
    process.execPath,
    [fileURLToPath(cli), 'build', ...process.argv.slice(2)],
    {
      stdio: 'inherit',
    },
  );
  const [code] = await once(vite, 'close');
  process.exitCode = code ?? 1;
}
