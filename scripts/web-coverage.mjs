import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

// Vitest clears its report directory before collecting per-file V8 data.
// Keep each run separate until it has finished writing both reports.
export function stageWebCoverage(output) {
  mkdirSync(dirname(output), { recursive: true });
  const directory = mkdtempSync(output + '-');
  const previous = directory + '.previous';
  function finish() {
    if (
      !existsSync(join(directory, 'lcov.info')) ||
      !existsSync(join(directory, 'coverage-summary.json'))
    ) {
      rmSync(directory, { recursive: true, force: true });
      return;
    }
    try {
      renameSync(output, previous);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      renameSync(directory, output);
    } catch (error) {
      // Another run may have published a complete directory between renames.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) {
        if (existsSync(previous)) renameSync(previous, output);
        throw error;
      }
      rmSync(directory, { recursive: true, force: true });
    }
    rmSync(previous, { recursive: true, force: true });
  }
  return { directory, finish };
}
