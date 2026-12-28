import katex from "katex";
import "katex/dist/katex.min.css";
import "@/design-system/editorial-content.css";
import type { HeadingEntry } from "@/contracts/types";

/* ==========================================================================
   1. Frontmatter Splitting, YAML Serialization & Knowledge Property Suggestions
   ========================================================================== */

export type FrontmatterValue = string | number | boolean | null | string[];

export interface FrontmatterSplit {
  hasFrontmatter: boolean;
  rawYaml: string | null;
  properties: Record<string, FrontmatterValue>;
  body: string;
  /** 0-based count of lines before `body` begins (for mapping body lines -> 1-indexed doc lines). */
  lineOffset: number;
}

export const KNOWLEDGE_CORE_PROPERTIES = [
  "tags",
  "human_reviewed",
  "aliases",
  "cssclasses",
] as const;

export interface PropertySuggestionOptions {
  notePath: string;
  existingKeys: readonly string[];
  query: string;
  allProperties: readonly string[];
}

export function isKnowledgeRootNote(notePath: string): boolean {
  const normalized = notePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return /^knowledge\/[^/]+\.md$/i.test(normalized);
}

/**
 * Computes frontmatter property key suggestions:
 * - In `knowledge/` root notes with an empty query, suggests ONLY unused core properties
 *   from `["tags", "human_reviewed", "aliases", "cssclasses"]`.
 * - When typing a non-empty query (or outside `knowledge/` root), searches `allProperties`.
 */
export function getPropertySuggestions(options: PropertySuggestionOptions): string[] {
  const existing = new Set(options.existingKeys.map((k) => k.trim().toLowerCase()));
  const q = options.query.trim().toLowerCase();

  if (!q && isKnowledgeRootNote(options.notePath)) {
    return KNOWLEDGE_CORE_PROPERTIES.filter((key) => !existing.has(key));
  }

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of options.allProperties) {
    const key = raw.trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    if (existing.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    unique.push(key);
  }

  if (!q) {
    return unique.sort((a, b) => a.localeCompare(b));
  }

  return unique
    .filter((k) => k.toLowerCase().includes(q))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.localeCompare(b);
    });
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseYamlScalar(raw: string): FrontmatterValue {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitYamlInlineList(inner).map((item) => unquoteYamlScalar(item));
  }
  return unquoteYamlScalar(trimmed);
}

function splitYamlInlineList(inner: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function splitFrontmatter(markdown: string): FrontmatterSplit {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length === 0 || !/^---\s*$/.test(lines[0])) {
    return {
      hasFrontmatter: false,
      rawYaml: null,
      properties: {},
      body: normalized,
      lineOffset: 0,
    };
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    return {
      hasFrontmatter: false,
      rawYaml: null,
      properties: {},
      body: normalized,
      lineOffset: 0,
    };
  }

  const yamlLines = lines.slice(1, endIdx);
  const rawYaml = yamlLines.join("\n");
  const properties: Record<string, FrontmatterValue> = {};
  let activeListKey: string | null = null;

  for (const rawLine of yamlLines) {
    if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
    const listItem = rawLine.match(/^\s+-\s*(.*)$/);
    if (listItem && activeListKey) {
      const existing = properties[activeListKey];
      const arr = Array.isArray(existing) ? existing : [];
      arr.push(unquoteYamlScalar(listItem[1]));
      properties[activeListKey] = arr;
      continue;
    }
    activeListKey = null;
    const kv = rawLine.match(/^([^:#\n]+?):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const valRaw = kv[2].trim();
    if (valRaw === "") {
      activeListKey = key;
      properties[key] = [];
    } else {
      properties[key] = parseYamlScalar(valRaw);
    }
  }

  const bodyLines = lines.slice(endIdx + 1);
  return {
    hasFrontmatter: true,
    rawYaml,
    properties,
    body: bodyLines.join("\n"),
    lineOffset: endIdx + 1,
  };
}

function formatYamlString(value: string): string {
  const needsQuotes =
    value === "" ||
    /^\s|\s$/.test(value) ||
    /^(?:true|false|null|~|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/i.test(value) ||
    /[:#[\]{},&*!|>'"%@`\n]/.test(value) ||
    value.startsWith("-");
  if (!needsQuotes) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

export function serializeFrontmatter(properties: Record<string, FrontmatterValue>): string {
  const entries = Object.entries(properties);
  if (entries.length === 0) return "";

  const lines: string[] = ["---"];
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) {
          lines.push(`  - ${formatYamlString(String(item))}`);
        }
      }
    } else if (value === null) {
      lines.push(`${key}:`);
    } else if (typeof value === "boolean" || typeof value === "number") {
      lines.push(`${key}: ${String(value)}`);
    } else {
      lines.push(`${key}: ${formatYamlString(value)}`);
    }
  }
  lines.push("---");
  return `${lines.join("\n")}\n`;
}

export function updateFrontmatter(
  markdown: string,
  properties: Record<string, FrontmatterValue>,
): string {
  const split = splitFrontmatter(markdown);
  const serialized = serializeFrontmatter(properties);
  if (!serialized) return split.body;
  return `${serialized}${split.body}`;
}

/* ==========================================================================
   2. Codeblock 6-Step Rainbow Indent Guides & Language Labels
   ========================================================================== */

export const RAINBOW_LEVELS = 6;

export const SKIP_CODEBLOCK_LANGS: ReadonlySet<string> = new Set([
  "mermaid",
  "dataview",
  "dataviewjs",
  "math",
  "excalidraw",
  "col",
  "canvas",
  "base",
]);

const PLAIN_LANGS: ReadonlySet<string> = new Set(["", "text", "plaintext", "txt", "none"]);

const LANG_LABELS: Readonly<Record<string, string>> = {
  c: "C",
  h: "C",
  cpp: "C++",
  "c++": "C++",
  cc: "C++",
  cxx: "C++",
  hpp: "C++",
  cs: "C#",
  csharp: "C#",
  js: "JS",
  jsx: "JSX",
  javascript: "JS",
  ts: "TS",
  tsx: "TSX",
  typescript: "TS",
  py: "Python",
  python: "Python",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  shell: "Shell",
  fish: "Fish",
  ps1: "PowerShell",
  powershell: "PowerShell",
  html: "HTML",
  xml: "XML",
  svg: "SVG",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  json: "JSON",
  jsonc: "JSONC",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ini: "INI",
  sql: "SQL",
  md: "Markdown",
  markdown: "Markdown",
  mdx: "MDX",
  rs: "Rust",
  rust: "Rust",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  kotlin: "Kotlin",
  swift: "Swift",
  rb: "Ruby",
  ruby: "Ruby",
  php: "PHP",
  lua: "Lua",
  r: "R",
  tex: "TeX",
  latex: "LaTeX",
  dockerfile: "Docker",
  docker: "Docker",
  makefile: "Make",
  make: "Make",
  cmake: "CMake",
  asm: "ASM",
  nasm: "ASM",
  diff: "Diff",
  astro: "Astro",
  vue: "Vue",
  svelte: "Svelte",
  graphql: "GraphQL",
};

export interface IndentChunk {
  start: number;
  end: number;
  level: number;
  text: string;
}

export interface FencedCodeBlockInfo {
  openLine: number;
  closeLine: number;
  lang: string;
  langLabel: string;
  skip: boolean;
  baseIndent: number;
  indentStep: number;
}

const FENCE_OPEN_RE = /^([ \t]*)(`{3,}|~{3,})([^\n]*)$/;
const FENCE_CLOSE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;

export function formatCodeLangLabel(rawLang: string): string {
  const clean = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!clean || PLAIN_LANGS.has(clean)) return "";
  if (LANG_LABELS[clean]) return LANG_LABELS[clean];
  if (clean.length <= 4) return clean.toUpperCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function detectIndentStep(lines: readonly string[]): number {
  const nonEmptyCounts: number[] = [];
  const wsOnlyCounts: number[] = [];
  const deltas: number[] = [];
  let prevSpaces = 0;

  for (const raw of lines) {
    if (!raw || raw[0] === "\t") continue;
    let spaces = 0;
    while (spaces < raw.length && raw[spaces] === " ") spaces++;
    const hasCode = spaces < raw.length;
    if (hasCode) {
      if (spaces > 0) nonEmptyCounts.push(spaces);
      const diff = Math.abs(spaces - prevSpaces);
      if (diff >= 2) deltas.push(diff);
      prevSpaces = spaces;
    } else if (spaces > 0) {
      wsOnlyCounts.push(spaces);
    }
  }

  const counts = nonEmptyCounts.length > 0 ? nonEmptyCounts : wsOnlyCounts;
  if (counts.length === 0) return 4;
  if (counts.every((n) => n % 4 === 0)) return 4;
  if (counts.every((n) => n % 2 === 0)) return 2;
  if (counts.every((n) => n % 3 === 0)) return 3;
  if (deltas.length > 0) {
    const minDelta = Math.min(...deltas);
    if (minDelta >= 4) return 4;
    if (minDelta >= 2) return minDelta;
  }
  return 2;
}

export function splitIndentGuides(lineText: string, step = 4, baseIndent = 0): IndentChunk[] {
  if (!lineText) return [];
  const safeStep = Math.max(1, Math.floor(step) || 4);
  let i = 0;

  if (baseIndent > 0) {
    while (i < lineText.length && i < baseIndent && lineText[i] === " ") i++;
  }

  const chunks: IndentChunk[] = [];
  let depth = 0;

  while (i < lineText.length) {
    const ch = lineText[i];
    if (ch === "\t") {
      chunks.push({
        start: i,
        end: i + 1,
        level: (depth % RAINBOW_LEVELS) + 1,
        text: "\t",
      });
      depth++;
      i++;
      continue;
    }
    if (ch === " ") {
      let runEnd = i;
      while (runEnd < lineText.length && lineText[runEnd] === " ") runEnd++;
      let run = runEnd - i;
      while (run >= safeStep) {
        chunks.push({
          start: i,
          end: i + safeStep,
          level: (depth % RAINBOW_LEVELS) + 1,
          text: lineText.slice(i, i + safeStep),
        });
        depth++;
        i += safeStep;
        run -= safeStep;
      }
      break;
    }
    break;
  }

  return chunks;
}

export function parseFencedCodeBlocks(lines: readonly string[]): FencedCodeBlockInfo[] {
  const blocks: FencedCodeBlockInfo[] = [];
  let open: {
    openLine: number;
    fenceChar: string;
    fenceLen: number;
    lang: string;
    langLabel: string;
    skip: boolean;
    baseIndent: number;
    innerLines: string[];
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (!open) {
      const m = FENCE_OPEN_RE.exec(text);
      if (!m) continue;
      const prefix = m[1];
      const fence = m[2];
      const info = m[3] || "";
      const fenceChar = fence[0];
      if (fenceChar === "`" && info.includes("`")) continue;
      const rawLang = info.trim().split(/\s+/)[0] || "";
      const langLower = rawLang.toLowerCase();
      const baseIndent = prefix.includes("\t") ? 0 : prefix.length;
      open = {
        openLine: i,
        fenceChar,
        fenceLen: fence.length,
        lang: rawLang,
        langLabel: formatCodeLangLabel(rawLang),
        skip: SKIP_CODEBLOCK_LANGS.has(langLower),
        baseIndent,
        innerLines: [],
      };
    } else {
      const m = FENCE_CLOSE_RE.exec(text);
      if (m && m[2][0] === open.fenceChar && m[2].length >= open.fenceLen) {
        blocks.push({
          openLine: open.openLine,
          closeLine: i,
          lang: open.lang,
          langLabel: open.langLabel,
          skip: open.skip,
          baseIndent: open.baseIndent,
          indentStep: open.skip ? 4 : detectIndentStep(open.innerLines),
        });
        open = null;
      } else {
        const stripped =
          open.baseIndent > 0 && text.startsWith(" ".repeat(open.baseIndent))
            ? text.slice(open.baseIndent)
            : text;
        open.innerLines.push(stripped);
      }
    }
  }

  if (open) {
    blocks.push({
      openLine: open.openLine,
      closeLine: lines.length,
      lang: open.lang,
      langLabel: open.langLabel,
      skip: open.skip,
      baseIndent: open.baseIndent,
      indentStep: open.skip ? 4 : detectIndentStep(open.innerLines),
    });
  }

  return blocks;
}

/* ==========================================================================
   3. Inline & Block Comments (%%...%%)
   ========================================================================== */

export interface CommentSpan {
  /** Inclusive start index of opening `%%` */
  start: number;
  /** Exclusive end index after closing `%%` */
  end: number;
  /** Start index of inner comment text */
  contentStart: number;
  /** End index of inner comment text */
  contentEnd: number;
  text: string;
}

export type CommentLineKind = "none" | "block" | "inline";

const LEADING_BLOCK_PREFIX_RE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/;
const COL_DIRECTIVE_RE = /^\s*col-(?:start|break|end)(?::.*)?\s*$/i;

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

/**
 * Finds all closed `%%...%%` comment spans in a line, skipping inline code spans and escaped `\%\%`.
 */
export function findCommentsInLine(lineText: string): CommentSpan[] {
  if (!lineText || !lineText.includes("%%")) return [];
  const spans: CommentSpan[] = [];
  let i = 0;

  while (i < lineText.length) {
    const ch = lineText[i];

    // Skip inline code spans (matching backtick runs)
    if (ch === "`" && !isEscaped(lineText, i)) {
      let ticks = 1;
      while (i + ticks < lineText.length && lineText[i + ticks] === "`") ticks++;
      const closeMarker = "`".repeat(ticks);
      const closeIdx = lineText.indexOf(closeMarker, i + ticks);
      i = closeIdx !== -1 ? closeIdx + ticks : i + ticks;
      continue;
    }

    if (ch === "%" && lineText[i + 1] === "%" && !isEscaped(lineText, i)) {
      let closeIdx = -1;
      let searchFrom = i + 2;
      while (searchFrom < lineText.length) {
        const idx = lineText.indexOf("%%", searchFrom);
        if (idx === -1) break;
        if (!isEscaped(lineText, idx)) {
          closeIdx = idx;
          break;
        }
        searchFrom = idx + 2;
      }
      if (closeIdx !== -1) {
        const text = lineText.slice(i + 2, closeIdx);
        spans.push({
          start: i,
          end: closeIdx + 2,
          contentStart: i + 2,
          contentEnd: closeIdx,
          text,
        });
        i = closeIdx + 2;
        continue;
      }
      break;
    }

    i++;
  }

  return spans;
}

