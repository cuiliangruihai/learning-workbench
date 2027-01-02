import fs from 'node:fs';
import path from 'node:path';
import { formatQuestionMarkdownBlock } from './parser.mjs';

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.ogg', 'audio/ogg'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.ico', 'image/x-icon'],
  ['.pdf', 'application/pdf'],
]);

function parseByteRange(rangeHeader, size) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.trim()) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { invalid: true };
  if (size <= 0) return { invalid: true };

  let start;
  let end;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0) {
      return { invalid: true };
    }
    if (start >= size || start > end) return { invalid: true };
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function safeResolveUnder(rootDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const resolved = path.resolve(rootDir, decoded);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

function findVaultFile(vaultDir, candidates) {
  for (const rel of candidates) {
    const filePath = safeResolveUnder(vaultDir, rel);
    if (!filePath) continue;
    let stat;
    try {
      stat = fs.statSync(filePath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (stat?.isFile()) {
      return { filePath, size: stat.size, mtimeMs: stat.mtimeMs };
    }
  }
  return null;
}

export function serveFileResponse(res, file) {
  const { filePath, size, mtimeMs } = file;
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES.get(ext) || 'application/octet-stream';
  const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=300';
  const etag = `W/"${size}-${Math.trunc(mtimeMs)}"`;
  const isPdf = ext === '.pdf';
  const baseHeaders = {
    'content-type': mime,
    etag,
    'cache-control': cacheControl,
  };
  if (isPdf) {
    baseHeaders['accept-ranges'] = 'bytes';
    baseHeaders['content-disposition'] = 'inline';
    // Allow embedding local PDFs inside both the web page and the packaged Tauri app.
    baseHeaders['content-security-policy'] =
      "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* tauri://localhost";
  }

  const req = res.req;
  const rangeHeader = isPdf ? req?.headers?.range : undefined;
  if (!rangeHeader && req?.headers?.['if-none-match'] === etag) {
    const notModHeaders = { etag, 'cache-control': cacheControl };
    if (isPdf) notModHeaders['accept-ranges'] = 'bytes';
    res.writeHead(304, notModHeaders);
    res.end();
    return;
  }

  if (req?.method === 'HEAD') {
    res.writeHead(200, { ...baseHeaders, 'content-length': size });
    res.end();
    return;
  }

  const range = parseByteRange(rangeHeader, size);
  if (range?.invalid) {
    res.writeHead(416, {
      'content-range': `bytes */${size}`,
      'accept-ranges': 'bytes',
    });
    res.end();
    return;
  }

  const streamOpts = range ? { start: range.start, end: range.end } : undefined;
  const status = range ? 206 : 200;
  const responseHeaders = range
    ? {
        ...baseHeaders,
        'content-range': `bytes ${range.start}-${range.end}/${size}`,
        'content-length': range.end - range.start + 1,
      }
    : { ...baseHeaders, 'content-length': size };

  const stream = fs.createReadStream(filePath, streamOpts);
  stream.once('open', () => {
    if (res.writableEnded || res.destroyed) {
      stream.destroy();
      return;
    }
    res.writeHead(status, responseHeaders);
    stream.pipe(res);
  });
  stream.on('error', (error) => {
    if (!res.headersSent) {
      const status = error?.code === 'ENOENT' ? 404 : 500;
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(status === 404 ? 'Asset not found' : 'Failed to read asset');
      return;
    }
    res.destroy();
  });
  res.once('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
}

export function serveVaultAsset(res, vaultDir, rel) {
  const file = findVaultFile(vaultDir, [rel, path.join('knowledge', rel)]);
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Asset not found');
    return;
  }
  serveFileResponse(res, file);
}

export function readKnowledgeDoc(vaultDir, titleQuery) {
  const cleanTitle = titleQuery
    .replace(/^knowledge\//, '')
    .replace(/\.md$/, '')
    .trim();
  if (!cleanTitle) return null;

  const file = findVaultFile(vaultDir, [
    path.join('knowledge', `${cleanTitle}.md`),
    `${cleanTitle}.md`,
  ]);
  if (!file) return null;
  const { filePath: foundPath } = file;

  const raw = fs.readFileSync(foundPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const tags = [];
  let content = raw;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex(
      (l, i) => i > 0 && (l.trim() === '---' || l.trim() === '...'),
    );
    if (end !== -1) {
      let inTags = false;
      for (let i = 1; i < end; i++) {
        const t = lines[i].trim();
        if (/^tags\s*:/.test(t)) inTags = true;
        else if (inTags && t.startsWith('- ')) tags.push(t.slice(2).trim());
        else if (/^[a-zA-Z0-9_-]+\s*:/.test(t)) inTags = false;
      }
      content = lines
        .slice(end + 1)
        .join('\n')
        .trim();
    }
  }

  return {
    title: path.basename(foundPath, '.md'),
    path: path.relative(vaultDir, foundPath).replace(/\\/g, '/'),
    tags,
    content,
  };
}

function sanitizeFileSegment(text) {
  return text.replace(/[\\/:*?"<>|]/g, '-').trim() || '未分类';
}

export function appendCustomQuestion(vaultDir, input) {
  const safeSubject = sanitizeFileSegment(input.subject);
  const safeDeck = sanitizeFileSegment(input.deck);
  const fileName = `${safeSubject}｜${safeDeck}.md`;
  const checkDir = path.join(vaultDir, 'check');
  fs.mkdirSync(checkDir, { recursive: true });
  const filePath = path.join(checkDir, fileName);

  const sectionMap = {
    choice: '选择',
    judge: '判断',
    fill: '填空',
    qa: '问答',
  };
  const sectionTitle = sectionMap[input.kind] || '练习';
  const block = formatQuestionMarkdownBlock(input);

  if (!fs.existsSync(filePath)) {
    const knowledgeYaml =
      input.knowledgeLinks && input.knowledgeLinks.length > 0
        ? `---\nknowledge:\n${input.knowledgeLinks.map((k) => `  - "[[${k}]]"`).join('\n')}\n---\n`
        : '';
    const tagLine = `#flashcards/${safeSubject}/${safeDeck}`;
    const doc = `${knowledgeYaml}${tagLine}\n\n## ${sectionTitle}\n\n${block}\n`;
    fs.writeFileSync(filePath, doc, 'utf8');
  } else {
    const existing = fs.readFileSync(filePath, 'utf8');
    const heading = `## ${sectionTitle}`;
    let next;
    if (
      existing.includes(`\n${heading}\n`) ||
      existing.startsWith(`${heading}\n`)
    ) {
      next = `${existing.trimEnd()}\n\n${block}\n`;
    } else {
      next = `${existing.trimEnd()}\n\n${heading}\n\n${block}\n`;
    }
    fs.writeFileSync(filePath, next, 'utf8');
  }
  return path.relative(vaultDir, filePath).replace(/\\/g, '/');
}

function makeHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function uniqueTrashPath(targetPath) {
  if (!fs.existsSync(targetPath)) return targetPath;
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const base = path.basename(targetPath, ext);
  for (let i = 1; i < 10_000; i++) {
    const candidate = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

export function trashDeckFile(vaultDir, rawSourcePath) {
  if (typeof rawSourcePath !== 'string' || !rawSourcePath.trim()) {
    throw makeHttpError(400, '缺少题组文件路径。');
  }
  const normalized = rawSourcePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (normalized.includes('\0')) {
    throw makeHttpError(400, '题组路径无效。');
  }
  const segments = normalized.split('/');
  if (
    segments.length < 2 ||
    segments[0] !== 'check' ||
    !normalized.toLowerCase().endsWith('.md') ||
    segments.some(
      (seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'),
    )
  ) {
    throw makeHttpError(400, '仅支持删除 check/ 目录下的 Markdown 题组文件。');
  }

  const checkDir = path.join(vaultDir, 'check');
  if (!fs.existsSync(checkDir)) {
    throw makeHttpError(404, '未找到 check/ 目录。');
  }
  const checkReal = fs.realpathSync(checkDir);
  const resolved = path.resolve(vaultDir, normalized);
  const relFromCheck = path.relative(checkDir, resolved);
  if (relFromCheck.startsWith('..') || path.isAbsolute(relFromCheck)) {
    throw makeHttpError(400, '题组路径超出 check/ 目录。');
  }
  if (!fs.existsSync(resolved)) {
    throw makeHttpError(404, `未找到题组文件：${normalized}`);
  }
  const targetReal = fs.realpathSync(resolved);
  const realRelFromCheck = path.relative(checkReal, targetReal);
  if (realRelFromCheck.startsWith('..') || path.isAbsolute(realRelFromCheck)) {
    throw makeHttpError(400, '题组路径超出 check/ 目录。');
  }
  if (!fs.lstatSync(resolved).isFile()) {
    throw makeHttpError(400, '目标不是有效的题组文件。');
  }

  const trashRoot = path.join(vaultDir, '.trash');
  const desiredTrashPath = path.join(trashRoot, normalized);
  fs.mkdirSync(path.dirname(desiredTrashPath), { recursive: true });
  const finalTrashPath = uniqueTrashPath(desiredTrashPath);
  fs.renameSync(resolved, finalTrashPath);

  return {
    sourcePath: normalized,
    trashedPath: path.relative(vaultDir, finalTrashPath).replace(/\\/g, '/'),
  };
}
