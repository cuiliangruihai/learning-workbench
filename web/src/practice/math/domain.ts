import type { QuestionItem, QuestionProgress } from "../types";

const MATH_META_RE =
  /(数学|高等数学|高数|微积分|线性代数|线代|概率论|数理统计|数学竞赛|CMC|\bmath\b|\bcalculus\b|\balgebra\b)/i;

const NON_MATH_SUBJECT_RE =
  /(操作系统|计算机网络|组成原理|数据结构|英语|音标|移动终端|HarmonyOS|编程)/i;

const HEAVY_LATEX_RE =
  /(\$\$[\s\S]+?\$\$|\\(?:frac|dfrac|tfrac|int|iint|iiint|oint|lim|sum|prod|partial|nabla|infty|sqrt|begin\{|mathrm\{d\}|sin|cos|tan|ln|arcsin|arctan|alpha|beta|theta|lambda|sigma|Delta|Gamma|Omega|vec|hat|overline|equiv|approx|propto))/;

const INLINE_MATH_RE = /\$([^$\n]+)\$/g;

export const DEFAULT_SPLIT_RATIO = 0.32;
export const MIN_SPLIT_RATIO = 0.22;
export const MAX_SPLIT_RATIO = 0.6;

/** Clamps split ratio (review drawer width fraction) to `[0.22, 0.6]`, falling back to `0.32`. */
export function clampSplitRatio(ratio: number | undefined): number {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) {
    return DEFAULT_SPLIT_RATIO;
  }
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

/**
 * Returns true if the question belongs to a math subject/deck or carries substantial math LaTeX.
 */
export function isMathQuestion(q: QuestionItem): boolean {
  // Structured fields and code editors take precedence over subject names.
  if (q.kind === "fill" && q.payload.variant !== "inline") return false;
  if (q.kind === "qa" && q.payload.preferredWorkspace === "code") return false;
  const metaText = `${q.subject} ${q.deck} ${q.sourceTitle} ${q.sourcePath}`;
  if (MATH_META_RE.test(metaText)) {
    return true;
  }
  if (q.kind === "qa" && q.payload.preferredWorkspace === "sketch") {
    return true;
  }
  if (NON_MATH_SUBJECT_RE.test(metaText)) {
    return false;
  }
  const content = `${q.stem}\n${q.correctAnswer}`;
  if (HEAVY_LATEX_RE.test(content)) {
    return true;
  }
  const inlineMatches = content.match(INLINE_MATH_RE);
  return Boolean(inlineMatches && inlineMatches.length >= 2);
}

/**
 * All non-compact math problems (choice, judge, fill, qa) open the split ink scratchpad by default.
 */
export function shouldDefaultSplitInk(q: QuestionItem): boolean {
  if (q.kind === "qa" && q.payload.compact) {
    return false;
  }
  return isMathQuestion(q);
}

function normalizeLink(link: string): string {
  return link.trim().toLowerCase();
}

/** Selects the highest scoring variant for a passed math question, keeping library order on ties. */
export function findBestTransferVariant(
  current: QuestionItem,
  allQuestions: QuestionItem[],
  progressMap: Record<string, QuestionProgress>,
): QuestionItem | undefined {
  if (!isMathQuestion(current)) return undefined;
  const currentLinks = new Set(current.knowledgeLinks.map(normalizeLink).filter(Boolean));
  let best: QuestionItem | undefined;
  let bestScore = -Infinity;

  for (const candidate of allQuestions) {
    if (candidate.id === current.id) continue;

    let sharedLinks = 0;
    if (currentLinks.size) {
      for (const link of candidate.knowledgeLinks) {
        if (currentLinks.has(normalizeLink(link))) sharedLinks++;
      }
    }

    const sameSubject = candidate.subject === current.subject;
    if (!sharedLinks && !sameSubject) continue;

    const sameDeck = sameSubject && candidate.deck === current.deck;
    const unattempted = !progressMap[candidate.id]?.attempts?.length;
    const isCompact = candidate.kind === "qa" && Boolean(candidate.payload.compact);

    let score = sharedLinks * 120;
    if (unattempted) score += 1000;
    if (sameDeck) score += 40;
    if (sameSubject) score += 20;
    if (!isCompact) score += 10;

    // Inspect the stem and LaTeX only if this candidate could win.
    if (score <= bestScore) continue;
    if (!sharedLinks && !isMathQuestion(candidate)) continue;
    best = candidate;
    bestScore = score;
  }
  return best;
}

/**
 * Keeps previous mistake notes, ink snapshots, and reference material locked until the user
 * reveals or submits a fresh attempt when retrying a wrong/partial item or one with `priorRecord`.
 */
export function isAntiPeekLocked(
  q: QuestionItem,
  prog: QuestionProgress | undefined,
  revealed: boolean,
): boolean {
  if (revealed) return false;
  if (q.priorRecord && q.priorRecord.trim().length > 0) return true;
  if (prog?.mistakeActive) return true;
  return Boolean(
    prog?.attempts?.some((attempt) => attempt.outcome === "wrong" || attempt.outcome === "partial"),
  );
}
