import { useEffect, useId, useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";

export type DiagramColor = "ink" | "muted" | "blue" | "orange" | "green";
export type ExprOrNum = number | string;

export interface ParametricParam {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  initial: number;
}

export interface ParametricViewport {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  grid?: boolean;
  axes?: boolean;
}

export interface ParametricPlotFn {
  fn: string;
  label?: string;
  tex?: string;
  color?: DiagramColor;
  dashed?: boolean;
  domain?: [number, number];
  samples?: number;
}

export interface ParametricPlotCurve {
  parametric: [string, string, number, number];
  label?: string;
  tex?: string;
  color?: DiagramColor;
  dashed?: boolean;
  samples?: number;
}

export type ParametricPlot = ParametricPlotFn | ParametricPlotCurve;

export interface ParametricVector {
  from?: [ExprOrNum, ExprOrNum];
  to: [ExprOrNum, ExprOrNum];
  label?: string;
  tex?: string;
  color?: DiagramColor;
  dashed?: boolean;
}

export interface ParametricPoint {
  x: ExprOrNum;
  y: ExprOrNum;
  label?: string;
  tex?: string;
  color?: DiagramColor;
  hollow?: boolean;
}

export interface ParametricMatrix2d {
  entries: [[ExprOrNum, ExprOrNum], [ExprOrNum, ExprOrNum]];
  showGrid?: boolean;
  showBasis?: boolean;
  showEigenvectors?: boolean;
  showUnitCircle?: boolean;
  showDetArea?: boolean;
  color?: DiagramColor;
}

export interface FormulaLabel {
  tex: string;
  label?: string;
  color?: DiagramColor;
}

export interface ParametricDiagram {
  mode: "parametric";
  title: string;
  caption?: string;
  tex?: string;
  viewport?: ParametricViewport;
  params?: ParametricParam[];
  plots?: ParametricPlot[];
  vectors?: ParametricVector[];
  points?: ParametricPoint[];
  matrix2d?: ParametricMatrix2d;
  formulas?: FormulaLabel[];
}

export type GraphNodeState = "default" | "active" | "visited" | "error" | "success" | "muted";

export interface GraphNode {
  id: string;
  label: string;
  x?: number;
  y?: number;
  state?: GraphNodeState;
}

export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
  active?: boolean;
  directed?: boolean;
  dashed?: boolean;
}

export interface GraphStep {
  label: string;
  caption: string;
  nodeStates?: Record<string, GraphNodeState>;
  activeEdges?: string[];
  highlightNodes?: string[];
}

export interface GraphDiagram {
  mode: "graph";
  title: string;
  caption?: string;
  tex?: string;
  layout?: "auto" | "horizontal" | "circular" | "layered";
  graph: {
    nodes: GraphNode[];
    edges: GraphEdge[];
  };
  steps?: GraphStep[];
  formulas?: FormulaLabel[];
}

export type InteractiveDiagram = ParametricDiagram | GraphDiagram;

// ============================================================================
// Safe Recursive-Descent Math Expression Parser & Evaluator (ZERO eval/Function)
// ============================================================================

type Token =
  | { kind: "num"; value: number }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: "+" | "-" | "*" | "/" | "^" }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" };

type ExprNode =
  | { type: "num"; value: number }
  | { type: "var"; name: string }
  | { type: "unary"; op: "+" | "-"; arg: ExprNode }
  | { type: "binary"; op: "+" | "-" | "*" | "/" | "^"; left: ExprNode; right: ExprNode }
  | { type: "call"; fn: string; args: ExprNode[] };

const MAX_EXPR_LENGTH = 240;
const MAX_TOKENS = 160;
const MAX_PARSE_DEPTH = 32;

const MATH_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  pi: Math.PI,
  e: Math.E,
});

const UNARY_FUNCTIONS: Readonly<Record<string, (v: number) => number>> = Object.freeze({
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  sqrt: Math.sqrt,
  abs: Math.abs,
});

const MULTI_FUNCTIONS: Readonly<
  Record<string, { min: number; max: number; fn: (...args: number[]) => number }>
> = Object.freeze({
  pow: { min: 2, max: 2, fn: (a, b) => Math.pow(a, b) },
  min: { min: 2, max: 8, fn: (...args) => Math.min(...args) },
  max: { min: 2, max: 8, fn: (...args) => Math.max(...args) },
  log: {
    min: 1,
    max: 2,
    fn: (a, b) => (b === undefined ? Math.log10(a) : Math.log(a) / Math.log(b)),
  },
});

const FORBIDDEN_IDENTIFIERS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "eval",
  "Function",
]);

function tokenize(source: string): Token[] {
  if (typeof source !== "string" || source.length === 0 || source.length > MAX_EXPR_LENGTH) {
    throw new Error("Invalid math expression length");
  }
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && source[i + 1] >= "0" && source[i + 1] <= "9")) {
      const start = i;
      let sawDot = false;
      while (i < source.length) {
        const c = source[i];
        if (c >= "0" && c <= "9") {
          i += 1;
        } else if (c === "." && !sawDot) {
          sawDot = true;
          i += 1;
        } else {
          break;
        }
      }
      // Scientific notation e.g. 1e-3 (only when 'e'/'E' followed by optional sign + digit)
      if ((source[i] === "e" || source[i] === "E") && /[+-]?\d/.test(source.slice(i + 1, i + 3))) {
        i += 1;
        if (source[i] === "+" || source[i] === "-") i += 1;
        while (i < source.length && source[i] >= "0" && source[i] <= "9") i += 1;
      }
      const value = Number(source.slice(start, i));
      if (!Number.isFinite(value)) throw new Error("Invalid number");
      tokens.push({ kind: "num", value });
    } else if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i;
      while (
        i < source.length &&
        ((source[i] >= "a" && source[i] <= "z") ||
          (source[i] >= "A" && source[i] <= "Z") ||
          (source[i] >= "0" && source[i] <= "9") ||
          source[i] === "_")
      ) {
        i += 1;
      }
      const value = source.slice(start, i);
      if (FORBIDDEN_IDENTIFIERS.has(value)) throw new Error(`Forbidden identifier: ${value}`);
      tokens.push({ kind: "ident", value });
    } else if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
    } else if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
    } else if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
    } else if (ch === ",") {
      tokens.push({ kind: "comma" });
      i += 1;
    } else {
      throw new Error(`Unexpected character: ${ch}`);
    }
    if (tokens.length > MAX_TOKENS) throw new Error("Expression too complex");
  }
  if (tokens.length === 0) throw new Error("Empty expression");
  return tokens;
}

