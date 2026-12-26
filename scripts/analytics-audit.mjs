import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const webSrcDir = resolve(rootDir, 'web/src');
const analyticsDir = resolve(webSrcDir, 'analytics');
const analyticsDocPath = resolve(rootDir, 'docs/analytics.md');
const serverIndexPath = resolve(rootDir, 'server/index.mjs');
const tauriConfPath = resolve(rootDir, 'src-tauri/tauri.conf.json');

const FORBIDDEN_PII_KEYS = new Set([
  'text',
  'content',
  'body',
  'title',
  'markdown',
  'filename',
  'fileName',
  'file_name',
  'filePath',
  'file_path',
  'notePath',
  'note_path',
  'noteTitle',
  'note_title',
  'vaultRoot',
  'vault_root',
  'deckName',
  'deck_name',
  'deckPath',
  'deck_path',
  'todoText',
  'todo_text',
  'stuckNote',
  'stuck_note',
  'front',
  'back',
  'query',
  'searchQuery',
  'search_query',
  'email',
  'rawUrl',
  'raw_url',
  'fullUrl',
  'full_url',
  'url',
  'password',
  'token',
  'secret',
  'apiKey',
  'api_key',
]);

const REQUIRED_PRIVACY_FLAGS = [
  'disable_session_recording',
  'disable_external_dependency_loading',
  'mask_all_text',
  'mask_all_element_attributes',
];

const REGEX_AFTER_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'new',
  'else',
  'do',
]);

const NON_REGEX_PREV_PUNCT = new Set([')', ']', '}', '++', '--']);

function relPath(absPath) {
  return relative(rootDir, absPath).replaceAll('\\', '/');
}

function isTestFile(absPath) {
  const rel = relPath(absPath);
  return (
    rel.includes('/__tests__/') ||
    /\.(?:test|spec)\.(?:ts|tsx|js|mjs|cjs)$/.test(rel)
  );
}

async function listSourceFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...(await listSourceFiles(abs)));
    } else if (/\.(?:ts|tsx)$/.test(entry.name) && !isTestFile(abs)) {
      out.push(abs);
    }
  }
  return out;
}

function canStartRegex(prev) {
  if (!prev) return true;
  if (prev.type === 'ident') return REGEX_AFTER_KEYWORDS.has(prev.value);
  if (prev.type === 'number' || prev.type === 'string' || prev.type === 'regex')
    return false;
  if (prev.type === 'punct') return !NON_REGEX_PREV_PUNCT.has(prev.value);
  return false;
}

function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        i += 1;
        if (c === '\\' && i < n) {
          out += source[i];
          i += 1;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function tokenize(source) {
  const tokens = [];
  const templateBraceStack = [];
  let braceDepth = 0;
  let line = 1;
  let i = 0;
  const n = source.length;

  const readTemplateChunk = (startLine) => {
    let val = '';
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        val += source.slice(i, i + 2);
        if (source[i + 1] === '\n') line += 1;
        i += 2;
        continue;
      }
      if (ch === '`') {
        i += 1;
        tokens.push({ type: 'string', value: val, line: startLine });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        tokens.push({ type: 'punct', value: '${', line });
        braceDepth += 1;
        templateBraceStack.push(braceDepth);
        return;
      }
      if (ch === '\n') line += 1;
      val += ch;
      i += 1;
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      i += 1;
      let val = '';
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          if (i + 1 < n) {
            if (source[i + 1] === '\n') line += 1;
            val += source[i + 1];
            i += 2;
            continue;
          }
        }
        if (c === quote) {
          i += 1;
          break;
        }
        if (c === '\n') {
          line += 1;
          i += 1;
          break;
        }
        val += c;
        i += 1;
      }
      tokens.push({ type: 'string', value: val, line: startLine });
      continue;
    }

    if (ch === '`') {
      const startLine = line;
      i += 1;
      readTemplateChunk(startLine);
      continue;
    }

    if (ch === '<' && next === '/') {
      tokens.push({ type: 'punct', value: '</', line });
      i += 2;
      continue;
    }
    if (ch === '/' && next === '>') {
      tokens.push({ type: 'punct', value: '/>', line });
      i += 2;
      continue;
    }

    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const startLine = line;
      i += 1;
      let inClass = false;
      let val = '/';
      while (i < n) {
        const c = source[i];
        if (c === '\n') break;
        if (c === '\\' && i + 1 < n) {
          val += c + source[i + 1];
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          val += '/';
          i += 1;
          while (i < n && /[a-z]/i.test(source[i])) {
            val += source[i];
            i += 1;
          }
          break;
        }
        val += c;
        i += 1;
      }
      tokens.push({ type: 'regex', value: val, line: startLine });
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      tokens.push({ type: 'ident', value: source.slice(start, i), line });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[0-9a-zA-Z_.]/.test(source[i])) i += 1;
      tokens.push({ type: 'number', value: source.slice(start, i), line });
      continue;
    }

    if (ch === '.' && next === '.' && source[i + 2] === '.') {
      tokens.push({ type: 'punct', value: '...', line });
      i += 3;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (
      two === '=>' ||
      two === '++' ||
      two === '--' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||' ||
      two === '??' ||
      two === '?.'
    ) {
      tokens.push({ type: 'punct', value: two, line });
      i += 2;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      tokens.push({ type: 'punct', value: '{', line });
      i += 1;
      continue;
    }
    if (ch === '}') {
      tokens.push({ type: 'punct', value: '}', line });
      const inTemplateExpr =
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === braceDepth;
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      if (inTemplateExpr) {
        templateBraceStack.pop();
        readTemplateChunk(line);
      }
      continue;
    }

    tokens.push({ type: 'punct', value: ch, line });
    i += 1;
  }

  return tokens;
}

