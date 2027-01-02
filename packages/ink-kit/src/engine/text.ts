import { createInkId, quantizeCoord, clamp, type InkRect } from './geometry';
import { resolveInkColor } from './palette';
import type { InkColorRole, InkTextItem, InkTheme } from './types';

export const DEFAULT_TEXT_FONT_SIZE = 18;
export const TEXT_LINE_HEIGHT_RATIO = 1.42;
export const TEXT_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Helvetica Neue', sans-serif";

/** Normalizes line endings and trims trailing empty space while preserving paragraph breaks. */
export function normalizePastedText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/\s+$/, '').replace(/^\n+/, '');
}

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '−': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  T: 'ᵀ',
  t: 'ᵗ',
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '−': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  x: 'ₓ',
};

const LATEX_SYMBOLS: readonly [RegExp, string][] = [
  [/\\(?:left|right|big|Big|bigg|Bigg)\b/g, ''],
  [/\\(?:quad|qquad)\b/g, ' '],
  [/\\[,;:!]/g, ' '],
  [/\\(?:top|intercal)\b/g, 'ᵀ'],
  [/\\times\b/g, '×'],
  [/\\div\b/g, '÷'],
  [/\\cdot\b/g, '·'],
  [/\\pm\b/g, '±'],
  [/\\mp\b/g, '∓'],
  [/\\(?:le|leq|leqslant)\b/g, '≤'],
  [/\\(?:ge|geq|geqslant)\b/g, '≥'],
  [/\\(?:ne|neq)\b/g, '≠'],
  [/\\approx\b/g, '≈'],
  [/\\equiv\b/g, '≡'],
  [/\\infty\b/g, '∞'],
  [/\\partial\b/g, '∂'],
  [/\\nabla\b/g, '∇'],
  [/\\sum\b/g, '∑'],
  [/\\prod\b/g, '∏'],
  [/\\int\b/g, '∫'],
  [/\\in\b/g, '∈'],
  [/\\notin\b/g, '∉'],
  [/\\subset\b/g, '⊂'],
  [/\\subseteq\b/g, '⊆'],
  [/\\cup\b/g, '∪'],
  [/\\cap\b/g, '∩'],
  [/\\forall\b/g, '∀'],
  [/\\exists\b/g, '∃'],
  [/\\(?:to|rightarrow)\b/g, '→'],
  [/\\leftarrow\b/g, '←'],
  [/\\leftrightarrow\b/g, '↔'],
  [/\\Rightarrow\b/g, '⇒'],
  [/\\Leftrightarrow\b/g, '⇔'],
  [/\\alpha\b/g, 'α'],
  [/\\beta\b/g, 'β'],
  [/\\gamma\b/g, 'γ'],
  [/\\delta\b/g, 'δ'],
  [/\\(?:epsilon|varepsilon)\b/g, 'ε'],
  [/\\theta\b/g, 'θ'],
  [/\\lambda\b/g, 'λ'],
  [/\\mu\b/g, 'μ'],
  [/\\pi\b/g, 'π'],
  [/\\sigma\b/g, 'σ'],
  [/\\(?:phi|varphi)\b/g, 'φ'],
  [/\\omega\b/g, 'ω'],
  [/\\Delta\b/g, 'Δ'],
  [/\\Sigma\b/g, 'Σ'],
  [/\\Omega\b/g, 'Ω'],
  [/\\ldots|\\dots|\\cdots/g, '…'],
  [/\\([{}|])/g, '$1'],
];

function mapScript(
  raw: string,
  table: Readonly<Record<string, string>>,
  fallbackPrefix: string,
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let mapped = '';
  for (const ch of trimmed) {
    const sub = table[ch];
    if (!sub)
      return `${fallbackPrefix}${trimmed.length === 1 ? trimmed : `{${trimmed}}`}`;
    mapped += sub;
  }
  return mapped;
}

