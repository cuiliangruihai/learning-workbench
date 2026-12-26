import { readFile } from 'node:fs/promises';

const config = JSON.parse(await readFile('stryker.config.json', 'utf8'));

// Stryker credits timeouts as detected. Require an actual test verdict here.
const report = JSON.parse(await readFile(config.jsonReporter.fileName, 'utf8'));
for (const path of config.mutate) {
  const mutants = report.files[path]?.mutants;
  if (!mutants?.length) throw new Error(`缺少变异结果，请检查 ${path}`);
  const killed = mutants.filter(({ status }) => status === 'Killed').length;
  const score = (100 * killed) / mutants.length;
  if (score < config.thresholds.break) {
    console.error(
      `${path} 变异得分 ${score.toFixed(2)}% 低于 ${config.thresholds.break}%`,
    );
    process.exitCode = 1;
  }
  for (const { status, location } of mutants) {
    if (status === 'Killed' || status === 'Survived') continue;
    console.error(
      `${path}:${location.start.line} 未得到有效测试结果（${status}）`,
    );
    process.exitCode = 1;
  }
}