/**
 * Classifies a line containing `%%...%%` comments as `"inline"` (prose + comment superscript),
 * `"block"` (standalone comment line), or `"none"` (no closed non-directive comments).
 */
export function classifyCommentLine(lineText: string): CommentLineKind {
  if (!lineText || !lineText.includes("%%")) return "none";
  const prefixMatch = LEADING_BLOCK_PREFIX_RE.exec(lineText);
  const offset = prefixMatch ? prefixMatch[0].length : 0;
  const rest = lineText.slice(offset);
  if (!rest.includes("%%")) return "none";

  const spans = findCommentsInLine(rest).filter((s) => !COL_DIRECTIVE_RE.test(s.text));
  if (spans.length === 0) return "none";

  // Check if any non-whitespace content exists outside comment spans
  let cursor = 0;
  for (const span of spans) {
    if (rest.slice(cursor, span.start).trim().length > 0) return "inline";
    cursor = span.end;
  }
  if (rest.slice(cursor).trim().length > 0) return "inline";

  return "block";
}

export function hasInlineComment(lineText: string): boolean {
  return classifyCommentLine(lineText) === "inline";
}

/* ==========================================================================
   4. Structural Tables (Headerless, || Row Headers, ^ Rowspan, < Colspan)
   ========================================================================== */

export type TableAlign = "left" | "center" | "right" | null;

export interface StructuralTableCell {
  raw: string;
  text: string;
  colIndex: number;
  rowIndex: number;
  colspan: number;
  rowspan: number;
  isColumnHeader: boolean;
  isRowHeader: boolean;
  align: TableAlign;
  mergedInto: { row: number; col: number } | null;
}

export interface StructuralTableModel {
  hasColumnHeader: boolean;
  columnCount: number;
  alignments: TableAlign[];
  rowHeaderColumns: number[];
  headerRows: StructuralTableCell[][];
  bodyRows: StructuralTableCell[][];
}

interface ParsedSeparatorRow {
  alignments: TableAlign[];
  rowHeaderColumns: number[];
}

