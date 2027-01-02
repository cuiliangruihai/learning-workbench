import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildMarkdown } from './build-markdown.mjs';
import { buildSwiftBinary } from './build-webview-app.mjs';

const execFileAsync = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');

if (process.platform !== 'darwin') {
  throw new Error('Markdown WKWebView 测试需要 macOS。');
}

const dir = await mkdtemp(path.join(tmpdir(), 'markdown-test-'));
try {
  const [appPath, { binary: cachedSmoke }] = await Promise.all([
    buildMarkdown(root),
    buildSwiftBinary(
      root,
      {
        name: 'MarkdownSmoke',
        sources: [
          'packages/mac-webview/LocalBundleSchemeHandler.swift',
          'apps/markdown/macos/MarkdownFile.swift',
          'apps/markdown/macos/MarkdownApp.swift',
          'apps/markdown/tests/main.swift',
        ],
        frameworks: ['AppKit', 'WebKit', 'UniformTypeIdentifiers'],
        release: false,
      },
      { quiet: true },
    ),
  ]);

  const smokeContents = path.join(dir, 'Smoke.app/Contents');
  const binary = path.join(smokeContents, 'MacOS/Smoke');
  await mkdir(path.dirname(binary), { recursive: true });
  await Promise.all([
    copyFile(cachedSmoke, binary),
    symlink(
      path.join(appPath, 'Contents/Resources'),
      path.join(smokeContents, 'Resources'),
    ),
  ]);

  const { stdout } = await execFileAsync(
    binary,
    [path.join(dir, 'sample.md')],
    { timeout: 45000 },
  );
  console.log(stdout.trim());
} finally {
  await rm(dir, { recursive: true, force: true });
}
