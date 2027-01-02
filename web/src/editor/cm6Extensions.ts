import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateField,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  highlightActiveLine,
  drawSelection,
  placeholder as cmPlaceholder,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { editorialCodeLanguages } from "./codeLanguages";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import {
  RAINBOW_LEVELS,
  classifyCommentLine,
  findCommentsInLine,
  parseCalloutHeader,
  parseFencedCodeBlocks,
  parseWikiLink,
  renderMarkdownToHtml,
  renderMath,
  splitIndentGuides,
  videoPreviewUrl,
  type FencedCodeBlockInfo,
} from "./markdownSyntax";
import { applyThemeReactiveSvg, isDarkRootTheme } from "./svgTheme";

/* ==========================================================================
   1. Claude Editorial CM6 Theme & Syntax Highlighting
   ========================================================================== */

export const claudeEditorialTheme: Extension = EditorView.theme({
  "&": {
    backgroundColor: "var(--background-primary)",
    color: "var(--text-normal)",
    fontFamily: "var(--font-text-theme)",
    fontSize: "var(--ce-body-size)",
    lineHeight: "var(--line-height-normal)",
  },
  ".cm-content": {
    caretColor: "var(--text-accent)",
    fontFamily: "var(--font-text-theme)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--text-accent)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--text-selection)",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    borderRight: "none",
    color: "var(--text-faint)",
  },
  ".cm-placeholder": {
    color: "var(--text-faint)",
  },
});

export const claudeEditorialHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, color: "var(--h1-color)", fontWeight: "500" },
  { tag: tags.heading2, color: "var(--h2-color)", fontWeight: "700" },
  { tag: tags.heading3, color: "var(--h3-color)", fontWeight: "700" },
  {
    tag: [tags.heading4, tags.heading5, tags.heading6],
    color: "var(--h4-color)",
    fontWeight: "600",
  },
  { tag: tags.strong, color: "var(--bold-color)", fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  {
    tag: tags.monospace,
    fontFamily: "var(--font-monospace-theme)",
    fontSize: "var(--code-size)",
    color: "var(--code-normal)",
  },
  { tag: tags.link, color: "var(--link-color)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--text-muted)" },
  { tag: tags.quote, color: "var(--blockquote-color)" },
  { tag: tags.comment, color: "var(--code-comment)" },
  { tag: tags.keyword, color: "var(--code-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.atom], color: "var(--code-value)" },
  {
    tag: [tags.function(tags.variableName), tags.definition(tags.variableName)],
    color: "var(--code-function)",
  },
  { tag: tags.operator, color: "var(--code-operator)" },
  { tag: tags.punctuation, color: "var(--code-punctuation)" },
  { tag: tags.propertyName, color: "var(--code-property)" },
  { tag: [tags.tagName, tags.processingInstruction], color: "var(--code-tag)" },
  { tag: tags.meta, color: "var(--text-faint)" },
]);

/* ==========================================================================
   2. Shared Document Structure Helpers (Frontmatter + Fenced Code Ranges)
   ========================================================================== */

interface LineRange {
  /** 0-indexed inclusive line start */
  startLine: number;
  /** 0-indexed inclusive line end */
  endLine: number;
}

function getFrontmatterEndLine(lines: readonly string[]): number {
  if (lines.length < 2 || !/^---\s*$/.test(lines[0])) return -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) return i;
  }
  return -1;
}

// CodeMirror Text is immutable. Cursor movement keeps the same key, edits get a new one.
interface DocumentStructure {
  lines: string[];
  fmEnd: number;
  blocks: FencedCodeBlockInfo[];
  tables: TableRange[];
  callouts?: Map<number, CalloutLineMeta>;
}
const structures = new WeakMap<EditorState["doc"], DocumentStructure>();

function documentStructure(doc: EditorState["doc"]): DocumentStructure {
  const cached = structures.get(doc);
  if (cached) return cached;
  const lines = doc.toJSON();
  const fmEnd = getFrontmatterEndLine(lines);
  const blocks = parseFencedCodeBlocks(lines);
  const tables = scanTableRanges(doc, lines, fmEnd, blocks);
  const structure = { lines, fmEnd, blocks, tables };
  structures.set(doc, structure);
  return structure;
}

function findBlockForLine(
  blocks: readonly FencedCodeBlockInfo[],
  lineIdx: number,
): FencedCodeBlockInfo | null {
  let lo = 0;
  let hi = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = blocks[mid];
    if (lineIdx < b.openLine) hi = mid - 1;
    else if (lineIdx > b.closeLine) lo = mid + 1;
    else return b;
  }
  return null;
}

function getInlineCodeSpans(lineText: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let i = 0;
  while (i < lineText.length) {
    if (lineText[i] === "`") {
      let ticks = 1;
      while (i + ticks < lineText.length && lineText[i + ticks] === "`") ticks++;
      const marker = "`".repeat(ticks);
      const close = lineText.indexOf(marker, i + ticks);
      if (close !== -1) {
        spans.push([i, close + ticks]);
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    i++;
  }
  return spans;
}

function isInsideSpans(pos: number, spans: readonly [number, number][]): boolean {
  for (const [a, b] of spans) {
    if (pos >= a && pos < b) return true;
  }
  return false;
}

/* ==========================================================================
   3. Live Preview KaTeX Math Widgets (Inline $...$ & Display $$...$$)
   ========================================================================== */

interface MathRange {
  from: number;
  to: number;
  tex: string;
  displayMode: boolean;
}

function resolveWidgetPos(view: EditorView, el: HTMLElement, fallback: number, offset = 0): number {
  let base = fallback;
  try {
    const pos = view.posAtDOM(el);
    if (Number.isFinite(pos) && pos >= 0) base = pos;
  } catch {
    // Element may be detached during synthetic events; fall back to clamped offset.
  }
  return Math.max(0, Math.min(view.state.doc.length, base + offset));
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly from: number,
  ) {
    super();
  }

  override eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.displayMode === this.displayMode;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement(this.displayMode ? "div" : "span");
    wrapper.className = this.displayMode
      ? "mw-cm-math-widget is-display mw-math-block math-block"
      : "mw-cm-math-widget mw-math-inline math";
    wrapper.dataset.mathRaw = this.tex;
    wrapper.innerHTML = renderMath(this.tex, this.displayMode);

    wrapper.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const targetPos = resolveWidgetPos(view, wrapper, this.from, this.displayMode ? 2 : 1);
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    });

    return wrapper;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

