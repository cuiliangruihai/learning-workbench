import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const NAMED_IMPORT_RE =
  /((?:^|\r?\n)[ \t]*)import\s*\{([^}]+)\}\s*from\s*(['"])lucide-react\3([ \t]*;?)/g;
const EXPORT_LINE_RE =
  /export\s*\{([^}]+)\}\s*from\s*['"](\.\/icons\/[^'"]+)['"]/g;

let cachedMap = null;

/**
 * Parse `lucide-react`'s ESM barrel once per installed version into an exact
 * `exportName -> "lucide-react/dist/esm/icons/<file>.mjs"` lookup table.
 * Handles all icon aliases (e.g. `AlertTriangle`, `BarChart3`, `Grid`, `Trash2`).
 */
export function loadLucideIconMap(barrelPath) {
  let resolvedPath = barrelPath;
  if (!resolvedPath) {
    try {
      const pkgPath = require.resolve('lucide-react/package.json');
      resolvedPath = path.join(
        path.dirname(pkgPath),
        'dist/esm/lucide-react.mjs',
      );
    } catch {
      return new Map();
    }
  }

  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    return new Map();
  }

  if (
    cachedMap &&
    cachedMap.path === resolvedPath &&
    cachedMap.mtimeMs === stat.mtimeMs &&
    cachedMap.size === stat.size
  ) {
    return cachedMap.map;
  }

  const src = fs.readFileSync(resolvedPath, 'utf8');
  const map = new Map();
  EXPORT_LINE_RE.lastIndex = 0;
  let match;
  while ((match = EXPORT_LINE_RE.exec(src))) {
    const specifier = 'lucide-react/dist/esm/' + match[2].slice(2);
    for (const part of match[1].split(',')) {
      const alias = part.match(/\bdefault\s+as\s+(\w+)\b/);
      if (alias) map.set(alias[1], specifier);
    }
  }

  cachedMap = {
    path: resolvedPath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    map,
  };
  return map;
}

/**
 * Rewrite top-level named icon imports from `"lucide-react"` to direct icon
 * ESM module imports so Vite/Rolldown skips crawling 5,000+ unused icon files.
 */
export function rewriteLucideNamedImports(code, iconMap) {
  if (!code.includes('lucide-react') || iconMap.size === 0) return null;

  let changed = false;
  NAMED_IMPORT_RE.lastIndex = 0;
  const output = code.replace(
    NAMED_IMPORT_RE,
    (full, prefix, rawSpecifiers, quote, suffix) => {
      const stripped = rawSpecifiers
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      const rewritten = [];
      const fallback = [];

      for (const raw of stripped.split(',')) {
        const item = raw.trim();
        if (!item) continue;
        if (item.startsWith('type ')) {
          fallback.push(item);
          continue;
        }
        const parsed = item.match(/^(\w+)(?:\s+as\s+(\w+))?$/);
        if (!parsed) return full;
        const [, imported, local] = parsed;
        const target = iconMap.get(imported);
        if (!target) {
          fallback.push(item);
        } else {
          rewritten.push(
            `import ${local ?? imported} from ${quote}${target}${quote};`,
          );
        }
      }

      if (rewritten.length === 0) return full;
      if (fallback.length > 0) {
        rewritten.push(
          `import { ${fallback.join(', ')} } from ${quote}lucide-react${quote}${suffix}`,
        );
      }
      changed = true;
      const indentMatch = prefix.match(/([ \t]*)$/);
      const indent = indentMatch ? indentMatch[1] : '';
      return prefix + rewritten.join('\n' + indent);
    },
  );

  return changed ? output : null;
}

export function lucideDirectImports({ barrelPath } = {}) {
  let iconMap;
  return {
    name: 'lucide-direct-imports',
    enforce: 'pre',
    buildStart() {
      iconMap = loadLucideIconMap(barrelPath);
    },
    transform(code, id) {
      const cleanId = id.split('?', 1)[0];
      if (
        cleanId.includes('/node_modules/') ||
        cleanId.includes('\\node_modules\\') ||
        !/\.[cm]?[jt]sx?$/.test(cleanId)
      ) {
        return null;
      }
      iconMap ??= loadLucideIconMap(barrelPath);
      const next = rewriteLucideNamedImports(code, iconMap);
      return next ? { code: next, map: null } : null;
    },
  };
}