function parseTableSeparatorRow(line: string): ParsedSeparatorRow | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;

  let s = trimmed;
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  if (!s.trim()) return null;

  const alignments: TableAlign[] = [];
  const rowHeaderColumns: number[] = [];

  let i = 0;
  while (i <= s.length) {
    let pipeIdx = s.indexOf("|", i);
    const isLast = pipeIdx === -1;
    if (isLast) pipeIdx = s.length;

    const segment = s.slice(i, pipeIdx).trim();
    if (!/^:?-+:?$/.test(segment)) return null;

    const colIdx = alignments.length;
    const leftColon = segment.startsWith(":");
    const rightColon = segment.endsWith(":");
    if (leftColon && rightColon) alignments.push("center");
    else if (rightColon) alignments.push("right");
    else if (leftColon) alignments.push("left");
    else alignments.push(null);

    if (isLast) break;

    if (s[pipeIdx + 1] === "|") {
      // Adjacent `||` marks the previous column as a row_header
      rowHeaderColumns.push(colIdx);
      i = pipeIdx + 2;
    } else {
      i = pipeIdx + 1;
    }
  }

  return alignments.length > 0 ? { alignments, rowHeaderColumns } : null;
}

function isLikelyTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  // Must not be a blockquote or heading
  if (trimmed.startsWith(">") || /^#{1,6}\s/.test(trimmed)) return false;
  return true;
}

export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !isEscaped(s, s.length - 1)) s = s.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = 0;
  let wikiDepth = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`" && !isEscaped(s, i)) {
      let ticks = 1;
      while (i + ticks < s.length && s[i + ticks] === "`") ticks++;
      if (inCode === 0) inCode = ticks;
      else if (inCode === ticks) inCode = 0;
      cur += "`".repeat(ticks);
      i += ticks - 1;
      continue;
    }
    if (inCode === 0) {
      if (ch === "[" && s[i + 1] === "[") {
        wikiDepth++;
        cur += "[[";
        i++;
        continue;
      }
      if (ch === "]" && s[i + 1] === "]" && wikiDepth > 0) {
        wikiDepth--;
        cur += "]]";
        i++;
        continue;
      }
      if (ch === "|" && wikiDepth === 0) {
        cells.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function resolveSectionCells(
  rawRows: string[][],
  colCount: number,
  alignments: TableAlign[],
  rowHeaderSet: ReadonlySet<number>,
  isColumnHeader: boolean,
): StructuralTableCell[][] {
  const grid: StructuralTableCell[][] = rawRows.map((row, r) => {
    const cells: StructuralTableCell[] = [];
    for (let c = 0; c < colCount; c++) {
      const raw = (row[c] ?? "").trim();
      let text = raw;
      if (raw === "\\^") text = "^";
      else if (raw === "\\<") text = "<";
      cells.push({
        raw,
        text,
        colIndex: c,
        rowIndex: r,
        colspan: 1,
        rowspan: 1,
        isColumnHeader,
        isRowHeader: !isColumnHeader && rowHeaderSet.has(c),
        align: alignments[c] ?? null,
        mergedInto: null,
      });
    }
    return cells;
  });

  const getOwner = (r: number, c: number): StructuralTableCell | null => {
    if (r < 0 || c < 0 || r >= grid.length || c >= colCount) return null;
    const cell = grid[r][c];
    if (!cell.mergedInto) return cell;
    return grid[cell.mergedInto.row][cell.mergedInto.col];
  };

  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < colCount; c++) {
      const cell = grid[r][c];
      if (cell.mergedInto) continue;

      if (cell.raw === "<") {
        const leftOwner = getOwner(r, c - 1);
        if (leftOwner && leftOwner.rowIndex === r && leftOwner.rowspan === 1) {
          leftOwner.colspan += 1;
          cell.mergedInto = { row: leftOwner.rowIndex, col: leftOwner.colIndex };
        }
        continue;
      }

      if (cell.raw === "^") {
        const upOwner = getOwner(r - 1, c);
        if (!upOwner || upOwner.colIndex !== c) continue;

        // Verify rectangular span across upOwner.colspan
        const spanCols = upOwner.colspan;
        let canMerge = true;
        for (let k = 0; k < spanCols; k++) {
          const target = grid[r][c + k];
          if (!target || target.mergedInto) {
            canMerge = false;
            break;
          }
          if (k === 0 ? target.raw !== "^" : target.raw !== "^" && target.raw !== "<") {
            canMerge = false;
            break;
          }
        }
        if (canMerge) {
          upOwner.rowspan += 1;
          for (let k = 0; k < spanCols; k++) {
            grid[r][c + k].mergedInto = { row: upOwner.rowIndex, col: upOwner.colIndex };
          }
        }
      }
    }
  }

  return grid;
}

export function parseStructuralTable(
  lines: readonly string[],
  startLine = 0,
): { table: StructuralTableModel; endLine: number } | null {
  if (startLine >= lines.length) return null;

  let hasColumnHeader = false;
  let sep: ParsedSeparatorRow | null = null;
  const rawHeaderRows: string[][] = [];
  let cursor = startLine;

  const firstSep = parseTableSeparatorRow(lines[startLine]);
  if (firstSep) {
    // Headerless structural table: separator row comes first
    hasColumnHeader = false;
    sep = firstSep;
    cursor = startLine + 1;
  } else if (startLine + 1 < lines.length && isLikelyTableRow(lines[startLine])) {
    const secondSep = parseTableSeparatorRow(lines[startLine + 1]);
    if (!secondSep) return null;
    hasColumnHeader = true;
    sep = secondSep;
    rawHeaderRows.push(splitTableRow(lines[startLine]));
    cursor = startLine + 2;
  } else {
    return null;
  }

  const rawBodyRows: string[][] = [];
  while (cursor < lines.length && isLikelyTableRow(lines[cursor])) {
    // Stop if another separator row begins a separate table
    if (parseTableSeparatorRow(lines[cursor])) break;
    rawBodyRows.push(splitTableRow(lines[cursor]));
    cursor++;
  }

  // A headerless table needs at least one body row
  if (!hasColumnHeader && rawBodyRows.length === 0) return null;

  const columnCount = Math.max(
    sep.alignments.length,
    ...rawHeaderRows.map((r) => r.length),
    ...rawBodyRows.map((r) => r.length),
  );
  const rowHeaderSet = new Set(sep.rowHeaderColumns);
  const alignments = Array.from({ length: columnCount }, (_, i) => sep!.alignments[i] ?? null);

  const headerRows = resolveSectionCells(
    rawHeaderRows,
    columnCount,
    alignments,
    rowHeaderSet,
    true,
  );
  const bodyRows = resolveSectionCells(rawBodyRows, columnCount, alignments, rowHeaderSet, false);

  return {
    table: {
      hasColumnHeader,
      columnCount,
      alignments,
      rowHeaderColumns: [...sep.rowHeaderColumns],
      headerRows,
      bodyRows,
    },
    endLine: cursor,
  };
}

export function renderStructuralTableHtml(
  table: StructuralTableModel,
  renderInline: (text: string) => string,
): string {
  const renderRow = (row: StructuralTableCell[]): string => {
    const cellsHtml: string[] = [];
    for (const cell of row) {
      if (cell.mergedInto) continue;
      const tag = cell.isColumnHeader || cell.isRowHeader ? "th" : "td";
      const attrs: string[] = [`data-structural-column="${cell.colIndex}"`];
      if (cell.isRowHeader) attrs.push('data-structural-role="row_header"');
      if (cell.colspan > 1) attrs.push(`colspan="${cell.colspan}"`);
      if (cell.rowspan > 1) attrs.push(`rowspan="${cell.rowspan}"`);
      if (cell.align) attrs.push(`style="text-align:${cell.align}"`);
      cellsHtml.push(`<${tag} ${attrs.join(" ")}>${renderInline(cell.text)}</${tag}>`);
    }
    return `<tr>${cellsHtml.join("")}</tr>`;
  };

  const cls = table.hasColumnHeader
    ? "structural-tables-table"
    : "structural-tables-table is-headerless";
  const thead =
    table.headerRows.length > 0 ? `<thead>${table.headerRows.map(renderRow).join("")}</thead>` : "";
  const tbody = `<tbody>${table.bodyRows.map(renderRow).join("")}</tbody>`;

  return `<div class="structural-tables-container"><table class="${cls}">${thead}${tbody}</table></div>`;
}

/* ==========================================================================
   5. Advanced Multi-Column Parser (%% col-start / col-break / col-end %%)
   ========================================================================== */

export interface MultiColumnItem {
  weight: number;
  widthPercent: number | null;
  background: string | null;
  showBorder: boolean;
  content: string;
  startLine: number;
  centerMath: boolean;
}

export interface MultiColumnBlock {
  background: string | null;
  showBorder: boolean;
  columns: MultiColumnItem[];
  startLine: number;
  endLine: number;
}

