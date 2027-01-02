import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { docScope } from './agent-docs.mjs';
import { createReport } from './test-report.mjs';
import {
  changedPaths,
  changesSince,
  fingerprints,
  readSnapshot,
  saveSnapshot,
} from './changes.mjs';

function options() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      base: { type: 'string' },
      snapshot: { type: 'boolean' },
      since: { type: 'string' },
      file: { type: 'string', multiple: true },
      json: { type: 'boolean' },
      report: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
  });

  if (values.json && values.report)
    throw new Error('--json 只预览，不能与 --report 同时使用。');
  if (values.snapshot && Object.keys(values).length !== 1)
    throw new Error('记录任务快照时，--snapshot 需要单独使用。');
  if (values.since !== undefined && (values.file || values.base !== undefined))
    throw new Error('--since 不能与 --file 或 --base 同时使用。');
  if (values.file && values.base !== undefined)
    throw new Error('--file 和 --base 不能同时使用。');
  return values;
}

function selectedFiles(paths) {
  const files = new Set();
  for (const input of paths) {
    const path = relative(process.cwd(), input);
    if (
      !path ||
      path === '..' ||
      path.startsWith('..' + sep) ||
      isAbsolute(path) ||
      !statSync(path, { throwIfNoEntry: false })?.isFile()
    ) {
      throw new Error('--file 需要仓库内已有的文件，收到 ' + input);
    }
    files.add(path.split(sep).join('/'));
  }
  return [...files].sort();
}

async function relatedTests(files) {
  if (files.includes('web/tests/setup.ts')) return [];
  if (files.every((file) => /^web\/.+\.test\.tsx?$/.test(file)))
    return files.map((file) => file.slice('web/'.length));

  const { createVitest } = await import('vitest/node');
  const root = resolve('web');
  const ctx = await createVitest('test', {
    root,
    watch: false,
    related: files.map((path) => resolve(path)),
  });
  try {
    const specs = await ctx.getRelevantTestSpecifications();
    return specs.map((spec) => relative(root, spec.moduleId)).sort();
  } finally {
    await ctx.close();
  }
}