function scanMathRanges(doc: EditorState["doc"]): MathRange[] {
  const { lines, fmEnd, blocks: codeBlocks } = documentStructure(doc);
  const ranges: MathRange[] = [];

  let i = fmEnd + 1;
  while (i < lines.length) {
    const codeBlock = findBlockForLine(codeBlocks, i);
    if (codeBlock) {
      i = codeBlock.closeLine + 1;
      continue;
    }

    const text = lines[i];
    if (!text.includes("$")) {
      i++;
      continue;
    }
    const line = doc.line(i + 1);
    const trimmed = text.trim();

    // Multi-line display math starting on this line
    if (trimmed.startsWith("$$") && !(trimmed.length > 4 && trimmed.endsWith("$$"))) {
      let j = i + 1;
      let closeLineIdx = -1;
      while (j < lines.length) {
        if (findBlockForLine(codeBlocks, j)) break;
        if (lines[j].trim().endsWith("$$")) {
          closeLineIdx = j;
          break;
        }
        j++;
      }
      if (closeLineIdx !== -1) {
        const endLine = doc.line(closeLineIdx + 1);
        const startOffset = line.from + text.indexOf("$$");
        const endOffset = endLine.from + endLine.text.lastIndexOf("$$") + 2;
        const raw = doc.sliceString(startOffset + 2, endOffset - 2);
        // Keep empty blocks so the first keystroke inside invalidates the prose cache.
        ranges.push({
          from: startOffset,
          to: endOffset,
          tex: raw.trim() ? raw : "",
          displayMode: true,
        });
        i = closeLineIdx + 1;
        continue;
      }
    }

    // Same-line $$...$$ and $...$
    const codeSpans = getInlineCodeSpans(text);
    let idx = 0;
    while (idx < text.length) {
      if (isInsideSpans(idx, codeSpans)) {
        idx++;
        continue;
      }
      if (text[idx] === "\\" && idx + 1 < text.length) {
        idx += 2;
        continue;
      }
      if (text[idx] === "$" && text[idx + 1] === "$") {
        const close = text.indexOf("$$", idx + 2);
        if (close !== -1 && !isInsideSpans(close, codeSpans)) {
          const tex = text.slice(idx + 2, close);
          if (tex.trim()) {
            ranges.push({
              from: line.from + idx,
              to: line.from + close + 2,
              tex,
              displayMode: true,
            });
          }
          idx = close + 2;
          continue;
        }
      } else if (
        text[idx] === "$" &&
        text[idx + 1] !== "$" &&
        text[idx + 1] &&
        text[idx + 1] !== " "
      ) {
        let close = -1;
        for (let k = idx + 1; k < text.length; k++) {
          if (text[k] === "\\" && k + 1 < text.length) {
            k++;
            continue;
          }
          if (text[k] === "$" && text[k + 1] !== "$" && text[k - 1] !== " ") {
            close = k;
            break;
          }
        }
        if (close !== -1 && !isInsideSpans(close, codeSpans)) {
          const tex = text.slice(idx + 1, close);
          if (tex.trim()) {
            ranges.push({
              from: line.from + idx,
              to: line.from + close + 1,
              tex,
              displayMode: false,
            });
          }
          idx = close + 1;
          continue;
        }
      }
      idx++;
    }

    i++;
  }

  return ranges;
}

