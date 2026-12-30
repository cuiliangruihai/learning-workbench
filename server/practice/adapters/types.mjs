import crypto from 'node:crypto';

export function stableId(sourcePath, keyText, srId) {
  if (srId) return srId;
  return `q_${crypto
    .createHash('sha1')
    .update(`${sourcePath}::${keyText}`)
    .digest('hex')
    .slice(0, 12)}`;
}

export function questionSource(ctx, keyText, srId) {
  return {
    id: stableId(ctx.sourcePath, keyText, srId),
    sourcePath: ctx.sourcePath,
    sourceTitle: ctx.sourceTitle,
    subject: ctx.subject,
    deck: ctx.deck,
  };
}

export function extractLeadingParentheticalNote(text) {
  const match = text.match(/^([^（(]+?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (!match) return { core: text.trim() };
  return { core: match[1].trim(), note: match[2].trim() };
}

export function extractWikiLinks(text) {
  const links = new Set();
  const re = /(?<!!)\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const inner = m[1].split('|')[0].split('#')[0].trim();
    const target = inner.replace(/^knowledge\//, '').replace(/\.md$/, '');
    if (target && !target.startsWith('assets/')) {
      links.add(target);
    }
  }
  return Array.from(links);
}

const MATH_SUBJECT_RE =
  /(微积分|线性代数|线代|概率论|概率|数学|高等数学|高数|数竞|微分方程|积分|泰勒|极限|格林|隐函数|平面方程|中值定理|级数)/;

export function isMathSubject(subject = '', extraText = '') {
  return MATH_SUBJECT_RE.test(`${subject} ${extraText}`);
}

export function isMathQuestion(ctx, links = ctx.baseKnowledgeLinks) {
  return isMathSubject(
    ctx.subject,
    `${ctx.deck || ''} ${ctx.sourceTitle || ''} ${links.join(' ')}`,
  );
}