function extractDeclaredEvents(tokens) {
  const events = new Set();
  const payloadKeys = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'ident' || t.value !== 'AnalyticsEventMap') continue;
    const prev = tokens[i - 1];
    if (!prev || (prev.value !== 'interface' && prev.value !== 'type'))
      continue;

    let j = i + 1;
    while (j < tokens.length && tokens[j].value !== '{') j += 1;
    if (j >= tokens.length) continue;

    let depth = 1;
    j += 1;
    while (j < tokens.length && depth > 0) {
      const cur = tokens[j];
      if (cur.value === '{') {
        depth += 1;
      } else if (cur.value === '}') {
        depth -= 1;
      } else {
        const next = tokens[j + 1];
        const next2 = tokens[j + 2];
        const isKey =
          (cur.type === 'ident' || cur.type === 'string') &&
          (next?.value === ':' ||
            (next?.value === '?' && next2?.value === ':'));
        if (isKey) {
          if (depth === 1) events.add(cur.value);
          else payloadKeys.push({ name: cur.value, line: cur.line });
        }
      }
      j += 1;
    }
    break;
  }
  return { events, payloadKeys };
}

function skipBalanced(tokens, startIndex, openVal, closeVal) {
  let depth = 0;
  let i = startIndex;
  while (i < tokens.length) {
    if (tokens[i].value === openVal) depth += 1;
    else if (tokens[i].value === closeVal) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function splitCallArgs(tokens, openParenIndex) {
  const args = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let start = openParenIndex + 1;

  for (let i = openParenIndex + 1; i < tokens.length; i += 1) {
    const v = tokens[i].value;
    if (v === '(') depthParen += 1;
    else if (v === ')') {
      if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
        if (i > start) args.push(tokens.slice(start, i));
        return { args, endIndex: i };
      }
      depthParen = Math.max(0, depthParen - 1);
    } else if (v === '{' || v === '${') depthBrace += 1;
    else if (v === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (v === '[') depthBracket += 1;
    else if (v === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (
      v === ',' &&
      depthParen === 0 &&
      depthBrace === 0 &&
      depthBracket === 0
    ) {
      args.push(tokens.slice(start, i));
      start = i + 1;
    }
  }
  return { args, endIndex: tokens.length - 1 };
}

function collectObjectKeys(tokens) {
  const keys = [];

  function walkObject(openBraceIndex) {
    let i = openBraceIndex + 1;
    let expectingKey = true;
    let paren = 0;
    let bracket = 0;

    while (i < tokens.length) {
      const cur = tokens[i];
      if (cur.value === '}' && paren === 0 && bracket === 0) return i;

      if (expectingKey && paren === 0 && bracket === 0) {
        if (cur.value === '...') {
          expectingKey = false;
          i += 1;
          continue;
        }
        const next = tokens[i + 1];
        if (
          (cur.type === 'ident' || cur.type === 'string') &&
          next?.value === ':'
        ) {
          keys.push({ name: cur.value, line: cur.line });
          expectingKey = false;
          i += 2;
          continue;
        }
        if (
          cur.type === 'ident' &&
          (next?.value === ',' || next?.value === '}')
        ) {
          keys.push({ name: cur.value, line: cur.line });
          expectingKey = next.value === ',';
          i += next.value === ',' ? 2 : 1;
          continue;
        }
        if (
          cur.value === '[' &&
          tokens[i + 1]?.type === 'string' &&
          tokens[i + 2]?.value === ']' &&
          tokens[i + 3]?.value === ':'
        ) {
          keys.push({ name: tokens[i + 1].value, line: tokens[i + 1].line });
          expectingKey = false;
          i += 4;
          continue;
        }
        expectingKey = false;
      }

      if (cur.value === '{') {
        i = walkObject(i) + 1;
        continue;
      }
      if (cur.value === '(') paren += 1;
      else if (cur.value === ')') paren = Math.max(0, paren - 1);
      else if (cur.value === '[') bracket += 1;
      else if (cur.value === ']') bracket = Math.max(0, bracket - 1);
      else if (cur.value === ',' && paren === 0 && bracket === 0) {
        expectingKey = true;
      }
      i += 1;
    }
    return i;
  }

  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].value === '{') {
      i = walkObject(i);
    }
  }
  return keys;
}