// For a prose edit within one line, block boundaries and line numbers stay
// unchanged. Reuse the previous analysis, shifting only offsets below that line.
// Structural edits always take the full parser path.
function reuseProseStructure(tr: Transaction, math: MathRange[]): MathRange[] | null {
  const prev = structures.get(tr.startState.doc);
  if (!prev || tr.startState.doc.lines !== tr.newDoc.lines) return null;
  let first = Infinity,
    last = 0;
  tr.changes.iterChangedRanges((from, to) => {
    first = Math.min(first, from);
    last = Math.max(last, to);
  });
  const old = tr.startState.doc.lineAt(first);
  const index = old.number - 1;
  if (last > old.to || index <= prev.fmEnd || findBlockForLine(prev.blocks, index)) return null;
  const next = tr.newDoc.line(old.number);
  const structural = /[|$`~>]|^(?:---|\.\.\.)\s*$/;
  if (structural.test(old.text) || structural.test(next.text)) return null;
  if (math.some((r) => r.from <= old.to && r.to >= old.from)) return null;
  const lines = prev.lines.slice();
  lines[index] = next.text;
  const delta = next.length - old.length;
  function shift<T extends { from: number; to: number }>(item: T): T {
    return item.from <= old.to ? item : { ...item, from: item.from + delta, to: item.to + delta };
  }
  structures.set(tr.newDoc, {
    ...prev,
    lines,
    tables: delta ? prev.tables.map(shift) : prev.tables,
  });
  return delta ? math.map(shift) : math;
}

const mathRangesField = StateField.define<MathRange[]>({
  create(state) {
    return scanMathRanges(state.doc);
  },
  update(value, tr) {
    return tr.docChanged ? (reuseProseStructure(tr, value) ?? scanMathRanges(tr.newDoc)) : value;
  },
});

function computeMathHiddenKey(state: EditorState, ranges: readonly MathRange[]): string {
  if (ranges.length === 0) return "";
  const selRanges = state.selection.ranges;
  let key = "";
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    for (let s = 0; s < selRanges.length; s++) {
      const sel = selRanges[s];
      if (sel.from <= r.to && sel.to >= r.from) {
        key += key ? `,${i}` : `${i}`;
        break;
      }
    }
  }
  return key;
}

function buildMathDecorations(state: EditorState): { decos: DecorationSet; hiddenKey: string } {
  const ranges = state.field(mathRangesField);
  const builder = new RangeSetBuilder<Decoration>();
  const selRanges = state.selection.ranges;
  let hiddenKey = "";

  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    let cursorInside = false;
    for (let s = 0; s < selRanges.length; s++) {
      const sel = selRanges[s];
      if (sel.from <= r.to && sel.to >= r.from) {
        cursorInside = true;
        break;
      }
    }
    if (cursorInside) {
      hiddenKey += hiddenKey ? `,${i}` : `${i}`;
      continue;
    }
    if (!r.tex) continue;
    builder.add(
      r.from,
      r.to,
      Decoration.replace({
        widget: new MathWidget(r.tex, r.displayMode, r.from),
        block: false,
      }),
    );
  }
  return { decos: builder.finish(), hiddenKey };
}

export const mathLivePreviewExtension: Extension = [
  mathRangesField,
  StateField.define<{ decos: DecorationSet; hiddenKey: string }>({
    create(state) {
      return buildMathDecorations(state);
    },
    update(prev, tr) {
      if (tr.docChanged) {
        return buildMathDecorations(tr.state);
      }
      if (tr.selection) {
        const nextKey = computeMathHiddenKey(tr.state, tr.state.field(mathRangesField));
        if (nextKey === prev.hiddenKey) return prev;
        return buildMathDecorations(tr.state);
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
  }),
];

/* ==========================================================================
   4. Callout Line Decorations (> [!type|metadata]+/- Title)
   ========================================================================== */

interface CalloutLineMeta {
  type: string;
  metadata: string | null;
  isHeader: boolean;
}

function scanCalloutLines(doc: EditorState["doc"]): Map<number, CalloutLineMeta> {
  const structure = documentStructure(doc);
  if (structure.callouts) return structure.callouts;
  const map = new Map<number, CalloutLineMeta>();
  const { lines, fmEnd, blocks: codeBlocks } = structure;
  let i = fmEnd + 1;

  while (i < lines.length) {
    const cb = findBlockForLine(codeBlocks, i);
    if (cb) {
      i = cb.closeLine + 1;
      continue;
    }
    const header = parseCalloutHeader(lines[i]);
    if (header) {
      map.set(i, { type: header.type, metadata: header.metadata, isHeader: true });
      let j = i + 1;
      while (j < lines.length && /^\s*>/.test(lines[j])) {
        map.set(j, { type: header.type, metadata: header.metadata, isHeader: false });
        j++;
      }
      i = j;
      continue;
    }
    i++;
  }
  structure.callouts = map;
  return map;
}

export const calloutLivePreviewExtension: Extension = ViewPlugin.fromClass(
  class {
    calloutMap: Map<number, CalloutLineMeta>;
    decorations: DecorationSet;
    private decoCache = new Map<string, Decoration>();

    constructor(view: EditorView) {
      this.calloutMap = scanCalloutLines(view.state.doc);
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.calloutMap = scanCalloutLines(update.state.doc);
        this.decorations = this.build(update.view);
      } else if (update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }

    private getDeco(meta: CalloutLineMeta): Decoration {
      const key = `${meta.type}|${meta.metadata ?? ""}|${meta.isHeader ? "1" : "0"}`;
      let d = this.decoCache.get(key);
      if (!d) {
        const attributes: Record<string, string> = { "data-callout": meta.type };
        if (meta.metadata) attributes["data-callout-metadata"] = meta.metadata;
        d = Decoration.line({
          class: meta.isHeader
            ? "mw-cm-callout-line mw-cm-callout-header"
            : "mw-cm-callout-line mw-cm-callout-body",
          attributes,
        });
        this.decoCache.set(key, d);
      }
      return d;
    }

    private build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      if (this.calloutMap.size === 0) return builder.finish();
      const doc = view.state.doc;
      let lastLine = 0;

      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = doc.lineAt(pos);
          if (line.number > lastLine) {
            lastLine = line.number;
            const meta = this.calloutMap.get(line.number - 1);
            if (meta) builder.add(line.from, line.from, this.getDeco(meta));
          }
          if (line.to >= to || line.to >= doc.length) break;
          pos = line.to + 1;
        }
      }
      return builder.finish();
    }
  },
  { decorations: (p) => p.decorations },
);

/* ==========================================================================
   5. Markdown Comments & Inline Superscript Decorations (%%...%%)
   ========================================================================== */

const inlineCommentLineDeco = Decoration.line({ class: "mw-inline-comment-line" });
const blockCommentLineDeco = Decoration.line({ class: "mw-block-comment-line" });
const commentDelimDeco = Decoration.mark({ class: "mw-cm-comment-delim" });
const commentTextDeco = Decoration.mark({ class: "mw-cm-comment-text" });

export const commentLivePreviewExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }

    private build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      const { blocks, fmEnd } = documentStructure(doc);
      let lastLine = 0;

      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = doc.lineAt(pos);
          if (line.number > lastLine) {
            lastLine = line.number;
            const idx = line.number - 1;
            if (idx > fmEnd && !findBlockForLine(blocks, idx)) {
              const kind = classifyCommentLine(line.text);
              if (kind !== "none") {
                builder.add(
                  line.from,
                  line.from,
                  kind === "inline" ? inlineCommentLineDeco : blockCommentLineDeco,
                );
                const spans = findCommentsInLine(line.text);
                for (const s of spans) {
                  builder.add(line.from + s.start, line.from + s.contentStart, commentDelimDeco);
                  if (s.contentEnd > s.contentStart) {
                    builder.add(
                      line.from + s.contentStart,
                      line.from + s.contentEnd,
                      commentTextDeco,
                    );
                  }
                  builder.add(line.from + s.contentEnd, line.from + s.end, commentDelimDeco);
                }
              }
            }
          }
          if (line.to >= to || line.to >= doc.length) break;
          pos = line.to + 1;
        }
      }
      return builder.finish();
    }
  },
  { decorations: (p) => p.decorations },
);

/* ==========================================================================
   6. Codeblock Header Bar & 6-Color Rainbow Indent Guides
   ========================================================================== */

const rainbowMarkDecos: Decoration[] = Array.from({ length: RAINBOW_LEVELS }, (_, idx) =>
  Decoration.mark({ class: `mw-indent mw-indent-${idx + 1}` }),
);
const codeblockBodyLineDeco = Decoration.line({ class: "mw-codeblock-line" });
const codeblockPlainBeginDeco = Decoration.line({
  class: "mw-codeblock-line mw-codeblock-begin mw-codeblock-plain-begin",
});
const codeblockEndDeco = Decoration.line({ class: "mw-codeblock-line mw-codeblock-end" });

export const codeblockLivePreviewExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private langLineCache = new Map<string, Decoration>();

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }

    private getLangLineDeco(label: string): Decoration {
      let d = this.langLineCache.get(label);
      if (!d) {
        d = Decoration.line({
          class: "mw-codeblock-line mw-codeblock-begin mw-codeblock-has-lang",
          attributes: { "data-mw-code-lang": label },
        });
        this.langLineCache.set(label, d);
      }
      return d;
    }

    private build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      const { blocks } = documentStructure(doc);
      if (blocks.length === 0) return builder.finish();
      let lastLine = 0;

      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = doc.lineAt(pos);
          if (line.number > lastLine) {
            lastLine = line.number;
            const idx = line.number - 1;
            const block = findBlockForLine(blocks, idx);
            if (block && !block.skip) {
              if (idx === block.openLine) {
                builder.add(
                  line.from,
                  line.from,
                  block.langLabel ? this.getLangLineDeco(block.langLabel) : codeblockPlainBeginDeco,
                );
              } else if (idx === block.closeLine) {
                builder.add(line.from, line.from, codeblockEndDeco);
              } else {
                builder.add(line.from, line.from, codeblockBodyLineDeco);
                const chunks = splitIndentGuides(line.text, block.indentStep, block.baseIndent);
                for (const chunk of chunks) {
                  builder.add(
                    line.from + chunk.start,
                    line.from + chunk.end,
                    rainbowMarkDecos[chunk.level - 1],
                  );
                }
              }
            }
          }
          if (line.to >= to || line.to >= doc.length) break;
          pos = line.to + 1;
        }
      }
      return builder.finish();
    }
  },
  { decorations: (p) => p.decorations },
);

/* ==========================================================================
   7. WikiLink Styling & Cmd/Ctrl+Click Navigation
   ========================================================================== */

const wikilinkBracketDeco = Decoration.mark({ class: "mw-cm-wikilink-bracket" });

export type WikiLinkClickHandler = (
  target: string,
  heading: string | null,
  event?: MouseEvent,
) => void;

export function createWikilinkExtension(onOpenLink?: WikiLinkClickHandler): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }

      private build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const doc = view.state.doc;
        const { blocks, fmEnd } = documentStructure(doc);
        let lastLine = 0;

        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = doc.lineAt(pos);
            if (line.number > lastLine) {
              lastLine = line.number;
              const idx = line.number - 1;
              if (idx > fmEnd && !findBlockForLine(blocks, idx)) {
                const text = line.text;
                if (text.includes("[[")) {
                  const codeSpans = getInlineCodeSpans(text);
                  let cursor = 0;
                  while (cursor < text.length) {
                    const open = text.indexOf("[[", cursor);
                    if (open === -1) break;
                    if (isInsideSpans(open, codeSpans) || (open > 0 && text[open - 1] === "!")) {
                      cursor = open + 2;
                      continue;
                    }
                    const close = text.indexOf("]]", open + 2);
                    if (close === -1) break;
                    const inner = text.slice(open + 2, close);
                    const parsed = parseWikiLink(inner);
                    builder.add(line.from + open, line.from + open + 2, wikilinkBracketDeco);
                    if (close > open + 2) {
                      builder.add(
                        line.from + open + 2,
                        line.from + close,
                        Decoration.mark({
                          class: "mw-cm-wikilink",
                          attributes: {
                            "data-wikilink-target": parsed.target,
                            "data-wikilink-heading": parsed.heading ?? "",
                          },
                        }),
                      );
                    }
                    builder.add(line.from + close, line.from + close + 2, wikilinkBracketDeco);
                    cursor = close + 2;
                  }
                }
              }
            }
            if (line.to >= to || line.to >= doc.length) break;
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    { decorations: (p) => p.decorations },
  );

  const clickHandler = EditorView.domEventHandlers({
    mousedown(event) {
      if (!onOpenLink) return false;
      if (!(event.metaKey || event.ctrlKey)) return false;
      const targetEl = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(
        ".mw-cm-wikilink",
      );
      if (!targetEl) return false;
      const linkTarget = targetEl.getAttribute("data-wikilink-target") ?? "";
      const linkHeading = targetEl.getAttribute("data-wikilink-heading") || null;
      if (linkTarget || linkHeading) {
        event.preventDefault();
        onOpenLink(linkTarget, linkHeading, event);
        return true;
      }
      return false;
    },
  });

  return [plugin, clickHandler];
}

/* ==========================================================================
   8. Editorial Heading Lines & ==Highlight== Marks
   ========================================================================== */

const headingLineDecos: Decoration[] = Array.from({ length: 6 }, (_, idx) =>
  Decoration.line({ class: `HyperMD-header HyperMD-header-${idx + 1}` }),
);
const quoteLineDeco = Decoration.line({ class: "HyperMD-quote" });
const highlightMarkDeco = Decoration.mark({ class: "cm-highlight" });

export const editorialStructureExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }

    private build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      const { blocks, fmEnd } = documentStructure(doc);
      let lastLine = 0;

      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = doc.lineAt(pos);
          if (line.number > lastLine) {
            lastLine = line.number;
            const idx = line.number - 1;
            if (idx > fmEnd && !findBlockForLine(blocks, idx)) {
              const text = line.text;
              const hm = /^(#{1,6})\s+/.exec(text);
              if (hm) {
                builder.add(line.from, line.from, headingLineDecos[hm[1].length - 1]);
              } else if (/^\s*>/.test(text) && !parseCalloutHeader(text)) {
                builder.add(line.from, line.from, quoteLineDeco);
              }
              if (text.includes("==")) {
                const codeSpans = getInlineCodeSpans(text);
                let cursor = 0;
                while (cursor < text.length) {
                  const open = text.indexOf("==", cursor);
                  if (open === -1) break;
                  if (isInsideSpans(open, codeSpans)) {
                    cursor = open + 2;
                    continue;
                  }
                  const close = text.indexOf("==", open + 2);
                  if (close === -1) break;
                  if (close > open + 2 && !isInsideSpans(close, codeSpans)) {
                    builder.add(line.from + open, line.from + close + 2, highlightMarkDeco);
                  }
                  cursor = close + 2;
                }
              }
            }
          }
          if (line.to >= to || line.to >= doc.length) break;
          pos = line.to + 1;
        }
      }
      return builder.finish();
    }
  },
  { decorations: (p) => p.decorations },
);

/* ==========================================================================
   8b. Obsidian-style Live Preview (Frontmatter, Tables, HR, Markers, Links, Media)
   ========================================================================== */

type LiveAssetResolver = (vaultRelPath: string) => string | Promise<string>;

class FrontmatterPillWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly propCount: number,
  ) {
    super();
  }
  override eq(other: FrontmatterPillWidget): boolean {
    return other.propCount === this.propCount;
  }
  override toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mw-cm-frontmatter-pill";
    btn.textContent = this.propCount > 0 ? `笔记属性（${this.propCount}）` : "笔记属性";
    btn.title = "编辑属性源码";
    const focusFrontmatter = () => {
      view.dispatch({ selection: { anchor: resolveWidgetPos(view, btn, this.from, 4) } });
      view.focus();
    };
    btn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      focusFrontmatter();
    });
    btn.addEventListener("click", (ev) => {
      if (ev.detail === 0) focusFrontmatter();
    });
    return btn;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class TablePreviewWidget extends WidgetType {
  constructor(
    readonly rawMarkdown: string,
    readonly from: number,
    readonly notePath: string,
  ) {
    super();
  }
  override eq(other: TablePreviewWidget): boolean {
    return other.rawMarkdown === this.rawMarkdown;
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "mw-cm-table-widget";
    const rendered = renderMarkdownToHtml(this.rawMarkdown, { notePath: this.notePath });
    wrap.innerHTML = rendered.html;
    wrap.addEventListener("mousedown", (ev) => {
      const link = (ev.target as HTMLElement | null)?.closest?.<HTMLAnchorElement>("a[href]");
      if (link && (ev.metaKey || ev.ctrlKey)) {
        return;
      }
      if (link) {
        ev.preventDefault();
        window.open(link.href, "_blank", "noopener,noreferrer");
        return;
      }
      ev.preventDefault();
      view.dispatch({ selection: { anchor: resolveWidgetPos(view, wrap, this.from) } });
      view.focus();
    });
    return wrap;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class HrWidget extends WidgetType {
  constructor(readonly from: number) {
    super();
  }
  override eq(): boolean {
    return true;
  }
  override toDOM(view: EditorView): HTMLElement {
    const hr = document.createElement("hr");
    hr.className = "mw-cm-hr";
    hr.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      view.dispatch({ selection: { anchor: resolveWidgetPos(view, hr, this.from) } });
      view.focus();
    });
    return hr;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

function parseEmbedMeta(rawMeta: string): {
  caption: string;
  align: "left" | "right" | null;
  widthPct: number | null;
} {
  let align: "left" | "right" | null = null;
  let widthPct: number | null = null;
  const captionParts: string[] = [];
  for (const part of rawMeta.split("|")) {
    const p = part.trim();
    const lower = p.toLowerCase();
    if (lower === "right" || lower === "float-right") align = "right";
    else if (lower === "left" || lower === "float-left") align = "left";
    else if (/^\d{2}%$/.test(lower)) {
      const n = Number(lower.slice(0, -1));
      if (n >= 15 && n <= 95) widthPct = n;
      else captionParts.push(p);
    } else if (p) {
      captionParts.push(p);
    }
  }
  return { caption: captionParts.join(" "), align, widthPct };
}

class LiveMediaWidget extends WidgetType {
  constructor(
    readonly srcRaw: string,
    readonly meta: string,
    readonly from: number,
    readonly resolver?: LiveAssetResolver,
  ) {
    super();
  }
  override eq(other: LiveMediaWidget): boolean {
    return other.srcRaw === this.srcRaw && other.meta === this.meta;
  }
  override toDOM(view: EditorView): HTMLElement {
    const cleanPath = this.srcRaw.trim().split("#")[0].trim();
    const lower = cleanPath.toLowerCase();
    const isVideo = /\.(?:mp4|webm|mov|m4v|ogv)$/.test(lower);
    const isSvg = /\.svg$/.test(lower);
    const parsed = parseEmbedMeta(this.meta);

    const wrap = document.createElement("span");
    wrap.className = "mw-cm-embed-widget";
    if (isVideo) wrap.classList.add("is-video");
    else if (parsed.align === "right") wrap.classList.add("is-float-right");
    else if (parsed.align === "left") wrap.classList.add("is-float-left");
    if (parsed.widthPct && !isVideo) {
      wrap.style.width = `${parsed.widthPct}%`;
    }

    const applyResolved = (url: string) => {
      if (isVideo) {
        const video = wrap.querySelector("video");
        if (video) {
          video.src = videoPreviewUrl(url);
        }
      } else {
        const img = wrap.querySelector("img");
        if (img) {
          img.src = url;
          if (isSvg) {
            img.dataset.svgOrigSrc = url;
            applyThemeReactiveSvg(img, url, isDarkRootTheme());
          }
        }
      }
    };

    if (isVideo) {
      const video = document.createElement("video");
      video.controls = true;
      video.preload = "metadata";
      video.addEventListener(
        "loadedmetadata",
        () => {
          if (video.currentTime === 0 && Number.isFinite(video.duration) && video.duration > 0.2) {
            try {
              video.currentTime = 0.1;
            } catch {
              // ignore seek error before buffer ready
            }
          }
        },
        { once: true },
      );
      wrap.appendChild(video);
    } else {
      const img = document.createElement("img");
      img.alt = parsed.caption || cleanPath;
      img.loading = "lazy";
      if (isSvg) img.dataset.assetKind = "svg";
      wrap.appendChild(img);
    }

    if (this.resolver) {
      const res = this.resolver(cleanPath);
      if (typeof res === "string") {
        applyResolved(res);
      } else {
        void res.then(applyResolved).catch(() => {});
      }
    } else {
      applyResolved(cleanPath);
    }

    wrap.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      view.dispatch({ selection: { anchor: resolveWidgetPos(view, wrap, this.from, 2) } });
      view.focus();
    });
    if (!isVideo) {
      wrap.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        view.dispatch({ selection: { anchor: resolveWidgetPos(view, wrap, this.from, 2) } });
        view.focus();
      });
    }
    return wrap;
  }
  override ignoreEvent(event: Event): boolean {
    return event.type === "click" && (event.target as HTMLElement)?.tagName === "VIDEO";
  }
}

interface TableRange {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  raw: string;
}

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  if (!t.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(t);
}

function scanTableRanges(
  doc: EditorState["doc"],
  lines: readonly string[],
  fmEnd: number,
  blocks: readonly FencedCodeBlockInfo[],
): TableRange[] {
  const out: TableRange[] = [];
  let i = fmEnd + 1;
  while (i + 1 < doc.lines) {
    if (
      lines[i].includes("|") &&
      !findBlockForLine(blocks, i) &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const header = doc.line(i + 1);
      let endIdx = i + 1;
      while (endIdx + 1 < doc.lines) {
        if (findBlockForLine(blocks, endIdx + 1)) break;
        if (!lines[endIdx + 1].includes("|")) break;
        endIdx++;
      }
      const endLine = doc.line(endIdx + 1);
      out.push({
        from: header.from,
        to: endLine.to,
        startLine: i,
        endLine: endIdx,
        raw: doc.sliceString(header.from, endLine.to),
      });
      i = endIdx + 1;
      continue;
    }
    i++;
  }
  return out;
}

function selectionOverlaps(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((s) => s.from <= to && s.to >= from);
}

function selectionOnLine(state: EditorState, lineFrom: number, lineTo: number): boolean {
  return state.selection.ranges.some((s) => s.from <= lineTo && s.to >= lineFrom);
}

const taskPrefix = /^(\s*)(?:[-+*]|\d+[.)])\s+\[([ xX])\](?=\s|$)/;

class TaskWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly label: string,
  ) {
    super();
  }

  override eq(other: TaskWidget) {
    return other.checked === this.checked && other.label === this.label;
  }

  override toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "ce-task";
    box.disabled = view.state.readOnly;
    box.checked = this.checked;
    box.setAttribute("aria-label", this.label || "任务");
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("change", () => {
      const line = view.state.doc.lineAt(view.posAtDOM(box));
      const match = taskPrefix.exec(line.text);
      if (!match || view.state.readOnly) return;
      const from = line.from + match[0].length - 2;
      view.dispatch({
        changes: { from, to: from + 1, insert: box.checked ? "x" : " " },
        userEvent: "input.task",
      });
    });
    return box;
  }
}

const hiddenSyntaxDeco = Decoration.replace({});
const strongMarkDeco = Decoration.mark({ class: "mw-cm-strong" });
const emMarkDeco = Decoration.mark({ class: "mw-cm-em" });
const strikeMarkDeco = Decoration.mark({ class: "mw-cm-strike" });
const inlineCodeDeco = Decoration.mark({ class: "mw-cm-inline-code" });

const EMBED_WIKI_RE = /!\[\[([^\[\]\n]+)\]\]/g;
const EMBED_MD_RE = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
const MD_LINK_RE = /(?<!!)\[([^\[\]\n]+)\]\(([^)\n]+)\)/g;
const INLINE_MARKER_RE = /[-#*_~=`[]/;
const INLINE_SPECS: ReadonlyArray<{ re: RegExp; delim: number; mark: Decoration }> = [
  { re: /\*\*([^*\n]+?)\*\*/g, delim: 2, mark: strongMarkDeco },
  { re: /~~([^~\n]+?)~~/g, delim: 2, mark: strikeMarkDeco },
  { re: /==([^=\n]+?)==/g, delim: 2, mark: highlightMarkDeco },
  { re: /(?<!\*)\*([^*\n]+?)\*(?!\*)/g, delim: 1, mark: emMarkDeco },
];

interface PendingDeco {
  from: number;
  to: number;
  deco: Decoration;
  isReplace: boolean;
}

function createObsidianLivePreviewExtension(options: {
  resolveAssetUrl?: LiveAssetResolver;
  notePath?: string;
}): Extension {
  const notePath = options.notePath ?? "";

  function computeBlockHiddenKey(state: EditorState): string {
    const doc = state.doc;
    const { fmEnd, tables } = documentStructure(doc);
    let key = "";
    if (fmEnd >= 1) {
      const fmTo = doc.line(fmEnd + 1).to;
      key = selectionOverlaps(state, 0, fmTo) ? "f1" : "f0";
    }
    for (let i = 0; i < tables.length; i++) {
      const t = tables[i];
      if (selectionOverlaps(state, t.from, t.to)) {
        key += `|${i}`;
      }
    }
    return key;
  }

  // 1. Block-level StateField: Frontmatter pill + GFM Table widgets (skips rebuild when selection overlap is unchanged)
  const blockField = StateField.define<{ decos: DecorationSet; hiddenKey: string }>({
    create(state) {
      return buildBlockDecos(state);
    },
    update(prev, tr) {
      if (tr.docChanged) {
        return buildBlockDecos(tr.state);
      }
      if (tr.selection) {
        const nextKey = computeBlockHiddenKey(tr.state);
        if (nextKey === prev.hiddenKey) return prev;
        return buildBlockDecos(tr.state);
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
  });

  function buildBlockDecos(state: EditorState): { decos: DecorationSet; hiddenKey: string } {
    const builder = new RangeSetBuilder<Decoration>();
    const doc = state.doc;
    const { fmEnd, tables } = documentStructure(doc);
    const items: Array<{ from: number; to: number; deco: Decoration }> = [];
    let hiddenKey = "";

    if (fmEnd >= 1) {
      const fmTo = doc.line(fmEnd + 1).to;
      const overlaps = selectionOverlaps(state, 0, fmTo);
      hiddenKey = overlaps ? "f1" : "f0";
      if (!overlaps) {
        let propCount = 0;
        for (let ln = 2; ln <= fmEnd; ln++) {
          if (/^[A-Za-z0-9_-]+\s*:/.test(doc.line(ln).text)) propCount++;
        }
        items.push({
          from: 0,
          to: fmTo,
          deco: Decoration.replace({
            widget: new FrontmatterPillWidget(0, propCount),
            block: true,
          }),
        });
      }
    }

    for (let i = 0; i < tables.length; i++) {
      const t = tables[i];
      if (selectionOverlaps(state, t.from, t.to)) {
        hiddenKey += `|${i}`;
      } else {
        items.push({
          from: t.from,
          to: t.to,
          deco: Decoration.replace({
            widget: new TablePreviewWidget(t.raw, t.from, notePath),
            block: true,
          }),
        });
      }
    }

    items.sort((a, b) => a.from - b.from || a.to - b.to);
    for (const it of items) {
      builder.add(it.from, it.to, it.deco);
    }
    return { decos: builder.finish(), hiddenKey };
  }

  // 2. Inline Live Preview ViewPlugin: scans only visible viewport ranges instead of full document
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildInlineDecos(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = buildInlineDecos(update.view);
        }
      }
    },
    { decorations: (p) => p.decorations },
  );

  function buildInlineDecos(view: EditorView): DecorationSet {
    const state = view.state;
    const doc = state.doc;
    const { fmEnd, blocks, tables } = documentStructure(doc);

    const hiddenTableLines = new Set<number>();
    for (const t of tables) {
      if (!selectionOverlaps(state, t.from, t.to)) {
        for (let ln = t.startLine; ln <= t.endLine; ln++) hiddenTableLines.add(ln);
      }
    }

    const pending: PendingDeco[] = [];
    let lastLine = 0;

    for (const { from: rangeFrom, to: rangeTo } of view.visibleRanges) {
      let pos = rangeFrom;
      while (pos <= rangeTo) {
        const line = doc.lineAt(pos);
        if (line.number > lastLine) {
          lastLine = line.number;
          const idx = line.number - 1;
          const text = line.text;
          if (
            idx > fmEnd &&
            INLINE_MARKER_RE.test(text) &&
            !hiddenTableLines.has(idx) &&
            !findBlockForLine(blocks, idx)
          ) {
            const cursorHere = selectionOnLine(state, line.from, line.to);

            // Horizontal rule
            if (!cursorHere && /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
              pending.push({
                from: line.from,
                to: line.to,
                deco: Decoration.replace({ widget: new HrWidget(line.from) }),
                isReplace: true,
              });
            } else {
              const task = taskPrefix.exec(text);
              if (task) {
                const from = line.from + task[1].length;
                const to = line.from + task[0].length;
                if (
                  !selectionOverlaps(state, from, to) &&
                  !state.field(mathRangesField).some((r) => r.from <= from && r.to >= to)
                ) {
                  pending.push({
                    from,
                    to,
                    deco: Decoration.replace({
                      widget: new TaskWidget(task[2] !== " ", text.slice(task[0].length).trim()),
                    }),
                    isReplace: true,
                  });
                }
              }

              // Heading hash prefix
              const hm = /^(#{1,6}\s+)/.exec(text);
              if (hm && !cursorHere) {
                pending.push({
                  from: line.from,
                  to: line.from + hm[1].length,
                  deco: hiddenSyntaxDeco,
                  isReplace: true,
                });
              }

              // Skip inline scanning inside code spans and math spans
              const codeSpans = getInlineCodeSpans(text);
              const protectedSpans: Array<[number, number]> = [...codeSpans];

              // Inline code backtick hiding
              for (const [cs, ce] of codeSpans) {
                if (ce - cs >= 2) {
                  let tickLen = 1;
                  while (cs + tickLen < ce && text[cs + tickLen] === "`") tickLen++;
                  const innerStart = cs + tickLen;
                  const innerEnd = ce - tickLen;
                  if (
                    innerEnd > innerStart &&
                    !selectionOverlaps(state, line.from + cs, line.from + ce)
                  ) {
                    pending.push({
                      from: line.from + cs,
                      to: line.from + innerStart,
                      deco: hiddenSyntaxDeco,
                      isReplace: true,
                    });
                    pending.push({
                      from: line.from + innerStart,
                      to: line.from + innerEnd,
                      deco: inlineCodeDeco,
                      isReplace: false,
                    });
                    pending.push({
                      from: line.from + innerEnd,
                      to: line.from + ce,
                      deco: hiddenSyntaxDeco,
                      isReplace: true,
                    });
                  }
                }
              }

              // Media embeds: ![[path|meta]] and ![alt](path)
              let m: RegExpExecArray | null;
              if (text.includes("![[")) {
                EMBED_WIKI_RE.lastIndex = 0;
                while ((m = EMBED_WIKI_RE.exec(text)) !== null) {
                  if (isInsideSpans(m.index, codeSpans)) continue;
                  const from = line.from + m.index;
                  const to = from + m[0].length;
                  protectedSpans.push([m.index, m.index + m[0].length]);
                  if (!selectionOverlaps(state, from, to)) {
                    const inner = m[1];
                    const sepIdx = inner.indexOf("|");
                    const srcRaw = sepIdx >= 0 ? inner.slice(0, sepIdx) : inner;
                    const meta = sepIdx >= 0 ? inner.slice(sepIdx + 1) : "";
                    pending.push({
                      from,
                      to,
                      deco: Decoration.replace({
                        widget: new LiveMediaWidget(srcRaw, meta, from, options.resolveAssetUrl),
                      }),
                      isReplace: true,
                    });
                  }
                }
              }

              if (text.includes("![")) {
                EMBED_MD_RE.lastIndex = 0;
                while ((m = EMBED_MD_RE.exec(text)) !== null) {
                  if (isInsideSpans(m.index, protectedSpans)) continue;
                  const from = line.from + m.index;
                  const to = from + m[0].length;
                  protectedSpans.push([m.index, m.index + m[0].length]);
                  if (!selectionOverlaps(state, from, to)) {
                    pending.push({
                      from,
                      to,
                      deco: Decoration.replace({
                        widget: new LiveMediaWidget(m[2], m[1], from, options.resolveAssetUrl),
                      }),
                      isReplace: true,
                    });
                  }
                }
              }

              // External Markdown links: [label](url)
              if (text.includes("](")) {
                MD_LINK_RE.lastIndex = 0;
                while ((m = MD_LINK_RE.exec(text)) !== null) {
                  if (isInsideSpans(m.index, protectedSpans)) continue;
                  const from = line.from + m.index;
                  const to = from + m[0].length;
                  const labelStart = from + 1;
                  const labelEnd = labelStart + m[1].length;
                  protectedSpans.push([m.index, m.index + m[0].length]);
                  if (!selectionOverlaps(state, from, to)) {
                    pending.push({
                      from,
                      to: labelStart,
                      deco: hiddenSyntaxDeco,
                      isReplace: true,
                    });
                    pending.push({
                      from: labelStart,
                      to: labelEnd,
                      deco: Decoration.mark({
                        class: "mw-cm-md-link",
                        attributes: { "data-href": m[2].trim(), title: m[2].trim() },
                      }),
                      isReplace: false,
                    });
                    pending.push({ from: labelEnd, to, deco: hiddenSyntaxDeco, isReplace: true });
                  }
                }
              }

              // Hide **bold**, ~~strike~~, ==highlight==, *italic* markers when cursor is outside
              for (const spec of INLINE_SPECS) {
                spec.re.lastIndex = 0;
                while ((m = spec.re.exec(text)) !== null) {
                  if (isInsideSpans(m.index, protectedSpans)) continue;
                  const from = line.from + m.index;
                  const to = from + m[0].length;
                  if (selectionOverlaps(state, from, to)) continue;
                  pending.push({
                    from,
                    to: from + spec.delim,
                    deco: hiddenSyntaxDeco,
                    isReplace: true,
                  });
                  pending.push({
                    from: from + spec.delim,
                    to: to - spec.delim,
                    deco: spec.mark,
                    isReplace: false,
                  });
                  pending.push({
                    from: to - spec.delim,
                    to,
                    deco: hiddenSyntaxDeco,
                    isReplace: true,
                  });
                }
              }
            }
          }
        }
        if (line.to >= rangeTo || line.to >= doc.length) break;
        pos = line.to + 1;
      }
    }

    pending.sort(
      (a, b) => a.from - b.from || (a.isReplace ? -1 : 1) - (b.isReplace ? -1 : 1) || a.to - b.to,
    );

    const builder = new RangeSetBuilder<Decoration>();
    let lastReplaceEnd = -1;
    for (const p of pending) {
      if (p.from >= p.to) continue;
      if (p.isReplace) {
        if (p.from < lastReplaceEnd) continue;
        lastReplaceEnd = p.to;
      } else if (p.from < lastReplaceEnd) {
        continue;
      }
      builder.add(p.from, p.to, p.deco);
    }
    return builder.finish();
  }

  const linkClickHandler = EditorView.domEventHandlers({
    mousedown(event) {
      const targetEl = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(
        ".mw-cm-md-link",
      );
      if (!targetEl) return false;
      if (!(event.metaKey || event.ctrlKey)) return false;
      const href = targetEl.getAttribute("data-href");
      if (href) {
        event.preventDefault();
        window.open(href, "_blank", "noopener,noreferrer");
        return true;
      }
      return false;
    },
  });

  return [blockField, inlinePlugin, linkClickHandler];
}

/* ==========================================================================
   9. Composable Editorial CM6 Extension Bundle (+ External Extension Slot)
   ========================================================================== */

export interface EditorialCmOptions {
  onOpenLink?: WikiLinkClickHandler;
  resolveAssetUrl?: LiveAssetResolver;
  notePath?: string;
  extraExtensions?: Extension[];
  extraCompartment?: Compartment;
  readOnly?: boolean;
  placeholder?: string;
}

export function createEditorialExtensions(options: EditorialCmOptions = {}): Extension[] {
  const extraSlot = options.extraCompartment
    ? options.extraCompartment.of(options.extraExtensions ?? [])
    : (options.extraExtensions ?? []);

  const extensions: Extension[] = [
    history(),
    drawSelection(),
    highlightActiveLine(),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    markdown({ base: markdownLanguage, codeLanguages: editorialCodeLanguages }),
    syntaxHighlighting(claudeEditorialHighlightStyle),
    claudeEditorialTheme,
    editorialStructureExtension,
    codeblockLivePreviewExtension,
    calloutLivePreviewExtension,
    commentLivePreviewExtension,
    mathLivePreviewExtension,
    createWikilinkExtension(options.onOpenLink),
    createObsidianLivePreviewExtension({
      resolveAssetUrl: options.resolveAssetUrl,
      notePath: options.notePath,
    }),
    extraSlot,
  ];

  if (options.readOnly) {
    extensions.push(EditorState.readOnly.of(true));
  }
  if (options.placeholder) {
    extensions.push(cmPlaceholder(options.placeholder));
  }

  return extensions;
}

export type { LineRange };
