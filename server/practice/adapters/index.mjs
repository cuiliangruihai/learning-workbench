import {
  extractLeadingParentheticalNote,
  extractWikiLinks,
  stableId,
} from './types.mjs';

const MATH_SUBJECT_RE =
  /(微积分|线性代数|线代|概率论|概率|数学|高等数学|高数|数竞|微分方程|积分|泰勒|极限|格林|隐函数|平面方程|中值定理|级数)/;

export function isMathSubject(subject = '', extraText = '') {
  return MATH_SUBJECT_RE.test(`${subject} ${extraText}`);
}

function encodeAssetPath(rawPath) {
  return rawPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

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

/** 1. 选择题 Adapter */
export const choiceAdapter = {
  id: 'choice',
  priority: 90,
  matchAndParse(block, ctx) {
    const multiChoice = parseChoiceFromMultiline(
      block.stemNoBadge.split(/\r?\n/),
    );
    if (multiChoice) {
      const firstLine = block.answerNoSyllabus.split(/\r?\n/)[0]?.trim() || '';
      const restLines = block.answerNoSyllabus
        .split(/\r?\n/)
        .slice(1)
        .join('\n')
        .trim();
      const keyMatch = firstLine.match(
        /^([A-F]+)(?:\s*[（(](.+)[）)]|\s*[.。:：-]\s*(.+))?$/i,
      );
      const correctKey = keyMatch ? keyMatch[1].toUpperCase() : firstLine;
      const inlineExp = keyMatch
        ? (keyMatch[2] || keyMatch[3] || '').trim()
        : '';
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
        id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
        sourcePath: ctx.sourcePath,
        sourceTitle: ctx.sourceTitle,
        subject: ctx.subject,
        deck: ctx.deck,
        section: block.section,
        kind: 'choice',
        payload,
        sourceBadge: block.sourceBadge,
        stem: multiChoice.cleanStem,
        correctAnswer: correctKey,
        explanation,
        hints: [],
        referenceNote: block.referenceNote,
        knowledgeLinks: block.knowledgeLinks,
        defaultInFsrs: false,
        lineNo: block.lineNo,
      };
    }

    if ((block.section || '').toLowerCase().includes('选择')) {
      const inlineChoice = parseInlineChoice(
        block.stemNoBadge,
        block.answerNoSyllabus,
      );
      if (inlineChoice) {
        const payload = {
          options: inlineChoice.options,
          multiSelect: false,
          correctKeys: [inlineChoice.correctKey],
        };
        return {
          id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
          sourcePath: ctx.sourcePath,
          sourceTitle: ctx.sourceTitle,
          subject: ctx.subject,
          deck: ctx.deck,
          section: block.section,
          kind: 'choice',
          payload,
          sourceBadge: block.sourceBadge,
          stem: inlineChoice.cleanStem,
          correctAnswer: inlineChoice.correctKey,
          explanation: inlineChoice.explanation,
          hints: [],
          referenceNote: block.referenceNote,
          knowledgeLinks: block.knowledgeLinks,
          defaultInFsrs: false,
          lineNo: block.lineNo,
        };
      }
    }
    return null;
  },
};

/** 2. 判断题 Adapter */
export const judgeAdapter = {
  id: 'judge',
  priority: 80,
  matchAndParse(block, ctx) {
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

    const payload = { correctValue: normalized };
    return {
      id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
      sourcePath: ctx.sourcePath,
      sourceTitle: ctx.sourceTitle,
      subject: ctx.subject,
      deck: ctx.deck,
      section: block.section,
      kind: 'judge',
      payload,
      sourceBadge: block.sourceBadge,
      stem: cleanStem,
      correctAnswer: normalized,
      explanation: note,
      hints: [],
      referenceNote: block.referenceNote,
      knowledgeLinks: block.knowledgeLinks,
      defaultInFsrs: false,
      lineNo: block.lineNo,
    };
  },
};

/**
 * 3. 填空题 Adapter
 * Internally adapts sentence blanks (`____`), code blanks (`[1][2]`), and output prediction
 * into one unified "填空题" type.
 */
