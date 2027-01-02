import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { basename } from 'node:path';
import { build } from 'vite';

const katexCss = new URL(import.meta.resolve('katex/dist/katex.min.css'));
const katexFonts = readdirSync(new URL('fonts/', katexCss))
  .filter((name) => name.endsWith('.woff2'))
  .sort();

test(
  'production 与 markdown 打包入口、隔离与 KaTeX WOFF2 校验',
  { concurrency: true },
  async (t) => {
    assert.ok(katexFonts.length > 0);
    await Promise.all(
      ['production', 'markdown'].map((mode) =>
        t.test(
          `${mode} 打包只包含目标入口，保留全部 KaTeX 字体且每款只输出 WOFF2`,
          async () => {
            const { output } = await build({
              root: 'web',
              mode,
              logLevel: 'silent',
              build: {
                write: false,
                assetsInlineLimit: 0,
                reportCompressedSize: false,
              },
            });
            const entries = output
              .map((file) => file.fileName)
              .filter((name) => name.endsWith('.html'))
              .sort();
            assert.deepEqual(
              entries,
              mode === 'markdown'
                ? ['editor.html']
                : ['editor.html', 'index.html', 'terminal.html'],
            );
            // The terminal renderer must stay out of the workbench and editor entry points.
            for (const page of entries) {
              const html = output.find((file) => file.fileName === page).source;
              assert.equal(
                /assets\/terminal-[\w-]+\.js/.test(html),
                page === 'terminal.html',
              );
            }
            if (mode === 'markdown') {
              assert.ok(
                !output.some((file) =>
                  /^assets\/(App|PracticeView|EnglishWorkspaceView)-/.test(
                    file.fileName,
                  ),
                ),
              );
            }
            const assets = output.filter((file) =>
              file.fileName.startsWith('assets/KaTeX_'),
            );
            assert.deepEqual(
              assets.flatMap((asset) => asset.names).sort(),
              katexFonts,
            );
            const styles = output.find(
              (file) =>
                file.fileName.endsWith('.css') &&
                file.source.includes('font-family:KaTeX_'),
            )?.source;
            assert.ok(styles);
            for (const asset of assets) {
              const expected =
                mode === 'markdown'
                  ? './' + basename(asset.fileName)
                  : '/' + asset.fileName;
              assert.ok(styles.includes(expected), expected);
            }
          },
        ),
      ),
    );
  },
);
