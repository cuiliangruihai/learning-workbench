import { globSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';

const report = readFileSync('work/coverage/server.info', 'utf8');
const records = new Map();
for (const block of report.split(/^end_of_record\r?$/m)) {
  const source = /^SF:(.+)$/m.exec(block)?.[1];
  if (!source) continue;
  const file = relative('.', source).replaceAll('\\', '/');
  const counts = {};
  for (const [, key, value] of block.matchAll(
    /^(LF|LH|BRF|BRH|FNF|FNH):(\d+)$/gm,
  )) {
    counts[key] = Number(value);
  }
  records.set(file, counts);
}

// Node's LCOV reporter only lists loaded modules. Check against the source tree.
const core = [];
const practice = [];
for (const path of globSync('server/**/*.mjs', {
  exclude: ['**/*.test.mjs', 'server/testing/**'],
})) {
  const file = path.replaceAll('\\', '/');
  if (!records.has(file)) throw new Error('缺少覆盖率记录 ' + file);
  (file.startsWith('server/practice/') ? practice : core).push(file);
}

function verify(name, files, minBranches) {
  for (const [metric, found, hit, minimum] of [
    ['行', 'LF', 'LH', 90],
    ['分支', 'BRF', 'BRH', minBranches],
    ['函数', 'FNF', 'FNH', 85],
  ]) {
    let total = 0;
    let covered = 0;
    for (const file of files) {
      const { [found]: count, [hit]: hits } = records.get(file);
      if (
        !Number.isSafeInteger(count) ||
        !Number.isSafeInteger(hits) ||
        hits > count
      )
        throw new Error(`${file} 的${metric}覆盖率记录无效`);
      total += count;
      covered += hits;
    }
    if (!total) throw new Error(`${name} 缺少${metric}覆盖率数据`);
    const rate = (100 * covered) / total;
    console.log(
      `${name} ${metric}覆盖率 ${rate.toFixed(2)}%（要求 ≥ ${minimum}%）`,
    );
    if (rate < minimum) process.exitCode = 1;
  }
}

verify('服务端核心', core, 90);
verify('统一练习', practice, 75);
