import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, matchesGlob, relative, resolve, sep } from 'node:path';

const patterns = ['*.md', 'docs/**/*.md', '.agents/skills/**/*.md'];
const archive = 'docs/history/**';

export function docScope(path) {
  if (!patterns.some((pattern) => matchesGlob(path, pattern))) return null;
  return matchesGlob(path, archive) ? 'archive' : 'current';
}

function* walk(node) {
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
}

function headingIds(nodes) {
  const ids = new Set();
  for (const node of nodes) {
    if (node.type !== 'heading') continue;
    const title = [...walk(node)]
      .filter((part) => part.type === 'text' || part.type === 'inlineCode')
      .map((part) => part.value)
      .join('');
    const slug = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-');
    let id = slug;
    for (let suffix = 1; ids.has(id); suffix++) id = `${slug}-${suffix}`;
    ids.add(id);
  }
  return ids;
}

function localLink(url, file) {
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) return;
  const [href, fragment = ''] = url.split(/#(.*)/);
  try {
    const path = decodeURIComponent(href.split('?')[0]);
    return {
      target: path ? resolve(dirname(file), path) : file,
      anchor: decodeURIComponent(fragment),
    };
  } catch {
    return null;
  }
}

function checkLink(url, file, root, docs, at, errors) {
  const link = localLink(url, file);
  if (link === undefined) return;
  if (link === null) {
    errors.push(`${at} 链接编码无效 ${url}`);
    return;
  }
  const { target, anchor } = link;
  if (
    target !== root &&
    (!target.startsWith(root + sep) || !existsSync(target))
  ) {
    errors.push(`${at} 找不到链接目标 ${url}`);
    return;
  }
  const destination = docs.get(target);
  if (!destination) return;
  docs.get(file).links.push(target);
  if (anchor && !destination.ids.has(anchor))
    errors.push(`${at} 找不到标题锚点 ${url}`);
}

function* commands(node) {
  if (node.type === 'inlineCode') {
    yield [node.position.start.line, node.value];
  } else if (node.type === 'code' && /^(sh|shell|bash|zsh)$/.test(node.lang)) {
    for (const [i, line] of node.value.split('\n').entries()) {
      yield [node.position.start.line + 1 + i, line];
    }
  }
}

function checkCommands(node, doc, scripts, errors) {
  for (const [line, code] of commands(node)) {
    for (const cmd of code.split(/\s+#|^#/)[0].split(/&&|\|\||;/)) {
      const args = cmd.split(/\s+--\s+/)[0];
      const workspaceFlag = /\s+(?:-w|--workspace)(?:=|\s+)([@\w./-]+)/;
      const workspace = workspaceFlag.exec(args)?.[1] ?? '.';
      const match = /(?:^|\s)npm\s+(?:run\s+([\w:.-]+)|(start|test)\b)/.exec(
        args.replace(workspaceFlag, '').replace(/\s+--silent\b/g, ''),
      );
      if (!match) continue;
      const name = match[1] ?? match[2];
      if (!Object.hasOwn(scripts.get(workspace) ?? {}, name))
        errors.push(`${doc}:${line} 未定义 npm 脚本 ${name}（${workspace}）`);
    }
  }
}

function checkNavigation(root, docs, errors) {
  const entry = resolve(root, 'AGENTS.md');
  if (!docs.has(entry)) errors.push('缺少导航入口 AGENTS.md');
  const reachable = new Set([entry, resolve(root, 'README.md')]);
  for (const file of docs.keys())
    if (matchesGlob(relative(root, file), '.agents/skills/*/SKILL.md'))
      reachable.add(file);
  // Set traversal visits newly added links once, including in cyclic guides.
  for (const file of reachable) {
    for (const link of docs.get(file)?.links ?? []) reachable.add(link);
  }
  for (const file of docs.keys()) {
    if (dirname(file) !== root && !reachable.has(file))
      errors.push(
        `${relative(root, file)} 没有来自 AGENTS.md、README.md 或项目技能的链接`,
      );
  }
}

async function readDocs(root) {
  // Keep test:changed independent of installed packages when it only needs the file patterns.
  const { parsers } = await import('prettier/plugins/markdown');
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const docs = new Map();
  for (const path of globSync(patterns, {
    cwd: root,
    exclude: [archive],
  })) {
    const nodes = [...walk(parsers.markdown.parse(read(path), {}))];
    docs.set(resolve(root, path), { nodes, ids: headingIds(nodes), links: [] });
  }
  return docs;
}

export async function relatedDocs(files, root = process.cwd()) {
  const targets = new Map();
  for (const path of files) {
    targets.set(resolve(root, path), path);
    for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir))
      targets.set(resolve(root, dir), dir + '/');
  }
  const references = new Map();
  if (!targets.size) return {};
  for (const [file, { nodes }] of await readDocs(root)) {
    for (const node of nodes) {
      const target =
        node.type === 'inlineCode'
          ? resolve(root, node.value)
          : node.url && localLink(node.url, file)?.target;
      if (target === file || !targets.has(target)) continue;
      const path = targets.get(target);
      if (!references.has(path)) references.set(path, new Set());
      references
        .get(path)
        .add(`${relative(root, file)}:${node.position.start.line}`);
    }
  }
  return Object.fromEntries(
    [...references].map(([path, lines]) => [
      path,
      [...lines].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    ]),
  );
}

export async function checkDocs(root = process.cwd()) {
  const docs = await readDocs(root);
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const scripts = new Map([['.', rootPkg.scripts ?? {}]]);
  for (const dir of new Set(['web', ...(rootPkg.workspaces ?? [])])) {
    const pkgPath = join(root, dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const pkgScripts = pkg.scripts ?? {};
    scripts.set(dir, pkgScripts);
    if (pkg.name) scripts.set(pkg.name, pkgScripts);
  }

  const errors = [];
  for (const [file, { nodes }] of docs) {
    const doc = relative(root, file);
    for (const node of nodes) {
      const at = `${doc}:${node.position.start.line}`;
      if (node.url) checkLink(node.url, file, root, docs, at, errors);
      if (
        node.type === 'inlineCode' &&
        /^(?:web|server|scripts|crates|src-tauri|e2e|docs|apps|packages)\/[\w./-]+$/.test(
          node.value,
        ) &&
        !/^web\/(?:dist\/|\.env\.local$)/.test(node.value) &&
        !existsSync(join(root, node.value))
      )
        errors.push(`${at} 找不到源码 ${node.value}`);
      checkCommands(node, doc, scripts, errors);
    }
  }

  checkNavigation(root, docs, errors);
  return errors;
}
