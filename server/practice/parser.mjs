import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  adaptCardBlock,
  isMathSubject,
  parseTableFillBlock,
} from './adapters/index.mjs';
import { extractWikiLinks, stableId } from './adapters/types.mjs';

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

export function extractSyllabusReference(text) {
  const markers = ['（提纲', '(提纲'];
  let startIdx = -1;
  let openChar = '（';
  let closeChar = '）';

  for (const marker of markers) {
    const idx = text.indexOf(marker);
    if (idx !== -1 && (startIdx === -1 || idx < startIdx)) {
      startIdx = idx;
      openChar = marker[0];
      closeChar = openChar === '（' ? '）' : ')';
    }
  }
  if (startIdx === -1) return { main: text.trim() };

  let depth = 0;
  let endIdx = -1;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === openChar || ch === '(' || ch === '（') depth++;
    else if (ch === closeChar || ch === ')' || ch === '）') {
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

function parseBlockquoteLines(lines) {
  const answerLines = [];
  const referenceLines = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^`{3,}|^~{3,}/.test(trimmed)) {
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

function parseCalloutBlock(lines, startIndex) {
  const first = lines[startIndex]?.trim();
  const match = first?.match(/^>\s*\[!([a-zA-Z0-9_-]+)\][+-]?\s*(.*)$/);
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

function splitMathParagraphs(text) {
  const paragraphs = [];
  let buf = [];
  let inDisplayMath = false;
  let inFence = false;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^`{3,}|^~{3,}/.test(trimmed)) inFence = !inFence;
    if (!inFence && /^\$\$/.test(trimmed) && !/^\$\$.+\$\$$/.test(trimmed)) {
      inDisplayMath = !inDisplayMath;
    }
    if (!trimmed && !inFence && !inDisplayMath) {
      if (buf.length > 0) {
        paragraphs.push(buf.join('\n').trim());
        buf = [];
      }
    } else {
      buf.push(line);
    }
  }
  if (buf.length > 0) {
    paragraphs.push(buf.join('\n').trim());
  }
  return paragraphs.filter(Boolean);
}

function splitProgressiveHints(body) {
  const trimmed = body.trim();
  if (!trimmed) return [];
  const paragraphs = splitMathParagraphs(trimmed);
  const out = [];
  for (const para of paragraphs) {
    const lines = para.split(/\r?\n/);
    if (
      lines.length > 1 &&
      lines.every((l) => /^(?:\d+[.)、]|[-*])\s+/.test(l.trim()))
    ) {
      for (const l of lines) {
        out.push(
          l
            .trim()
            .replace(/^(?:\d+[.)、]|[-*])\s+/, '')
            .trim(),
        );
      }
    } else {
      out.push(para);
    }
  }
  return out.filter(Boolean);
}

function classifyArchiveCallout(callout) {
  if (
    callout.kind === 'tip' ||
    callout.kind === 'hint' ||
    /提示|切入点|思路/.test(callout.title)
  ) {
    return 'hint';
  }
  if (
    callout.kind === 'example' ||
    /参考解|Codex\s*参考解|解法|标准解|答案|解析/.test(callout.title)
  ) {
    return 'solution';
  }
  return 'record';
}

function classifyArchiveHeading(title) {
  if (/^(?:原题|题目)(?:$|[\s：:])/.test(title)) return 'primary';
  if (
    /^(?:练习|相近练习|变式(?:练习|题)?)(?:$|[\s：:0-9一二三四五六七八九十])/.test(
      title,
    )
  ) {
    return 'variant';
  }
  if (/^(?:提示|切入点|思路提示)(?:$|[\s：:])/.test(title)) return 'hint';
  if (
    /^(?:参考解法|Codex\s*参考解法|解法|标准解|参考答案|答案|解析)(?:$|[\s：:])/.test(
      title,
    )
  ) {
    return 'solution';
  }
  if (/(?:作答|留存|记录|讨论|复盘|错因)/.test(title)) return 'record';
  return 'other';
}

