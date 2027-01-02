import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeQuestionFingerprint } from './adapters/types.mjs';
import { readPracticeDocument } from './markdown/document.mjs';
import { parseCardQuestions } from './markdown/cards.mjs';
import { parseProblemArchive } from './markdown/archive.mjs';

export { extractSyllabusReference } from './markdown/cards.mjs';
export { computeQuestionFingerprint } from './adapters/types.mjs';

export function parseMarkdownPracticeFile(content, relativePath) {
  const document = readPracticeDocument(content, relativePath);
  const cards = parseCardQuestions(document);
  // 单个文件只采用一种格式，显式卡片优先于按标题组织的原题和变式。
  const items = cards.length ? cards : parseProblemArchive(document);
  for (const item of items) {
    if (!item.contentFingerprint) {
      item.contentFingerprint = computeQuestionFingerprint(item);
    }
  }
  return items;
}

function walkMarkdownFiles(dir, root, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, root, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(path.relative(root, full));
    }
  }
  return out;
}

export function loadVaultQuestions(vaultDir, parsedFiles = new Map()) {
  const checkDir = path.join(vaultDir, 'check');
  const files = walkMarkdownFiles(checkDir, vaultDir).sort((a, b) =>
    a.localeCompare(b, 'zh-CN'),
  );
  const stale = new Set(parsedFiles.keys());
  const all = [];
  for (const rel of files) {
    try {
      // Refresh checks the actual bytes even when a sync preserves timestamps.
      const bytes = fs.readFileSync(path.join(vaultDir, rel));
      const digest = hash('sha256', bytes);
      let entry = parsedFiles.get(rel);
      if (entry?.digest !== digest) {
        const questions = parseMarkdownPracticeFile(
          bytes.toString('utf8'),
          rel,
        );
        entry = { digest, questions };
        parsedFiles.set(rel, entry);
      }
      all.push(...entry.questions);
      stale.delete(rel);
    } catch (error) {
      console.error(`[parser] failed to parse ${rel}:`, error);
    }
  }
  for (const rel of stale) parsedFiles.delete(rel);
  return all;
}

export function formatQuestionMarkdownBlock(input) {
  const cleanStem = input.stem.trim();
  const cleanAnswer = input.correctAnswer.trim();
  const extraLines = [];
  if (input.explanation?.trim())
    extraLines.push(`> 解析：${input.explanation.trim()}`);
  if (input.hint?.trim()) extraLines.push(`> 提示：${input.hint.trim()}`);
  const extra = extraLines.length > 0 ? `\n${extraLines.join('\n')}` : '';

  if (input.kind === 'choice' && input.options?.length) {
    const opts = input.options
      .map((o) => `${o.key}. ${o.text.trim()}`)
      .join('\n');
    return `${cleanStem}\n${opts}\n?\n${cleanAnswer}${extra}`;
  }
  if (input.kind === 'judge') {
    const stemWithTag = cleanStem.startsWith('【判断】')
      ? cleanStem
      : `【判断】${cleanStem}（ ）`;
    const expPart = input.explanation?.trim()
      ? `（${input.explanation.trim()}）`
      : '';
    return `${stemWithTag}::${cleanAnswer}${expPart}`;
  }
  if (
    input.kind === 'fill' &&
    !cleanStem.includes('\n') &&
    !cleanAnswer.includes('\n')
  ) {
    const expPart = input.explanation?.trim()
      ? `（${input.explanation.trim()}）`
      : '';
    return `${cleanStem}::${cleanAnswer}${expPart}`;
  }
  if (
    input.kind === 'qa' &&
    !cleanStem.includes('\n') &&
    !cleanAnswer.includes('\n') &&
    !extra
  ) {
    return `${cleanStem}::${cleanAnswer}`;
  }
  return `${cleanStem}\n?\n${cleanAnswer}${extra}`;
}