export const fillAdapter = {
  id: 'fill',
  priority: 70,
  matchAndParse(block, ctx) {
    // Variant A: Code cloze `[1]`, `[2]`
    if (/\[1\]/.test(block.stemNoBadge)) {
      const slots = parseClozeSlots(block.answerNoSyllabus);
      if (slots.length > 0) {
        const fenceMatch = block.stemNoBadge.match(
          /```([\w-]*)\n([\s\S]*?)```/,
        );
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
          const intro =
            colonIdx !== -1 && colonIdx < 45
              ? block.stemNoBadge.slice(0, colonIdx).trim()
              : '补全代码片段空缺部分：';
          const codeBody =
            colonIdx !== -1 && colonIdx < 45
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
        return {
          id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
          sourcePath: ctx.sourcePath,
          sourceTitle: ctx.sourceTitle,
          subject: ctx.subject,
          deck: ctx.deck,
          section: block.section,
          kind: 'fill',
          payload,
          sourceBadge: block.sourceBadge,
          stem: block.stemNoBadge,
          correctAnswer: block.answerNoSyllabus,
          hints: [],
          referenceNote: block.referenceNote,
          knowledgeLinks: block.knowledgeLinks,
          defaultInFsrs: false,
          lineNo: block.lineNo,
        };
      }
    }

    // Variant B: Code output fill ("写出输出")
    if (
      /(写出输出|输出结果|打印结果|执行后输出|运行输出)/.test(
        block.stemNoBadge,
      ) &&
      !/```/.test(block.answerNoSyllabus)
    ) {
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
      if (code) {
        const { core, note } = extractLeadingParentheticalNote(
          block.answerNoSyllabus,
        );
        const expectedOutput = core
          .replace(/^`+|`+$/g, '')
          .replace(/[。.]+$/, '')
          .trim();
        if (expectedOutput) {
          const payload = {
            variant: 'output',
            intro,
            language,
            code,
            expectedOutput,
          };
          return {
            id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
            sourcePath: ctx.sourcePath,
            sourceTitle: ctx.sourceTitle,
            subject: ctx.subject,
            deck: ctx.deck,
            section: block.section,
            kind: 'fill',
            payload,
            sourceBadge: block.sourceBadge,
            stem: block.stemNoBadge,
            correctAnswer: expectedOutput,
            explanation: note,
            hints: [],
            referenceNote: block.referenceNote,
            knowledgeLinks: block.knowledgeLinks,
            defaultInFsrs: false,
            lineNo: block.lineNo,
          };
        }
      }
    }

    // Variant C: Inline text blanks (`________`)
    const blankMatches = block.stemNoBadge.match(/_{4,}/g) || [];
    const secLower = (block.section || '').toLowerCase();
    if (
      !secLower.includes('代码') &&
      (secLower.includes('填空') || blankMatches.length > 0)
    ) {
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
        expectedBlanks: expectedBlanks.length
          ? expectedBlanks
          : [effectiveAnswer],
      };
      return {
        id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
        sourcePath: ctx.sourcePath,
        sourceTitle: ctx.sourceTitle,
        subject: ctx.subject,
        deck: ctx.deck,
        section: block.section,
        kind: 'fill',
        payload,
        sourceBadge: block.sourceBadge,
        stem: block.stemNoBadge,
        correctAnswer: effectiveAnswer,
        explanation: effectiveNote,
        hints: [],
        referenceNote: block.referenceNote,
        knowledgeLinks: block.knowledgeLinks,
        defaultInFsrs: false,
        lineNo: block.lineNo,
      };
    }

    return null;
  },
};

/**
 * 4. 问答题 Adapter (catch-all)
 * Covers short recall Q&A (with FSRS strategy enabled by default), audio phonetic Q&A,
 * open derivations, and coding prompts.
 */
export const qaAdapter = {
  id: 'qa',
  priority: 10,
  matchAndParse(block, ctx) {
    const audioUrls = [];
    const audioRe = /!\[\[([^\]]+\.(?:mp3|wav|m4a|ogg))\]\]/gi;
    let m;
    const combined = `${block.stemNoBadge}\n${block.answerNoSyllabus}`;
    while ((m = audioRe.exec(combined)) !== null) {
      audioUrls.push(`/vault-assets/${encodeAssetPath(m[1].trim())}`);
    }

    const secLower = (block.section || '').toLowerCase();
    const isMath = isMathSubject(
      ctx.subject,
      `${ctx.deck || ''} ${ctx.sourceTitle || ''} ${block.knowledgeLinks.join(' ')}`,
    );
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
      id: stableId(ctx.sourcePath, block.stemNoBadge, block.srId),
      sourcePath: ctx.sourcePath,
      sourceTitle: ctx.sourceTitle,
      subject: ctx.subject,
      deck: ctx.deck,
      section: block.section,
      kind: 'qa',
      payload,
      sourceBadge: block.sourceBadge,
      stem: block.stemNoBadge,
      correctAnswer: block.answerNoSyllabus,
      hints: [],
      referenceNote: block.referenceNote,
      knowledgeLinks: block.knowledgeLinks,
      // Enable FSRS memory-card strategy by default for compact recall / speed sheets / math route cues
      defaultInFsrs: isCompactRecall || ctx.isSpeedSheet || ctx.isMathCueFile,
      lineNo: block.lineNo,
    };
  },
};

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
    id: stableId(ctx.sourcePath, `table::${stem}`),
    sourcePath: ctx.sourcePath,
    sourceTitle: ctx.sourceTitle,
    subject: ctx.subject,
    deck: ctx.deck,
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