const COL_START_RE = /^\s*%%\s*col-start(?::([^%\n]*))?\s*%%\s*$/i;
const COL_BREAK_RE = /^\s*%%\s*col-break(?::([^%\n]*))?\s*%%\s*$/i;
const COL_END_RE = /^\s*%%\s*col-end\s*%%\s*$/i;

function parseColumnOptions(raw: string | undefined): {
  widthPercent: number | null;
  background: string | null;
  showBorder: boolean | null;
} {
  let widthPercent: number | null = null;
  let background: string | null = null;
  let showBorder: boolean | null = null;
  if (!raw) return { widthPercent, background, showBorder };

  const tokens = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (/^\d+(?:\.\d+)?%?$/.test(token)) {
      const n = parseFloat(token);
      if (Number.isFinite(n) && n > 0) widthPercent = n;
      continue;
    }
    const kv = token.match(/^([a-zA-Z_-]+):(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();
    if (key === "b" || key === "bg" || key === "background") {
      background = val;
    } else if (key === "sb" || key === "border") {
      showBorder = val !== "0" && val.toLowerCase() !== "false" && val.toLowerCase() !== "none";
    }
  }

  return { widthPercent, background, showBorder };
}

function isPureDisplayMathContent(md: string): boolean {
  const trimmed = md.trim();
  if (!trimmed.startsWith("$$") || !trimmed.endsWith("$$") || trimmed.length < 4) return false;
  const inner = trimmed.slice(2, -2);
  return !inner.includes("$$");
}

function containsImageSyntax(md: string): boolean {
  return /!\[[^\]]*\]\([^)]+\)|!\[\[[^\]]+\]\]|<img\b|<svg\b/i.test(md);
}

export function parseMultiColumnBlock(
  lines: readonly string[],
  startLine: number,
): { block: MultiColumnBlock; endLine: number } | null {
  const startMatch = COL_START_RE.exec(lines[startLine] ?? "");
  if (!startMatch) return null;

  const containerOpts = parseColumnOptions(startMatch[1]);
  const containerShowBorder = containerOpts.showBorder ?? false;

  interface DraftCol {
    widthPercent: number | null;
    background: string | null;
    showBorder: boolean;
    lines: string[];
    startLine: number;
    startedByBreak: boolean;
  }

  const drafts: DraftCol[] = [];
  let current: DraftCol = {
    widthPercent: null,
    background: containerOpts.background,
    showBorder: containerShowBorder,
    lines: [],
    startLine: startLine + 1,
    startedByBreak: false,
  };

  let depth = 1;
  let i = startLine + 1;
  let closed = false;

  while (i < lines.length) {
    const line = lines[i];
    if (COL_START_RE.test(line)) {
      depth++;
      current.lines.push(line);
      i++;
      continue;
    }
    if (COL_END_RE.test(line)) {
      depth--;
      if (depth === 0) {
        drafts.push(current);
        closed = true;
        i++;
        break;
      }
      current.lines.push(line);
      i++;
      continue;
    }
    if (depth === 1) {
      const breakMatch = COL_BREAK_RE.exec(line);
      if (breakMatch) {
        const opts = parseColumnOptions(breakMatch[1]);
        const isEmptyInitial =
          drafts.length === 0 &&
          !current.startedByBreak &&
          current.lines.every((l) => l.trim() === "");
        if (isEmptyInitial) {
          current.widthPercent = opts.widthPercent;
          current.background = opts.background ?? containerOpts.background;
          current.showBorder = opts.showBorder ?? containerShowBorder;
          current.lines = [];
          current.startLine = i + 1;
          current.startedByBreak = true;
        } else {
          drafts.push(current);
          current = {
            widthPercent: opts.widthPercent,
            background: opts.background ?? containerOpts.background,
            showBorder: opts.showBorder ?? containerShowBorder,
            lines: [],
            startLine: i + 1,
            startedByBreak: true,
          };
        }
        i++;
        continue;
      }
    }
    current.lines.push(line);
    i++;
  }

  if (!closed) {
    drafts.push(current);
  }

  const columns: MultiColumnItem[] = drafts.map((d) => ({
    weight: d.widthPercent ?? 1,
    widthPercent: d.widthPercent,
    background: d.background,
    showBorder: d.showBorder,
    content: d.lines.join("\n").trim(),
    startLine: d.startLine,
    centerMath: false,
  }));

  // Normalize weights if some columns specified percentages and others didn't
  const specifiedSum = columns.reduce((acc, c) => acc + (c.widthPercent ?? 0), 0);
  const unspecifiedCount = columns.filter((c) => c.widthPercent === null).length;
  if (specifiedSum > 0 && unspecifiedCount > 0) {
    const remaining = Math.max(10, 100 - specifiedSum);
    const each = remaining / unspecifiedCount;
    for (const col of columns) {
      if (col.widthPercent === null) col.weight = each;
    }
  }

  // Detect left-image + right-display-math pairing for automatic vertical centering
  if (
    columns.length === 2 &&
    containsImageSyntax(columns[0].content) &&
    isPureDisplayMathContent(columns[1].content)
  ) {
    columns[1].centerMath = true;
  }

  return {
    block: {
      background: containerOpts.background,
      showBorder: containerShowBorder,
      columns,
      startLine,
      endLine: i,
    },
    endLine: i,
  };
}

/* ==========================================================================
   6. Wrap-Around Images, Media Embeds & WikiLinks
   ========================================================================== */

export interface ParsedImageSyntax {
  rawAlt: string;
  alt: string;
  src: string;
  wrapAlign: "left" | "right" | null;
  wrapWidthPercent: number | null;
}

export function parseImageSyntax(rawAlt: string, src: string): ParsedImageSyntax {
  const parts = rawAlt.split("|").map((p) => p.trim());
  let wrapAlign: "left" | "right" | null = null;
  let wrapWidthPercent: number | null = null;
  let alt = rawAlt.trim();

  if (parts.length >= 2) {
    const maybePct = parts[parts.length - 1];
    const maybeDir = parts[parts.length - 2].toLowerCase();
    const pctMatch = /^(\d{1,3})%$/.exec(maybePct);
    if (pctMatch && (maybeDir === "left" || maybeDir === "right")) {
      const pct = Number(pctMatch[1]);
      if (pct >= 10 && pct <= 100) {
        wrapAlign = maybeDir;
        wrapWidthPercent = pct;
        alt = parts.slice(0, -2).join(" | ").trim();
      }
    }
  }

  return {
    rawAlt,
    alt,
    src: src.trim(),
    wrapAlign,
    wrapWidthPercent,
  };
}

export type EmbedMediaKind = "image" | "svg" | "video" | "audio" | "note";

export interface ParsedEmbedSyntax {
  target: string;
  rawModifier: string;
  alt: string;
  kind: EmbedMediaKind;
  wrapAlign: "left" | "right" | null;
  wrapWidthPercent: number | null;
  pixelWidth: number | null;
}

export function classifyAssetKind(path: string): EmbedMediaKind {
  const clean = path.split("#")[0].split("?")[0].trim().toLowerCase();
  if (clean.endsWith(".svg")) return "svg";
  if (/\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/.test(clean)) return "image";
  if (/\.(?:mp4|webm|mov|m4v|ogv)$/.test(clean)) return "video";
  if (/\.(?:mp3|wav|ogg|m4a|flac|aac)$/.test(clean)) return "audio";
  return "note";
}

export function parseEmbedSyntax(rawInner: string): ParsedEmbedSyntax {
  const parts = rawInner.split("|").map((p) => p.trim());
  const target = parts[0] ?? "";
  const rest = parts.slice(1);
  const rawModifier = rest.join("|");
  const kind = classifyAssetKind(target);

  let wrapAlign: "left" | "right" | null = null;
  let wrapWidthPercent: number | null = null;
  let pixelWidth: number | null = null;
  let alt = target.split("/").pop() ?? target;

  if (rest.length >= 2) {
    const maybePct = rest[rest.length - 1];
    const maybeDir = rest[rest.length - 2].toLowerCase();
    const pctMatch = /^(\d{1,3})%$/.exec(maybePct);
    if (pctMatch && (maybeDir === "left" || maybeDir === "right")) {
      wrapAlign = maybeDir;
      wrapWidthPercent = Number(pctMatch[1]);
      const caption = rest.slice(0, -2).join(" | ").trim();
      if (caption) alt = caption;
    }
  } else if (rest.length === 1) {
    if (/^\d+(?:x\d+)?$/.test(rest[0])) {
      pixelWidth = parseInt(rest[0], 10);
    } else if (rest[0]) {
      alt = rest[0];
    }
  }

  return { target, rawModifier, alt, kind, wrapAlign, wrapWidthPercent, pixelWidth };
}

