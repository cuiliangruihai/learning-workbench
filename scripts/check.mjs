import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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

const queue = sources.slice();
const failures = [];
const concurrency = Math.min(8, Math.max(1, availableParallelism()));

async function worker() {
  while (queue.length) {
    const file = queue.shift();
    try {
      await execFileAsync(process.execPath, ['--check', file]);
    } catch (error) {
      failures.push({ file, message: error.stderr || error.message });
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, worker));
if (failures.length) {
  for (const { file, message } of failures) {
    console.error(`语法检查失败：${file}\n${message}`);
  }
  process.exitCode = 1;
} else {
  console.log(`JavaScript 语法检查通过：${sources.length} 个文件。`);
}