export function parseMathExpression(source: string): ExprNode {
  const tokens = tokenize(source);
  let pos = 0;
  let depth = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++];

  function enter(): void {
    depth += 1;
    if (depth > MAX_PARSE_DEPTH) throw new Error("Expression nesting too deep");
  }
  function leave(): void {
    depth -= 1;
  }

  function parseAdd(): ExprNode {
    let left = parseMul();
    while (true) {
      const tok = peek();
      if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
        consume();
        const right = parseMul();
        left = { type: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseMul(): ExprNode {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok?.kind === "op" && (tok.value === "*" || tok.value === "/")) {
        consume();
        const right = parseUnary();
        left = { type: "binary", op: tok.value, left, right };
      } else if (
        (left.type === "num" || left.type === "var" || left.type === "call") &&
        (tok?.kind === "ident" || tok?.kind === "lparen")
      ) {
        // Safe implicit multiplication (e.g. 2x, 2pi, 2(x+1), a(x+1) when a is not a function call)
        const right = parsePower();
        left = { type: "binary", op: "*", left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): ExprNode {
    const tok = peek();
    if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
      consume();
      enter();
      const arg = parseUnary();
      leave();
      return { type: "unary", op: tok.value, arg };
    }
    return parsePower();
  }

  function parsePower(): ExprNode {
    const base = parsePrimary();
    const tok = peek();
    if (tok?.kind === "op" && tok.value === "^") {
      consume();
      enter();
      const exp = parseUnary();
      leave();
      return { type: "binary", op: "^", left: base, right: exp };
    }
    return base;
  }

  function parsePrimary(): ExprNode {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");

    if (tok.kind === "num") {
      consume();
      return { type: "num", value: tok.value };
    }

    if (tok.kind === "ident") {
      consume();
      const next = peek();
      if (
        next?.kind === "lparen" &&
        (Object.hasOwn(UNARY_FUNCTIONS, tok.value) || Object.hasOwn(MULTI_FUNCTIONS, tok.value))
      ) {
        consume(); // '('
        enter();
        const args: ExprNode[] = [];
        if (peek()?.kind !== "rparen") {
          args.push(parseAdd());
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseAdd());
          }
        }
        if (peek()?.kind !== "rparen") throw new Error("Missing closing parenthesis");
        consume();
        leave();

        if (Object.hasOwn(MULTI_FUNCTIONS, tok.value)) {
          const spec = MULTI_FUNCTIONS[tok.value];
          if (args.length < spec.min || args.length > spec.max) {
            throw new Error(`Invalid argument count for ${tok.value}`);
          }
        } else if (args.length !== 1) {
          throw new Error(`Invalid argument count for ${tok.value}`);
        }
        return { type: "call", fn: tok.value, args };
      }
      if (Object.hasOwn(UNARY_FUNCTIONS, tok.value) || Object.hasOwn(MULTI_FUNCTIONS, tok.value)) {
        throw new Error(`Function ${tok.value} requires parentheses`);
      }
      return { type: "var", name: tok.value };
    }

    if (tok.kind === "lparen") {
      consume();
      enter();
      const inner = parseAdd();
      if (peek()?.kind !== "rparen") throw new Error("Missing closing parenthesis");
      consume();
      leave();
      return inner;
    }

    throw new Error("Unexpected token");
  }

  const ast = parseAdd();
  if (pos < tokens.length) throw new Error("Trailing tokens in expression");
  return ast;
}

function evalAst(node: ExprNode, scope: Readonly<Record<string, number>>): number {
  switch (node.type) {
    case "num":
      return node.value;
    case "var": {
      if (Object.hasOwn(scope, node.name)) return scope[node.name];
      if (Object.hasOwn(MATH_CONSTANTS, node.name)) return MATH_CONSTANTS[node.name];
      return Number.NaN;
    }
    case "unary": {
      const v = evalAst(node.arg, scope);
      return node.op === "-" ? -v : v;
    }
    case "binary": {
      const l = evalAst(node.left, scope);
      const r = evalAst(node.right, scope);
      switch (node.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return r === 0 ? Number.NaN : l / r;
        case "^":
          return Math.pow(l, r);
      }
    }
    case "call": {
      const evaluated = node.args.map((arg) => evalAst(arg, scope));
      if (Object.hasOwn(MULTI_FUNCTIONS, node.fn)) {
        return MULTI_FUNCTIONS[node.fn].fn(...evaluated);
      }
      if (Object.hasOwn(UNARY_FUNCTIONS, node.fn)) {
        return UNARY_FUNCTIONS[node.fn](evaluated[0]);
      }
      return Number.NaN;
    }
  }
}

export type CompiledMathExpression = (scope: Readonly<Record<string, number>>) => number;

export function compileMathExpression(expr: ExprOrNum): CompiledMathExpression {
  if (typeof expr === "number") {
    return () => (Number.isFinite(expr) ? expr : Number.NaN);
  }
  try {
    const ast = parseMathExpression(expr);
    return (scope) => {
      const result = evalAst(ast, scope);
      return Number.isFinite(result) ? result : Number.NaN;
    };
  } catch {
    return () => Number.NaN;
  }
}

export function evaluateMathExpression(
  expr: ExprOrNum,
  scope: Readonly<Record<string, number>> = {},
): number {
  return compileMathExpression(expr)(scope);
}

// ============================================================================
// Lazy KaTeX Loader (keeps katex.min out of Home / Dashboard initial bundles!)
// ============================================================================

interface KatexLike {
  renderToString: (
    tex: string,
    options?: { displayMode?: boolean; throwOnError?: boolean; strict?: boolean },
  ) => string;
}

let cachedKatex: KatexLike | null = null;
let katexPromise: Promise<KatexLike | null> | null = null;

function loadKatex(): Promise<KatexLike | null> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  katexPromise ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([mod]) => {
      const api = (mod.default ?? mod) as KatexLike;
      cachedKatex = api;
      return api;
    })
    .catch(() => {
      katexPromise = null;
      return null;
    });
  return katexPromise;
}

function KatexFormula({
  tex,
  label,
  color,
  display = false,
}: {
  tex: string;
  label?: string;
  color?: DiagramColor;
  display?: boolean;
}) {
  const [katex, setKatex] = useState<KatexLike | null>(() => cachedKatex);

  useEffect(() => {
    if (katex) return;
    let active = true;
    void loadKatex().then((api) => {
      if (active && api) setKatex(api);
    });
    return () => {
      active = false;
    };
  }, [katex]);

  const html = useMemo(() => {
    if (!katex) return null;
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: false,
      });
    } catch {
      return null;
    }
  }, [katex, tex, display]);

  const accentStyle = color ? { color: `var(--figure-${color})` } : undefined;
  return (
    <span className="mw-figure-formula-item" style={accentStyle}>
      {label ? <span className="mw-figure-formula-label">{label}</span> : null}
      {html ? (
        <span
          className="mw-figure-katex"
          data-tex={tex}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <code className="mw-figure-tex-fallback" data-tex={tex}>
          {tex}
        </code>
      )}
    </span>
  );
}