export interface ParsedWikiLink {
  raw: string;
  target: string;
  heading: string | null;
  alias: string | null;
  displayText: string;
}

export function parseWikiLink(rawInner: string): ParsedWikiLink {
  const unescaped = rawInner.replace(/\\\|/g, "|");
  const pipeIdx = unescaped.indexOf("|");
  const left = (pipeIdx === -1 ? unescaped : unescaped.slice(0, pipeIdx)).trim();
  const alias = pipeIdx === -1 ? null : unescaped.slice(pipeIdx + 1).trim() || null;

  const hashIdx = left.indexOf("#");
  const target = (hashIdx === -1 ? left : left.slice(0, hashIdx)).trim();
  const heading = hashIdx === -1 ? null : left.slice(hashIdx + 1).trim() || null;

  const displayText =
    alias ?? (target && heading ? `${target} > ${heading}` : target || heading || rawInner);

  return {
    raw: `[[${rawInner}]]`,
    target,
    heading,
    alias,
    displayText,
  };
}

/* ==========================================================================
   7. Callout Parser (> [!type|metadata]+/- Title)
   ========================================================================== */

export interface CalloutHeader {
  type: string;
  metadata: string | null;
  fold: "+" | "-" | null;
  title: string;
}

export interface CalloutBlock {
  header: CalloutHeader;
  bodyLines: string[];
  startLine: number;
  endLine: number;
}

const CALLOUT_HEADER_RE = /^\s*>\s*\[!([a-zA-Z0-9_-]+)(?:\|([^\]\n]+))?\]([+-])?(?:\s+(.*))?$/;

export function parseCalloutHeader(line: string): CalloutHeader | null {
  const m = CALLOUT_HEADER_RE.exec(line);
  if (!m) return null;
  const type = m[1].toLowerCase();
  const metadata = m[2]?.trim() || null;
  const fold = (m[3] === "+" || m[3] === "-" ? m[3] : null) as "+" | "-" | null;
  const rawTitle = (m[4] ?? "").trim();
  const title = rawTitle || type.charAt(0).toUpperCase() + type.slice(1);
  return { type, metadata, fold, title };
}

export function parseCalloutBlock(
  lines: readonly string[],
  startLine: number,
): CalloutBlock | null {
  const header = parseCalloutHeader(lines[startLine] ?? "");
  if (!header) return null;

  const bodyLines: string[] = [];
  let i = startLine + 1;
  while (i < lines.length && /^\s*>/.test(lines[i])) {
    bodyLines.push(lines[i].replace(/^\s*>\s?/, ""));
    i++;
  }

  return {
    header,
    bodyLines,
    startLine,
    endLine: i,
  };
}

function calloutIconSvg(type: string): string {
  switch (type) {
    case "tip":
    case "hint":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>';
    case "success":
    case "check":
    case "done":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/></svg>';
    case "warning":
    case "caution":
    case "attention":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
    case "danger":
    case "error":
    case "failure":
    case "fail":
    case "missing":
    case "bug":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    case "important":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
    case "example":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
    case "abstract":
    case "summary":
    case "tldr":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/></svg>';
    case "quote":
    case "cite":
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/></svg>';
    default:
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>';
  }
}

/* ==========================================================================
   8. KaTeX Math Rendering & Display Math Auto-Fit ([0.75, 1.25])
   ========================================================================== */

const MATH_RENDER_CACHE_LIMIT = 256;
const mathRenderCache = new Map<string, string>();

export function renderMath(tex: string, displayMode: boolean): string {
  const trimmed = tex.trim();
  const key = `${displayMode ? "1" : "0"}:${trimmed}`;
  const cached = mathRenderCache.get(key);
  if (cached !== undefined) {
    mathRenderCache.delete(key);
    mathRenderCache.set(key, cached);
    return cached;
  }
  let html: string;
  try {
    html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      output: "html",
    });
  } catch {
    return `<span class="mw-math-error">${escapeHtml(tex)}</span>`;
  }
  if (mathRenderCache.size >= MATH_RENDER_CACHE_LIMIT) {
    const oldest = mathRenderCache.keys().next().value;
    if (oldest !== undefined) mathRenderCache.delete(oldest);
  }
  mathRenderCache.set(key, html);
  return html;
}

export function computeDisplayMathScale(
  availableWidth: number,
  naturalWidth: number,
  minScale = 0.75,
  maxScale = 1.25,
): number {
  if (!(availableWidth > 0) || !(naturalWidth > 0)) return 1;
  const fit = Math.floor((100 * availableWidth) / naturalWidth) / 100;
  return Math.max(minScale, Math.min(maxScale, fit));
}

/**
 * Auto-fits all rendered display math blocks inside `root` by setting
 * `--math-reading-scale` clamped to `[0.75, 1.25]`.
 */
export function fitDisplayMath(root: HTMLElement | null): number {
  if (!root || typeof root.querySelectorAll !== "function") return 0;
  const win = root.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (!win) return 0;

  const blocks = root.querySelectorAll<HTMLElement>(".mw-math-block, .math-block");
  let updated = 0;

  for (const block of blocks) {
    const style = win.getComputedStyle(block);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const available = Math.max(0, block.clientWidth - padX - 2);
    if (!(available > 0)) continue;

    const formula = block.querySelector<HTMLElement>(".katex-display > .katex, .katex");
    if (!formula) continue;

    const currentScale = parseFloat(block.style.getPropertyValue("--math-reading-scale")) || 1;
    const renderedWidth = formula.getBoundingClientRect().width || formula.scrollWidth;
    const naturalWidth = renderedWidth / currentScale;
    if (!(naturalWidth > 0)) continue;

    const scale = computeDisplayMathScale(available, naturalWidth, 0.75, 1.25);
    const nextVal = String(scale);
    if (block.style.getPropertyValue("--math-reading-scale") !== nextVal) {
      block.style.setProperty("--math-reading-scale", nextVal);
      updated++;
    }
  }

  return updated;
}

/* ==========================================================================
   9. Full Markdown -> Reading View HTML Renderer
   ========================================================================== */

export interface RenderMarkdownOptions {
  resolveAssetUrl?: (vaultRelPath: string) => string;
  notePath?: string;
  stripFrontmatter?: boolean;
  knownNoteTitles?: ReadonlySet<string>;
}

export interface RenderedDocument {
  html: string;
  frontmatter: FrontmatterSplit;
  headings: HeadingEntry[];
  assets: string[];
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(str: string): string {
  return escapeHtml(str);
}

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
}

function sanitizeSafeHtmlLine(line: string): string | null {
  const trimmed = line.trim();
  // Allow safe vault structural divs like `<div class="eda-chart-title">...</div>`
  const edaDiv = /^<div\s+class="([a-zA-Z0-9_\s-]+)">([\s\S]*?)<\/div>$/.exec(trimmed);
  if (edaDiv) {
    return `<div class="${escapeAttr(edaDiv[1])}">${escapeHtml(edaDiv[2])}</div>`;
  }
  return null;
}

const CODE_HIGHLIGHT_LANGS = new Set([
  "ts",
  "typescript",
  "js",
  "javascript",
  "tsx",
  "jsx",
  "arkts",
  "py",
  "python",
  "rs",
  "rust",
  "java",
  "c",
  "cpp",
  "go",
  "sh",
  "bash",
  "zsh",
  "sql",
]);

const CODE_KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "class",
  "interface",
  "type",
  "enum",
  "extends",
  "implements",
  "import",
  "export",
  "from",
  "default",
  "async",
  "await",
  "true",
  "false",
  "null",
  "undefined",
  "void",
  "def",
  "elif",
  "in",
  "is",
  "not",
  "and",
  "or",
  "None",
  "True",
  "False",
  "lambda",
  "fn",
  "pub",
  "struct",
  "impl",
  "match",
  "mut",
  "ref",
  "use",
  "mod",
  "where",
  "static",
  "public",
  "private",
  "protected",
  "this",
  "super",
  "typeof",
  "instanceof",
  "SELECT",
  "FROM",
  "WHERE",
  "JOIN",
  "GROUP",
  "BY",
  "ORDER",
  "INSERT",
  "UPDATE",
  "DELETE",
]);

