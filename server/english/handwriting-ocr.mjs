import { randomUUID } from 'node:crypto';
import { createSwiftService, swiftServicePaths } from '../swift-service.mjs';

const paths = swiftServicePaths('handwriting-ocr');
const OCR_IDLE_MS = 60_000;
const LOCAL_VLM_TIMEOUT_MS = 12_000;
export const {
  corePath: DEFAULT_OCR_CORE,
  sourcePath: DEFAULT_OCR_SOURCE,
  binaryPath: DEFAULT_OCR_BINARY,
} = paths;

export const VALID_OCR_MODES = Object.freeze([
  'english',
  'math',
  'multilingual',
]);

export function normalizeOcrMode(mode) {
  if (typeof mode !== 'string') return 'english';
  const lowered = mode.trim().toLowerCase();
  if (
    lowered === 'math' ||
    lowered === 'multilingual' ||
    lowered === 'english'
  ) {
    return lowered;
  }
  return 'english';
}

export function normalizeEnglishSpelling(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.,;:!?]+|[.,;:!?]+$/g, '')
    .trim();
}

export function normalizeMultilingualText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const SUPERSCRIPT_MAP = new Map([
  ['⁰', '0'],
  ['¹', '1'],
  ['²', '2'],
  ['³', '3'],
  ['⁴', '4'],
  ['⁵', '5'],
  ['⁶', '6'],
  ['⁷', '7'],
  ['⁸', '8'],
  ['⁹', '9'],
  ['⁺', '+'],
  ['⁻', '-'],
  ['⁼', '='],
  ['⁽', '('],
  ['⁾', ')'],
  ['ⁿ', 'n'],
  ['ⁱ', 'i'],
]);

const SUBSCRIPT_MAP = new Map([
  ['₀', '0'],
  ['₁', '1'],
  ['₂', '2'],
  ['₃', '3'],
  ['₄', '4'],
  ['₅', '5'],
  ['₆', '6'],
  ['₇', '7'],
  ['₈', '8'],
  ['₉', '9'],
  ['₊', '+'],
  ['₋', '-'],
  ['₌', '='],
  ['₍', '('],
  ['₎', ')'],
  ['ₐ', 'a'],
  ['ₑ', 'e'],
  ['ₕ', 'h'],
  ['ᵢ', 'i'],
  ['ⱼ', 'j'],
  ['ₖ', 'k'],
  ['ₗ', 'l'],
  ['ₘ', 'm'],
  ['ₙ', 'n'],
  ['ₒ', 'o'],
  ['ₚ', 'p'],
  ['ᵣ', 'r'],
  ['ₛ', 's'],
  ['ₜ', 't'],
  ['ᵤ', 'u'],
  ['ᵥ', 'v'],
  ['ₓ', 'x'],
]);

