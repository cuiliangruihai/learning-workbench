import {
  extractLeadingParentheticalNote,
  extractWikiLinks,
  questionSource,
} from './types.mjs';

function parseClozeSlots(answerText) {
  const slots = [];
  const re =
    /`?\[(\d+)\]`?\s*(?:[:：=]\s*)?(?:`([^`]+)`|([^\s\u3000,，;；]+))/g;
  let m;
  while ((m = re.exec(answerText)) !== null) {
    const idx = Number(m[1]);
    const val = (m[2] ?? m[3] ?? '').trim();
    if (idx > 0 && val) {
      slots.push({ index: idx, label: `[${idx}]`, expected: val });
    }
  }
  return slots.sort((a, b) => a.index - b.index);
}

function splitFillBlanks(answerCore) {
  const parts = [];
  let buf = '';
  let inTick = false;
  let parenDepth = 0;
  for (let i = 0; i < answerCore.length; i++) {
    const ch = answerCore[i];
    if (ch === '`') inTick = !inTick;
    else if (ch === '(' || ch === '（') parenDepth++;
    else if ((ch === ')' || ch === '）') && parenDepth > 0) parenDepth--;
    if (ch === '、' && !inTick && parenDepth === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts.map((p) => p.replace(/^`+|`+$/g, '').trim()).filter(Boolean);
}

function parseCodeCloze(block) {
  if (!block.stemNoBadge.includes('[1]')) return null;
  const slots = parseClozeSlots(block.answerNoSyllabus);
  if (!slots.length) return null;
  const fenceMatch = block.stemNoBadge.match(/```([\w-]*)\n([\s\S]*?)```/);
  let payload;
  if (fenceMatch && /\[1\]/.test(fenceMatch[2])) {
    payload = {
      variant: 'code',
      intro:
        block.stemNoBadge.slice(0, fenceMatch.index).trim() ||
        '补全代码空缺部分：',
      language: fenceMatch[1] || 'ts',
      codeTemplate: fenceMatch[2].replace(/\n$/, ''),
      inlineMode: false,
      slots,
    };
  } else {
    const colonIdx = block.stemNoBadge.indexOf('：');
    const hasIntro = colonIdx !== -1 && colonIdx < 45;
    const intro = hasIntro
      ? block.stemNoBadge.slice(0, colonIdx).trim()
      : '补全代码片段空缺部分：';
    const codeBody = hasIntro
      ? block.stemNoBadge.slice(colonIdx + 1).trim()
      : block.stemNoBadge;
    payload = {
      variant: 'code',
      intro,
      language: 'arkts',
      codeTemplate: codeBody.replace(/`/g, ''),
      inlineMode: true,
      slots,
    };
  }
  return { payload };
}

function parseOutput(block) {
  if (
    !/(写出输出|输出结果|打印结果|执行后输出|运行输出)/.test(
      block.stemNoBadge,
    ) ||
    block.answerNoSyllabus.includes('```')
  ) {
    return null;
  }
  const fenceMatch = block.stemNoBadge.match(/```([\w-]*)\n([\s\S]*?)```/);
  let intro = '阅读下列代码，填写输出结果：';
  let language = 'ts';
  let code = '';
  if (fenceMatch) {
    intro = block.stemNoBadge.slice(0, fenceMatch.index).trim() || intro;
    language = fenceMatch[1] || 'ts';
    code = fenceMatch[2].replace(/\n$/, '');
  } else {
    const inlineMatch = block.stemNoBadge.match(/`([^`]+)`/);
    if (inlineMatch) {
      intro =
        block.stemNoBadge
          .slice(0, inlineMatch.index)
          .replace(/[：:]\s*$/, '')
          .trim() || intro;
      code = inlineMatch[1];
    }
  }
  if (!code) return null;
  const { core, note } = extractLeadingParentheticalNote(
    block.answerNoSyllabus,
  );
  const expectedOutput = core
    .replace(/^`+|`+$/g, '')
    .replace(/[。.]+$/, '')
    .trim();
  if (!expectedOutput) return null;
  return {
    payload: { variant: 'output', intro, language, code, expectedOutput },
    correctAnswer: expectedOutput,
    explanation: note,
  };
}

function parseInlineFill(block) {
  const section = block.section || '';
  if (
    section.includes('代码') ||
    (!section.includes('填空') && !/_{4,}/.test(block.stemNoBadge))
  ) {
    return null;
  }
  const { core, note } = extractLeadingParentheticalNote(
    block.answerNoSyllabus,
  );
  const isShortUnitNote =
    note && note.length <= 4 && /^[a-zA-Z0-9]+$/.test(note);
  const effectiveAnswer = isShortUnitNote ? block.answerNoSyllabus : core;
  const effectiveNote = isShortUnitNote ? undefined : note;
  const expectedBlanks = splitFillBlanks(effectiveAnswer);

  const payload = {
    variant: 'inline',
    expectedBlanks: expectedBlanks.length ? expectedBlanks : [effectiveAnswer],
  };
  return {
    payload,
    correctAnswer: effectiveAnswer,
    explanation: effectiveNote,
  };
}

export function parseFill(block) {
  return parseCodeCloze(block) ?? parseOutput(block) ?? parseInlineFill(block);
}

/** Optional declarative table-fill block (` ```fill:table `) for authoring tables in Markdown */
export function parseTableFillBlock(body, lineNo, section, ctx) {
  const lines = body.split(/\r?\n/);
  let stem = '';
  let explanation = '';
  let hint = '';
  let headersLine = '';
  const rawRows = [];

  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (!t) continue;
    if (/^stem\s*:/.test(t)) stem = t.replace(/^stem\s*:\s*/, '').trim();
    else if (/^explanation\s*:/.test(t))
      explanation = t.replace(/^explanation\s*:\s*/, '').trim();
    else if (/^hint\s*:/.test(t)) hint = t.replace(/^hint\s*:\s*/, '').trim();
    else if (/^headers\s*:/.test(t))
      headersLine = t.replace(/^headers\s*:\s*/, '').trim();
    else if (/^row\s*:/.test(t))
      rawRows.push(t.replace(/^row\s*:\s*/, '').trim());
  }

  if (!stem || !headersLine || rawRows.length === 0) return null;
  const headers = headersLine.split('|').map((s) => s.trim());
  let seq = 0;
  const rows = rawRows.map((line) =>
    line.split('|').map((cellText) => {
      const trimmed = cellText.trim();
      const m = trimmed.match(/^\[(.+)\]$/);
      if (m) {
        seq++;
        return { blankId: `c${seq}`, expected: m[1].trim() };
      }
      return { text: trimmed };
    }),
  );
  if (seq === 0) return null;

  return {
    ...questionSource(ctx, `table::${stem}`),
    section,
    kind: 'fill',
    payload: { variant: 'table', headers, rows },
    stem,
    correctAnswer: rawRows.join('\n'),
    explanation: explanation || undefined,
    hints: hint ? [hint] : [],
    knowledgeLinks: Array.from(
      new Set([...ctx.baseKnowledgeLinks, ...extractWikiLinks(body)]),
    ),
    defaultInFsrs: false,
    lineNo,
  };
}
