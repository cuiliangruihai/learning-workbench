import { spawnSync } from 'node:child_process';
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

function check(command, log) {
  const [program, ...args] = command;
  const fd = openSync(log, 'wx+', 0o600);
  try {
    const start = performance.now();
    const { status, signal, error } = spawnSync(program, args, {
      stdio: ['ignore', fd, fd],
    });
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

export async function createReport(selection, { dryRun, current, inspect }) {
  const { commands, files } = selection;
  const report = {
    ...selection,
    references: {},
    status: dryRun ? 'planned' : 'skipped',
    results: [],
  };
  try {
    report.references = await relatedDocs(files);
  } catch (error) {
    // Navigation must not prevent checks from diagnosing a broken workspace.
    report.referenceError = error.message;
  }
  if (dryRun || !commands.length) return report;
  mkdirSync('work/agent', { recursive: true });
  const dir = mkdtempSync('work/agent/run-');
  report.results = commands.map((command, index) =>
    check(command, dir + '/' + (index + 1) + '.log'),
  );
  const changed = changedPaths(current, inspect());
  if (changed.length) report.changedDuringRun = changed;
  report.status = report.results.some((result) => result.exitCode !== 0)
    ? 'failed'
    : changed.length
      ? 'stale'
      : 'passed';
  return report;
}
