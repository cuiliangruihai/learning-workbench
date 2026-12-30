import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildWebViewApp, replaceBundle } from './build-webview-app.mjs';

const macos = 'apps/quick-ink/macos';
const frameworks = [
  'AppKit',
  'Carbon',
  'CoreGraphics',
  'CoreML',
  'IOKit',
  'ScreenCaptureKit',
  'Vision',
  'WebKit',
];

export function buildQuickInk(root, run = execFileSync) {
  return buildWebViewApp(
    root,
    {
      name: 'QuickInk',
      macos,
      frameworks,
      out: 'quick-ink',
      extraSources: [
        'packages/ink-kit/native/tablet-mapper-core.swift',
        'packages/ink-kit/native/handwriting-ocr-core.swift',
      ],
      webBuild: ['run', 'build', '-w', '@workbench/quick-ink', '--'],
      entry: 'index.html',
    },
    run,
  );
}

function installQuickInk(app, open) {
  const target = '/Applications/QuickInk.app';
  replaceBundle(target, (next) => {
    fs.cpSync(app, next, { recursive: true });
    execFileSync('codesign', ['--verify', '--deep', '--strict', next]);
    try {
      execFileSync('pkill', ['-x', 'QuickInk'], { stdio: 'ignore' });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    } catch (error) {
      if (error.status !== 1) throw error;
    }
  });
  console.log('已安装到：' + target);
  if (open) execFileSync('open', [target], { stdio: 'inherit' });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: { install: { type: 'boolean' }, open: { type: 'boolean' } },
  });
  if (process.platform !== 'darwin') {
    console.error('QuickInk.app 仅支持在 macOS 上打包。');
    process.exit(1);
  }
  const app = buildQuickInk(path.resolve(import.meta.dirname, '..'));
  if (values.install) installQuickInk(app, values.open);
}