// ============================================================================
// Math Geometry Helpers (Viewport, Nice Ticks, 2x2 Eigenvectors)
// ============================================================================

const SVG_W = 480;
const SVG_H = 260;
const PAD_L = 34;
const PAD_R = 18;
const PAD_T = 18;
const PAD_B = 26;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function figureColor(color?: DiagramColor): string {
  return `var(--figure-${color ?? "ink"})`;
}

function niceStep(span: number, targetTicks: number): number {
  const raw = span / Math.max(1, targetTicks);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  if (norm < 1.5) return mag;
  if (norm < 3) return 2 * mag;
  if (norm < 7) return 5 * mag;
  return 10 * mag;
}

function buildTicks(min: number, max: number, targetCount: number): number[] {
  const step = niceStep(max - min, targetCount);
  const first = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max + step * 1e-6 && ticks.length < 40; v += step) {
    const clean = Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(6));
    ticks.push(clean);
  }
  return ticks;
}

function formatNum(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 1e-9) return "0";
  const rounded = Number(value.toFixed(2));
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, "");
}

export interface Eigen2dResult {
  det: number;
  trace: number;
  real: boolean;
  eigenvalues: [number, number] | null;
  eigenvectors: Array<{ lambda: number; x: number; y: number }>;
}

export function computeEigen2d(a: number, b: number, c: number, d: number): Eigen2dResult {
  const trace = a + d;
  const det = a * d - b * c;
  const disc = trace * trace - 4 * det;
  if (disc < -1e-9) {
    return { det, trace, real: false, eigenvalues: null, eigenvectors: [] };
  }
  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const l1 = (trace + sqrtDisc) / 2;
  const l2 = (trace - sqrtDisc) / 2;

  const findVec = (lambda: number): { x: number; y: number } | null => {
    const r1x = b;
    const r1y = lambda - a;
    const n1 = Math.hypot(r1x, r1y);
    const r2x = lambda - d;
    const r2y = c;
    const n2 = Math.hypot(r2x, r2y);
    if (n1 >= n2 && n1 > 1e-8) return { x: r1x / n1, y: r1y / n1 };
    if (n2 > 1e-8) return { x: r2x / n2, y: r2y / n2 };
    return null;
  };

  // Scalar matrix M = kI: every nonzero direction is an eigenvector; show canonical axes.
  if (Math.abs(b) < 1e-8 && Math.abs(c) < 1e-8 && Math.abs(a - d) < 1e-8) {
    return {
      det,
      trace,
      real: true,
      eigenvalues: [l1, l2],
      eigenvectors: [
        { lambda: l1, x: 1, y: 0 },
        { lambda: l2, x: 0, y: 1 },
      ],
    };
  }

  const vectors: Array<{ lambda: number; x: number; y: number }> = [];
  const v1 = findVec(l1);
  if (v1) vectors.push({ lambda: l1, ...v1 });
  if (Math.abs(l1 - l2) > 1e-6) {
    const v2 = findVec(l2);
    if (v2) vectors.push({ lambda: l2, ...v2 });
  }
  return { det, trace, real: true, eigenvalues: [l1, l2], eigenvectors: vectors };
}

function ArrowVector({
  x1,
  y1,
  x2,
  y2,
  color,
  dashed,
  label,
  strokeWidth = 2.1,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  dashed?: boolean;
  label?: string;
  strokeWidth?: number;
}) {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return (
    <g stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <line x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray={dashed ? "5 4" : undefined} />
      {len > 4 ? (
        <path
          d="M -7 -4 L 0 0 L -7 4"
          transform={`translate(${x2.toFixed(2)} ${y2.toFixed(2)}) rotate(${angle.toFixed(2)})`}
          fill="none"
        />
      ) : null}
      {label ? (
        <text
          x={x2 + (dx >= 0 ? 8 : -8)}
          y={y2 + (dy >= 0 ? 12 : -8)}
          fill={color}
          stroke="none"
          fontSize={11.5}
          fontWeight={600}
          textAnchor={dx >= 0 ? "start" : "end"}
        >
          {label}
        </text>
      ) : null}
    </g>
  );
}

// ============================================================================
// Parametric Math Mode Renderer
// ============================================================================