function highlightCodeText(raw: string, langLower: string): string {
  if (!raw || !CODE_HIGHLIGHT_LANGS.has(langLower)) return escapeHtml(raw);
  const tokenRe =
    /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
    const tok = m[0];
    if (
      tok.startsWith("//") ||
      (tok.startsWith("#") &&
        (langLower === "py" ||
          langLower === "python" ||
          langLower === "sh" ||
          langLower === "bash" ||
          langLower === "zsh"))
    ) {
      out += `<span class="mw-tok-comment">${escapeHtml(tok)}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      out += `<span class="mw-tok-string">${escapeHtml(tok)}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span class="mw-tok-number">${escapeHtml(tok)}</span>`;
    } else if (CODE_KEYWORDS.has(tok)) {
      out += `<span class="mw-tok-keyword">${escapeHtml(tok)}</span>`;
    } else {
      out += escapeHtml(tok);
    }
    last = m.index + tok.length;
  }
  if (last < raw.length) out += escapeHtml(raw.slice(last));
  return out;
}

export function renderCodeBlockHtml(code: string, rawLang: string): string {
  const langLower = rawLang.trim().toLowerCase();
  const skip = SKIP_CODEBLOCK_LANGS.has(langLower);
  const label = formatCodeLangLabel(rawLang);
  const lines = code.split("\n");
  const step = skip ? 4 : detectIndentStep(lines);

  const renderedLines = lines.map((line) => {
    if (skip) return escapeHtml(line);
    const chunks = splitIndentGuides(line, step, 0);
    if (chunks.length === 0) return highlightCodeText(line, langLower);
    let out = "";
    let cursor = 0;
    for (const chunk of chunks) {
      if (chunk.start > cursor) out += escapeHtml(line.slice(cursor, chunk.start));
      out += `<span class="mw-indent mw-indent-${chunk.level}">${escapeHtml(chunk.text)}</span>`;
      cursor = chunk.end;
    }
    if (cursor < line.length) out += highlightCodeText(line.slice(cursor), langLower);
    return out;
  });

  const copyIcon =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

  const copyBtn = `<button type="button" class="mw-codeblock-copy" data-code-copy="1" aria-label="复制代码" title="复制代码">${copyIcon}</button>`;

  const headerHtml = label
    ? `<div class="mw-codeblock-header"><span class="mw-codeblock-lang"><span class="mw-codeblock-dot" aria-hidden="true"></span>${escapeHtml(label)}</span>${copyBtn}</div>`
    : copyBtn;

  const cls = label ? "mw-codeblock has-header" : "mw-codeblock is-plain";
  const langAttr = langLower ? ` data-code-lang="${escapeAttr(langLower)}"` : "";
  const codeClass = langLower ? ` class="language-${escapeAttr(langLower)}"` : "";

  return `<div class="${cls}"${langAttr}>${headerHtml}<pre><code${codeClass}>${renderedLines.join("\n")}</code></pre></div>`;
}

function renderMediaFigureHtml(
  srcRaw: string,
  alt: string,
  rawAlt: string,
  wrapAlign: "left" | "right" | null,
  wrapWidthPercent: number | null,
  kind: EmbedMediaKind,
  pixelWidth: number | null,
  ctx: RenderContext,
): string {
  ctx.assets.push(srcRaw);
  const resolved = ctx.resolveAssetUrl ? ctx.resolveAssetUrl(srcRaw) : srcRaw;

  if (kind === "video") {
    const videoSrc = resolved.includes("#") ? resolved : `${resolved}#t=0.1`;
    return `<figure class="mw-media-embed mw-video-embed"><video controls preload="metadata" src="${escapeAttr(videoSrc)}" data-asset-src="${escapeAttr(srcRaw)}"></video></figure>`;
  }
  if (kind === "audio") {
    return `<figure class="mw-media-embed mw-audio-embed"><audio controls preload="metadata" src="${escapeAttr(resolved)}" data-asset-src="${escapeAttr(srcRaw)}"></audio></figure>`;
  }

  const widthStyle = pixelWidth ? ` style="width:${pixelWidth}px"` : "";
  const imgTag = `<img src="${escapeAttr(resolved)}" alt="${escapeAttr(alt)}" data-asset-src="${escapeAttr(srcRaw)}"${kind === "svg" ? ' data-asset-kind="svg"' : ""}${widthStyle} loading="lazy" />`;

  if (wrapAlign && wrapWidthPercent) {
    return `<span class="mw-wrap-figure image-embed" alt="${escapeAttr(rawAlt)}" data-wrap-align="${wrapAlign}" data-wrap-width="${wrapWidthPercent}" style="--mw-wrap-width:${wrapWidthPercent}%">${imgTag}</span>`;
  }

  return `<span class="mw-figure image-embed" alt="${escapeAttr(rawAlt)}">${imgTag}</span>`;
}

interface RenderContext {
  resolveAssetUrl?: (vaultRelPath: string) => string;
  knownNoteTitles?: ReadonlySet<string>;
  assets: string[];
  headings: HeadingEntry[];
}