async function plan(files) {
  const mutation = JSON.parse(readFileSync('stryker.config.json', 'utf8'));
  const tasks = new Set();
  const web = [];
  const specs = [];
  const nodeTests = [];
  for (const path of files) {
    const scope = docScope(path);
    if (scope === 'archive') continue;
    if (scope === 'current') {
      tasks.add('check:docs');
      if (path === 'docs/analytics.md') tasks.add('audit:analytics');
      continue;
    }
    if (!existsSync(path)) throw new Error('文件已删除或重命名 ' + path);
    if (path === 'scripts/analytics-audit.mjs') {
      tasks.add('audit:analytics');
    } else if (
      [
        'scripts/check.mjs',
        'scripts/test-markdown.mjs',
        'scripts/test-tablet.mjs',
      ].includes(path)
    ) {
      tasks.add('check:syntax');
    } else if (path === 'scripts/typecheck.mjs') {
      tasks.add('typecheck');
      tasks.add('test:infra');
    } else if (path === 'scripts/format-check.mjs') {
      tasks.add('format:check');
      tasks.add('test:infra');
    } else if (path === 'scripts/run-e2e.mjs') {
      tasks.add('test:infra');
      tasks.add('test:e2e');
    } else if (path === 'scripts/run-mutation.mjs') {
      tasks.add('test:infra');
      tasks.add('test:mutation');
    } else if (path === 'scripts/test-ipc.mjs') {
      tasks.add('test:ipc');
    } else if (path === 'scripts/vite-lucide-direct.mjs') {
      tasks.add('test:infra');
      tasks.add('test:web');
      tasks.add('test:quick-ink');
      tasks.add('test:e2e');
    } else if (path === 'scripts/check-all.mjs') {
      tasks.add('check');
    } else if (/^(scripts|server)\/[\w.-]+\.test\.mjs$/.test(path)) {
      nodeTests.push(path);
    } else if (
      /^scripts\/[^/]+\.test\.mjs$/.test(path) ||
      [
        'scripts/agent-docs.mjs',
        'scripts/build-app-icons.mjs',
        'scripts/build-desktop.mjs',
        'scripts/build-frontend.mjs',
        'scripts/build-markdown.mjs',
        'scripts/build-quick-ink.mjs',
        'scripts/build-webview-app.mjs',
        'scripts/changes.mjs',
        'scripts/ci-scope.mjs',
        'scripts/coverage-changed.mjs',
        'scripts/fixtures/sandbox.mjs',
        'scripts/illustration-examples.mjs',
        'scripts/merge-patches.mjs',
        'scripts/start-workbench.mjs',
        'scripts/sync-cloud.mjs',
        'scripts/test-changed.mjs',
        'scripts/test-report.mjs',
        'scripts/verify-mutation.mjs',
        'scripts/verify-server-coverage.mjs',
        'scripts/workbench-mcp.mjs',
      ].includes(path)
    ) {
      tasks.add('test:infra');
    } else if (
      path.startsWith('packages/ink-kit/native/') ||
      path.startsWith('apps/quick-ink/tests/')
    ) {
      tasks.add('test:server');
    } else if (path.startsWith('packages/ink-kit/src/')) {
      web.push(path);
      tasks.add('test:quick-ink');
      tasks.add('test:e2e');
    } else if (
      /^apps\/quick-ink\/(?:src\/|index\.html$|vite\.config\.ts$|vitest\.config\.ts$)/.test(
        path,
      )
    ) {
      tasks.add('test:quick-ink');
    } else if (
      path === 'web/vitest.config.ts' ||
      path === 'scripts/web-coverage.mjs'
    ) {
      tasks.add('coverage:web');
      if (path === 'scripts/web-coverage.mjs') tasks.add('test:infra');
    } else if (/^web\/(src|tests)\//.test(path)) {
      web.push(path);
      if (path === 'web/tests/desktop-commands.json') tasks.add('test:rust');
      if (path.startsWith('web/src/') && !/\.test\.tsx?$/.test(path))
        tasks.add('test:e2e');
    } else if (path.startsWith('server/')) {
      tasks.add('test:server');
      if (!path.endsWith('.test.mjs')) tasks.add('test:e2e');
      if (mutation.mutate.includes(path)) tasks.add('test:mutation');
    } else if (/^e2e\/[\w-]+\.spec\.mjs$/.test(path)) {
      // Playwright treats file arguments as regular expressions. Keep unusual
      // names and shared fixtures on the full-suite path below.
      specs.push(path);
    } else if (
      /^(e2e\/|playwright\.config\.mjs$|web\/(public\/|index\.html$))/.test(
        path,
      )
    ) {
      tasks.add('test:e2e');
    } else if (/^(crates\/|src-tauri\/|Cargo\.(toml|lock)$)/.test(path)) {
      tasks.add('test:rust');
    } else {
      throw new Error('共享配置或未知文件 ' + path);
    }
  }

  const commands = [];
  const npm = (...args) => commands.push(['npm', 'run', ...args]);
  if (
    tasks.has('test:infra') ||
    tasks.has('check') ||
    nodeTests.includes('scripts/agent-docs.test.mjs')
  )
    tasks.delete('check:docs');
  const fullCheck = tasks.delete('check');
  const webCoverage = tasks.delete('coverage:web');
  if (fullCheck) {
    if (webCoverage) npm('check', '--', '--coverage');
    else npm('check');
    for (const task of [
      'check:syntax',
      'audit:analytics',
      'format:check',
      'typecheck',
      'test:infra',
      'test:quick-ink',
      'test:server',
      'test:web',
    ])
      tasks.delete(task);
  } else if (webCoverage) {
    npm('coverage:web');
    tasks.delete('test:web');
  } else if (web.length && !tasks.has('test:web')) {
    const tests = await relatedTests(web);
    if (!tests.length) {
      npm('test:web');
    } else {
      npm('test:web', '--', ...tests);
    }
  }
  for (const task of tasks) npm(task);
  const selected = nodeTests.filter(
    (path) =>
      !tasks.has(path.startsWith('server/') ? 'test:server' : 'test:infra'),
  );
  if (!fullCheck && selected.length)
    commands.push(['node', '--test', '--test-reporter=spec', ...selected]);
  if (specs.length && !tasks.has('test:e2e')) npm('test:e2e', '--', ...specs);
  return commands;
}