/** Converts simple LaTeX math annotations into clean single-line readable Unicode text. */
export function latexToReadableText(latex: string): string {
  let out = latex.trim();
  // Unwrap styling commands like \mathsf{T}, \mathbf{A}, \text{...}, \mathrm{d}.
  for (let pass = 0; pass < 3; pass++) {
    out = out.replace(
      /\\(?:mathsf|mathbf|mathrm|mathit|mathcal|mathbb|operatorname|text|textbf|textit)\{([^{}]*)\}/g,
      '$1',
    );
    out = out.replace(/\\sqrt\{([^{}]*)\}/g, '√($1)');
    out = out.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1)/($2)');
  }
  for (const [pattern, replacement] of LATEX_SYMBOLS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\^\{([^{}]*)\}/g, (_, g: string) =>
    mapScript(g, SUPERSCRIPT_MAP, '^'),
  );
  out = out.replace(/\^([A-Za-z0-9+\-−=()])/g, (_, g: string) =>
    mapScript(g, SUPERSCRIPT_MAP, '^'),
  );
  out = out.replace(/_\{([^{}]*)\}/g, (_, g: string) =>
    mapScript(g, SUBSCRIPT_MAP, '_'),
  );
  out = out.replace(/_([A-Za-z0-9+\-−=()])/g, (_, g: string) =>
    mapScript(g, SUBSCRIPT_MAP, '_'),
  );
  return out.replace(/\s+/g, ' ').replace(/[{}]/g, '').trim();
}

/** Folds Unicode mathematical alphanumeric code points to plain ASCII for duplicate detection. */
function foldMathText(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '−') {
      out += '-';
      continue;
    }
    if (/\s/.test(ch)) continue;
    // Mathematical Bold / Italic / Bold Italic / Sans / Mono Latin & digits.
    const ranges: readonly [number, number, number][] = [
      [0x1d400, 0x1d419, 0x41],
      [0x1d41a, 0x1d433, 0x61],
      [0x1d434, 0x1d44d, 0x41],
      [0x1d44e, 0x1d467, 0x61],
      [0x1d468, 0x1d481, 0x41],
      [0x1d482, 0x1d49b, 0x61],
      [0x1d5d4, 0x1d5ed, 0x41],
      [0x1d5ee, 0x1d607, 0x61],
      [0x1d608, 0x1d621, 0x41],
      [0x1d622, 0x1d63b, 0x61],
      [0x1d7ce, 0x1d7d7, 0x30],
      [0x1d7e2, 0x1d7eb, 0x30],
      [0x1d7ec, 0x1d7f5, 0x30],
      [0x1d7f6, 0x1d7ff, 0x30],
    ];
    let folded: string | null = null;
    for (const [start, end, base] of ranges) {
      if (cp >= start && cp <= end) {
        folded = String.fromCharCode(base + (cp - start));
        break;
      }
    }
    out += folded ?? ch;
  }
  return out;
}

function hasMathTokenSignal(line: string): boolean {
  for (const ch of line) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x1d400 && cp <= 0x1d7ff) return true;
    if ('|=−+×÷·^_≤≥≠≈∈→⇒⇔±√'.includes(ch)) return true;
  }
  return false;
}