const MATH_SYMBOL_TO_LATEX = new Map([
  // Calculus & big operators
  ['∫', '\\int'],
  ['∬', '\\iint'],
  ['∭', '\\iiint'],
  ['∮', '\\oint'],
  ['∑', '\\sum'],
  ['∏', '\\prod'],
  ['∂', '\\partial'],
  ['∇', '\\nabla'],
  ['∞', '\\infty'],
  // Relations & logic
  ['≤', '\\le'],
  ['≦', '\\le'],
  ['≥', '\\ge'],
  ['≧', '\\ge'],
  ['≠', '\\ne'],
  ['≈', '\\approx'],
  ['≡', '\\equiv'],
  ['∝', '\\propto'],
  ['∼', '\\sim'],
  ['≃', '\\simeq'],
  ['≅', '\\cong'],
  ['∈', '\\in'],
  ['∉', '\\notin'],
  ['⊂', '\\subset'],
  ['⊆', '\\subseteq'],
  ['⊃', '\\supset'],
  ['⊇', '\\supseteq'],
  ['∪', '\\cup'],
  ['∩', '\\cap'],
  ['∅', '\\emptyset'],
  ['∀', '\\forall'],
  ['∃', '\\exists'],
  ['¬', '\\neg'],
  ['∧', '\\land'],
  ['∨', '\\lor'],
  ['⇒', '\\Rightarrow'],
  ['⇐', '\\Leftarrow'],
  ['⇔', '\\Leftrightarrow'],
  ['→', '\\to'],
  ['←', '\\leftarrow'],
  ['↔', '\\leftrightarrow'],
  ['↦', '\\mapsto'],
  ['∴', '\\therefore'],
  ['∵', '\\because'],
  // Arithmetic & binary operators
  ['×', '\\times'],
  ['÷', '\\div'],
  ['±', '\\pm'],
  ['∓', '\\mp'],
  ['·', '\\cdot'],
  ['⋅', '\\cdot'],
  ['∘', '\\circ'],
  ['⊥', '\\perp'],
  ['∥', '\\parallel'],
  ['∠', '\\angle'],
  ['°', '^\\circ'],
  ['…', '\\dots'],
  ['⋯', '\\cdots'],
  // Lowercase Greek
  ['α', '\\alpha'],
  ['β', '\\beta'],
  ['γ', '\\gamma'],
  ['δ', '\\delta'],
  ['ε', '\\epsilon'],
  ['ϵ', '\\varepsilon'],
  ['ζ', '\\zeta'],
  ['η', '\\eta'],
  ['θ', '\\theta'],
  ['ϑ', '\\vartheta'],
  ['ι', '\\iota'],
  ['κ', '\\kappa'],
  ['λ', '\\lambda'],
  ['μ', '\\mu'],
  ['ν', '\\nu'],
  ['ξ', '\\xi'],
  ['π', '\\pi'],
  ['ρ', '\\rho'],
  ['σ', '\\sigma'],
  ['ς', '\\varsigma'],
  ['τ', '\\tau'],
  ['υ', '\\upsilon'],
  ['φ', '\\phi'],
  ['ϕ', '\\varphi'],
  ['χ', '\\chi'],
  ['ψ', '\\psi'],
  ['ω', '\\omega'],
  // Uppercase Greek
  ['Γ', '\\Gamma'],
  ['Δ', '\\Delta'],
  ['Θ', '\\Theta'],
  ['Λ', '\\Lambda'],
  ['Ξ', '\\Xi'],
  ['Π', '\\Pi'],
  ['Σ', '\\Sigma'],
  ['Υ', '\\Upsilon'],
  ['Φ', '\\Phi'],
  ['Ψ', '\\Psi'],
  ['Ω', '\\Omega'],
  // Blackboard sets
  ['ℝ', '\\mathbb{R}'],
  ['ℤ', '\\mathbb{Z}'],
  ['ℚ', '\\mathbb{Q}'],
  ['ℕ', '\\mathbb{N}'],
  ['ℂ', '\\mathbb{C}'],
]);

const UNICODE_FRACTIONS = new Map([
  ['½', '\\frac{1}{2}'],
  ['⅓', '\\frac{1}{3}'],
  ['⅔', '\\frac{2}{3}'],
  ['¼', '\\frac{1}{4}'],
  ['¾', '\\frac{3}{4}'],
  ['⅕', '\\frac{1}{5}'],
  ['⅖', '\\frac{2}{5}'],
  ['⅗', '\\frac{3}{5}'],
  ['⅘', '\\frac{4}{5}'],
  ['⅙', '\\frac{1}{6}'],
  ['⅚', '\\frac{5}{6}'],
  ['⅛', '\\frac{1}{8}'],
  ['⅜', '\\frac{3}{8}'],
  ['⅝', '\\frac{5}{8}'],
  ['⅞', '\\frac{7}{8}'],
]);

function replaceScriptRuns(input, map, marker) {
  let out = '';
  let run = '';
  const flush = () => {
    if (!run) return;
    out += run.length === 1 ? `${marker}${run}` : `${marker}{${run}}`;
    run = '';
  };
  for (const ch of input) {
    const mapped = map.get(ch);
    if (mapped !== undefined) {
      run += mapped;
    } else {
      flush();
      out += ch;
    }
  }
  flush();
  return out;
}