async function main(values) {
  if (values.help) {
    console.log(`用法  npm run --silent test:changed -- [范围] [输出]
  --snapshot       编辑前单独使用，保存工作区指纹并打印编号
  --since 编号     比较快照之后的文件变化
  --file 路径      只按指定文件选测，可重复
  --base Git引用   从共同祖先比较，默认 HEAD
  --dry-run        只预览，省略时默认执行
  --json           只输出 JSON 计划，不执行
  --report         输出文档引用和 JSON 自验报告，可加 --dry-run 预览
范围参数互斥。示例  npm run --silent test:changed -- --file AGENTS.md --report --dry-run`);
    return;
  }
  if (values.snapshot) {
    console.log(saveSnapshot());
    return;
  }
  const { since, 'dry-run': dryRun } = values;
  const base =
    values.file || since !== undefined ? null : (values.base ?? 'HEAD');
  let files = values.file ? selectedFiles(values.file) : [];
  let changes;
  let current;
  if (since !== undefined) {
    try {
      const before = readSnapshot(since);
      current = fingerprints();
      files = changedPaths(before, current);
      changes = {
        added: files.filter((path) => !before.has(path)),
        modified: files.filter((path) => before.has(path) && current.has(path)),
        deleted: files.filter((path) => !current.has(path)),
      };
    } catch (error) {
      throw new Error('无法比较任务快照：' + error.message, { cause: error });
    }
  }
  const inspect = () => fingerprints(values.file ? files : undefined);
  if (values.report && !dryRun) current ??= inspect();
  let fallback = null;
  let commands;
  try {
    if (base !== null) {
      const { changed, untracked } = changesSince(base);
      files = [...new Set([...changed, ...untracked])].sort();
    }
    commands = await plan(files);
  } catch (error) {
    fallback = error.message;
    commands = [['npm', 'run', 'check:all']];
  }

  const selection = { base, since, changes, files, commands, fallback };
  const hasExclusive = commands.some(
    (cmd) =>
      cmd[0] === 'npm' &&
      cmd[1] === 'run' &&
      (cmd[2] === 'check' || cmd[2] === 'check:all'),
  );
  const concurrency = hasExclusive
    ? 1
    : Math.min(3, Math.max(1, Math.floor(availableParallelism() / 3)));
  if (values.report) {
    const report = await createReport(selection, {
      dryRun,
      current,
      inspect,
      concurrency,
    });
    console.log(JSON.stringify(report));
    if (report.status === 'failed' || report.status === 'stale')
      process.exitCode = 1;
  } else if (values.json) {
    console.log(JSON.stringify(selection));
  } else {
    if (since) console.log('相对任务快照的变更：', ...files);
    else if (base === null) console.log('仅按指定文件选测：', ...files);
    else
      console.log(
        `相对 ${base} 共 ${files.length} 个变更文件（含未跟踪文件）。`,
      );
    if (fallback) console.warn(`${fallback}，改为完整检查。`);
    await run(commands, dryRun, concurrency);
  }
}

async function run(commands, dryRun, concurrency = 1) {
  if (!commands.length) {
    console.log('无代码变更，跳过测试。');
    return;
  }
  for (const [program, ...args] of commands) console.log(program, ...args);
  if (dryRun) return;
  if (concurrency <= 1 || commands.length === 1) {
    for (const [program, ...args] of commands) {
      const child = spawn(program, args, { stdio: 'inherit' });
      const [status] = await once(child, 'close');
      if (status !== 0) {
        process.exitCode = status ?? 1;
        break;
      }
    }
    return;
  }
  const queue = commands.slice();
  async function worker() {
    while (queue.length) {
      const [program, ...args] = queue.shift();
      const child = spawn(program, args, { stdio: 'inherit' });
      const [status] = await once(child, 'close');
      if (status !== 0) process.exitCode = status ?? 1;
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, commands.length) }, worker),
  );
}

try {
  await main(options());
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
