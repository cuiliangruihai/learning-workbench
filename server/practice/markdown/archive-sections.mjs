import { isCodeFence, parseCalloutBlock } from './document.mjs';

export function splitMathParagraphs(text) {
  const paragraphs = [];
  let buf = [];
  let inDisplayMath = false;
  let inFence = false;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (isCodeFence(trimmed)) inFence = !inFence;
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

export function readArchiveSections({ lines: bodyLines, firstLine }) {
  const introClueLines = [];
  const introHints = [];
  const introRecordParts = [];
  const trailingRecordParts = [];
  const problemBlocks = [];

  let currentBlock = null;
  let textLines = introClueLines;
  let record = null;
  let inVariantContainer = false;
  let inGlobalRecord = false;
  let inFence = false;

  function finishRecord() {
    if (!record) return;
    const text = record.lines.join('\n').trim();
    if (text) record.target.push(`**${record.heading}**\n\n${text}`);
    record = null;
  }

  function startProblem(kind, title, lineNo) {
    finishRecord();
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
    textLines = currentBlock.stemLines;
  }

  function startSection(level, title, lineNo) {
    const role = classifyArchiveHeading(title);
    if (level === 2) {
      inVariantContainer = role === 'variant';
      inGlobalRecord = role === 'record';
    }
    if (role === 'primary') {
      inGlobalRecord = false;
      startProblem('primary', title, lineNo);
      return;
    }
    if (role === 'variant' || (inVariantContainer && role === 'other')) {
      if (role === 'variant') inGlobalRecord = false;
      // “## 练习”下的首个小标题接管空的占位题，保留实际题目所在行。
      if (
        level > 2 &&
        currentBlock?.kind === 'variant' &&
        !currentBlock.stemLines.some((line) => line.trim())
      ) {
        currentBlock.title = title;
        currentBlock.lineNo = lineNo;
        textLines = currentBlock.stemLines;
      } else {
        startProblem('variant', title, lineNo);
      }
      return;
    }
    if (level > 2 && role === 'other') return;

    finishRecord();
    if (role === 'record') {
      // 二级作答记录属于整份档案，更深的记录跟随当前题。
      const isGlobal = level === 2 || !currentBlock;
      if (isGlobal) inGlobalRecord = true;
      record = {
        target: isGlobal ? trailingRecordParts : currentBlock.recordParts,
        heading: title,
        lines: [],
      };
    } else if (currentBlock && (role === 'hint' || role === 'solution')) {
      textLines =
        role === 'hint' ? currentBlock.hintLines : currentBlock.solutionParts;
    } else if (level === 2) {
      currentBlock = null;
      textLines = introClueLines;
    }
  }

  function addCallout(callout) {
    const role = classifyArchiveCallout(callout);
    if (!currentBlock && inGlobalRecord) {
      trailingRecordParts.push(callout.body);
    } else if (role === 'hint') {
      const hints = currentBlock?.hints ?? introHints;
      hints.push(...splitProgressiveHints(callout.body));
    } else if (role === 'solution') {
      currentBlock?.solutionParts.push(callout.body);
    } else {
      const records = currentBlock?.recordParts ?? introRecordParts;
      records.push(callout.body);
    }
  }

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();
    if (isCodeFence(trimmed)) inFence = !inFence;

    const heading = !inFence && trimmed.match(/^(#{2,4})\s+(.+)$/);
    if (heading) {
      startSection(heading[1].length, heading[2].trim(), firstLine + i);
      continue;
    }
    const callout = !inFence && parseCalloutBlock(bodyLines, i);
    if (callout) {
      addCallout(callout);
      i = callout.endIndex;
      continue;
    }
    (record?.lines ?? textLines).push(line);
  }

  finishRecord();
  return {
    introClue: introClueLines.join('\n').trim(),
    introHints,
    introRecordParts,
    trailingRecordParts,
    problemBlocks: problemBlocks.map((block) => ({
      kind: block.kind,
      title: block.title,
      lineNo: block.lineNo,
      stem: block.stemLines.join('\n').trim(),
      solution: block.solutionParts.join('\n').trim(),
      hints: [
        ...block.hints,
        ...splitProgressiveHints(block.hintLines.join('\n')),
      ],
      recordParts: block.recordParts,
    })),
  };
}