export function renderInlineMarkdown(text: string, ctx: RenderContext): string {
  if (!text) return "";

  let out = "";
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    // Backslash escape
    if (ch === "\\" && i + 1 < len && /[\\`*_{}[\]()#+\-.!|$%<>~=]/.test(text[i + 1])) {
      out += escapeHtml(text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < len && text[i + ticks] === "`") ticks++;
      const marker = "`".repeat(ticks);
      const close = text.indexOf(marker, i + ticks);
      if (close !== -1) {
        let content = text.slice(i + ticks, close);
        if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ")) {
          content = content.slice(1, -1);
        }
        out += `<code>${escapeHtml(content)}</code>`;
        i = close + ticks;
        continue;
      }
    }

    // Inline comment %%...%% -> superscript annotation
    if (ch === "%" && text[i + 1] === "%") {
      let close = -1;
      let search = i + 2;
      while (search < len) {
        const idx = text.indexOf("%%", search);
        if (idx === -1) break;
        if (!isEscaped(text, idx)) {
          close = idx;
          break;
        }
        search = idx + 2;
      }
      if (close !== -1) {
        const inner = text.slice(i + 2, close).trim();
        if (!COL_DIRECTIVE_RE.test(inner)) {
          out += `<sup class="mw-inline-comment-sup">${renderInlineMarkdown(inner, ctx)}</sup>`;
        }
        i = close + 2;
        continue;
      }
    }

    // Inline display math $$...$$ inside a line
    if (ch === "$" && text[i + 1] === "$") {
      const close = findClosingMath(text, i + 2, "$$");
      if (close !== -1) {
        const tex = text.slice(i + 2, close);
        out += `<span class="mw-math-block math-block">${renderMath(tex, true)}</span>`;
        i = close + 2;
        continue;
      }
    }

    // Inline math $...$
    if (ch === "$" && text[i + 1] !== "$") {
      const next = text[i + 1];
      if (next && next !== " " && next !== "\t") {
        const close = findClosingInlineMath(text, i + 1);
        if (close !== -1) {
          const tex = text.slice(i + 1, close);
          out += `<span class="mw-math-inline math">${renderMath(tex, false)}</span>`;
          i = close + 1;
          continue;
        }
      }
    }

    // Media embed ![[...]]
    if (ch === "!" && text[i + 1] === "[" && text[i + 2] === "[") {
      const close = text.indexOf("]]", i + 3);
      if (close !== -1) {
        const rawInner = text.slice(i + 3, close);
        const embed = parseEmbedSyntax(rawInner);
        if (embed.kind === "note") {
          const link = parseWikiLink(rawInner);
          out += `<a class="mw-wikilink mw-note-embed" href="#" data-wikilink-target="${escapeAttr(link.target)}" data-wikilink-heading="${escapeAttr(link.heading ?? "")}">${escapeHtml(link.displayText)}</a>`;
        } else {
          out += renderMediaFigureHtml(
            embed.target,
            embed.alt,
            embed.rawModifier || embed.alt,
            embed.wrapAlign,
            embed.wrapWidthPercent,
            embed.kind,
            embed.pixelWidth,
            ctx,
          );
        }
        i = close + 2;
        continue;
      }
    }

    // Markdown image ![alt](src)
    if (ch === "!" && text[i + 1] === "[") {
      const parsed = matchBracketParen(text, i + 1);
      if (parsed) {
        const img = parseImageSyntax(parsed.label, parsed.url);
        const kind = classifyAssetKind(img.src);
        out += renderMediaFigureHtml(
          img.src,
          img.alt,
          img.rawAlt,
          img.wrapAlign,
          img.wrapWidthPercent,
          kind === "note" ? "image" : kind,
          null,
          ctx,
        );
        i = parsed.end;
        continue;
      }
    }

    // WikiLink [[Target#Heading|Alias]]
    if (ch === "[" && text[i + 1] === "[") {
      const close = text.indexOf("]]", i + 2);
      if (close !== -1) {
        const rawInner = text.slice(i + 2, close);
        const link = parseWikiLink(rawInner);
        const unresolved =
          ctx.knownNoteTitles && link.target && !ctx.knownNoteTitles.has(link.target)
            ? " is-unresolved"
            : "";
        out += `<a class="mw-wikilink${unresolved}" href="#" data-wikilink-target="${escapeAttr(link.target)}" data-wikilink-heading="${escapeAttr(link.heading ?? "")}">${escapeHtml(link.displayText)}</a>`;
        i = close + 2;
        continue;
      }
    }

    // Markdown link [label](url)
    if (ch === "[") {
      const parsed = matchBracketParen(text, i);
      if (parsed) {
        const safeUrl = sanitizeHref(parsed.url);
        out += `<a class="mw-external-link" href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${renderInlineMarkdown(parsed.label, ctx)}</a>`;
        i = parsed.end;
        continue;
      }
    }

    // Highlight ==text==
    if (ch === "=" && text[i + 1] === "=") {
      const close = text.indexOf("==", i + 2);
      if (close !== -1 && close > i + 2) {
        out += `<mark>${renderInlineMarkdown(text.slice(i + 2, close), ctx)}</mark>`;
        i = close + 2;
        continue;
      }
    }

    // Strikethrough ~~text~~
    if (ch === "~" && text[i + 1] === "~") {
      const close = text.indexOf("~~", i + 2);
      if (close !== -1 && close > i + 2) {
        out += `<del>${renderInlineMarkdown(text.slice(i + 2, close), ctx)}</del>`;
        i = close + 2;
        continue;
      }
    }

    // Bold + Italic ***text***
    if (ch === "*" && text[i + 1] === "*" && text[i + 2] === "*") {
      const close = text.indexOf("***", i + 3);
      if (close !== -1 && close > i + 3) {
        out += `<strong><em>${renderInlineMarkdown(text.slice(i + 3, close), ctx)}</em></strong>`;
        i = close + 3;
        continue;
      }
    }

    // Bold **text** or __text__
    if ((ch === "*" && text[i + 1] === "*") || (ch === "_" && text[i + 1] === "_")) {
      const delim = ch + ch;
      const close = text.indexOf(delim, i + 2);
      if (close !== -1 && close > i + 2) {
        out += `<strong>${renderInlineMarkdown(text.slice(i + 2, close), ctx)}</strong>`;
        i = close + 2;
        continue;
      }
    }

    // Italic *text*
    if (ch === "*" && text[i + 1] !== " " && text[i + 1] !== "*") {
      const close = findClosingSingleDelim(text, i + 1, "*");
      if (close !== -1) {
        out += `<em>${renderInlineMarkdown(text.slice(i + 1, close), ctx)}</em>`;
        i = close + 1;
        continue;
      }
    }

    // Safe inline HTML tags (<br>, <sup>, <sub>, <kbd>, <mark>)
    if (ch === "<") {
      const br = /^<br\s*\/?>/i.exec(text.slice(i));
      if (br) {
        out += "<br />";
        i += br[0].length;
        continue;
      }
      const safePair = /^<(sup|sub|kbd|mark)>([\s\S]*?)<\/\1>/i.exec(text.slice(i));
      if (safePair) {
        const tag = safePair[1].toLowerCase();
        out += `<${tag}>${renderInlineMarkdown(safePair[2], ctx)}</${tag}>`;
        i += safePair[0].length;
        continue;
      }
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

function sanitizeHref(url: string): string {
  const trimmed = url.trim();
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return "#";
  return trimmed;
}

function findClosingMath(text: string, from: number, delim: "$$"): number {
  let idx = from;
  while (idx < text.length) {
    const found = text.indexOf(delim, idx);
    if (found === -1) return -1;
    if (!isEscaped(text, found)) return found;
    idx = found + delim.length;
  }
  return -1;
}

function findClosingInlineMath(text: string, from: number): number {
  let idx = from;
  while (idx < text.length) {
    const ch = text[idx];
    if (ch === "$" && !isEscaped(text, idx)) {
      // Closing $ must not be preceded by whitespace, and must not be $$
      if (idx > from && text[idx - 1] !== " " && text[idx - 1] !== "\t" && text[idx + 1] !== "$") {
        return idx;
      }
      return -1;
    }
    if (ch === "\n") return -1;
    idx++;
  }
  return -1;
}

function findClosingSingleDelim(text: string, from: number, delim: string): number {
  let idx = from;
  while (idx < text.length) {
    const found = text.indexOf(delim, idx);
    if (found === -1) return -1;
    if (
      found > from &&
      !isEscaped(text, found) &&
      text[found - 1] !== " " &&
      text[found + 1] !== delim
    ) {
      return found;
    }
    idx = found + 1;
  }
  return -1;
}

function matchBracketParen(
  text: string,
  openBracket: number,
): { label: string; url: string; end: number } | null {
  let depth = 0;
  let closeBracket = -1;
  for (let i = openBracket; i < text.length; i++) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i++;
      continue;
    }
    if (text[i] === "[") depth++;
    else if (text[i] === "]") {
      depth--;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;

  let pDepth = 0;
  let closeParen = -1;
  for (let i = closeBracket + 1; i < text.length; i++) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i++;
      continue;
    }
    if (text[i] === "(") pDepth++;
    else if (text[i] === ")") {
      pDepth--;
      if (pDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) return null;

  const label = text.slice(openBracket + 1, closeBracket);
  let url = text.slice(closeBracket + 2, closeParen).trim();
  if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);

  return { label, url, end: closeParen + 1 };
}

function renderBlocks(
  lines: readonly string[],
  baseLineOffset: number,
  ctx: RenderContext,
  collectHeadings: boolean,
): string {
  const parts: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (line.trim() === "") {
      i++;
      continue;
    }

    // 1. Multi-column block (%% col-start ... col-end %%)
    if (COL_START_RE.test(line)) {
      const parsed = parseMultiColumnBlock(lines, i);
      if (parsed) {
        const { block, endLine } = parsed;
        const borderAttr = block.showBorder ? ' data-col-border="1"' : "";
        const colsHtml = block.columns
          .map((col) => {
            const innerLines = col.content.split("\n");
            const innerHtml = renderBlocks(innerLines, baseLineOffset + col.startLine, ctx, false);
            const cls = col.centerMath
              ? "mw-col-item column-item mw-col-math-centered"
              : "mw-col-item column-item";
            return `<div class="${cls}" style="--mw-col-weight:${col.weight}"><div class="column-preview">${innerHtml}</div></div>`;
          })
          .join("");
        parts.push(
          `<div class="mw-columns-host"><div class="mw-columns columns-container"${borderAttr}>${colsHtml}</div></div>`,
        );
        i = endLine;
        continue;
      }
    }

    // 2. Fenced code block
    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen && !(fenceOpen[2][0] === "`" && (fenceOpen[3] || "").includes("`"))) {
      const fenceChar = fenceOpen[2][0];
      const fenceLen = fenceOpen[2].length;
      const rawLang = (fenceOpen[3] || "").trim().split(/\s+/)[0] || "";
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const closeMatch = FENCE_CLOSE_RE.exec(lines[j]);
        if (closeMatch && closeMatch[2][0] === fenceChar && closeMatch[2].length >= fenceLen) {
          j++;
          break;
        }
        codeLines.push(lines[j]);
        j++;
      }
      parts.push(renderCodeBlockHtml(codeLines.join("\n"), rawLang));
      i = j;
      continue;
    }

    // 3. Display math block ($$...$$ single-line or multi-line)
    const trimmed = line.trim();
    if (trimmed.startsWith("$$")) {
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        const tex = trimmed.slice(2, -2);
        parts.push(`<div class="mw-math-block math-block">${renderMath(tex, true)}</div>`);
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      let j = i + 1;
      let foundClose = false;
      while (j < lines.length) {
        const lTrim = lines[j].trim();
        if (lTrim.endsWith("$$")) {
          const before = lTrim.slice(0, -2).trim();
          if (before) mathLines.push(before);
          j++;
          foundClose = true;
          break;
        }
        mathLines.push(lines[j]);
        j++;
      }
      if (foundClose) {
        parts.push(
          `<div class="mw-math-block math-block">${renderMath(mathLines.join("\n"), true)}</div>`,
        );
        i = j;
        continue;
      }
    }

    // 4. Standalone block comment (%%...%%)
    if (classifyCommentLine(line) === "block") {
      const spans = findCommentsInLine(line);
      const commentBody = spans
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ");
      parts.push(
        `<div class="mw-block-comment" data-comment-kind="block">${renderInlineMarkdown(commentBody, ctx)}</div>`,
      );
      i++;
      continue;
    }

    // 5. Heading (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const lineNum = baseLineOffset + i + 1;
      const slug = slugifyHeading(rawText);
      if (collectHeadings) {
        ctx.headings.push({ level, text: rawText, line: lineNum, slug });
      }
      parts.push(
        `<h${level} id="${escapeAttr(slug)}" data-heading-line="${lineNum}">${renderInlineMarkdown(rawText, ctx)}</h${level}>`,
      );
      i++;
      continue;
    }

    // 6. Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line) && !parseTableSeparatorRow(line)) {
      parts.push("<hr />");
      i++;
      continue;
    }

    // 7. Callout or Blockquote
    if (/^\s*>/.test(line)) {
      const callout = parseCalloutBlock(lines, i);
      if (callout) {
        const { header, bodyLines, endLine } = callout;
        const bodyHtml = renderBlocks(bodyLines, baseLineOffset + i + 1, ctx, false);
        const isCollapsible = header.fold !== null;
        const isCollapsed = header.fold === "-";
        const cls = [
          "callout",
          isCollapsible ? "is-collapsible" : "",
          isCollapsed ? "is-collapsed" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const metaAttr = header.metadata
          ? ` data-callout-metadata="${escapeAttr(header.metadata)}"`
          : "";
        const foldHtml = isCollapsible
          ? `<span class="callout-fold" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>`
          : "";
        const titleAttrs = isCollapsible
          ? ` role="button" tabindex="0" aria-expanded="${!isCollapsed}"`
          : "";
        parts.push(
          `<div class="${cls}" data-callout="${escapeAttr(header.type)}"${metaAttr}>` +
            `<div class="callout-title"${titleAttrs}><span class="callout-icon">${calloutIconSvg(header.type)}</span><span class="callout-title-inner">${renderInlineMarkdown(header.title, ctx)}</span>${foldHtml}</div>` +
            `<div class="callout-content">${bodyHtml}</div>` +
            `</div>`,
        );
        i = endLine;
        continue;
      }

      // Standard blockquote
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length && /^\s*>/.test(lines[j])) {
        quoteLines.push(lines[j].replace(/^\s*>\s?/, ""));
        j++;
      }
      parts.push(
        `<blockquote>${renderBlocks(quoteLines, baseLineOffset + i, ctx, false)}</blockquote>`,
      );
      i = j;
      continue;
    }

    // 8. Structural or standard Markdown table
    const tableParsed = parseStructuralTable(lines, i);
    if (tableParsed) {
      parts.push(
        renderStructuralTableHtml(tableParsed.table, (cellText) =>
          renderInlineMarkdown(cellText, ctx),
        ),
      );
      i = tableParsed.endLine;
      continue;
    }

    // 9. Safe vault HTML block (e.g. `<div class="eda-chart-title">直方图</div>`)
    const safeHtml = sanitizeSafeHtmlLine(line);
    if (safeHtml) {
      parts.push(safeHtml);
      i++;
      continue;
    }

    // 10. Unordered or Ordered List (including task list items)
    const listMatch = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const { html, endLine } = renderListBlock(lines, i, ctx);
      parts.push(html);
      i = endLine;
      continue;
    }

    // 11. Paragraph (collects consecutive lines until blank line or block boundary)
    const paraLines: string[] = [line];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      if (
        next.trim() === "" ||
        COL_START_RE.test(next) ||
        FENCE_OPEN_RE.test(next) ||
        next.trim().startsWith("$$") ||
        /^(#{1,6})\s+/.test(next) ||
        /^\s*>/.test(next) ||
        /^\s*(?:[-*+]|\d+[.)])\s+/.test(next) ||
        /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(next) ||
        classifyCommentLine(next) === "block" ||
        sanitizeSafeHtmlLine(next) !== null ||
        parseStructuralTable(lines, j) !== null
      ) {
        break;
      }
      paraLines.push(next);
      j++;
    }
    parts.push(`<p>${renderInlineMarkdown(paraLines.join("\n"), ctx)}</p>`);
    i = j;
  }

  return parts.join("\n");
}

