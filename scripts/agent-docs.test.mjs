import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkDocs } from './agent-docs.mjs';

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'workbench-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries({
    'package.json': JSON.stringify({ scripts: { check: '', test: '' } }),
    'web/package.json': JSON.stringify({ scripts: { dev: '' } }),
    'AGENTS.md': '[指南](docs/agents/guide.md)',
    'docs/agents/guide.md': '',
    ...files,
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  }
  return checkDocs(root);
}

test('现行文档与项目技能有入口，本地链接、源码和 npm 脚本可用', async () => {
  const errors = await checkDocs();
  assert.equal(errors.length, 0, errors.join('\n'));
});

test('按文档位置解析链接，支持中文锚点、重复标题、作用域工作区与技能的二级引用', async (t) => {
  const errors = await fixture(t, {
    'package.json': JSON.stringify({
      scripts: { check: '', test: '' },
      workspaces: ['web', 'apps/quick-ink'],
    }),
    'apps/quick-ink/package.json': JSON.stringify({
      name: '@workbench/quick-ink',
      scripts: { test: '' },
    }),
    'docs/agents/guide.md': [
      '[章节](../a%20b.md?plain=1#%E6%B5%8B%E8%AF%95)',
      '[后续](../a%20b.md#测试-1)',
      '[外部](https://example.org/a) `web/src/example.ts` `apps/quick-ink/src/App.tsx`',
      '~~~md',
      '[仅示例](absent.md) `npm run absent`',
      '~~~',
      '~~~sh',
      'MODE=test npm run --silent check && npm run dev -w web && npm run test -w @workbench/quick-ink',
      '~~~',
    ].join('\n'),
    'docs/a b.md': '# **测试**\n\n## 测试\n\n[回到开头](#测试)',
    'docs/history/myworld/old.md': '[归档](missing.md)',
    'web/src/example.ts': '',
    'apps/quick-ink/src/App.tsx': '',
    '.agents/skills/demo/SKILL.md': '[步骤](references/steps.md)',
    '.agents/skills/demo/references/steps.md': '`npm --silent run check`',
  });
  assert.deepEqual(errors, []);
});

test('一次列出坏链接、错误锚点、缺失源码和脚本的位置，忽略代码样例中的伪标题', async (t) => {
  const errors = await fixture(t, {
    'docs/agents/guide.md': [
      '[失效](broken.md)',
      '[标题](#示例)',
      '~~~md',
      '# 示例',
      '~~~',
      '`web/src/old.ts`',
      '[编码](bad%xx)',
      '`npm run removed`',
      '~~~sh',
      'npm test && npm run check -w web',
      'FLAG=1 npm run missing',
      '~~~',
    ].join('\n'),
  });
  assert.deepEqual(errors, [
    'docs/agents/guide.md:1 找不到链接目标 broken.md',
    'docs/agents/guide.md:2 找不到标题锚点 #示例',
    'docs/agents/guide.md:6 找不到源码 web/src/old.ts',
    'docs/agents/guide.md:7 链接编码无效 bad%xx',
    'docs/agents/guide.md:8 未定义 npm 脚本 removed（.）',
    'docs/agents/guide.md:10 未定义 npm 脚本 check（web）',
    'docs/agents/guide.md:11 未定义 npm 脚本 missing（.）',
  ]);
});

test('两篇文档互相引用也需要可达入口', async (t) => {
  const errors = await fixture(t, {
    'docs/a.md': '[下篇](b.md)',
    'docs/b.md': '[上篇](a.md)',
  });
  assert.equal(errors.length, 2);
  assert.match(errors.join('\n'), /docs\/a.md 没有来自/);
  assert.match(errors.join('\n'), /docs\/b.md 没有来自/);
});
