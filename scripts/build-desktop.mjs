import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ensureWebBuild } from './start-workbench.mjs';

const APP_TARGET = '/Applications/MyWorld.app';
const BIN_NAME = 'myworld-workbench';

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function buildDesktopBinary(
  root,
  { release = false, run = execFileSync } = {},
) {
  const profile = release ? 'release' : 'desktop';
  const { rebuilt } = ensureWebBuild({ root });
  if (!rebuilt) {
    // Tests are typechecked but deliberately excluded from the bundle cache key.
    run(process.execPath, ['--run', 'typecheck'], {
      cwd: path.join(root, 'web'),
      stdio: 'inherit',
    });
  }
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
      'custom-protocol',
      '--locked',
    ],
    {
      cwd: root,
      stdio: 'inherit',
      // Mirror tauri.macos.conf.json when bypassing the CLI. All grants are static.
      env: {
        ...process.env,
        REMOVE_UNUSED_COMMANDS: path.resolve(root, 'src-tauri'),
      },
    },
  );
  const builtBin = path.join(root, 'target', profile, BIN_NAME);
  if (!fs.existsSync(builtBin)) {
    throw new Error('未找到编译产物：' + builtBin);
  }
  return builtBin;
}

function installDesktopBinary(builtBin, open) {
  if (!fs.existsSync(APP_TARGET)) {
    throw new Error(
      `未找到现有 ${APP_TARGET}，请先使用 Tauri 打包生成初始应用包。`,
    );
  }
  let wasRunning = false;
  try {
    execFileSync('pkill', ['-x', BIN_NAME], { stdio: 'ignore' });
    wasRunning = true;
    sleepMs(600);
  } catch (error) {
    if (error.status !== 1) throw error;
  }

  const targetBin = path.join(APP_TARGET, 'Contents/MacOS', BIN_NAME);
  const stagingBin = `${targetBin}.next-${process.pid}`;
  fs.copyFileSync(builtBin, stagingBin);
  fs.chmodSync(stagingBin, 0o755);
  fs.renameSync(stagingBin, targetBin);

  // Re-sign ad-hoc so macOS accepts the updated executable while preserving sibling binaries (e.g. myworld-mcp).
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', APP_TARGET], {
    stdio: 'inherit',
  });
  execFileSync('codesign', ['--verify', '--deep', '--strict', APP_TARGET], {
    stdio: 'inherit',
  });
  console.log('已更新并校验：' + APP_TARGET);
  if (open || wasRunning) {
    execFileSync('open', [APP_TARGET], { stdio: 'inherit' });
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
      release: { type: 'boolean' },
    },
  });
  if (process.platform !== 'darwin') {
    console.error('MyWorld.app 仅支持在 macOS 上打包更新。');
    process.exit(1);
  }
  const built = buildDesktopBinary(path.resolve(import.meta.dirname, '..'), {
    release: values.release,
  });
  if (values.install) installDesktopBinary(built, values.open);
}
