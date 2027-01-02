import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildWebViewApp, collectRelativeFiles } from './build-webview-app.mjs';

export function buildMarkdown(root, runOrOptions) {
  const options =
    typeof runOrOptions === 'function'
      ? { run: runOrOptions }
      : (runOrOptions ?? {});
  return buildWebViewApp(
    root,
    {
      name: 'Markdown',
      macos: 'apps/markdown/macos',
      out: 'markdown',
      frameworks: ['AppKit', 'WebKit', 'UniformTypeIdentifiers'],
      webWorkspace: 'web',
      webArgs: ['--mode', 'markdown'],
      webFingerprintOptions: {
        includeTests: true,
        entryPages: ['editor.html'],
        mode: 'markdown',
        cacheName: 'markdown',
        extraFiles: [
          'scripts/build-webview-app.mjs',
          ...collectRelativeFiles(root, 'web/tests'),
        ],
      },
      entry: 'editor.html',
      release: options.release,
    },
    options.run,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: { release: { type: 'boolean' } },
  });
  if (process.platform !== 'darwin')
    throw new Error('Markdown 桌面版需要 macOS。');
  await buildMarkdown(path.resolve(import.meta.dirname, '..'), {
    release: values.release ? true : undefined,
  });
}