function renderListBlock(
  lines: readonly string[],
  startLine: number,
  ctx: RenderContext,
): { html: string; endLine: number } {
  const firstMatch = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(lines[startLine]);
  if (!firstMatch) return { html: "", endLine: startLine + 1 };

  const baseIndent = firstMatch[1].replace(/\t/g, "  ").length;
  const ordered = Boolean(firstMatch[3]);
  const tag = ordered ? "ol" : "ul";
  const items: string[] = [];
  let i = startLine;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") break;
    const m = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (!m) break;
    const indent = m[1].replace(/\t/g, "  ").length;
    const itemOrdered = Boolean(m[3]);
    if (indent < baseIndent) break;
    if (indent === baseIndent && itemOrdered !== ordered) break;

    if (indent > baseIndent) {
      // Nested list attaches to previous item
      const nested = renderListBlock(lines, i, ctx);
      if (items.length > 0) {
        items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${nested.html}</li>`);
      } else {
        items.push(`<li>${nested.html}</li>`);
      }
      i = nested.endLine;
      continue;
    }

    const content = m[4];
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(content);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
      items.push(
        `<li class="mw-task-item"><input type="checkbox" disabled${checked} />${renderInlineMarkdown(taskMatch[2], ctx)}</li>`,
      );
    } else {
      items.push(`<li>${renderInlineMarkdown(content, ctx)}</li>`);
    }
    i++;
  }

  return { html: `<${tag}>${items.join("")}</${tag}>`, endLine: i };
}

export function extractHeadingsFromMarkdown(markdown: string): HeadingEntry[] {
  const split = splitFrontmatter(markdown);
  const lines = split.body.split("\n");
  const codeBlocks = parseFencedCodeBlocks(lines);
  const inCodeLine = (idx: number) =>
    codeBlocks.some((b) => idx >= b.openLine && idx <= b.closeLine);

  const headings: HeadingEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (inCodeLine(i)) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(lines[i]);
    if (m) {
      const text = m[2].trim();
      headings.push({
        level: m[1].length,
        text,
        line: split.lineOffset + i + 1,
        slug: slugifyHeading(text),
      });
    }
  }
  return headings;
}

/**
 * Sanitizes and scopes an inline SVG so its `:root` variables and
 * `@media (prefers-color-scheme: dark)` rules react cleanly to both OS color scheme
 * and explicit `.theme-dark` / `.theme-light` theme classes without leaking globally.
 */
export function scopeInlineSvg(svgMarkup: string, scopeId: string): string {
  const safeId = scopeId.replace(/[^a-zA-Z0-9_-]/g, "");
  let clean = svgMarkup
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "");

  const scopeSel = `[data-mw-svg-scope="${safeId}"]`;

  clean = clean.replace(/<svg\b([^>]*)>/i, `<svg$1 data-mw-svg-scope="${safeId}">`);

  clean = clean.replace(
    /<style\b([^>]*)>([\s\S]*?)<\/style>/gi,
    (_m, attrs: string, css: string) => {
      // Expand `@media (prefers-color-scheme: dark) { ... }` into both system-dark (when not forced light)
      // and explicit `.theme-dark` override so toggling app theme always updates inline SVG colors!
      const darkBlocks: string[] = [];
      const rewritten = css.replace(
        /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*?)\}\s*\}/gi,
        (_match, inner: string) => {
          const innerScoped = `${inner}}`.replace(/:root\b/g, scopeSel);
          darkBlocks.push(`.theme-dark ${innerScoped}`);
          return `@media (prefers-color-scheme: dark) { :root:not(.theme-light) ${innerScoped} }`;
        },
      );
      const scopedCss = rewritten.replace(/:root\b/g, scopeSel);
      return `<style${attrs}>${scopedCss}\n${darkBlocks.join("\n")}</style>`;
    },
  );

  return clean;
}

export function renderMarkdownToHtml(
  markdown: string,
  options: RenderMarkdownOptions = {},
): RenderedDocument {
  const frontmatter = splitFrontmatter(markdown);
  const ctx: RenderContext = {
    resolveAssetUrl: options.resolveAssetUrl,
    knownNoteTitles: options.knownNoteTitles,
    assets: [],
    headings: [],
  };

  const bodyLines = frontmatter.body.split("\n");
  const html = renderBlocks(bodyLines, frontmatter.lineOffset, ctx, true);

  return {
    html,
    frontmatter,
    headings: ctx.headings,
    assets: [...new Set(ctx.assets)],
  };
}