function extractEmbeddedTransferVariant(recordBody, ctx, links, badge, lineNo) {
  const paragraphs = splitMathParagraphs(recordBody);
  const variants = [];
  for (const para of paragraphs) {
    const match = para.match(/^(?:随后换题为|换题为)\s*([\s\S]+)$/);
    if (!match) continue;
    const content = match[1].trim();
    const userSplit = content.search(/[。；;\s]+用户(?:答|给出|写|提供|表示)/);
    const stemRaw =
      userSplit !== -1 ? content.slice(0, userSplit).trim() : content;
    const rest = userSplit !== -1 ? content.slice(userSplit).trim() : '';
    const cleanStem = stemRaw
      .replace(/，\s*仍求/, '，求')
      .replace(/^[，,。\s]+/, '')
      .trim();
    if (!cleanStem) continue;

    let answer = '';
    const draftMatch = rest.match(
      /提供(?:正确)?草稿[：:]\s*([\s\S]+?)(?:。[^。]*?(?:换题|未另给提示|尚未检测)[\s\S]*)?$/,
    );
    if (draftMatch) {
      answer = draftMatch[1].trim();
    } else {
      const ansMatch = rest.match(/用户答\s*([^\s。；;，,]+)/);
      if (ansMatch) answer = ansMatch[1].trim();
    }

    variants.push({
      id: stableId(ctx.sourcePath, `variant::${cleanStem}`),
      sourcePath: ctx.sourcePath,
      sourceTitle: ctx.sourceTitle,
      subject: ctx.subject,
      deck: ctx.deck,
      section: '变式练习',
      kind: 'qa',
      payload: { preferredWorkspace: 'sketch' },
      sourceBadge: badge,
      stem: cleanStem.endsWith('。') ? cleanStem : `${cleanStem}。`,
      correctAnswer: answer || '（请结合对应知识笔记核对）',
      hints: [],
      priorRecord: rest.replace(/^[。；;\s]+/, '') || undefined,
      knowledgeLinks: links,
      defaultInFsrs: false,
      lineNo,
    });
  }
  return variants;
}

const RECORD_PARA_RE = /^(?:用户|草稿|Codex|当时|此前|图中|本题|尚未)/;

function splitVariantNarrative(rawContent) {
  const paragraphs = splitMathParagraphs(rawContent);
  if (paragraphs.length === 0) {
    return { stem: '', solution: '', priorRecord: '' };
  }

  let firstPara = paragraphs[0].replace(/^题目[：:]\s*/, '').trim();
  const inlineRecordParts = [];
  const trailingUserIdx = firstPara.search(/。\s*用户(?:给出|答|写|提供|表示)/);
  if (trailingUserIdx !== -1) {
    inlineRecordParts.push(firstPara.slice(trailingUserIdx + 1).trim());
    firstPara = firstPara.slice(0, trailingUserIdx + 1).trim();
  }

  const solutionParts = [];
  const recordParts = [...inlineRecordParts];
  for (const para of paragraphs.slice(1)) {
    if (RECORD_PARA_RE.test(para)) {
      recordParts.push(para);
    } else {
      solutionParts.push(para);
    }
  }

  return {
    stem: firstPara,
    solution: solutionParts.join('\n\n'),
    priorRecord: recordParts.join('\n\n'),
  };
}

