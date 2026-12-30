import {
  extractWikiLinks,
  isMathQuestion,
  questionSource,
} from '../adapters/types.mjs';
import {
  readArchiveSections,
  splitMathParagraphs,
} from './archive-sections.mjs';

function embeddedVariants(block, { ctx, links, badge }) {
  // 只有当前题的作答记录可以衍生换题，文件级记录仅用于展示。
  const paragraphs = splitMathParagraphs(block.recordParts.join('\n\n'));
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
      ...questionSource(ctx, `variant::${cleanStem}`),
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
      lineNo: block.lineNo,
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
  const recordParts = [];
  const trailingUserIdx = firstPara.search(/。\s*用户(?:给出|答|写|提供|表示)/);
  if (trailingUserIdx !== -1) {
    recordParts.push(firstPara.slice(trailingUserIdx + 1).trim());
    firstPara = firstPara.slice(0, trailingUserIdx + 1).trim();
  }

  const solutionParts = [];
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

function numberedParts(block) {
  if (
    block.kind !== 'primary' ||
    block.solution ||
    !/^\d+\.\s/.test(block.stem)
  ) {
    return null;
  }
  const parts = block.stem.split(/\n(?=\d+\.\s)/);
  if (parts.length < 2) return null;
  return parts.map((part, idx) => ({
    id: `sub_${idx + 1}`,
    prompt: part.replace(/^\d+\.\s*/, '').trim(),
    answer: '（结合关联知识笔记与下方作答记录核对步骤）',
  }));
}

function questionForBlock(block, archive) {
  const { ctx, links, badge, isMath, sections, firstPrimary } = archive;
  const { introClue, introHints } = sections;
  const records = block.recordParts.filter(Boolean);
  const hints = [];
  if (block === firstPrimary) {
    if (introClue) hints.push(introClue);
    hints.push(...introHints);
    records.push(...sections.introRecordParts, ...sections.trailingRecordParts);
  }

  const subQuestions = numberedParts(block);
  if (subQuestions) {
    return {
      ...questionSource(ctx, `qa::${ctx.sourceTitle}`),
      section: '解答',
      kind: 'qa',
      payload: isMath
        ? { subQuestions, preferredWorkspace: 'sketch' }
        : { subQuestions },
      sourceBadge: badge,
      stem: introClue || ctx.sourceTitle,
      correctAnswer: '请按各小问逐项核对。',
      hints: [...introHints],
      priorRecord: records.join('\n\n') || undefined,
      knowledgeLinks: links,
      defaultInFsrs: false,
      lineNo: block.lineNo,
    };
  }

  for (const hint of block.hints) {
    if (hint && !hints.includes(hint)) hints.push(hint);
  }
  const variant =
    block.kind === 'variant' ? splitVariantNarrative(block.stem) : null;
  if (variant?.priorRecord) records.unshift(variant.priorRecord);
  const stem = variant?.stem || block.stem;
  const isTitledProblem = block.title === '题目';
  let answer = block.solution;
  if (!answer) {
    if (variant) {
      answer = variant.solution || '（请结合对应知识笔记核对）';
    } else if (isTitledProblem) {
      answer = '（请结合对应知识笔记与历史作答核对关键步骤）';
    } else {
      answer = introClue || '（请结合知识笔记核对）';
    }
  }
  return {
    ...questionSource(ctx, stem),
    section: variant || isTitledProblem ? block.title : '解答',
    kind: 'qa',
    payload: { preferredWorkspace: isMath ? 'sketch' : 'text' },
    sourceBadge: variant ? badge || '变式练习' : badge,
    stem,
    correctAnswer: answer,
    hints,
    priorRecord: records.join('\n\n') || undefined,
    knowledgeLinks: links,
    defaultInFsrs: !variant && !isTitledProblem && Boolean(introClue),
    lineNo: block.lineNo,
  };
}

export function parseProblemArchive(document) {
  const { ctx, lines } = document;
  const sections = readArchiveSections(document);
  if (!sections.problemBlocks.length) return [];

  const archive = {
    ctx,
    sections,
    firstPrimary: sections.problemBlocks.find(
      (block) => block.kind === 'primary',
    ),
    isMath: isMathQuestion(ctx),
    links: [
      ...new Set([
        ...ctx.baseKnowledgeLinks,
        ...extractWikiLinks(lines.join('\n')),
      ]),
    ],
    badge: ctx.sourceTitle.includes('｜')
      ? ctx.sourceTitle.split('｜')[0].trim()
      : undefined,
  };
  const items = [];
  for (const block of sections.problemBlocks) {
    if (!block.stem) continue;
    items.push(questionForBlock(block, archive));
    if (archive.isMath) items.push(...embeddedVariants(block, archive));
  }
  return items;
}
