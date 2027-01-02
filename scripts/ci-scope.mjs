import { git } from './changes.mjs';

const nativeServerFiles = new Set([
  'server/swift-service.mjs',
  'server/english/handwriting-ocr.mjs',
  'server/practice/mac-tablet-mapper.mjs',
  'server/handwriting-ocr.test.mjs',
  'server/tablet-native.test.mjs',
  'server/testing/tablet-replay.swift',
]);

const full = {
  code: true,
  browser: true,
  contracts: true,
  rust: true,
  native: true,
};

function select(files) {
  const scope = {
    code: false,
    browser: false,
    contracts: false,
    rust: false,
    native: false,
  };
  for (const path of files) {
    if (/^(?:[^/]+|(?:docs|\.agents\/skills)\/.+)\.md$/.test(path)) continue;
    if (/^(crates\/|src-tauri\/|Cargo\.(toml|lock)$)/.test(path)) {
      scope.rust = true;
    } else if (path === 'web/tests/desktop-commands.json') {
      scope.code = scope.rust = true;
    } else if (
      path.startsWith('packages/ink-kit/native/') ||
      path.startsWith('apps/quick-ink/tests/')
    ) {
      scope.code = scope.native = true;
    } else if (
      path.startsWith('apps/quick-ink/macos/') ||
      path.startsWith('apps/markdown/') ||
      path.startsWith('packages/mac-webview/')
    ) {
      scope.native = true;
    } else if (path.startsWith('packages/ink-kit/src/')) {
      scope.code = scope.browser = true;
    } else if (
      /^apps\/quick-ink\/(?:src\/|index\.html$|vite\.config\.ts$|vitest\.config\.ts$|tsconfig\.json$)/.test(
        path,
      )
    ) {
      scope.code = true;
    } else if (
      /^web\/tests\//.test(path) ||
      /^web\/src\/.+\.test\.tsx?$/.test(path)
    ) {
      scope.code = true;
    } else if (
      /^(web\/(src\/|public\/|index\.html$)|e2e\/|playwright\.config\.mjs$)/.test(
        path,
      )
    ) {
      scope.code = scope.browser = true;
    } else if (
      path === 'scripts/typecheck.mjs' ||
      path === 'scripts/format-check.mjs'
    ) {
      scope.code = true;
    } else if (path === 'scripts/run-e2e.mjs') {
      scope.code = scope.browser = true;
    } else if (path === 'scripts/run-mutation.mjs') {
      scope.code = scope.contracts = true;
    } else if (path === 'scripts/vite-lucide-direct.mjs') {
      scope.code = scope.browser = scope.native = true;
    } else if (path === 'scripts/test-ipc.mjs') {
      scope.code = scope.rust = true;
    } else if (path === 'scripts/build-desktop.mjs') {
      scope.code = scope.rust = true;
    } else if (
      [
        'scripts/build-app-icons.mjs',
        'scripts/build-quick-ink.mjs',
        'scripts/build-webview-app.mjs',
        'scripts/build-markdown.mjs',
        'scripts/test-markdown.mjs',
      ].includes(path)
    ) {
      scope.code = scope.native = true;
    } else if (path.startsWith('server/')) {
      scope.code = scope.contracts = true;
      if (!path.endsWith('.test.mjs')) scope.browser = true;
      if (nativeServerFiles.has(path)) scope.native = true;
    } else {
      // Shared inputs (including npm locks and the workflow itself) require every gate.
      return full;
    }
  }
  return scope;
}

function plan(base) {
  if (!base) return full;
  try {
    git('merge-base', '--is-ancestor', base, 'HEAD');
    // Compare committed trees only. Renames must include the old path too.
    const files = git(
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      base,
      'HEAD',
      '--',
    )
      .split('\0')
      .filter(Boolean);
    return select(files);
  } catch {
    console.warn('无法确认 CI 比较基准，运行全部检查。');
    return full;
  }
}

for (const [name, enabled] of Object.entries(plan(process.argv[2]))) {
  console.log(`${name}=${enabled}`);
}
