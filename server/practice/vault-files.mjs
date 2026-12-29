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
]);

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

export function serveVaultAsset(res, vaultDir, rel) {
  const file = findVaultFile(vaultDir, [rel, path.join('knowledge', rel)]);
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Asset not found');
    return;
  }
  const { filePath, size, mtimeMs } = file;
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES.get(ext) || 'application/octet-stream';
  const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=300';
  const etag = `W/"${size}-${Math.trunc(mtimeMs)}"`;
  if (res.req?.headers?.['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': cacheControl });
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.once('open', () => {
    if (res.writableEnded || res.destroyed) {
      stream.destroy();
      return;
    }
    res.writeHead(200, {
      'content-type': mime,
      'content-length': size,
      etag,
      'cache-control': cacheControl,
    });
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
