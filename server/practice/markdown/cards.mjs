import { adaptCardBlock, parseTableFillBlock } from '../adapters/index.mjs';
import {
  computeQuestionFingerprint,
  extractWikiLinks,
  questionSource,
} from '../adapters/types.mjs';
import { isCodeFence, parseCalloutBlock } from './document.mjs';

export function extractSyllabusReference(text) {
  const startIdx = text.search(/[（(]提纲/);
  if (startIdx === -1) return { main: text.trim() };

  let depth = 0;
  let endIdx = -1;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '（') depth++;
    else if (ch === ')' || ch === '）') {
      depth--;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx === -1) return { main: text.trim() };

  const ref = text.slice(startIdx + 1, endIdx).trim();
  const main = (text.slice(0, startIdx) + text.slice(endIdx + 1)).trim();
  return { main, reference: ref };
}

function extractSourceBadge(stem) {
  const match = stem.match(/^〔([^〕]+)〕\s*/);
  if (!match) return { cleanStem: stem.trim() };
  return {
    badge: match[1].trim(),
    cleanStem: stem.slice(match[0].length).trim(),
  };
}

function stripSrId(text) {
  const match = text.match(/\s*(\^sr-id-[A-Za-z0-9_-]+)\s*$/);
  if (!match) return { cleaned: text.trim() };
  return {
    cleaned: text.slice(0, match.index).trim(),
    srId: match[1],
  };
}

