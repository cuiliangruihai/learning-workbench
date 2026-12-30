import path from 'node:path';
import { buildWebViewApp } from './build-webview-app.mjs';

if (process.platform !== 'darwin')
  throw new Error('Markdown 桌面版需要 macOS。');
buildWebViewApp(path.resolve(import.meta.dirname, '..'), {
  name: 'Markdown',
  macos: 'apps/markdown/macos',
  out: 'markdown',
  frameworks: ['AppKit', 'WebKit', 'UniformTypeIdentifiers'],
  webBuild: ['run', 'build', '-w', 'web', '--', '--mode', 'markdown'],
  entry: 'editor.html',
});