function collectArchiveStructure(lines, bodyStartLine) {
  const bodyLines = lines.slice(bodyStartLine);
  const introClueLines = [];
  const introHints = [];
  const introRecordParts = [];
  const trailingRecordParts = [];
  const problemBlocks = [];

  let currentBlock = null;
  let currentSubRole = 'stem';
  let currentRecordBuf = null;
  let inVariantContainer = false;
  let inGlobalRecord = false;
  let inFence = false;

  const flushRecordBuf = () => {
    if (currentRecordBuf) {
      const text = currentRecordBuf.lines.join('\n').trim();
      if (text) {
        currentRecordBuf.target.push(
          currentRecordBuf.heading
            ? `**${currentRecordBuf.heading}**\n\n${text}`
            : text,
        );
      }
      currentRecordBuf = null;
    }
  };

  const pushProblemBlock = (kind, title, lineNo) => {
    flushRecordBuf();
    currentBlock = {
      kind,
      title,
      lineNo,
      stemLines: [],
      hintLines: [],
      hints: [],
      solutionParts: [],
      recordParts: [],
    };
    problemBlocks.push(currentBlock);
    currentSubRole = 'stem';
  };

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();
    const absLineNo = bodyStartLine + i + 1;

    if (/^`{3,}|^~{3,}/.test(trimmed)) {
      inFence = !inFence;
    }

    const headingMatch = !inFence && trimmed.match(/^(#{2,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      const role = classifyArchiveHeading(title);

      if (level === 2) {
        flushRecordBuf();
        inVariantContainer = role === 'variant';
        inGlobalRecord = role === 'record';
        if (role === 'primary') {
          pushProblemBlock('primary', title, absLineNo);
        } else if (role === 'variant') {
          pushProblemBlock('variant', title, absLineNo);
        } else if (role === 'record') {
          currentRecordBuf = {
            target: trailingRecordParts,
            heading: title,
            lines: [],
          };
        } else if ((role === 'hint' || role === 'solution') && currentBlock) {
          currentSubRole = role;
        } else {
          currentBlock = null;
          currentSubRole = 'stem';
        }
      } else if (role === 'primary') {
        inGlobalRecord = false;
        pushProblemBlock('primary', title, absLineNo);
      } else if (role === 'variant') {
        inGlobalRecord = false;
        if (
          currentBlock &&
          currentBlock.kind === 'variant' &&
          currentBlock.stemLines.join('').trim() === ''
        ) {
          currentBlock.title = title;
          currentBlock.lineNo = absLineNo;
          currentSubRole = 'stem';
        } else {
          pushProblemBlock('variant', title, absLineNo);
        }
      } else if (role === 'hint' || role === 'solution' || role === 'record') {
        flushRecordBuf();
        if (currentBlock) {
          currentSubRole = role;
          if (role === 'record') {
            currentRecordBuf = {
              target: currentBlock.recordParts,
              heading: title,
              lines: [],
            };
          }
        } else if (role === 'record') {
          inGlobalRecord = true;
          currentRecordBuf = {
            target: trailingRecordParts,
            heading: title,
            lines: [],
          };
        }
      } else if (inVariantContainer) {
        if (
          currentBlock &&
          currentBlock.kind === 'variant' &&
          currentBlock.stemLines.join('').trim() === ''
        ) {
          currentBlock.title = title;
          currentBlock.lineNo = absLineNo;
          currentSubRole = 'stem';
        } else {
          pushProblemBlock('variant', title, absLineNo);
        }
      }
      continue;
    }

    if (!inFence && trimmed.startsWith('> [!')) {
      const callout = parseCalloutBlock(bodyLines, i);
      if (callout) {
        const cRole = classifyArchiveCallout(callout);
        if (currentBlock) {
          if (cRole === 'hint') {
            currentBlock.hints.push(...splitProgressiveHints(callout.body));
          } else if (cRole === 'solution') {
            currentBlock.solutionParts.push(callout.body);
          } else {
            currentBlock.recordParts.push(callout.body);
          }
        } else if (inGlobalRecord) {
          trailingRecordParts.push(callout.body);
        } else if (cRole === 'hint') {
          introHints.push(...splitProgressiveHints(callout.body));
        } else if (cRole === 'record') {
          introRecordParts.push(callout.body);
        }
        i = callout.endIndex;
        continue;
      }
    }

    if (currentRecordBuf) {
      currentRecordBuf.lines.push(line);
      continue;
    }

    if (!currentBlock) {
      introClueLines.push(line);
      continue;
    }

    if (currentSubRole === 'hint') {
      currentBlock.hintLines.push(line);
    } else if (currentSubRole === 'solution') {
      currentBlock.solutionParts.push(line);
    } else {
      currentBlock.stemLines.push(line);
    }
  }

  flushRecordBuf();
  return {
    fullBody: bodyLines.join('\n'),
    introClue: introClueLines.join('\n').trim(),
    introHints,
    introRecordParts,
    trailingRecordParts,
    problemBlocks,
  };
}

function buildArchiveBlockHints(block, isPrimary, introClue, introHints) {
  const hints = [];
  if (isPrimary && introClue) hints.push(introClue);
  if (isPrimary && introHints.length > 0) hints.push(...introHints);
  for (const h of block.hints) {
    if (h && !hints.includes(h)) hints.push(h);
  }
  const headingHints = splitProgressiveHints(block.hintLines.join('\n').trim());
  for (const h of headingHints) {
    if (h && !hints.includes(h)) hints.push(h);
  }
  return hints;
}

function parseMathProblemArchive(lines, bodyStartLine, ctx) {
  const parsed = collectArchiveStructure(lines, bodyStartLine);
  const isMath = isMathSubject(
    ctx.subject,
    `${ctx.deck || ''} ${ctx.sourceTitle || ''} ${ctx.baseKnowledgeLinks.join(' ')}`,
  );
  const links = Array.from(
    new Set([...ctx.baseKnowledgeLinks, ...extractWikiLinks(parsed.fullBody)]),
  );
  const badge = ctx.sourceTitle.includes('｜')
    ? ctx.sourceTitle.split('｜')[0].trim()
    : undefined;

  const items = [];
  const primaryBlock = parsed.problemBlocks.find((b) => b.kind === 'primary');

  for (const block of parsed.problemBlocks) {
    const rawStem = block.stemLines.join('\n').trim();
    if (!rawStem) continue;

    const isPrimary = block === primaryBlock;
    const hints = buildArchiveBlockHints(
      block,
      isPrimary,
      parsed.introClue,
      parsed.introHints,
    );
    const solutionText = block.solutionParts.join('\n').trim();
    const recordParts = [...block.recordParts.filter(Boolean)];
    if (isPrimary) {
      recordParts.push(
        ...parsed.introRecordParts,
        ...parsed.trailingRecordParts,
      );
    }

    const embeddedVariants = isMath
      ? extractEmbeddedTransferVariant(
          block.recordParts.join('\n\n'),
          ctx,
          links,
          badge,
          block.lineNo,
        )
      : [];

    if (block.kind === 'primary') {
      const numbered = rawStem
        .split(/\n(?=\d+\.\s)/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (
        numbered.length > 1 &&
        /^\d+\.\s/.test(numbered[0]) &&
        !solutionText
      ) {
        const subQuestions = numbered.map((part, idx) => ({
          id: `sub_${idx + 1}`,
          prompt: part.replace(/^\d+\.\s*/, '').trim(),
          answer: '（结合关联知识笔记与下方作答记录核对步骤）',
        }));
        items.push({
          id: stableId(ctx.sourcePath, `qa::${ctx.sourceTitle}`),
          sourcePath: ctx.sourcePath,
          sourceTitle: ctx.sourceTitle,
          subject: ctx.subject,
          deck: ctx.deck,
          section: '解答',
          kind: 'qa',
          payload: isMath
            ? { subQuestions, preferredWorkspace: 'sketch' }
            : { subQuestions },
          sourceBadge: badge,
          stem: parsed.introClue || ctx.sourceTitle,
          correctAnswer: '请按各小问逐项核对。',
          hints: [...parsed.introHints],
          priorRecord: recordParts.join('\n\n') || undefined,
          knowledgeLinks: links,
          defaultInFsrs: false,
          lineNo: block.lineNo,
        });
        items.push(...embeddedVariants);
        continue;
      }

      const defaultAnswer =
        solutionText ||
        (block.title === '题目'
          ? '（请结合对应知识笔记与历史作答核对关键步骤）'
          : parsed.introClue || '（请结合知识笔记核对）');
      items.push({
        id: stableId(ctx.sourcePath, rawStem),
        sourcePath: ctx.sourcePath,
        sourceTitle: ctx.sourceTitle,
        subject: ctx.subject,
        deck: ctx.deck,
        section: block.title === '题目' ? '题目' : '解答',
        kind: 'qa',
        payload: { preferredWorkspace: isMath ? 'sketch' : 'text' },
        sourceBadge: badge,
        stem: rawStem,
        correctAnswer: defaultAnswer,
        hints,
        priorRecord: recordParts.join('\n\n') || undefined,
        knowledgeLinks: links,
        defaultInFsrs:
          block.title !== '题目' ? Boolean(parsed.introClue) : false,
        lineNo: block.lineNo,
      });
      items.push(...embeddedVariants);
    } else {
      const split = splitVariantNarrative(rawStem);
      const variantStem = split.stem || rawStem;
      const variantAnswer =
        solutionText || split.solution || '（请结合对应知识笔记核对）';
      const variantRecords = [...recordParts];
      if (split.priorRecord) variantRecords.unshift(split.priorRecord);

      items.push({
        id: stableId(ctx.sourcePath, variantStem),
        sourcePath: ctx.sourcePath,
        sourceTitle: ctx.sourceTitle,
        subject: ctx.subject,
        deck: ctx.deck,
        section: block.title,
        kind: 'qa',
        payload: { preferredWorkspace: isMath ? 'sketch' : 'text' },
        sourceBadge: badge || '变式练习',
        stem: variantStem,
        correctAnswer: variantAnswer,
        hints,
        priorRecord: variantRecords.join('\n\n') || undefined,
        knowledgeLinks: links,
        defaultInFsrs: false,
        lineNo: block.lineNo,
      });
      items.push(...embeddedVariants);
    }
  }

  return items;
}

export function parseMarkdownPracticeFile(content, relativePath) {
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

  const sections = [];
  let currentH2 = '';
  let currentH3 = '';
  let currentAcc = {
    heading: '',
    lineNo: fm.bodyStartLine + 1,
    proseLines: [],
    rawBlocks: [],
    explicitItems: [],
    notes: [],
  };
  sections.push(currentAcc);

  let inFence = false;
  let tableBlockStart = -1;
  let tableBlockLines = [];
  let blockStart = fm.bodyStartLine;
  let separatorIdx = -1;

  const currentSectionLabel = () =>
    [currentH2, currentH3].filter(Boolean).join(' / ') || undefined;

  const flushMultiline = (endIdx) => {
    if (separatorIdx <= blockStart || separatorIdx >= endIdx) return;
    const front = lines.slice(blockStart, separatorIdx).join('\n').trim();
    const back = lines
      .slice(separatorIdx + 1, endIdx + 1)
      .join('\n')
      .trim();
    if (!front || !back) return;
    currentAcc.rawBlocks.push(
      makeRawBlock(
        front,
        back,
        blockStart + 1,
        currentSectionLabel(),
        fm.knowledge,
      ),
    );
  };

  for (let i = fm.bodyStartLine; i <= lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (tableBlockStart !== -1) {
      if (/^`{3,}\s*$/.test(trimmed)) {
        const parsed = parseTableFillBlock(
          tableBlockLines.join('\n'),
          tableBlockStart + 1,
          currentSectionLabel(),
          ctx,
        );
        if (parsed) currentAcc.explicitItems.push(parsed);
        tableBlockStart = -1;
        tableBlockLines = [];
        blockStart = i + 1;
      } else {
        tableBlockLines.push(line);
      }
      continue;
    }

    if (
      separatorIdx === -1 &&
      !inFence &&
      /^`{3,}(?:fill:table|adapter:table_fill)\s*$/.test(trimmed)
    ) {
      tableBlockStart = i;
      tableBlockLines = [];
      continue;
    }

    if (/^`{3,}|^~{3,}/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (separatorIdx === -1 && trimmed.startsWith('> [!')) {
      const callout = parseCalloutBlock(lines, i);
      if (callout) {
        const noteText = callout.title
          ? `**${callout.title}**\n\n${callout.body}`
          : callout.body;
        currentAcc.notes.push(noteText);
        i = callout.endIndex;
        blockStart = i + 1;
        continue;
      }
    }

    const isHeading = /^#{1,6}\s+/.test(trimmed);
    const isTagLine = trimmed.startsWith('#flashcards');
    const isComment = trimmed.startsWith('<!--') || trimmed.startsWith('%%');

    if (!trimmed || isHeading || isTagLine || isComment) {
      if (separatorIdx !== -1) {
        flushMultiline(i - 1);
        separatorIdx = -1;
      } else if (blockStart < i) {
        const prose = lines.slice(blockStart, i).join('\n').trim();
        if (prose && !prose.startsWith('#') && !prose.startsWith('|')) {
          currentAcc.proseLines.push(prose);
        }
      }

      if (isHeading) {
        if (trimmed.startsWith('## ')) {
          currentH2 = trimmed.slice(3).trim();
          currentH3 = '';
        } else if (trimmed.startsWith('### ')) {
          currentH3 = trimmed.slice(4).trim();
        }
        currentAcc = {
          heading: currentH3 || currentH2,
          lineNo: i + 1,
          proseLines: [],
          rawBlocks: [],
          explicitItems: [],
          notes: [],
        };
        sections.push(currentAcc);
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
      if (front && back) {
        currentAcc.rawBlocks.push(
          makeRawBlock(front, back, i + 1, currentSectionLabel(), fm.knowledge),
        );
      }
      blockStart = i + 1;
    }
  }

  const items = [];
  for (const sec of sections) {
    const secNoteText = sec.notes.join('\n\n').trim() || undefined;
    const secNoteLinks = secNoteText ? extractWikiLinks(secNoteText) : [];

    for (const exp of sec.explicitItems) {
      if (secNoteText) {
        exp.referenceNote = exp.referenceNote
          ? `${exp.referenceNote}\n\n${secNoteText}`
          : secNoteText;
      }
      if (secNoteLinks.length) {
        exp.knowledgeLinks = Array.from(
          new Set([...exp.knowledgeLinks, ...secNoteLinks]),
        );
      }
      items.push(exp);
    }

    // Group scenario sections (shared context + >=2 sub-questions) as one multi-part QA question
    const isScenarioSection =
      /(情境|案例|材料|综合应用)/.test(sec.heading) &&
      sec.proseLines.length > 0 &&
      sec.rawBlocks.length >= 2;

    if (isScenarioSection) {
      const context = sec.proseLines.join('\n\n');
      const subQuestions = sec.rawBlocks.map((b, idx) => ({
        id: `sub_${idx + 1}`,
        prompt: b.stemNoBadge,
        answer: b.answerNoSyllabus,
      }));
      items.push({
        id: stableId(ctx.sourcePath, `qa::${sec.heading}`),
        sourcePath: ctx.sourcePath,
        sourceTitle: ctx.sourceTitle,
        subject: ctx.subject,
        deck: ctx.deck,
        section: sec.heading,
        kind: 'qa',
        payload: { subQuestions },
        sourceBadge: sec.heading,
        stem: context,
        correctAnswer: subQuestions
          .map((s, idx) => `(${idx + 1}) ${s.answer}`)
          .join('\n\n'),
        hints: [],
        referenceNote: secNoteText,
        knowledgeLinks: Array.from(
          new Set([
            ...fm.knowledge,
            ...extractWikiLinks(context),
            ...sec.rawBlocks.flatMap((b) => b.knowledgeLinks),
            ...secNoteLinks,
          ]),
        ),
        defaultInFsrs: false,
        lineNo: sec.lineNo,
      });
      continue;
    }

    for (const block of sec.rawBlocks) {
      const adapted = adaptCardBlock(block, ctx);
      if (secNoteText) {
        adapted.referenceNote = adapted.referenceNote
          ? `${adapted.referenceNote}\n\n${secNoteText}`
          : secNoteText;
      }
      if (secNoteLinks.length) {
        adapted.knowledgeLinks = Array.from(
          new Set([...adapted.knowledgeLinks, ...secNoteLinks]),
        );
      }
      items.push(adapted);
    }
  }

  if (items.length > 0) {
    return items.sort((a, b) => a.lineNo - b.lineNo);
  }

  return parseMathProblemArchive(lines, fm.bodyStartLine, ctx);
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