function ParametricFigure({ diagram }: { diagram: ParametricDiagram }) {
  const clipId = useId();
  const params = useMemo(() => diagram.params ?? [], [diagram.params]);
  const initialValues = useMemo(
    () => Object.fromEntries(params.map((p) => [p.name, p.initial])),
    [params],
  );
  const [values, setValues] = useState<Record<string, number>>(initialValues);

  const viewport: ParametricViewport = useMemo(() => {
    const vp = diagram.viewport;
    if (
      vp &&
      Number.isFinite(vp.xMin) &&
      Number.isFinite(vp.xMax) &&
      Number.isFinite(vp.yMin) &&
      Number.isFinite(vp.yMax) &&
      vp.xMax > vp.xMin &&
      vp.yMax > vp.yMin
    ) {
      return vp;
    }
    return { xMin: -5, xMax: 5, yMin: -3, yMax: 3, grid: true, axes: true };
  }, [diagram.viewport]);

  // Compile all math expressions ONCE per diagram so slider dragging runs pure arithmetic at 60fps.
  const compiledPlots = useMemo(
    () =>
      (diagram.plots ?? []).map((plot) => {
        if ("fn" in plot) {
          return {
            kind: "fn" as const,
            plot,
            evalFn: compileMathExpression(plot.fn),
          };
        }
        return {
          kind: "parametric" as const,
          plot,
          evalX: compileMathExpression(plot.parametric[0]),
          evalY: compileMathExpression(plot.parametric[1]),
          tMin: plot.parametric[2],
          tMax: plot.parametric[3],
        };
      }),
    [diagram.plots],
  );

  const compiledVectors = useMemo(
    () =>
      (diagram.vectors ?? []).map((vec) => ({
        vec,
        fromX: compileMathExpression(vec.from ? vec.from[0] : 0),
        fromY: compileMathExpression(vec.from ? vec.from[1] : 0),
        toX: compileMathExpression(vec.to[0]),
        toY: compileMathExpression(vec.to[1]),
      })),
    [diagram.vectors],
  );

  const compiledPoints = useMemo(
    () =>
      (diagram.points ?? []).map((pt) => ({
        pt,
        evalX: compileMathExpression(pt.x),
        evalY: compileMathExpression(pt.y),
      })),
    [diagram.points],
  );

  const compiledMatrix = useMemo(() => {
    if (!diagram.matrix2d) return null;
    const [[a, b], [c, d]] = diagram.matrix2d.entries;
    return {
      spec: diagram.matrix2d,
      a: compileMathExpression(a),
      b: compileMathExpression(b),
      c: compileMathExpression(c),
      d: compileMathExpression(d),
    };
  }, [diagram.matrix2d]);

  const toSvgX = (x: number) =>
    PAD_L + ((x - viewport.xMin) / (viewport.xMax - viewport.xMin)) * PLOT_W;
  const toSvgY = (y: number) =>
    PAD_T + ((viewport.yMax - y) / (viewport.yMax - viewport.yMin)) * PLOT_H;

  const xTicks = useMemo(
    () => buildTicks(viewport.xMin, viewport.xMax, 8),
    [viewport.xMin, viewport.xMax],
  );
  const yTicks = useMemo(
    () => buildTicks(viewport.yMin, viewport.yMax, 5),
    [viewport.yMin, viewport.yMax],
  );

  const ySpan = viewport.yMax - viewport.yMin;
  const plotPaths = useMemo(() => {
    const scope: Record<string, number> = { ...values };
    return compiledPlots.map((item) => {
      const segments: string[] = [];
      let current = "";
      let prevY = Number.NaN;
      let prevX = Number.NaN;

      const pushPoint = (x: number, y: number, checkJump: boolean) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          if (current) {
            segments.push(current);
            current = "";
          }
          prevX = Number.NaN;
          prevY = Number.NaN;
          return;
        }
        // Guard vertical asymptotes (e.g. tan(x), 1/x)
        if (checkJump && Number.isFinite(prevY) && Math.abs(y - prevY) > ySpan * 3.5) {
          if (current) {
            segments.push(current);
            current = "";
          }
        }
        const sx = toSvgX(x);
        const sy = toSvgY(y);
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
        const clampedY = Math.max(PAD_T - 40, Math.min(SVG_H - PAD_B + 40, sy));
        const clampedX = Math.max(PAD_L - 40, Math.min(SVG_W - PAD_R + 40, sx));
        current += current
          ? ` L ${clampedX.toFixed(2)} ${clampedY.toFixed(2)}`
          : `M ${clampedX.toFixed(2)} ${clampedY.toFixed(2)}`;
        prevX = x;
        prevY = y;
      };

      if (item.kind === "fn") {
        const [dMin, dMax] = item.plot.domain ?? [viewport.xMin, viewport.xMax];
        const samples = item.plot.samples ?? 200;
        const step = (dMax - dMin) / samples;
        for (let i = 0; i <= samples; i += 1) {
          const x = dMin + i * step;
          scope.x = x;
          pushPoint(x, item.evalFn(scope), true);
        }
      } else {
        const samples = item.plot.samples ?? 200;
        const step = (item.tMax - item.tMin) / samples;
        for (let i = 0; i <= samples; i += 1) {
          const t = item.tMin + i * step;
          scope.t = t;
          const x = item.evalX(scope);
          const y = item.evalY(scope);
          const bigJump =
            Number.isFinite(prevX) &&
            Number.isFinite(prevY) &&
            Math.hypot(x - prevX, y - prevY) > Math.hypot(viewport.xMax - viewport.xMin, ySpan) * 2;
          pushPoint(x, y, bigJump);
        }
      }
      if (current) segments.push(current);
      return {
        d: segments.join(" "),
        color: figureColor(item.plot.color ?? "blue"),
        dashed: item.plot.dashed,
        label: item.plot.label,
        tex: item.plot.tex,
      };
    });
  }, [compiledPlots, values, viewport.xMin, viewport.xMax, viewport.yMin, viewport.yMax, ySpan]);

  const matrixState = useMemo(() => {
    if (!compiledMatrix) return null;
    const a = compiledMatrix.a(values);
    const b = compiledMatrix.b(values);
    const c = compiledMatrix.c(values);
    const d = compiledMatrix.d(values);
    if (![a, b, c, d].every(Number.isFinite)) return null;
    const eigen = computeEigen2d(a, b, c, d);
    const transform = (x: number, y: number): [number, number] => [a * x + b * y, c * x + d * y];

    const gridLines: Array<{ x1: number; y1: number; x2: number; y2: number; axis: boolean }> = [];
    if (compiledMatrix.spec.showGrid !== false) {
      const bound = Math.min(
        8,
        Math.ceil(
          Math.max(
            Math.abs(viewport.xMin),
            Math.abs(viewport.xMax),
            Math.abs(viewport.yMin),
            Math.abs(viewport.yMax),
          ),
        ),
      );
      for (let k = -bound; k <= bound; k += 1) {
        const [vx1, vy1] = transform(k, -bound);
        const [vx2, vy2] = transform(k, bound);
        gridLines.push({
          x1: toSvgX(vx1),
          y1: toSvgY(vy1),
          x2: toSvgX(vx2),
          y2: toSvgY(vy2),
          axis: k === 0,
        });
        const [hx1, hy1] = transform(-bound, k);
        const [hx2, hy2] = transform(bound, k);
        gridLines.push({
          x1: toSvgX(hx1),
          y1: toSvgY(hy1),
          x2: toSvgX(hx2),
          y2: toSvgY(hy2),
          axis: k === 0,
        });
      }
    }

    let unitCirclePath = "";
    if (compiledMatrix.spec.showUnitCircle) {
      const n = 72;
      const pts: string[] = [];
      for (let i = 0; i <= n; i += 1) {
        const theta = (i / n) * Math.PI * 2;
        const [tx, ty] = transform(Math.cos(theta), Math.sin(theta));
        pts.push(`${i === 0 ? "M" : "L"} ${toSvgX(tx).toFixed(2)} ${toSvgY(ty).toFixed(2)}`);
      }
      unitCirclePath = pts.join(" ") + " Z";
    }

    const origin = [toSvgX(0), toSvgY(0)] as const;
    const e1 = [toSvgX(a), toSvgY(c)] as const;
    const e2 = [toSvgX(b), toSvgY(d)] as const;
    const e12 = [toSvgX(a + b), toSvgY(c + d)] as const;
    const detPolygon = `${origin[0].toFixed(1)},${origin[1].toFixed(1)} ${e1[0].toFixed(1)},${e1[1].toFixed(1)} ${e12[0].toFixed(1)},${e12[1].toFixed(1)} ${e2[0].toFixed(1)},${e2[1].toFixed(1)}`;

    return { a, b, c, d, eigen, gridLines, unitCirclePath, origin, e1, e2, detPolygon };
  }, [compiledMatrix, values, viewport.xMin, viewport.xMax, viewport.yMin, viewport.yMax]);

  const evaluatedVectors = useMemo(
    () =>
      compiledVectors.map((entry) => ({
        vec: entry.vec,
        x1: toSvgX(entry.fromX(values)),
        y1: toSvgY(entry.fromY(values)),
        x2: toSvgX(entry.toX(values)),
        y2: toSvgY(entry.toY(values)),
      })),
    [compiledVectors, values, viewport.xMin, viewport.xMax, viewport.yMin, viewport.yMax],
  );

  const evaluatedPoints = useMemo(
    () =>
      compiledPoints.map((entry) => {
        const mx = entry.evalX(values);
        const my = entry.evalY(values);
        return {
          pt: entry.pt,
          mx,
          my,
          sx: toSvgX(mx),
          sy: toSvgY(my),
        };
      }),
    [compiledPoints, values, viewport.xMin, viewport.xMax, viewport.yMin, viewport.yMax],
  );

  const formulaItems = useMemo(() => {
    const list: FormulaLabel[] = [];
    if (diagram.tex) list.push({ tex: diagram.tex });
    for (const item of diagram.formulas ?? []) list.push(item);
    for (const plot of diagram.plots ?? []) {
      if (plot.tex) list.push({ tex: plot.tex, label: plot.label, color: plot.color ?? "blue" });
    }
    return list;
  }, [diagram.tex, diagram.formulas, diagram.plots]);

  const isDirty = params.some((p) => Math.abs((values[p.name] ?? p.initial) - p.initial) > 1e-9);
  const axisX = Math.max(PAD_L, Math.min(SVG_W - PAD_R, toSvgX(0)));
  const axisY = Math.max(PAD_T, Math.min(SVG_H - PAD_B, toSvgY(0)));
  const originInViewX = viewport.xMin <= 0 && viewport.xMax >= 0;
  const originInViewY = viewport.yMin <= 0 && viewport.yMax >= 0;

  return (
    <details open className="mw-figure mw-figure-parametric" onKeyDown={(e) => e.stopPropagation()}>
      <summary>
        <strong>{diagram.title}</strong>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <figure>
        {formulaItems.length > 0 ? (
          <div className="mw-figure-formulas" data-testid="parametric-formulas">
            {formulaItems.map((item, idx) => (
              <KatexFormula
                key={`${item.tex}-${idx}`}
                tex={item.tex}
                label={item.label}
                color={item.color}
              />
            ))}
          </div>
        ) : null}

        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={diagram.title}
          data-testid="parametric-svg"
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} />
            </clipPath>
          </defs>

          {/* Reference Grid */}
          {viewport.grid !== false ? (
            <g
              className="mw-param-grid"
              stroke="var(--figure-muted)"
              strokeOpacity={0.18}
              strokeWidth={1}
            >
              {xTicks.map((tx) => (
                <line
                  key={`gx-${tx}`}
                  x1={toSvgX(tx)}
                  y1={PAD_T}
                  x2={toSvgX(tx)}
                  y2={SVG_H - PAD_B}
                />
              ))}
              {yTicks.map((ty) => (
                <line
                  key={`gy-${ty}`}
                  x1={PAD_L}
                  y1={toSvgY(ty)}
                  x2={SVG_W - PAD_R}
                  y2={toSvgY(ty)}
                />
              ))}
            </g>
          ) : null}

          {/* Axes */}
          {viewport.axes !== false ? (
            <g
              className="mw-param-axes"
              stroke="var(--figure-muted)"
              strokeOpacity={0.62}
              strokeWidth={1.2}
            >
              {originInViewY ? (
                <>
                  <line x1={PAD_L} y1={axisY} x2={SVG_W - PAD_R} y2={axisY} />
                  <path
                    d={`M ${SVG_W - PAD_R - 6} ${axisY - 3} L ${SVG_W - PAD_R} ${axisY} L ${SVG_W - PAD_R - 6} ${axisY + 3}`}
                    fill="none"
                  />
                </>
              ) : null}
              {originInViewX ? (
                <>
                  <line x1={axisX} y1={SVG_H - PAD_B} x2={axisX} y2={PAD_T} />
                  <path
                    d={`M ${axisX - 3} ${PAD_T + 6} L ${axisX} ${PAD_T} L ${axisX + 3} ${PAD_T + 6}`}
                    fill="none"
                  />
                </>
              ) : null}
            </g>
          ) : null}

          {/* Tick Labels */}
          {viewport.axes !== false ? (
            <g fill="var(--figure-muted)" fontSize={10} fontWeight={500}>
              {xTicks
                .filter((tx) => !(tx === 0 && originInViewX && originInViewY))
                .map((tx) => (
                  <text key={`tx-${tx}`} x={toSvgX(tx)} y={SVG_H - 8} textAnchor="middle">
                    {formatNum(tx)}
                  </text>
                ))}
              {yTicks
                .filter((ty) => !(ty === 0 && originInViewX && originInViewY))
                .map((ty) => (
                  <text key={`ty-${ty}`} x={PAD_L - 6} y={toSvgY(ty) + 3.5} textAnchor="end">
                    {formatNum(ty)}
                  </text>
                ))}
            </g>
          ) : null}

          {/* Clipped Mathematical Geometry */}
          <g clipPath={`url(#${clipId})`}>
            {/* 2D Matrix Linear Transformation */}
            {matrixState ? (
              <g data-testid="matrix2d-layer">
                {matrixState.gridLines.map((line, i) => (
                  <line
                    key={`mg-${i}`}
                    x1={line.x1}
                    y1={line.y1}
                    x2={line.x2}
                    y2={line.y2}
                    stroke={figureColor(compiledMatrix?.spec.color ?? "blue")}
                    strokeOpacity={line.axis ? 0.45 : 0.2}
                    strokeWidth={line.axis ? 1.4 : 1}
                  />
                ))}
                {compiledMatrix?.spec.showDetArea !== false ? (
                  <polygon
                    points={matrixState.detPolygon}
                    fill={
                      matrixState.eigen.det >= 0 ? "var(--figure-green)" : "var(--figure-orange)"
                    }
                    fillOpacity={Math.abs(matrixState.eigen.det) < 1e-4 ? 0.05 : 0.14}
                    stroke={
                      matrixState.eigen.det >= 0 ? "var(--figure-green)" : "var(--figure-orange)"
                    }
                    strokeOpacity={0.5}
                    strokeWidth={1.1}
                    strokeDasharray={Math.abs(matrixState.eigen.det) < 1e-4 ? "3 3" : undefined}
                  />
                ) : null}
                {matrixState.unitCirclePath ? (
                  <path
                    d={matrixState.unitCirclePath}
                    fill="none"
                    stroke="var(--figure-blue)"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    strokeOpacity={0.75}
                  />
                ) : null}
                {compiledMatrix?.spec.showEigenvectors !== false &&
                  matrixState.eigen.eigenvectors.map((ev, idx) => {
                    const span = Math.max(
                      viewport.xMax - viewport.xMin,
                      viewport.yMax - viewport.yMin,
                    );
                    const lx1 = toSvgX(-ev.x * span);
                    const ly1 = toSvgY(-ev.y * span);
                    const lx2 = toSvgX(ev.x * span);
                    const ly2 = toSvgY(ev.y * span);
                    const scale = Math.abs(ev.lambda) > 0.15 ? ev.lambda : 1;
                    return (
                      <g key={`ev-${idx}`} data-testid={`eigenvector-${idx}`}>
                        <line
                          x1={lx1}
                          y1={ly1}
                          x2={lx2}
                          y2={ly2}
                          stroke="var(--figure-green)"
                          strokeOpacity={0.35}
                          strokeWidth={1.2}
                          strokeDasharray="4 4"
                        />
                        <ArrowVector
                          x1={matrixState.origin[0]}
                          y1={matrixState.origin[1]}
                          x2={toSvgX(ev.x * scale)}
                          y2={toSvgY(ev.y * scale)}
                          color="var(--figure-green)"
                          strokeWidth={2}
                          label={`λ${idx + 1}=${formatNum(ev.lambda)}`}
                        />
                      </g>
                    );
                  })}
                {compiledMatrix?.spec.showBasis !== false ? (
                  <>
                    <ArrowVector
                      x1={matrixState.origin[0]}
                      y1={matrixState.origin[1]}
                      x2={matrixState.e1[0]}
                      y2={matrixState.e1[1]}
                      color="var(--figure-blue)"
                      strokeWidth={2.4}
                      label="e₁"
                    />
                    <ArrowVector
                      x1={matrixState.origin[0]}
                      y1={matrixState.origin[1]}
                      x2={matrixState.e2[0]}
                      y2={matrixState.e2[1]}
                      color="var(--figure-orange)"
                      strokeWidth={2.4}
                      label="e₂"
                    />
                  </>
                ) : null}
              </g>
            ) : null}

            {/* Function & Parametric Curves */}
            {plotPaths.map((p, idx) =>
              p.d ? (
                <path
                  key={`plot-${idx}`}
                  data-testid={`parametric-plot-${idx}`}
                  d={p.d}
                  fill="none"
                  stroke={p.color}
                  strokeWidth={2.1}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={p.dashed ? "5 4" : undefined}
                />
              ) : null,
            )}

            {/* Expression-Driven Vectors */}
            {evaluatedVectors.map((v, idx) => (
              <ArrowVector
                key={`vec-${idx}`}
                x1={v.x1}
                y1={v.y1}
                x2={v.x2}
                y2={v.y2}
                color={figureColor(v.vec.color ?? "orange")}
                dashed={v.vec.dashed}
                label={v.vec.label}
              />
            ))}

            {/* Expression-Driven Points */}
            {evaluatedPoints.map((p, idx) =>
              Number.isFinite(p.sx) && Number.isFinite(p.sy) ? (
                <g key={`pt-${idx}`} data-testid={`parametric-point-${idx}`}>
                  <circle
                    cx={p.sx}
                    cy={p.sy}
                    r={4}
                    fill={p.pt.hollow ? "var(--mw-surface)" : figureColor(p.pt.color ?? "ink")}
                    stroke={figureColor(p.pt.color ?? "ink")}
                    strokeWidth={1.8}
                  />
                  {p.pt.label ? (
                    <text
                      x={p.sx + 7}
                      y={p.sy - 7}
                      fill={figureColor(p.pt.color ?? "ink")}
                      fontSize={11.5}
                      fontWeight={600}
                    >
                      {p.pt.label}
                    </text>
                  ) : null}
                </g>
              ) : null,
            )}
          </g>
        </svg>

        {matrixState ? (
          <div className="mw-figure-metrics" data-testid="matrix2d-metrics">
            <span>det = {formatNum(matrixState.eigen.det)}</span>
            <span>tr = {formatNum(matrixState.eigen.trace)}</span>
            <span>
              {matrixState.eigen.real && matrixState.eigen.eigenvalues
                ? `λ = ${formatNum(matrixState.eigen.eigenvalues[0])}, ${formatNum(matrixState.eigen.eigenvalues[1])}`
                : "复特征值"}
            </span>
          </div>
        ) : null}

        {params.length > 0 ? (
          <div className="mw-figure-params">
            {params.map((p) => {
              const current = values[p.name] ?? p.initial;
              return (
                <div key={p.name} className="mw-figure-range">
                  <label>
                    <span>{p.label}</span>
                    <input
                      type="range"
                      min={p.min}
                      max={p.max}
                      step={p.step}
                      value={current}
                      aria-valuetext={formatNum(current)}
                      onChange={(e) => {
                        const next = e.target.valueAsNumber;
                        if (Number.isFinite(next)) {
                          setValues((prev) => ({
                            ...prev,
                            [p.name]: Math.max(p.min, Math.min(p.max, next)),
                          }));
                        }
                      }}
                    />
                  </label>
                  <output>{formatNum(current)}</output>
                </div>
              );
            })}
            {isDirty ? (
              <div className="mw-figure-param-actions">
                <button
                  type="button"
                  className="mw-figure-reset-btn"
                  onClick={() => setValues(initialValues)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>重置</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {diagram.caption ? <figcaption aria-live="polite">{diagram.caption}</figcaption> : null}
      </figure>
    </details>
  );
}

// ============================================================================
// CS Structure / State-Machine Graph Mode Renderer
// ============================================================================

const GRAPH_W = 400;
const GRAPH_H = 200;
const NODE_W = 84;
const NODE_H = 34;

export function computeGraphLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  layout: GraphDiagram["layout"] = "auto",
): Map<string, { x: number; y: number }> {
  const coords = new Map<string, { x: number; y: number }>();
  for (const node of nodes) {
    if (typeof node.x === "number" && typeof node.y === "number") {
      coords.set(node.id, { x: node.x, y: node.y });
    }
  }
  if (coords.size === nodes.length) return coords;

  const missing = nodes.filter((n) => !coords.has(n.id));
  const n = missing.length;
  if (n === 0) return coords;

  if (n === 1) {
    coords.set(missing[0].id, { x: GRAPH_W / 2, y: GRAPH_H / 2 });
    return coords;
  }

  if (layout === "horizontal") {
    const padX = 52;
    const span = GRAPH_W - padX * 2;
    missing.forEach((node, idx) => {
      coords.set(node.id, {
        x: padX + (idx / Math.max(1, n - 1)) * span,
        y: GRAPH_H / 2,
      });
    });
    return coords;
  }

  // Try topological layering for 'layered' or acyclic 'auto'
  const tryLayered = layout === "layered" || layout === "auto";
  if (tryLayered) {
    const missingIds = new Set(missing.map((m) => m.id));
    const inDeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const node of missing) {
      inDeg.set(node.id, 0);
      adj.set(node.id, []);
    }
    for (const edge of edges) {
      if (edge.from === edge.to) continue;
      if (missingIds.has(edge.from) && missingIds.has(edge.to)) {
        adj.get(edge.from)?.push(edge.to);
        inDeg.set(edge.to, (inDeg.get(edge.to) ?? 0) + 1);
      }
    }
    const queue = missing.filter((m) => (inDeg.get(m.id) ?? 0) === 0).map((m) => m.id);
    const layerOf = new Map<string, number>();
    for (const id of queue) layerOf.set(id, 0);
    let visited = 0;
    while (queue.length > 0) {
      const id = queue.shift()!;
      visited += 1;
      const curLayer = layerOf.get(id) ?? 0;
      for (const next of adj.get(id) ?? []) {
        layerOf.set(next, Math.max(layerOf.get(next) ?? 0, curLayer + 1));
        const rem = (inDeg.get(next) ?? 1) - 1;
        inDeg.set(next, rem);
        if (rem === 0) queue.push(next);
      }
    }

    // Use layered layout if acyclic (or explicitly requested)
    if (visited === n || layout === "layered") {
      if (visited < n) {
        let fallbackLayer = Math.max(0, ...layerOf.values()) + 1;
        for (const node of missing) {
          if (!layerOf.has(node.id)) {
            layerOf.set(node.id, fallbackLayer);
            fallbackLayer += 1;
          }
        }
      }
      const groups = new Map<number, GraphNode[]>();
      for (const node of missing) {
        const layer = layerOf.get(node.id) ?? 0;
        const list = groups.get(layer) ?? [];
        list.push(node);
        groups.set(layer, list);
      }
      const layerKeys = [...groups.keys()].sort((a, b) => a - b);
      const padX = 56;
      const padY = 38;
      const xSpan = GRAPH_W - padX * 2;
      const ySpan = GRAPH_H - padY * 2;
      layerKeys.forEach((layerKey, colIdx) => {
        const col = groups.get(layerKey) ?? [];
        const x =
          layerKeys.length === 1 ? GRAPH_W / 2 : padX + (colIdx / (layerKeys.length - 1)) * xSpan;
        col.forEach((node, rowIdx) => {
          const y = col.length === 1 ? GRAPH_H / 2 : padY + (rowIdx / (col.length - 1)) * ySpan;
          coords.set(node.id, { x, y });
        });
      });
      return coords;
    }
  }

  // Circular layout for cyclic graphs or explicit 'circular'
  const cx = GRAPH_W / 2;
  const cy = GRAPH_H / 2;
  const rx = Math.min(142, 70 + n * 16);
  const ry = Math.min(66, 36 + n * 7);
  missing.forEach((node, idx) => {
    const angle = -Math.PI / 2 + (idx / n) * Math.PI * 2;
    coords.set(node.id, {
      x: Number((cx + rx * Math.cos(angle)).toFixed(2)),
      y: Number((cy + ry * Math.sin(angle)).toFixed(2)),
    });
  });
  return coords;
}

function nodeColors(state: GraphNodeState): {
  stroke: string;
  fill: string;
  fillOpacity: number;
  text: string;
} {
  switch (state) {
    case "active":
      return {
        stroke: "var(--figure-blue)",
        fill: "var(--figure-blue)",
        fillOpacity: 0.14,
        text: "var(--figure-blue)",
      };
    case "visited":
    case "success":
      return {
        stroke: "var(--figure-green)",
        fill: "var(--figure-green)",
        fillOpacity: 0.13,
        text: "var(--figure-green)",
      };
    case "error":
      return {
        stroke: "var(--figure-orange)",
        fill: "var(--figure-orange)",
        fillOpacity: 0.14,
        text: "var(--figure-orange)",
      };
    case "muted":
      return {
        stroke: "var(--figure-muted)",
        fill: "none",
        fillOpacity: 0,
        text: "var(--figure-muted)",
      };
    default:
      return {
        stroke: "var(--mw-border-strong)",
        fill: "var(--mw-surface)",
        fillOpacity: 1,
        text: "var(--figure-ink)",
      };
  }
}

function trimToRectEdge(
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  halfW: number,
  halfH: number,
) {
  const dx = tx - cx;
  const dy = ty - cy;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return { x: cx, y: cy };
  const scaleX = Math.abs(dx) > 1e-6 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dy) > 1e-6 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

function GraphFigure({ diagram }: { diagram: GraphDiagram }) {
  const steps = diagram.steps ?? [];
  const [stepIndex, setStepIndex] = useState(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const safeStepIndex = steps.length > 0 ? Math.max(0, Math.min(steps.length - 1, stepIndex)) : -1;
  const activeStep = safeStepIndex >= 0 ? steps[safeStepIndex] : null;

  const coords = useMemo(
    () => computeGraphLayout(diagram.graph.nodes, diagram.graph.edges, diagram.layout),
    [diagram.graph.nodes, diagram.graph.edges, diagram.layout],
  );

  const edgePairs = useMemo(() => {
    const set = new Set<string>();
    for (const edge of diagram.graph.edges) {
      set.add(`${edge.from}->${edge.to}`);
    }
    return set;
  }, [diagram.graph.edges]);

  const activeEdgeSet = useMemo(() => new Set(activeStep?.activeEdges ?? []), [activeStep]);
  const highlightNodeSet = useMemo(() => new Set(activeStep?.highlightNodes ?? []), [activeStep]);

  const resolveNodeState = (node: GraphNode): GraphNodeState => {
    if (activeStep?.nodeStates?.[node.id]) return activeStep.nodeStates[node.id];
    if (highlightNodeSet.has(node.id)) return "active";
    if (!activeStep && selectedNodeId === node.id) return "active";
    return node.state ?? "default";
  };

  const resolveEdgeActive = (edge: GraphEdge, idx: number): boolean => {
    if (activeStep) {
      return activeEdgeSet.has(`${edge.from}->${edge.to}`) || activeEdgeSet.has(String(idx));
    }
    if (selectedNodeId) return edge.from === selectedNodeId;
    return Boolean(edge.active);
  };

  const formulaItems = useMemo(() => {
    const list: FormulaLabel[] = [];
    if (diagram.tex) list.push({ tex: diagram.tex });
    for (const item of diagram.formulas ?? []) list.push(item);
    return list;
  }, [diagram.tex, diagram.formulas]);

  const caption = activeStep?.caption ?? diagram.caption;

  return (
    <details open className="mw-figure mw-figure-graph" onKeyDown={(e) => e.stopPropagation()}>
      <summary>
        <strong>{diagram.title}</strong>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <figure>
        {formulaItems.length > 0 ? (
          <div className="mw-figure-formulas">
            {formulaItems.map((item, idx) => (
              <KatexFormula
                key={`${item.tex}-${idx}`}
                tex={item.tex}
                label={item.label}
                color={item.color}
              />
            ))}
          </div>
        ) : null}

        <svg
          viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
          role="img"
          aria-label={activeStep ? `${diagram.title} · ${activeStep.label}` : diagram.title}
          data-testid="graph-svg"
        >
          {/* Edges */}
          {diagram.graph.edges.map((edge, idx) => {
            const p1 = coords.get(edge.from);
            const p2 = coords.get(edge.to);
            if (!p1 || !p2) return null;
            const isActive = resolveEdgeActive(edge, idx);
            const stroke = isActive ? "var(--figure-blue)" : "var(--figure-muted)";
            const strokeWidth = isActive ? 2.1 : 1.3;
            const directed = edge.directed !== false;

            if (edge.from === edge.to) {
              const loopTopY = Math.max(12, p1.y - NODE_H / 2 - 26);
              const d = `M ${p1.x - 14} ${p1.y - NODE_H / 2} C ${p1.x - 24} ${loopTopY}, ${p1.x + 24} ${loopTopY}, ${p1.x + 14} ${p1.y - NODE_H / 2}`;
              return (
                <g key={`e-${idx}`} data-edge-active={isActive ? "true" : "false"}>
                  <path
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeDasharray={edge.dashed ? "4 4" : undefined}
                  />
                  {edge.label ? (
                    <text
                      x={p1.x}
                      y={loopTopY + 3}
                      fill={stroke}
                      fontSize={10.5}
                      textAnchor="middle"
                    >
                      {edge.label}
                    </text>
                  ) : null}
                </g>
              );
            }

            const hasReverse = edgePairs.has(`${edge.to}->${edge.from}`);
            const start = trimToRectEdge(p1.x, p1.y, p2.x, p2.y, NODE_W / 2 + 2, NODE_H / 2 + 2);
            const end = trimToRectEdge(p2.x, p2.y, p1.x, p1.y, NODE_W / 2 + 3, NODE_H / 2 + 3);
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            const curveOffset = hasReverse ? 16 : 0;
            const nx = (-dy / len) * curveOffset;
            const ny = (dx / len) * curveOffset;
            const cx = (start.x + end.x) / 2 + nx;
            const cy = (start.y + end.y) / 2 + ny;
            const endAngle = (Math.atan2(end.y - cy, end.x - cx) * 180) / Math.PI;
            const labelX = hasReverse ? (start.x + 2 * cx + end.x) / 4 : (start.x + end.x) / 2;
            const labelY =
              (hasReverse ? (start.y + 2 * cy + end.y) / 4 : (start.y + end.y) / 2) - 5;

            return (
              <g key={`e-${idx}`} data-edge-active={isActive ? "true" : "false"}>
                <path
                  d={
                    hasReverse
                      ? `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`
                      : `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`
                  }
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={edge.dashed ? "4 4" : undefined}
                />
                {directed ? (
                  <path
                    d="M -6 -3.5 L 0 0 L -6 3.5"
                    transform={`translate(${end.x.toFixed(1)} ${end.y.toFixed(1)}) rotate(${endAngle.toFixed(1)})`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}
                {edge.label ? (
                  <text
                    x={labelX}
                    y={labelY}
                    fill={stroke}
                    fontSize={10.5}
                    fontWeight={isActive ? 600 : 500}
                    textAnchor="middle"
                  >
                    {edge.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Nodes */}
          {diagram.graph.nodes.map((node) => {
            const pos = coords.get(node.id);
            if (!pos) return null;
            const state = resolveNodeState(node);
            const palette = nodeColors(state);
            const interactive = steps.length === 0;
            return (
              <g
                key={node.id}
                data-node-id={node.id}
                data-node-state={state}
                style={interactive ? { cursor: "pointer" } : undefined}
                onClick={
                  interactive
                    ? () => setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
                    : undefined
                }
              >
                <rect
                  x={pos.x - NODE_W / 2}
                  y={pos.y - NODE_H / 2}
                  width={NODE_W}
                  height={NODE_H}
                  rx={8}
                  fill={palette.fill}
                  fillOpacity={palette.fillOpacity}
                  stroke={palette.stroke}
                  strokeWidth={state === "active" ? 2 : 1.5}
                />
                <text
                  x={pos.x}
                  y={pos.y}
                  fill={palette.text}
                  fontSize={12}
                  fontWeight={state === "active" ? 600 : 500}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {node.label}
                </text>
              </g>
            );
          })}
        </svg>

        {steps.length > 1 ? (
          <div className="mw-figure-graph-controls">
            <div role="group" aria-label="切换图解步骤" className="mw-figure-steps">
              {steps.map((step, i) => (
                <button
                  key={`${step.label}-${i}`}
                  type="button"
                  aria-pressed={i === safeStepIndex}
                  onClick={() => setStepIndex(i)}
                >
                  {step.label}
                </button>
              ))}
            </div>
            <div className="mw-figure-step-nav">
              <button
                type="button"
                aria-label="上一步"
                disabled={safeStepIndex <= 0}
                onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <output>
                {safeStepIndex + 1}/{steps.length}
              </output>
              <button
                type="button"
                aria-label="下一步"
                disabled={safeStepIndex >= steps.length - 1}
                onClick={() => setStepIndex((prev) => Math.min(steps.length - 1, prev + 1))}
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}

        {caption ? <figcaption aria-live="polite">{caption}</figcaption> : null}
      </figure>
    </details>
  );
}

export function ParametricCanvas({ diagram }: { diagram: InteractiveDiagram }) {
  if (diagram.mode === "graph") {
    return <GraphFigure diagram={diagram} />;
  }
  return <ParametricFigure diagram={diagram} />;
}
