import { changesSince, git } from './changes.mjs';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'HEAD' },
    rust: { type: 'boolean' },
  },
});

const { base, untracked, changed } = changesSince(values.base);

function addedLines(path) {
  if (untracked.has(path)) return () => true;
  if (!changed.has(path)) return () => false;
  const diff = git(
    'diff',
    '--unified=0',
    '--no-ext-diff',
    '--no-renames',
    base,
    '--',
    path,
  );
  const added = new Set();
  for (const [, start, count = '1'] of diff.matchAll(
    /^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm,
  )) {
    for (let i = 0; i < Number(count); i++) added.add(Number(start) + i);
  }
  return (line) => added.has(line);
}

function summarize(name, report, root = '.') {
  const lcov = readFileSync('work/coverage/' + report, 'utf8');
  let lines = 0,
    hits = 0,
    changedLines = 0,
    changedHits = 0;
  let isAdded;
  for (const row of lcov.split(/\r?\n/)) {
    if (row.startsWith('SF:')) {
      const path = relative(process.cwd(), resolve(root, row.slice(3)));
      isAdded = addedLines(path);
    } else if (row.startsWith('LF:')) {
      lines += Number(row.slice(3));
    } else if (row.startsWith('LH:')) {
      hits += Number(row.slice(3));
    } else if (row.startsWith('DA:')) {
      const [line, count] = row.slice(3).split(',').map(Number);
      if (!Number.isInteger(line) || !Number.isFinite(count))
        throw new Error('无效覆盖率记录 ' + row);
      const hit = Number(count > 0);
      if (isAdded(line)) {
        changedLines++;
        changedHits += hit;
      }
    }
  }
  if (!lines || !Number.isInteger(hits) || hits > lines)
    throw new Error('未找到行覆盖率记录 ' + report);
  const ratio = (n, total) =>
    total ? `${((100 * n) / total).toFixed(2)}% (${n}/${total})` : '无变更行';
  console.log(
    `| ${name} | ${ratio(hits, lines)} | ${ratio(changedHits, changedLines)} |`,
  );
}

console.log('| 范围 | 行覆盖率 | 新增和修改行覆盖率 |');
console.log('| --- | ---: | ---: |');
if (values.rust) summarize('Rust', 'rust.info');
else {
  summarize('Node', 'server.info');
  summarize('Web', 'web/lcov.info', 'web');
}