function findAnalyticsCalls(tokens) {
  const calls = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (
      t.type !== 'ident' ||
      (t.value !== 'trackEvent' && t.value !== 'trackException')
    ) {
      continue;
    }
    const prev = tokens[i - 1];
    if (
      prev &&
      (prev.value === 'function' ||
        prev.value === 'import' ||
        prev.value === 'export' ||
        prev.value === 'type' ||
        prev.value === '.')
    ) {
      continue;
    }

    let openParen = i + 1;
    if (tokens[openParen]?.value === '<') {
      const closeAngle = skipBalanced(tokens, openParen, '<', '>');
      if (closeAngle !== -1) openParen = closeAngle + 1;
    }
    if (tokens[openParen]?.value !== '(') continue;

    const { args } = splitCallArgs(tokens, openParen);
    calls.push({ callee: t.value, line: t.line, args });
  }
  return calls;
}

function extractScriptSrcDirective(csp) {
  for (const part of csp.split(';')) {
    const trimmed = part.trim();
    if (/^script-src(?:\s|$)/i.test(trimmed)) return trimmed;
  }
  return null;
}

function lineOfIndex(content, index) {
  return content.slice(0, index).split('\n').length;
}

async function audit() {
  const startedAt = performance.now();
  const errors = [];

  // 1. Load AnalyticsEventMap from web/src/analytics/taxonomy.ts (fallback index.ts)
  const analyticsFiles = await listSourceFiles(analyticsDir);
  const taxonomyCandidates = [
    resolve(analyticsDir, 'taxonomy.ts'),
    resolve(analyticsDir, 'index.ts'),
    ...analyticsFiles,
  ];
  const seenCandidates = new Set();
  let declaredEvents = new Set();
  let declaredPayloadKeys = [];
  let taxonomySourcePath = null;

  for (const candidate of taxonomyCandidates) {
    if (seenCandidates.has(candidate)) continue;
    seenCandidates.add(candidate);
    let content;
    try {
      content = await readFile(candidate, 'utf8');
    } catch {
      continue;
    }
    const found = extractDeclaredEvents(tokenize(content));
    if (found.events.size > 0) {
      declaredEvents = found.events;
      declaredPayloadKeys = found.payloadKeys;
      taxonomySourcePath = candidate;
      break;
    }
  }

  if (declaredEvents.size === 0) {
    errors.push(
      'web/src/analytics/:1 未找到非空的 AnalyticsEventMap 事件定义。',
    );
  } else if (taxonomySourcePath) {
    const relTax = relPath(taxonomySourcePath);
    for (const key of declaredPayloadKeys) {
      if (FORBIDDEN_PII_KEYS.has(key.name)) {
        errors.push(
          `${relTax}:${key.line} AnalyticsEventMap 包含禁止上传的敏感属性键 "${key.name}"。`,
        );
      }
    }
  }

  // 2. Scan web/src/**/*.{ts,tsx} for trackEvent / trackException calls
  const sourceFiles = await listSourceFiles(webSrcDir);
  let totalCallSites = 0;

  for (const file of sourceFiles) {
    const content = await readFile(file, 'utf8');
    const tokens = tokenize(content);
    const calls = findAnalyticsCalls(tokens);
    const rel = relPath(file);

    for (const call of calls) {
      totalCallSites += 1;

      if (call.callee === 'trackEvent') {
        const firstArg = call.args[0] ?? [];
        if (firstArg.length === 1 && firstArg[0].type === 'string') {
          const eventName = firstArg[0].value;
          if (!declaredEvents.has(eventName)) {
            errors.push(
              `${rel}:${firstArg[0].line} trackEvent 使用了未声明事件名 "${eventName}"（未在 ${relPath(taxonomySourcePath ?? analyticsDir)} 中声明）。`,
            );
          }
        } else if (!rel.startsWith('web/src/analytics/')) {
          errors.push(
            `${rel}:${call.line} trackEvent 首参数须为字面量事件名，以便静态核验。`,
          );
        }

        const payloadArg = call.args[1] ?? [];
        for (const key of collectObjectKeys(payloadArg)) {
          if (FORBIDDEN_PII_KEYS.has(key.name)) {
            errors.push(
              `${rel}:${key.line} trackEvent 包含禁止上传的敏感属性键 "${key.name}"。`,
            );
          }
        }
      } else if (call.callee === 'trackException') {
        const contextArg = call.args[1] ?? [];
        for (const key of collectObjectKeys(contextArg)) {
          if (FORBIDDEN_PII_KEYS.has(key.name)) {
            errors.push(
              `${rel}:${key.line} trackException 包含禁止上传的敏感属性键 "${key.name}"。`,
            );
          }
        }
      }
    }
  }

  // 3. Verify strict privacy flags in web/src/analytics/
  let combinedAnalyticsCode = '';
  for (const file of analyticsFiles) {
    const content = await readFile(file, 'utf8');
    combinedAnalyticsCode += `\n${stripComments(content)}`;
  }
  for (const flag of REQUIRED_PRIVACY_FLAGS) {
    const pattern = new RegExp(`\\b${flag}\\s*:\\s*true\\b`);
    if (!pattern.test(combinedAnalyticsCode)) {
      errors.push(`web/src/analytics/:1 缺少强制隐私配置 "${flag}: true"。`);
    }
  }

  // 4. Verify docs/analytics.md documents every event in AnalyticsEventMap
  let docContent = '';
  try {
    docContent = await readFile(analyticsDocPath, 'utf8');
  } catch {
    errors.push('docs/analytics.md:1 缺少统计文档 docs/analytics.md。');
  }
  if (docContent) {
    for (const eventName of declaredEvents) {
      if (!docContent.includes(`\`${eventName}\``)) {
        errors.push(
          `docs/analytics.md:1 事件 "${eventName}" 已在 AnalyticsEventMap 声明，但未在文档中以 \`${eventName}\` 记录。`,
        );
      }
    }
  }

  // 5. Verify strict CSP script-src invariant in server/index.mjs & src-tauri/tauri.conf.json
  try {
    const serverCode = await readFile(serverIndexPath, 'utf8');
    const cspMatch = serverCode.match(
      /['"]content-security-policy['"]\s*,\s*(['"`])([\s\S]*?)\1/,
    );
    if (!cspMatch) {
      errors.push('server/index.mjs:1 未找到 content-security-policy 响应头。');
    } else {
      const cspLine = lineOfIndex(serverCode, cspMatch.index ?? 0);
      const scriptSrc = extractScriptSrcDirective(cspMatch[2]);
      if (!scriptSrc) {
        errors.push(`server/index.mjs:${cspLine} CSP 缺少 script-src 指令。`);
      } else if (
        /posthog\.com/i.test(scriptSrc) ||
        /https?:\/\//i.test(scriptSrc)
      ) {
        errors.push(
          `server/index.mjs:${cspLine} CSP script-src 禁止包含外部域名或 posthog.com：${scriptSrc}`,
        );
      }
    }
  } catch {
    errors.push('server/index.mjs:1 无法读取 server/index.mjs 核验 CSP。');
  }

  try {
    const tauriRaw = await readFile(tauriConfPath, 'utf8');
    const tauriJson = JSON.parse(tauriRaw);
    const csp = tauriJson?.app?.security?.csp;
    const cspIdx = tauriRaw.indexOf('"csp"');
    const cspLine = cspIdx >= 0 ? lineOfIndex(tauriRaw, cspIdx) : 1;
    if (typeof csp !== 'string' || !csp.trim()) {
      errors.push(
        `src-tauri/tauri.conf.json:${cspLine} 缺少 app.security.csp。`,
      );
    } else {
      const scriptSrc = extractScriptSrcDirective(csp);
      if (!scriptSrc) {
        errors.push(
          `src-tauri/tauri.conf.json:${cspLine} CSP 缺少 script-src 指令。`,
        );
      } else if (
        /posthog\.com/i.test(scriptSrc) ||
        /https?:\/\//i.test(scriptSrc)
      ) {
        errors.push(
          `src-tauri/tauri.conf.json:${cspLine} CSP script-src 禁止包含外部域名或 posthog.com：${scriptSrc}`,
        );
      }
    }
  } catch (err) {
    errors.push(
      `src-tauri/tauri.conf.json:1 无法解析 Tauri 配置核验 CSP：${err.message}`,
    );
  }

  const elapsedMs = Math.round(performance.now() - startedAt);
  if (errors.length > 0) {
    console.error(
      `埋点治理检查失败（发现 ${errors.length} 项问题，耗时 ${elapsedMs}ms）：`,
    );
    for (const err of errors) console.error(`- ${err}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `埋点治理检查通过：${declaredEvents.size} 个已声明事件、${totalCallSites} 处埋点调用、4 项隐私开关、文档同步与 2 处 CSP 均合规（${elapsedMs}ms）。`,
  );
}

await audit();
