import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

async function sourceFiles(directory) {
  const sources = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sources.push(...(await sourceFiles(path)));
    else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) sources.push(path);
  }
  return sources;
}

const sources = ['eslint.config.mjs', 'playwright.config.mjs'];
for (const directory of ['server', 'scripts', 'e2e'])
  sources.push(...(await sourceFiles(directory)));
for (const file of sources)
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
console.log(`JavaScript 语法检查通过：${sources.length} 个文件。`);
