import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
} from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { relatedDocs } from './agent-docs.mjs';
import { changedPaths } from './changes.mjs';

function tail(fd) {
  const size = fstatSync(fd).size;
  const buffer = Buffer.alloc(Math.min(size, 4096));
  readSync(fd, buffer, 0, buffer.length, size - buffer.length);
  return stripVTControlCharacters(buffer.toString('utf8')).trim();
}

async function check(command, log) {
  const [program, ...args] = command;
  const fd = openSync(log, 'wx+', 0o600);
  try {
    const start = performance.now();
    const child = spawn(program, args, {
      stdio: ['ignore', fd, fd],
    });
    const [status, signal, error] = await once(child, 'close').catch(
      (error) => [null, null, error],
    );
    return {
      command,
      exitCode: status,
      signal,
      durationMs: Math.round(performance.now() - start),
      log,
      tail: status === 0 ? undefined : (error?.message ?? tail(fd)),
    };
  } finally {
    closeSync(fd);
  }
}

async function collectReferences(report) {
  try {
    report.references = await relatedDocs(report.files);
  } catch (error) {
    // Navigation must not prevent checks from diagnosing a broken workspace.
    report.referenceError = error.message;
  }
}

export async function createReport(
  selection,
  { dryRun, current, inspect, concurrency = 1 },
) {
  const { commands } = selection;
  const report = {
    ...selection,
    references: {},
    status: dryRun ? 'planned' : 'skipped',
    results: [],
  };
  if (dryRun || !commands.length) {
    await collectReferences(report);
    return report;
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error('并发数需要正整数。');
  mkdirSync('work/agent', { recursive: true });
  const dir = mkdtempSync('work/agent/run-');
  // Keep stage names and log numbers aligned with the plan, even if a later
  // command finishes first. Only callers with independent stages opt in.
  const queue = commands.entries();
  async function worker() {
    for (const [index, command] of queue) {
      report.results[index] = await check(
        command,
        dir + '/' + (index + 1) + '.log',
      );
    }
  }
  const length = Math.min(concurrency, commands.length);
  await Promise.all([
    collectReferences(report),
    ...Array.from({ length }, worker),
  ]);
  const changed = changedPaths(current, inspect());
  if (changed.length) report.changedDuringRun = changed;
  report.status = report.results.some((result) => result.exitCode !== 0)
    ? 'failed'
    : changed.length
      ? 'stale'
      : 'passed';
  return report;
}
