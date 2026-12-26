import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { changesSince } from './changes.mjs';

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    file: { type: 'string', multiple: true },
    json: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
  },
});

function selectedFiles(paths) {
  if (values.base !== undefined) {
    console.error('--file 和 --base 不能同时使用。');
    process.exit(1);
  }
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
      console.error('--file 需要仓库内已有的文件，收到 ' + input);
      process.exit(1);
    }
    files.add(path.split(sep).join('/'));
  }
  return [...files].sort();
}

async function relatedTests(files) {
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
  for (const path of files) {
    if (
      path === 'AGENTS.md' ||
      /^docs\/agents\/.*\.md$/.test(path) ||
      /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(path)
    ) {
      tasks.add('test:infra');
      continue;
    }
    if (/^(docs\/.*|[^/]+)\.md$/.test(path)) {
      if (path === 'docs/analytics.md') tasks.add('audit:analytics');
      continue;
    }
    if (!existsSync(path)) throw new Error('文件已删除或重命名 ' + path);
    if (path === 'scripts/analytics-audit.mjs') {
      tasks.add('audit:analytics');
    } else if (
      /^scripts\/[^/]+\.test\.mjs$/.test(path) ||
      [
        'scripts/changes.mjs',
        'scripts/coverage-changed.mjs',
        'scripts/test-changed.mjs',
        'scripts/verify-mutation.mjs',
      ].includes(path)
    ) {
      tasks.add('test:infra');
    } else if (/^web\/(src|tests)\//.test(path)) {
      web.push(path);
      if (path === 'web/tests/desktop-commands.json') tasks.add('test:rust');
      if (path.startsWith('web/src/') && !/\.test\.tsx?$/.test(path))
        tasks.add('test:e2e');
    } else if (path.startsWith('server/')) {
      tasks.add('test:server');
      if (!path.endsWith('.test.mjs')) tasks.add('test:e2e');
      if (mutation.mutate.includes(path)) tasks.add('test:mutation');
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
  if (web.length) {
    const tests = await relatedTests(web);
    if (!tests.length || web.includes('web/tests/setup.ts')) {
      commands.push(['test:web']);
    } else {
      commands.push(['test:web', '--', ...tests]);
    }
  }
  for (const task of tasks) commands.push([task]);
  return commands.map((args) => ['npm', 'run', ...args]);
}

const base = values.file ? null : (values.base ?? 'HEAD');
let files = values.file ? selectedFiles(values.file) : [];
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

if (values.json) {
  console.log(JSON.stringify({ base, files, commands, fallback }));
} else {
  if (base === null) console.log('仅按指定文件选测：', ...files);
  else
    console.log(`相对 ${base} 共 ${files.length} 个变更文件（含未跟踪文件）。`);
  if (fallback) console.warn(`${fallback}，改为完整检查。`);
  run(commands);
}

function run(commands) {
  if (!commands.length) console.log('无代码变更，跳过测试。');
  for (const [program, ...args] of commands) {
    console.log(program, ...args);
    if (values['dry-run']) continue;
    const result = spawnSync(program, args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
