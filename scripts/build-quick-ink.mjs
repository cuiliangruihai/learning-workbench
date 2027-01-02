import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildWebViewApp,
  hashDirectory,
  quitApp,
  replaceBundle,
} from './build-webview-app.mjs';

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

export function buildQuickInk(root, runOrOptions) {
  const options =
    typeof runOrOptions === 'function'
      ? { run: runOrOptions }
      : (runOrOptions ?? {});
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
      webWorkspace: 'apps/quick-ink',
      webArgs: [],
      entry: 'index.html',
      release: options.release,
    },
    options.run,
  );
}

export function installQuickInk(
  app,
  openOrOptions = false,
  {
    target = '/Applications/QuickInk.app',
    run = execFileSync,
    force = process.env.WORKBENCH_FORCE_BUILD === '1',
  } = {},
) {
  const opts =
    typeof openOrOptions === 'object' && openOrOptions !== null
      ? { target, run, force, ...openOrOptions }
      : { open: Boolean(openOrOptions), target, run, force };
  const dest = opts.target;

  if (
    !opts.force &&
    fs.existsSync(dest) &&
    hashDirectory(app) === hashDirectory(dest)
  ) {
    console.log('已安装版本与最新构建一致：' + dest);
    if (opts.open) opts.run('open', [dest], { stdio: 'inherit' });
    return { installed: false, target: dest };
  }

  replaceBundle(dest, (next) => {
    fs.cpSync(app, next, { recursive: true });
    opts.run('codesign', ['--verify', '--deep', '--strict', next]);
    quitApp('com.reha.quickink', opts.run);
  });
  console.log('已安装到：' + dest);
  if (opts.open) opts.run('open', [dest], { stdio: 'inherit' });
  return { installed: true, target: dest };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      install: { type: 'boolean' },
      open: { type: 'boolean' },
      release: { type: 'boolean' },
    },
  });
  if (process.platform !== 'darwin') {
    console.error('QuickInk.app 仅支持在 macOS 上打包。');
    process.exit(1);
  }
  const app = await buildQuickInk(path.resolve(import.meta.dirname, '..'), {
    release: values.release ? true : undefined,
  });
  if (values.install) installQuickInk(app, { open: Boolean(values.open) });
}