function joinInline(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  if (/\s$/.test(prev) || /^\s/.test(next)) return prev + next;
  if (/^[.,;:!?，。；：、！？）)】\]]/.test(next)) return prev + next;
  if (/[（(【\[\s]$/.test(prev)) return prev + next;
  return `${prev} ${next}`;
}

/**
 * Collapses duplicated KaTeX plain-text copy artifacts where rendered math emits
 * one-token-per-line MathML followed immediately by the same inline expression.
 */
export function cleanPlainMathText(raw: string): string {
  const normalized = normalizePastedText(raw);
  if (!normalized.includes('\n')) return normalized;

  const lines = normalized.split('\n').map((l) => l.trim());
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    let matchedLen = 0;
    // Try matching a short run of token lines [i .. i + k - 1] against folded prefix of lines[i + k].
    const maxK = Math.min(20, lines.length - 1 - i);
    for (let k = 1; k <= maxK; k++) {
      const candidate = lines[i + k];
      if (!candidate) break;
      let runHasSignal = false;
      let runValid = true;
      let runFolded = '';
      for (let m = 0; m < k; m++) {
        const tok = lines[i + m];
        if (!tok || tok.length > 8 || /[。；：！？]/.test(tok)) {
          runValid = false;
          break;
        }
        if (hasMathTokenSignal(tok)) runHasSignal = true;
        runFolded += foldMathText(tok);
      }
      if (!runValid || !runFolded || !runHasSignal) {
        if (!runValid) break;
        continue;
      }
      const candFolded = foldMathText(candidate);
      if (candFolded.startsWith(runFolded)) {
        // Ensure exact token boundary (end of line, punctuation, CJK, or space after the token).
        const rest = candFolded.slice(runFolded.length);
        const rawRestChar = candidate[runFolded.length] ?? '';
        const isBoundary =
          rest.length === 0 ||
          /^[.,;:!?，。；：、！？）)】\]\s\u4e00-\u9fff]/.test(rest) ||
          /\s/.test(rawRestChar);
        if (isBoundary || k >= 2) {
          matchedLen = k;
          break;
        }
      }
    }

    if (matchedLen > 0) {
      const joinedLine = lines[i + matchedLen];
      if (out.length > 0 && out[out.length - 1].length > 0) {
        out[out.length - 1] = joinInline(out[out.length - 1], joinedLine);
      } else {
        out.push(joinedLine);
      }
      i += matchedLen + 1;
      continue;
    }

    out.push(lines[i]);
    i++;
  }

  return normalizePastedText(out.join('\n').replace(/\n{3,}/g, '\n\n'));
}

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
  'TR',
  'LI',
  'UL',
  'OL',
]);

function extractKatexNodeText(el: Element): string {
  const annotation = el.querySelector(
    'annotation[encoding="application/x-tex"]',
  );
  if (annotation?.textContent) {
    return latexToReadableText(annotation.textContent);
  }
  const htmlSpan = el.querySelector('.katex-html');
  if (htmlSpan) {
    return (htmlSpan.textContent ?? '').replace(/\s+/g, ' ').trim();
  }
  const clone = el.cloneNode(true) as Element;
  for (const ml of clone.querySelectorAll('.katex-mathml, math')) ml.remove();
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function htmlToReadableText(html: string): string | null {
  if (!html || typeof DOMParser === 'undefined') return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }
  if (!doc.body) return null;
  const parts: string[] = [];

  const pushBreak = () => {
    while (parts.length > 0 && parts[parts.length - 1] === ' ') parts.pop();
    if (parts.length === 0) return;
    if (parts[parts.length - 1] !== '\n') parts.push('\n');
  };

  const walk = (node: Node, listCtx?: { ordered: boolean; index: number }) => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? '').replace(/\s+/g, ' ');
      if (
        text === ' ' &&
        (parts.length === 0 || parts[parts.length - 1] === '\n')
      ) {
        return;
      }
      if (text) parts.push(text);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
    if (el.classList?.contains('katex-mathml')) return;
    if (el.classList?.contains('katex')) {
      const expr = extractKatexNodeText(el);
      if (expr) parts.push(expr);
      return;
    }
    if (tag === 'MATH') {
      const annotation = el.querySelector(
        'annotation[encoding="application/x-tex"]',
      );
      const expr = annotation?.textContent
        ? latexToReadableText(annotation.textContent)
        : (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (expr) parts.push(expr);
      return;
    }
    if (tag === 'BR') {
      parts.push('\n');
      return;
    }
    if (tag === 'PRE') {
      pushBreak();
      const raw = (el.textContent ?? '').replace(/\r\n?/g, '\n');
      if (raw) parts.push(raw);
      pushBreak();
      return;
    }
    if (tag === 'OL' || tag === 'UL') {
      pushBreak();
      let idx = 1;
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === 1 && (child as Element).tagName === 'LI') {
          walk(child, { ordered: tag === 'OL', index: idx++ });
        } else {
          walk(child);
        }
      }
      pushBreak();
      return;
    }
    if (tag === 'LI') {
      pushBreak();
      if (listCtx) {
        parts.push(listCtx.ordered ? `${listCtx.index}. ` : '• ');
      }
      for (const child of Array.from(el.childNodes)) walk(child);
      pushBreak();
      return;
    }
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) pushBreak();
    for (const child of Array.from(el.childNodes)) walk(child);
    if (isBlock) pushBreak();
  };

  walk(doc.body);
  const raw = parts.join('');
  const cleaned = raw
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const result = normalizePastedText(cleaned);
  return result || null;
}

