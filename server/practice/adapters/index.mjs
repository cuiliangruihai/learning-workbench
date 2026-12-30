import { parseFill } from './fill.mjs';
import {
  extractLeadingParentheticalNote,
  isMathQuestion,
  questionSource,
} from './types.mjs';

export { parseTableFillBlock } from './fill.mjs';
export { isMathSubject } from './types.mjs';

function encodeAssetPath(rawPath) {
  return rawPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function parseChoiceFromMultiline(stemLines) {
  const options = [];
  const stemOut = [];
  let seenOptions = false;
  for (const line of stemLines) {
    const m = line
      .trim()
      .match(/^(?:[（(]([A-F])[）)]|([A-F])[.、．])\s+(.+)$/);
    if (m) {
      seenOptions = true;
      const key = (m[1] || m[2]).toUpperCase();
      options.push({ key, text: m[3].trim() });
    } else if (!seenOptions) {
      stemOut.push(line);
    } else if (options.length > 0 && line.trim()) {
      options[options.length - 1].text += '\n' + line.trim();
    }
  }
  if (options.length >= 2) {
    return { cleanStem: stemOut.join('\n').trim(), options };
  }
  return null;
}

function parseInlineChoice(stem, answer) {
  const qIdx = Math.max(stem.lastIndexOf('？'), stem.lastIndexOf('?'));
  if (qIdx === -1) return null;
  const tail = stem.slice(qIdx + 1).trim();
  if (!tail.includes(' / ')) return null;
  const rawOptions = tail
    .split(' / ')
    .map((s) => s.trim())
    .filter(Boolean);
  if (rawOptions.length < 2 || rawOptions.length > 6) return null;

  const keys = ['A', 'B', 'C', 'D', 'E', 'F'];
  const options = rawOptions.map((text, idx) => ({
    key: keys[idx],
    text,
  }));

  let matchedIdx = options.findIndex((o) => answer.trim().startsWith(o.text));
  if (matchedIdx === -1) {
    matchedIdx = options.findIndex((o) =>
      answer.toLowerCase().includes(o.text.toLowerCase()),
    );
  }
  if (matchedIdx === -1) return null;

  const matched = options[matchedIdx];
  let rest = answer.trim();
  if (rest.startsWith(matched.text)) {
    rest = rest
      .slice(matched.text.length)
      .replace(/^[。，.、:：\s]+/, '')
      .trim();
  }
  return {
    cleanStem: stem.slice(0, qIdx + 1).trim(),
    options,
    correctKey: matched.key,
    explanation: rest || undefined,
  };
}

// 显式 sr-id 优先。自动编号依据去掉来源标记的原题干，保留选项和判断题括号。
// 各题型可以清理展示文本，不能因此改变已有进度关联的编号。
function cardAdapter(kind, priority, parse) {
  return {
    id: kind,
    priority,
    matchAndParse(block, ctx) {
      const result = parse(block, ctx);
      if (!result) return null;
      return {
        ...questionSource(ctx, block.stemNoBadge, block.srId),
        section: block.section,
        kind,
        payload: result.payload,
        sourceBadge: block.sourceBadge,
        stem: result.stem ?? block.stemNoBadge,
        correctAnswer: result.correctAnswer ?? block.answerNoSyllabus,
        ...('explanation' in result ? { explanation: result.explanation } : {}),
        hints: [],
        referenceNote: block.referenceNote,
        knowledgeLinks: block.knowledgeLinks,
        defaultInFsrs: result.defaultInFsrs ?? false,
        lineNo: block.lineNo,
      };
    },
  };
}

function parseChoice(block) {
  const multiChoice = parseChoiceFromMultiline(
    block.stemNoBadge.split(/\r?\n/),
  );
  if (multiChoice) {
    const [firstLine, ...rest] = block.answerNoSyllabus.split(/\r?\n/);
    const restLines = rest.join('\n').trim();
    const keyMatch = firstLine
      .trim()
      .match(/^([A-F]+)(?:\s*[（(](.+)[）)]|\s*[.。:：-]\s*(.+))?$/i);
    const correctKey = keyMatch ? keyMatch[1].toUpperCase() : firstLine.trim();
    const inlineExp = keyMatch ? (keyMatch[2] || keyMatch[3] || '').trim() : '';
    const explanation =
      [inlineExp, restLines].filter(Boolean).join('\n') || undefined;
    const correctKeys = correctKey
      .replace(/[^A-F]/g, '')
      .split('')
      .filter(Boolean);

    const payload = {
      options: multiChoice.options,
      multiSelect: correctKeys.length > 1,
      correctKeys: correctKeys.length ? correctKeys : [correctKey],
    };
    return {
      payload,
      stem: multiChoice.cleanStem,
      correctAnswer: correctKey,
      explanation,
    };
  }

  if (!block.section?.includes('选择')) return null;
  const inline = parseInlineChoice(block.stemNoBadge, block.answerNoSyllabus);
  if (!inline) return null;
  return {
    payload: {
      options: inline.options,
      multiSelect: false,
      correctKeys: [inline.correctKey],
    },
    stem: inline.cleanStem,
    correctAnswer: inline.correctKey,
    explanation: inline.explanation,
  };
}

function parseJudge(block) {
  const match = block.answerNoSyllabus.match(
    /^(对|错|正确|错误|True|False)(?:[（(\s。，]|$)/i,
  );
  if (!match) return null;

  const cleanStem = block.stemNoBadge
    .replace(/^【判断】\s*/, '')
    .replace(/[（(]\s*[）)]\s*$/, '')
    .trim();
  const { core, note } = extractLeadingParentheticalNote(
    block.answerNoSyllabus,
  );
  const coreLower = core.toLowerCase();
  const normalized =
    core === '正确' || core === '对' || coreLower === 'true' ? '对' : '错';

  return {
    payload: { correctValue: normalized },
    stem: cleanStem,
    correctAnswer: normalized,
    explanation: note,
  };
}

function parseQa(block, ctx) {
  const audioUrls = [];
  const audioRe = /!\[\[([^\]]+\.(?:mp3|wav|m4a|ogg))\]\]/gi;
  let m;
  const combined = `${block.stemNoBadge}\n${block.answerNoSyllabus}`;
  while ((m = audioRe.exec(combined)) !== null) {
    audioUrls.push(`/vault-assets/${encodeAssetPath(m[1].trim())}`);
  }

  const secLower = (block.section || '').toLowerCase();
  const isMath = isMathQuestion(ctx, block.knowledgeLinks);
  const langMatch = block.answerNoSyllabus.match(/```([\w-]*)\n/);
  const isCodeWrite =
    Boolean(langMatch) ||
    secLower.includes('代码') ||
    block.stemNoBadge.startsWith('【掌握代码');

  const isMathWorkSection =
    isMath &&
    (secLower.includes('解答') ||
      secLower.includes('计算') ||
      secLower.includes('证明') ||
      secLower.includes('推导') ||
      secLower.includes('练习') ||
      secLower.includes('变式'));

  const isCompactRecall =
    audioUrls.length > 0 ||
    (ctx.isSpeedSheet && !isCodeWrite) ||
    (!isCodeWrite &&
      !ctx.isMathCueFile &&
      !isMathWorkSection &&
      !secLower.includes('简答') &&
      !secLower.includes('解答') &&
      block.answerNoSyllabus.length <= 130 &&
      !block.answerNoSyllabus.includes('\n'));

  let preferredWorkspace = 'text';
  if (isCodeWrite) preferredWorkspace = 'code';
  else if (isMath && !isCompactRecall) preferredWorkspace = 'sketch';

  const payload = {
    compact: isCompactRecall,
    preferredWorkspace,
    codeLanguage: langMatch?.[1] || (isCodeWrite ? 'arkts' : undefined),
    audioUrls: audioUrls.length ? audioUrls : undefined,
    reversible: audioUrls.length > 0 || ctx.sourceTitle.includes('双向'),
  };

  return {
    payload,
    defaultInFsrs: isCompactRecall || ctx.isSpeedSheet || ctx.isMathCueFile,
  };
}

export const choiceAdapter = cardAdapter('choice', 90, parseChoice);
export const judgeAdapter = cardAdapter('judge', 80, parseJudge);
export const fillAdapter = cardAdapter('fill', 70, parseFill);
export const qaAdapter = cardAdapter('qa', 10, parseQa);

export const PARSER_ADAPTERS = [
  choiceAdapter,
  judgeAdapter,
  fillAdapter,
  qaAdapter,
].sort((a, b) => b.priority - a.priority);

export function adaptCardBlock(block, ctx) {
  for (const adapter of PARSER_ADAPTERS) {
    const parsed = adapter.matchAndParse(block, ctx);
    if (parsed) return parsed;
  }
  return qaAdapter.matchAndParse(block, ctx);
}
