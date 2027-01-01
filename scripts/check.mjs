import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { isMainThread, Worker } from 'node:worker_threads';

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

function needsCli(file) {
  // Only .mjs is unconditionally ESM. Parse each module separately without
  // linking or evaluating it. Let node --check produce file/line diagnostics.
  if (!file.endsWith('.mjs') || !vm.SourceTextModule) return true;
  try {
    new vm.SourceTextModule(readFileSync(file, 'utf8'), { identifier: file });
    return false;
  } catch {
    return true;
  }
}

// Enable the VM parser only in this worker. Older or flag-free runtimes
// can still check every file with the ordinary CLI.
if (
  isMainThread &&
  !vm.SourceTextModule &&
  process.allowedNodeEnvironmentFlags.has('--experimental-vm-modules')
) {
  const parser = new Worker(import.meta.filename, {
    execArgv: [
      '--experimental-vm-modules',
      '--disable-warning=ExperimentalWarning',
    ],
  });
  const [code] = await once(parser, 'exit');
  process.exitCode = code;
} else {
  const sources = ['eslint.config.mjs', 'playwright.config.mjs'];
  for (const directory of ['server', 'scripts', 'e2e'])
    sources.push(...(await sourceFiles(directory)));

  const queue = sources.filter(needsCli);
  const concurrency = Math.min(queue.length, 8, availableParallelism());
  async function worker() {
    while (queue.length) {
      const file = queue.shift();
      try {
        await execFileAsync(process.execPath, ['--check', file]);
      } catch (error) {
        console.error(
          `语法检查失败：${file}\n${error.stderr || error.message}`,
        );
        process.exitCode = 1;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  if (!process.exitCode)
    console.log(`JavaScript 语法检查通过：${sources.length} 个文件。`);
}
