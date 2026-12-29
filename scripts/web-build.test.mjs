import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

test('工作台打包保留全部 KaTeX 字体，每款只输出 WOFF2', async () => {
  const css = new URL(import.meta.resolve('katex/dist/katex.min.css'));
  const fonts = readdirSync(new URL('fonts/', css))
    .filter((name) => name.endsWith('.woff2'))
    .sort();
  assert.ok(fonts.length > 0);
  const { output } = await build({
    root: 'web',
    logLevel: 'silent',
    build: {
      write: false,
      assetsInlineLimit: 0,
      rolldownOptions: { input: fileURLToPath(css) },
    },
  });
  const assets = output.filter((file) =>
    file.fileName.startsWith('assets/KaTeX_'),
  );
  assert.deepEqual(assets.flatMap((asset) => asset.names).sort(), fonts);
  const styles = output.find((file) => file.fileName.endsWith('.css')).source;
  for (const asset of assets) assert.ok(styles.includes(asset.fileName));
});