function stripOuterMathDelimiters(raw) {
  let s = raw.trim();
  const fenced = s.match(/^```(?:latex|tex|math)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenced) s = fenced[1].trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  } else if (s.startsWith('\\[') && s.endsWith('\\]') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('\\(') && s.endsWith('\\)') && s.length > 4) {
    s = s.slice(2, -2).trim();
  }
  return s;
}

/**
 * Deterministic post-processor normalizing raw math OCR output (from Apple Vision or VLM)
 * into clean LaTeX: converts unicode math glyphs, superscripts/subscripts, roots,
 * simple fractions, ASCII relation operators, and standard math function names.
 */
export function normalizeMathLatex(raw) {
  if (typeof raw !== 'string') return '';
  let s = stripOuterMathDelimiters(raw)
    .normalize('NFC')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\uFF08]/g, '(')
    .replace(/[\uFF09]/g, ')')
    .replace(/[\uFF0B]/g, '+')
    .replace(/[\uFF0D]/g, '-')
    .replace(/[\uFF1D]/g, '=')
    .replace(/[\uFF0C]/g, ',')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!s) return '';

  // Convert Unicode superscripts & subscripts into ^... / _...
  s = replaceScriptRuns(s, SUPERSCRIPT_MAP, '^');
  s = replaceScriptRuns(s, SUBSCRIPT_MAP, '_');

  // Convert Unicode fraction glyphs (½, ¾, ...)
  for (const [glyph, latex] of UNICODE_FRACTIONS) {
    if (s.includes(glyph)) s = s.split(glyph).join(latex);
  }

  // Convert radical expressions: √(expr) -> \sqrt{expr}, √token -> \sqrt{token}
  s = s.replace(/√\s*\(([^()]+)\)/g, '\\sqrt{$1}');
  s = s.replace(/√\s*([A-Za-z0-9]+|\\[A-Za-z]+)/g, '\\sqrt{$1}');
  s = s.replace(/√/g, '\\sqrt{}');

  // Convert ASCII multi-character math operators to LaTeX commands.
  s = s
    .replace(/<=>/g, ' \\Leftrightarrow ')
    .replace(/=>/g, ' \\Rightarrow ')
    .replace(/->/g, ' \\to ')
    .replace(/<=/g, ' \\le ')
    .replace(/>=/g, ' \\ge ')
    .replace(/!=/g, ' \\ne ');

  // Convert Unicode math symbols (Greek, calculus, logic, relations, sets)
  let mapped = '';
  for (const ch of s) {
    const replacement = MATH_SYMBOL_TO_LATEX.get(ch);
    if (replacement !== undefined) {
      const needsLeadingSpace =
        mapped.length > 0 && /[A-Za-z0-9\\]$/.test(mapped);
      mapped += (needsLeadingSpace ? ' ' : '') + replacement + ' ';
    } else {
      mapped += ch;
    }
  }
  s = mapped;

  // Convert parenthesized and simple algebraic fractions: (a+b)/(c+d), (a+b)/c, a/b
  // Avoid touching URLs or already-LaTeX commands like \frac.
  s = s.replace(
    /\(([^()]+)\)\s*\/\s*\(([^()]+)\)/g,
    (_, num, den) => `\\frac{${num.trim()}}{${den.trim()}}`,
  );
  s = s.replace(
    /\(([^()]+)\)\s*\/\s*([A-Za-z0-9]+|\\[A-Za-z]+)/g,
    (_, num, den) => `\\frac{${num.trim()}}{${den.trim()}}`,
  );
  s = s.replace(
    /([A-Za-z0-9]+|\\[A-Za-z]+)\s*\/\s*\(([^()]+)\)/g,
    (_, num, den) => `\\frac{${num.trim()}}{${den.trim()}}`,
  );
  s = s.replace(
    /(?<![A-Za-z0-9\\/:])([A-Za-z0-9]+(?:\^\{?[A-Za-z0-9+-]+\}?)?)\s*\/\s*([A-Za-z0-9]+(?:\^\{?[A-Za-z0-9+-]+\}?)?)(?![A-Za-z0-9/])/g,
    (_, num, den) => `\\frac{${num}}{${den}}`,
  );

  // Prefix bare standard math functions (sin, cos, ln, lim, ...) when not already escaped
  s = s.replace(
    /(^|[^\\A-Za-z])(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|sec|csc|log|ln|exp|lim|max|min|sup|inf|det|gcd|dim|ker)(?=\s*[\^_([A-Za-z0-9\\]|$)/g,
    '$1\\$2',
  );

  // Normalize multi-char exponents/subscripts like x^10 -> x^{10}, a_12 -> a_{12}
  s = s.replace(/\^([A-Za-z0-9]{2,})/g, '^{$1}');
  s = s.replace(/_([A-Za-z0-9]{2,})/g, '_{$1}');

  // Clean up spacing around braces, punctuation, and operators
  s = s
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:)\]}])/g, '$1')
    .replace(/([([{])\s+/g, '$1')
    .replace(/(\\[A-Za-z]+)\s+(\^|_)/g, '$1$2')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

  return s;
}

function toDataUrl(pngBase64) {
  const trimmed = pngBase64.trim();
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

function extractVlmText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.latex === 'string' && payload.latex.trim()) {
    return payload.latex.trim();
  }
  if (typeof payload.text === 'string' && payload.text.trim()) {
    return payload.text.trim();
  }
  const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
  const content = choice?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join(' ')
      .trim();
  }
  return '';
}

function dedupeCandidates(items, normalizer, caseInsensitive = false) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const cleaned = normalizer(item);
    if (!cleaned) continue;
    const key = caseInsensitive ? cleaned.toLowerCase() : cleaned;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function createHandwritingOcr(options = {}) {
  const service = createSwiftService(options, {
    ...paths,
    compileTimeoutMs: 45_000,
    commandTimeoutMs: 25_000,
    errors: {
      unsupported: () =>
        Object.assign(
          new Error('当前系统不支持 macOS Apple Vision 手写识别。'),
          { status: 501 },
        ),
      startup: (first) => first?.message || '本机手写识别服务启动失败。',
      notReady: '本机手写识别服务未就绪。',
      timeout: '本机手写识别响应超时，请重试。',
      closed: '本机手写识别进程已退出。',
      exited: '本机手写识别进程意外退出。',
    },
  });
  const fetchImpl = options.fetch || globalThis.fetch;
  const vlmTimeoutMs = Number.isFinite(options.mathOcrTimeoutMs)
    ? options.mathOcrTimeoutMs
    : LOCAL_VLM_TIMEOUT_MS;
  let queueTail = Promise.resolve();
  let idleTimer;

  function resolveOpt(optionValue, envKey, fallback = '') {
    const raw = optionValue !== undefined ? optionValue : process.env[envKey];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed || fallback;
  }

  function isSupported(mode) {
    if (
      normalizeOcrMode(mode) === 'math' &&
      resolveOpt(options.mathOcrUrl, 'WORKBENCH_MATH_OCR_URL')
    ) {
      return true;
    }
    return service.isSupported();
  }

  function close() {
    clearTimeout(idleTimer);
    service.close();
  }

  async function tryLocalMathVlm(pngBase64) {
    const url = resolveOpt(options.mathOcrUrl, 'WORKBENCH_MATH_OCR_URL');
    if (!url || typeof fetchImpl !== 'function') return null;

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), vlmTimeoutMs);
    timer.unref?.();

    try {
      const headers = { 'content-type': 'application/json' };
      const apiKey = resolveOpt(
        options.mathOcrApiKey,
        'WORKBENCH_MATH_OCR_API_KEY',
      );
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      const response = await fetchImpl(url, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: resolveOpt(
            options.mathOcrModel,
            'WORKBENCH_MATH_OCR_MODEL',
            'math-ocr',
          ),
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Transcribe the handwritten mathematical expression or notes in this image into clean LaTeX only, without commentary.',
                },
                {
                  type: 'image_url',
                  image_url: { url: toDataUrl(pngBase64) },
                },
              ],
            },
          ],
        }),
      });
      if (!response?.ok) return null;
      const body = await response.json();
      const rawText = extractVlmText(body);
      if (!rawText) return null;

      const latex = normalizeMathLatex(rawText);
      const text = latex || normalizeMultilingualText(rawText);
      return {
        text,
        latex,
        rawText,
        candidates: [text],
        confidence:
          typeof body?.confidence === 'number' ? body.confidence : 0.95,
        latencyMs: Math.max(0, Date.now() - started),
        engine: 'local-vlm',
        mode: 'math',
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function recognizeWithAppleVision(pngBase64, mode, requestOptions) {
    const payload = { id: randomUUID(), pngBase64 };
    if (mode !== 'english') {
      payload.mode = mode;
      payload.languages =
        Array.isArray(requestOptions?.languages) &&
        requestOptions.languages.length > 0
          ? requestOptions.languages
          : ['zh-Hans', 'en-US'];
      payload.usesLanguageCorrection =
        typeof requestOptions?.usesLanguageCorrection === 'boolean'
          ? requestOptions.usesLanguageCorrection
          : mode === 'multilingual';
      payload.preferCpuOnly = false;
    }

    const run = queueTail.then(async () => {
      // Keep Vision warm between words, but never time out an active recognition.
      clearTimeout(idleTimer);
      const response = await service.send(payload);
      idleTimer = setTimeout(close, OCR_IDLE_MS);
      idleTimer.unref();
      if (response?.type === 'error') {
        throw Object.assign(
          new Error(response.message || '手写识别失败，请重试。'),
          { status: 422 },
        );
      }
      const rawText =
        typeof response?.rawText === 'string' ? response.rawText : '';
      const rawCandidates = Array.isArray(response?.candidates)
        ? response.candidates
        : [];
      const confidence =
        typeof response?.confidence === 'number' ? response.confidence : 0;
      const latencyMs =
        typeof response?.latencyMs === 'number' ? response.latencyMs : 0;

      if (mode === 'math') {
        const candidates = dedupeCandidates(
          [rawText, ...rawCandidates],
          normalizeMathLatex,
          false,
        );
        const latex = candidates[0] || normalizeMathLatex(rawText);
        return {
          text: latex || normalizeMultilingualText(rawText),
          latex,
          rawText,
          candidates: candidates.slice(0, 4),
          confidence,
          latencyMs,
          engine: 'apple-vision',
          mode: 'math',
        };
      }

      if (mode === 'multilingual') {
        const candidates = dedupeCandidates(
          [rawText, ...rawCandidates],
          normalizeMultilingualText,
          false,
        );
        return {
          text: candidates[0] || '',
          rawText,
          candidates: candidates.slice(0, 4),
          confidence,
          latencyMs,
          engine: 'apple-vision',
          mode: 'multilingual',
        };
      }

      // Default English spelling contract: literal, case-deduped, accent-folded.
      const candidates = dedupeCandidates(
        [rawText, ...rawCandidates],
        normalizeEnglishSpelling,
        true,
      );
      return {
        text: candidates[0] || '',
        rawText,
        candidates: candidates.slice(0, 4),
        confidence,
        latencyMs,
        engine: 'apple-vision',
        mode: 'english',
      };
    });
    queueTail = run.catch(() => {});
    return run;
  }

  async function recognizePngBase64(pngBase64, requestOptions = {}) {
    if (typeof pngBase64 !== 'string' || !pngBase64.trim()) {
      throw Object.assign(new Error('缺少手写图片数据。'), { status: 400 });
    }
    const mode = normalizeOcrMode(requestOptions?.mode);

    if (mode === 'math') {
      const vlmResult = await tryLocalMathVlm(pngBase64);
      if (vlmResult) return vlmResult;
    }

    return recognizeWithAppleVision(pngBase64, mode, requestOptions);
  }

  return {
    isSupported,
    recognizePngBase64,
    recognizeHandwriting: recognizePngBase64,
    close,
  };
}
