import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

function hasTarget(doc, link) {
  const [url, fragment] = link.split('#');
  const path = decodeURIComponent(url.split('?')[0]);
  const target = path ? resolve(dirname(doc), path) : doc;
  if (!existsSync(target)) return false;
  if (!fragment || !target.endsWith('.md')) return true;

  const anchor = decodeURIComponent(fragment);
  for (const [, title] of readFileSync(target, 'utf8').matchAll(
    /^#{1,6} +(.+)$/gm,
  )) {
    const slug = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-');
    if (slug === anchor) return true;
  }
  return false;
}

test('Agent 导航和项目技能引用的本地文件与 npm 命令仍可用', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const docs = [
    'AGENTS.md',
    ...globSync(['docs/agents/**/*.md', '.agents/skills/*/SKILL.md']),
  ];
  const errors = [];
  for (const doc of docs) {
    const lines = readFileSync(doc, 'utf8').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const location = `${doc}:${index + 1}`;
      // Markdown links are relative to the document. Inline source paths start at the repo root.
      for (const [, link] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(?:[a-z]+:|\/\/)/i.test(link)) continue;
        if (!hasTarget(doc, link))
          errors.push(`${location} 找不到链接目标 ${link}`);
      }
      for (const [, code] of line.matchAll(/`([^`]+)`/g)) {
        const command = /^npm (?:--silent )?run ([\w:.-]+)/.exec(code);
        if (command && !Object.hasOwn(scripts, command[1]))
          errors.push(`${location} 未定义 npm 脚本 ${command[1]}`);
        if (
          /^(?:web|server|scripts|crates|src-tauri|e2e)\/[\w./-]+$/.test(
            code,
          ) &&
          !existsSync(code)
        )
          errors.push(`${location} 找不到源码 ${code}`);
      }
    }
  }
  assert.equal(errors.length, 0, errors.join('\n'));
});
