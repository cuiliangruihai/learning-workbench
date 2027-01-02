import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadLucideIconMap,
  lucideDirectImports,
  rewriteLucideNamedImports,
} from './vite-lucide-direct.mjs';

test('loadLucideIconMap 解析所有已安装 lucide-react 图标及别名', () => {
  const map = loadLucideIconMap();
  assert.ok(map.size > 1500, `expected >1500 icon exports, got ${map.size}`);
  // Standard icons and aliases used across web / ink-kit / quick-ink.
  assert.equal(map.get('Search'), 'lucide-react/dist/esm/icons/search.mjs');
  assert.equal(
    map.get('AlertTriangle'),
    'lucide-react/dist/esm/icons/triangle-exclamation-point.mjs',
  );
  assert.equal(
    map.get('BarChart3'),
    'lucide-react/dist/esm/icons/chart-column.mjs',
  );
  assert.equal(map.get('X'), 'lucide-react/dist/esm/icons/x.mjs');
});

test('rewriteLucideNamedImports 改写命名导入、别名、多行导入并保留类型与非图标导出', () => {
  const map = loadLucideIconMap();

  const single = rewriteLucideNamedImports(
    'import { Search, AlertTriangle as Warn, type LucideIcon } from "lucide-react";',
    map,
  );
  assert.equal(
    single,
    [
      'import Search from "lucide-react/dist/esm/icons/search.mjs";',
      'import Warn from "lucide-react/dist/esm/icons/triangle-exclamation-point.mjs";',
      'import { type LucideIcon } from "lucide-react";',
    ].join('\n'),
  );

  const multiline = rewriteLucideNamedImports(
    [
      'import {',
      '  // comment',
      '  Check,',
      '  Trash2,',
      "} from 'lucide-react';",
    ].join('\n'),
    map,
  );
  assert.equal(
    multiline,
    [
      "import Check from 'lucide-react/dist/esm/icons/check.mjs';",
      "import Trash2 from 'lucide-react/dist/esm/icons/trash.mjs';",
    ].join('\n'),
  );

  // Type-only import and non-icon exports remain untouched.
  assert.equal(
    rewriteLucideNamedImports(
      'import type { LucideIcon } from "lucide-react";',
      map,
    ),
    null,
  );
  assert.equal(
    rewriteLucideNamedImports(
      'import { createLucideIcon } from "lucide-react";',
      map,
    ),
    null,
  );
  // String literal containing import syntax is not at statement start -> untouched.
  assert.equal(
    rewriteLucideNamedImports(
      'const sample = `import { Search } from "lucide-react"`;',
      map,
    ),
    null,
  );
});

test('lucideDirectImports 插件跳过 node_modules 与非脚本文件', () => {
  const plugin = lucideDirectImports();
  plugin.buildStart();
  const sample = 'import { X } from "lucide-react";';
  assert.equal(plugin.transform(sample, '/repo/node_modules/pkg/a.js'), null);
  assert.equal(plugin.transform(sample, '/repo/web/src/app.css'), null);
  const transformed = plugin.transform(sample, '/repo/web/src/App.tsx?t=123');
  assert.equal(
    transformed?.code,
    'import X from "lucide-react/dist/esm/icons/x.mjs";',
  );
});
