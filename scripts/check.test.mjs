import assert from 'node:assert/strict';
import test from 'node:test';
import { sandbox } from './fixtures/sandbox.mjs';

test('语法检查只解析模块，保留脚本类型和所有失败文件的行号', (t) => {
  const { mkdir, write, run } = sandbox(t);
  for (const dir of ['server', 'scripts/sub', 'e2e']) mkdir(dir);
  write('eslint.config.mjs', "import './missing.mjs';");
  write('playwright.config.mjs', "throw new Error('do not execute');");
  write('server/example.mjs', 'const x = await 1; export { x };');
  write('scripts/sub/tool.cjs', 'return 1;');
  write('e2e/example.js', 'const x = 2;');
  const valid = run('check');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /5 个文件/);

  write('scripts/sub/tool.cjs', 'export const x = 1;');
  write('server/example.mjs', 'const x = 1;\nconst x = 2;');
  write('e2e/example.js', 'const x = ;');
  const invalid = run('check');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /scripts\/sub\/tool\.cjs:1/);
  assert.match(invalid.stderr, /server\/example\.mjs:2/);
  assert.match(invalid.stderr, /e2e\/example\.js:1/);
});