/**
 * Extracts clean, canvas-ready text from clipboard `text/plain` + optional `text/html`.
 * Strips KaTeX MathML duplicates, converts LaTeX annotations to readable math, and preserves lists.
 */
export function extractReadableTextFromClipboard(
  plain: string,
  html?: string,
): string {
  if (html && /<[^>]+>/.test(html)) {
    const parsed = htmlToReadableText(html);
    if (parsed) return parsed;
  }
  return cleanPlainMathText(plain);
}

function estimateCharWidth(ch: string, fontSize: number): number {
  const code = ch.codePointAt(0) ?? 0;
  if (ch === ' ' || ch === '\t') return fontSize * 0.32;
  if (code > 0xff) return fontSize;
  return fontSize * 0.56;
}

export function measureTextWidth(
  text: string,
  fontSize: number,
  ctx?: CanvasRenderingContext2D | null,
): number {
  if (text.length === 0) return 0;
  if (ctx && typeof ctx.measureText === 'function') {
    const prevFont = ctx.font;
    ctx.font = `500 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    const width = ctx.measureText(text).width;
    ctx.font = prevFont;
    if (Number.isFinite(width) && width > 0) return width;
  }
  let total = 0;
  for (const ch of text) total += estimateCharWidth(ch, fontSize);
  return total;
}

/** Wraps text preserving explicit newlines, breaking at spaces for Latin runs and per-char for CJK. */
export function wrapTextLines(
  text: string,
  fontSize: number,
  maxWidth: number,
  ctx?: CanvasRenderingContext2D | null,
): string[] {
  const limit = Math.max(fontSize * 2, maxWidth);
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    let i = 0;
    while (i < paragraph.length) {
      // Read next breakable token: whitespace, ASCII word run, or single CJK/symbol code point.
      const ch = paragraph[i];
      let token = ch;
      if (/\s/.test(ch)) {
        i++;
      } else if (ch.charCodeAt(0) <= 0x7f && /[A-Za-z0-9._\-/+]/.test(ch)) {
        let j = i + 1;
        while (
          j < paragraph.length &&
          paragraph.charCodeAt(j) <= 0x7f &&
          /[A-Za-z0-9._\-/+]/.test(paragraph[j])
        ) {
          j++;
        }
        token = paragraph.slice(i, j);
        i = j;
      } else {
        const cp = paragraph.codePointAt(i) ?? 0;
        const step = cp > 0xffff ? 2 : 1;
        token = paragraph.slice(i, i + step);
        i += step;
      }

      const candidate = current + token;
      if (
        current.length === 0 ||
        measureTextWidth(candidate, fontSize, ctx) <= limit
      ) {
        current = candidate;
        continue;
      }
      lines.push(current.trimEnd());
      const trimmedToken = token.trimStart();
      if (
        trimmedToken.length > 1 &&
        measureTextWidth(trimmedToken, fontSize, ctx) > limit
      ) {
        // Hard-break an oversized single ASCII token across lines.
        let chunk = '';
        for (const c of trimmedToken) {
          const next = chunk + c;
          if (
            chunk.length > 0 &&
            measureTextWidth(next, fontSize, ctx) > limit
          ) {
            lines.push(chunk);
            chunk = c;
          } else {
            chunk = next;
          }
        }
        current = chunk;
      } else {
        current = trimmedToken;
      }
    }
    lines.push(current);
  }
  return lines;
}

export function computeTextBBox(
  x: number,
  y: number,
  text: string,
  fontSize: number,
  maxWidth: number,
  ctx?: CanvasRenderingContext2D | null,
): InkRect {
  const lines = wrapTextLines(text, fontSize, maxWidth, ctx);
  const lineHeight = fontSize * TEXT_LINE_HEIGHT_RATIO;
  let maxLineW = fontSize;
  for (const line of lines) {
    const w = measureTextWidth(line, fontSize, ctx);
    if (w > maxLineW) maxLineW = w;
  }
  const height = Math.max(lineHeight, lines.length * lineHeight);
  return [
    quantizeCoord(x),
    quantizeCoord(y),
    quantizeCoord(x + maxLineW),
    quantizeCoord(y + height),
  ];
}

export function createInkTextItem(
  rawText: string,
  x: number,
  y: number,
  options?: {
    fontSize?: number;
    maxWidth?: number;
    color?: InkColorRole;
    ctx?: CanvasRenderingContext2D | null;
  },
): InkTextItem | null {
  const text = normalizePastedText(rawText);
  if (!text) return null;
  const fontSize = clamp(
    Math.round((options?.fontSize ?? DEFAULT_TEXT_FONT_SIZE) * 10) / 10,
    10,
    72,
  );
  const maxWidth = Math.max(fontSize * 3, options?.maxWidth ?? 480);
  const color: InkColorRole =
    options?.color && options.color !== 'highlight' ? options.color : 'ink';
  const qx = quantizeCoord(x);
  const qy = quantizeCoord(y);
  return {
    id: createInkId('t'),
    text,
    x: qx,
    y: qy,
    fontSize,
    maxWidth,
    color,
    bbox: computeTextBBox(qx, qy, text, fontSize, maxWidth, options?.ctx),
    createdAt: Date.now(),
  };
}

export function translateTextItem(
  item: InkTextItem,
  dx: number,
  dy: number,
): InkTextItem {
  if (dx === 0 && dy === 0) return item;
  const nx = quantizeCoord(item.x + dx);
  const ny = quantizeCoord(item.y + dy);
  const shiftX = nx - item.x;
  const shiftY = ny - item.y;
  return {
    ...item,
    x: nx,
    y: ny,
    bbox: [
      quantizeCoord(item.bbox[0] + shiftX),
      quantizeCoord(item.bbox[1] + shiftY),
      quantizeCoord(item.bbox[2] + shiftX),
      quantizeCoord(item.bbox[3] + shiftY),
    ],
  };
}

/** Immutable uniform scaling of a text block around `(anchorX, anchorY)`. */
export function scaleTextItem(
  item: InkTextItem,
  anchorX: number,
  anchorY: number,
  scale: number,
  ctx?: CanvasRenderingContext2D | null,
): InkTextItem {
  if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) < 1e-4) {
    return item;
  }
  const fontSize = Math.round(clamp(item.fontSize * scale, 10, 96) * 10) / 10;
  const effScale = fontSize / item.fontSize;
  const x = quantizeCoord(anchorX + (item.x - anchorX) * effScale);
  const y = quantizeCoord(anchorY + (item.y - anchorY) * effScale);
  const maxWidth = Math.max(fontSize * 3, Math.round(item.maxWidth * effScale));
  return {
    ...item,
    x,
    y,
    fontSize,
    maxWidth,
    bbox: computeTextBBox(x, y, item.text, fontSize, maxWidth, ctx),
  };
}

export function drawTextItem(
  ctx: CanvasRenderingContext2D,
  item: InkTextItem,
  theme: InkTheme,
): void {
  const lines = wrapTextLines(item.text, item.fontSize, item.maxWidth, ctx);
  const lineHeight = item.fontSize * TEXT_LINE_HEIGHT_RATIO;
  ctx.font = `500 ${item.fontSize}px ${TEXT_FONT_FAMILY}`;
  ctx.textBaseline = 'top';
  ctx.fillStyle = resolveInkColor(item.color, theme);
  ctx.globalAlpha = 1;
  if (typeof ctx.fillText !== 'function') return;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], item.x, item.y + i * lineHeight);
  }
}