function findInlineSeparator(line) {
  const masked = line.replace(/(`+).*?\1|\$[^$]+\$|\[\[.*?\]\]|\\./g, (part) =>
    ' '.repeat(part.length),
  );
  const idx3 = masked.indexOf(':::');
  if (idx3 !== -1) return { index: idx3, length: 3 };
  const idx2 = masked.indexOf('::');
  if (idx2 !== -1) return { index: idx2, length: 2 };
  return null;
}

function parseBlockquoteLines(lines) {
  const answerLines = [];
  const referenceLines = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (isCodeFence(trimmed)) {
      inFence = !inFence;
      answerLines.push(line);
      continue;
    }
    if (!inFence && trimmed.startsWith('>')) {
      referenceLines.push(trimmed.replace(/^>\s?/, ''));
    } else {
      answerLines.push(line);
    }
  }
  return { answerLines, referenceLines };
}

function makeRawBlock(frontRaw, backRaw, lineNo, section, baseKnowledgeLinks) {
  const { cleaned: backNoId, srId } = stripSrId(backRaw);
  const { badge, cleanStem: stemNoBadge } = extractSourceBadge(frontRaw.trim());
  const { answerLines, referenceLines } = parseBlockquoteLines(
    backNoId.split(/\r?\n/),
  );
  const answerJoined = answerLines.join('\n').trim();
  const { main: answerNoSyllabus, reference: inlineSyllabus } =
    extractSyllabusReference(answerJoined);
  const referenceParts = [
    inlineSyllabus,
    referenceLines.join('\n').trim(),
  ].filter(Boolean);
  const knowledgeLinks = Array.from(
    new Set([
      ...baseKnowledgeLinks,
      ...extractWikiLinks(frontRaw),
      ...extractWikiLinks(backRaw),
    ]),
  );
  return {
    frontRaw,
    backRaw,
    stemNoBadge,
    sourceBadge: badge,
    answerNoSyllabus,
    referenceNote: referenceParts.length
      ? referenceParts.join('\n\n')
      : undefined,
    srId,
    lineNo,
    section,
    knowledgeLinks,
  };
}

function createSection(heading, lineNo) {
  return {
    heading,
    lineNo,
    proseLines: [],
    rawBlocks: [],
    explicitItems: [],
    notes: [],
  };
}

function* cardSections({ lines, firstLine, ctx }) {
  let currentH2 = '';
  let currentH3 = '';
  let section = createSection('', firstLine);
  let inFence = false;
  let blockStart = 0;
  let separatorIdx = -1;

  const currentSectionLabel = () =>
    [currentH2, currentH3].filter(Boolean).join(' / ') || undefined;

  const addCard = (front, back, start) => {
    if (!front || !back) return;
    section.rawBlocks.push(
      makeRawBlock(
        front,
        back,
        firstLine + start,
        currentSectionLabel(),
        ctx.baseKnowledgeLinks,
      ),
    );
  };

  // 最后补一个空行，让没有尾换行的多行卡片也走同一条收尾路径。
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (
      separatorIdx === -1 &&
      !inFence &&
      /^`{3,}(?:fill:table|adapter:table_fill)$/.test(trimmed)
    ) {
      const start = i;
      i++;
      while (i < lines.length && !/^`{3,}$/.test(lines[i].trim())) i++;
      if (i === lines.length) break;
      const table = parseTableFillBlock(
        lines.slice(start + 1, i).join('\n'),
        firstLine + start,
        currentSectionLabel(),
        ctx,
      );
      if (table) section.explicitItems.push(table);
      blockStart = i + 1;
      continue;
    }

    if (isCodeFence(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const callout = separatorIdx === -1 && parseCalloutBlock(lines, i);
    if (callout) {
      section.notes.push(
        callout.title
          ? `**${callout.title}**\n\n${callout.body}`
          : callout.body,
      );
      i = callout.endIndex;
      blockStart = i + 1;
      continue;
    }

    const isHeading = /^#{1,6}\s+/.test(trimmed);
    const isTagLine = trimmed.startsWith('#flashcards');
    const isComment = trimmed.startsWith('<!--') || trimmed.startsWith('%%');

    if (!trimmed || isHeading || isTagLine || isComment) {
      if (separatorIdx !== -1) {
        addCard(
          lines.slice(blockStart, separatorIdx).join('\n').trim(),
          lines
            .slice(separatorIdx + 1, i)
            .join('\n')
            .trim(),
          blockStart,
        );
        separatorIdx = -1;
      } else if (blockStart < i) {
        const prose = lines.slice(blockStart, i).join('\n').trim();
        if (prose && !prose.startsWith('#') && !prose.startsWith('|')) {
          section.proseLines.push(prose);
        }
      }

      if (isHeading) {
        if (trimmed.startsWith('## ')) {
          currentH2 = trimmed.slice(3).trim();
          currentH3 = '';
        } else if (trimmed.startsWith('### ')) {
          currentH3 = trimmed.slice(4).trim();
        }
        yield section;
        section = createSection(currentH3 || currentH2, firstLine + i);
      }
      blockStart = i + 1;
      continue;
    }

    if (separatorIdx !== -1) continue;

    if (trimmed === '?' || trimmed === '??') {
      separatorIdx = i;
      continue;
    }

    const inlineSep = findInlineSeparator(line);
    if (inlineSep) {
      const front = line.slice(0, inlineSep.index).trim();
      const back = line.slice(inlineSep.index + inlineSep.length).trim();
      addCard(front, back, i);
      blockStart = i + 1;
    }
  }

  yield section;
}

function scenarioQuestion(section, ctx) {
  const stem = section.proseLines.join('\n\n');
  const subQuestions = section.rawBlocks.map((block, idx) => ({
    id: `sub_${idx + 1}`,
    prompt: block.stemNoBadge,
    answer: block.answerNoSyllabus,
  }));
  return {
    ...questionSource(ctx, `qa::${section.heading}`),
    section: section.heading,
    kind: 'qa',
    payload: { subQuestions },
    sourceBadge: section.heading,
    stem,
    correctAnswer: subQuestions
      .map((s, idx) => `(${idx + 1}) ${s.answer}`)
      .join('\n\n'),
    hints: [],
    referenceNote: undefined,
    knowledgeLinks: [
      ...new Set([
        ...ctx.baseKnowledgeLinks,
        ...extractWikiLinks(stem),
        ...section.rawBlocks.flatMap((b) => b.knowledgeLinks),
      ]),
    ],
    defaultInFsrs: false,
    lineNo: section.lineNo,
  };
}

function questionsForSection(section, ctx) {
  const { heading, proseLines, rawBlocks, explicitItems, notes } = section;
  const isScenario =
    /(情境|案例|材料|综合应用)/.test(heading) &&
    proseLines.length > 0 &&
    rawBlocks.length >= 2;
  const questions = [...explicitItems];
  if (isScenario) {
    questions.push(scenarioQuestion(section, ctx));
  } else {
    for (const block of rawBlocks) questions.push(adaptCardBlock(block, ctx));
  }

  // 章节笔记可能写在最后，所有题型统一在收齐本节后合并。
  const note = notes.join('\n\n').trim();
  if (note) {
    const links = extractWikiLinks(note);
    for (const question of questions) {
      question.referenceNote = [question.referenceNote, note]
        .filter(Boolean)
        .join('\n\n');
      if (links.length) {
        question.knowledgeLinks = [
          ...new Set([...question.knowledgeLinks, ...links]),
        ];
      }
    }
  }
  return questions;
}

export function parseCardQuestions(document) {
  const items = [];
  for (const section of cardSections(document)) {
    for (const question of questionsForSection(section, document.ctx)) {
      if (!question.contentFingerprint) {
        question.contentFingerprint = computeQuestionFingerprint(question);
      }
      items.push(question);
    }
  }
  return items.sort((a, b) => a.lineNo - b.lineNo);
}
