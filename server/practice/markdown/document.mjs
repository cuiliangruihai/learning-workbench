import path from 'node:path';

function normalizeWikiTarget(raw) {
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  const match = cleaned.match(/\[\[([^\]]+)\]\]/);
  const inner = match ? match[1] : cleaned;
  const beforePipe = inner.split('|')[0];
  const beforeHash = beforePipe.split('#')[0].trim();
  return beforeHash.replace(/^knowledge\//, '').replace(/\.md$/, '');
}

function parseFrontmatter(lines) {
  const result = {
    knowledge: [],
    tags: [],
    bodyStartLine: 0,
  };
  if (lines[0]?.trim() !== '---') return result;

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return result;

  result.bodyStartLine = endIdx + 1;
  let currentList = null;
  for (let i = 1; i < endIdx; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (/^knowledge\s*:/.test(trimmed)) {
      currentList = 'knowledge';
      const rest = trimmed.replace(/^knowledge\s*:\s*/, '').trim();
      if (rest && !rest.startsWith('[')) {
        result.knowledge.push(normalizeWikiTarget(rest));
      }
      continue;
    }
    if (/^tags\s*:/.test(trimmed)) {
      currentList = 'tags';
      continue;
    }
    if (/^subject\s*:/.test(trimmed)) {
      currentList = null;
      result.subject = trimmed
        .replace(/^subject\s*:\s*/, '')
        .replace(/^["']|["']$/g, '')
        .trim();
      continue;
    }
    if (/^deck\s*:/.test(trimmed)) {
      currentList = null;
      result.deck = trimmed
        .replace(/^deck\s*:\s*/, '')
        .replace(/^["']|["']$/g, '')
        .trim();
      continue;
    }
    if (trimmed.startsWith('- ') && currentList) {
      const val = trimmed.slice(2).trim();
      if (currentList === 'knowledge') {
        const target = normalizeWikiTarget(val);
        if (target) result.knowledge.push(target);
      } else {
        result.tags.push(val.replace(/^["']|["']$/g, '').replace(/^#/, ''));
      }
    } else if (/^[a-zA-Z0-9_-]+\s*:/.test(trimmed)) {
      currentList = null;
    }
  }
  return result;
}

function inferSubjectAndDeck(fm, flashcardTag, sourceTitle) {
  if (fm.subject) return { subject: fm.subject, deck: fm.deck || sourceTitle };
  if (flashcardTag) {
    const clean = flashcardTag.replace(/^#flashcards\/?/, '').trim();
    if (clean) {
      const parts = clean.split('/').filter(Boolean);
      if (parts.length >= 2) {
        return { subject: parts[0], deck: parts.slice(1).join(' / ') };
      }
      return { subject: parts[0], deck: sourceTitle };
    }
  }
  if (fm.tags.length > 0) {
    return { subject: fm.tags[0].split('/')[0], deck: fm.deck || sourceTitle };
  }

  const hintText = `${sourceTitle} ${fm.knowledge.join(' ')}`;
  if (/(线性代数|线代|矩阵|特征值|二次型|行列式)/.test(hintText)) {
    return { subject: '线性代数', deck: sourceTitle };
  }
  if (/(概率论|数理统计|随机变量|方差|分布)/.test(hintText)) {
    return { subject: '概率论', deck: sourceTitle };
  }
  if (
    /(微积分|微分方程|积分|泰勒|极限|格林|隐函数|平面方程|中值定理|级数|求导|导数)/.test(
      hintText,
    )
  ) {
    return { subject: '微积分', deck: sourceTitle };
  }
  if (/(高等数学|高数|数学|数竞)/.test(hintText)) {
    return { subject: '高等数学', deck: sourceTitle };
  }
  if (/(数据结构|操作系统|计算机组成|计算机网络|算法|复杂度)/.test(hintText)) {
    return { subject: '计算机基础', deck: sourceTitle };
  }
  if (/(鸿蒙|ArkTS|ArkUI|移动终端)/.test(hintText)) {
    return { subject: '移动终端开发', deck: sourceTitle };
  }
  return { subject: '综合练习', deck: sourceTitle };
}

export function readPracticeDocument(content, relativePath) {
  const normalizedPath = relativePath.replace(/\\/g, '/');
  const sourceTitle = path.basename(
    normalizedPath,
    path.extname(normalizedPath),
  );
  const lines = content.split(/\r?\n/);
  const fm = parseFrontmatter(lines);

  let flashcardTag;
  for (let i = fm.bodyStartLine; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('#flashcards')) {
      flashcardTag = t.split(/\s+/)[0];
      break;
    }
  }

  const { subject, deck } = inferSubjectAndDeck(fm, flashcardTag, sourceTitle);
  const ctx = {
    sourcePath: normalizedPath,
    sourceTitle,
    subject,
    deck,
    baseKnowledgeLinks: fm.knowledge,
    isSpeedSheet:
      sourceTitle.includes('速记') ||
      sourceTitle.includes('记忆卡') ||
      sourceTitle.includes('音标'),
    isMathCueFile: sourceTitle.includes('解题路线'),
  };

  // 两种格式都从正文开始扫描，行号始终对应原文件。
  return {
    lines: lines.slice(fm.bodyStartLine),
    firstLine: fm.bodyStartLine + 1,
    ctx,
  };
}

export function isCodeFence(trimmed) {
  return /^`{3,}|^~{3,}/.test(trimmed);
}

export function parseCalloutBlock(lines, startIndex) {
  const first = lines[startIndex]?.trim();
  const match = first?.match(/^> \[!([a-zA-Z0-9_-]+)\][+-]?\s*(.*)$/);
  if (!match) return null;
  const kind = match[1].toLowerCase();
  const title = match[2].trim();
  const bodyLines = [];
  let i = startIndex + 1;
  while (i < lines.length && lines[i].trim().startsWith('>')) {
    bodyLines.push(lines[i].replace(/^\s*>\s?/, ''));
    i++;
  }
  return {
    title,
    kind,
    body: bodyLines.join('\n').trim(),
    endIndex: i - 1,
  };
}
