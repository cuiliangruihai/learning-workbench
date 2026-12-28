import { Facet, type Extension, type Range, type Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

export interface CardLineRange {
  /** 0-based inclusive start line index */
  start: number;
  /** 0-based inclusive end line index */
  end: number;
  /** 0-based line index containing the separator (`::`, `:::`, `?`, or `??`) */
  separator: number;
  /** 0-based character offset of the separator within `lines[separator]` */
  column: number;
  /** Character length of the separator token */
  length: number;
  /** True for reversed separators (`:::` or `??`) */
  isReversed: boolean;
}

export interface CardLivePreviewOptions {
  enabled?: boolean;
  onCursorLineChange?: (line1Based: number) => void;
}

type BodyLineKind = "blank" | "comment" | "heading" | "standalone-tag" | "opaque" | "normal";

interface ClassifiedBodyLine {
  lineIndex: number;
  raw: string;
  /** Same character length as `raw`, with HTML/Obsidian comments masked to spaces */
  effective: string;
  kind: BodyLineKind;
  hasFlashcardTag: boolean;
}

const FLASHCARD_TAG_RE = /^#?flashcards(?:\/|$)/i;
const BLOCK_ID_SUFFIX_RE = /\s*\^sr-id-[A-Za-z0-9_-]+\s*$/;
const CODE_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CODE_FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const ATX_HEADING_RE = /^ {0,3}#{1,6}[ \t]+(\S.*)$/;
const TAG_BODY_CHAR_RE = /^[\p{L}\p{N}_/-]$/u;

function isFlashcardTag(rawTag: string): boolean {
  const cleaned = rawTag.trim().replace(/^["']|["']$/g, "");
  return FLASHCARD_TAG_RE.test(cleaned);
}

function splitYamlFlowList(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let depth = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        current += inner[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "[") {
      depth++;
      current += ch;
    } else if (ch === "]") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === "," && depth === 0) {
      if (current.trim()) items.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function parseFrontmatterTags(lines: readonly string[]): {
  bodyStart: number;
  hasFlashcardTag: boolean;
} {
  if (lines.length === 0 || lines[0].trim() !== "---") {
    return { bodyStart: 0, hasFlashcardTag: false };
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "---" || trimmed === "...") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return { bodyStart: 0, hasFlashcardTag: false };
  }

  let hasFlashcardTag = false;
  let i = 1;
  while (i < endIdx) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || line.startsWith(" ") || line.startsWith("\t")) {
      i++;
      continue;
    }

    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) {
      i++;
      continue;
    }

    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const rest = line.slice(colonIdx + 1).trim();
    if (key !== "tags" && key !== "tag") {
      i++;
      continue;
    }

    if (!rest) {
      let j = i + 1;
      while (j < endIdx) {
        const next = lines[j];
        const nt = next.trim();
        if (!nt || nt.startsWith("#")) {
          j++;
          continue;
        }
        if (nt.startsWith("-") && (nt.length === 1 || nt[1] === " " || nt[1] === "\t")) {
          const item = nt.slice(1).trim();
          if (isFlashcardTag(item)) hasFlashcardTag = true;
          j++;
          continue;
        }
        if (next.startsWith(" ") || next.startsWith("\t")) {
          j++;
          continue;
        }
        break;
      }
      i = j;
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      for (const item of splitYamlFlowList(rest.slice(1, -1))) {
        if (isFlashcardTag(item)) hasFlashcardTag = true;
      }
    } else if (
      (rest.startsWith('"') && rest.endsWith('"')) ||
      (rest.startsWith("'") && rest.endsWith("'"))
    ) {
      if (isFlashcardTag(rest)) hasFlashcardTag = true;
    } else {
      for (const token of rest.split(/[\s,]+/)) {
        if (token && isFlashcardTag(token)) hasFlashcardTag = true;
      }
    }
    i++;
  }

  return { bodyStart: endIdx + 1, hasFlashcardTag };
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findClosingBackticks(text: string, from: number, ticks: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      if (run === ticks) return i + run;
      i += run;
    } else {
      i++;
    }
  }
  return -1;
}

function findClosingDoubleDollar(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const idx = text.indexOf("$$", i);
    if (idx === -1) return -1;
    if (!isEscaped(text, idx)) return idx + 2;
    i = idx + 2;
  }
  return -1;
}

function findClosingInlineDollar(text: string, from: number): number {
  if (from >= text.length) return -1;
  const first = text[from];
  if (first === " " || first === "\t" || first === "$") return -1;
  let i = from;
  while (i < text.length) {
    if (text[i] === "$" && !isEscaped(text, i)) {
      if (i > from && text[i - 1] !== " " && text[i - 1] !== "\t" && text[i + 1] !== "$") {
        return i + 1;
      }
      return -1;
    }
    i++;
  }
  return -1;
}

function findClosingWikiLink(text: string, openIndex: number): number {
  const closeIdx = text.indexOf("]]", openIndex + 2);
  return closeIdx === -1 ? -1 : closeIdx + 2;
}

/**
 * Masks HTML (`<!-- ... -->`) and Obsidian (`%% ... %%`) comments to spaces of equal length
 * so all column indices remain 1:1 aligned with `raw`.
 */
function maskLineComments(
  raw: string,
  state: { inHtmlComment: boolean; inObsidianComment: boolean },
): { effective: string; strippedAny: boolean } {
  let out = "";
  let strippedAny = false;
  let i = 0;

  while (i < raw.length) {
    if (state.inHtmlComment) {
      strippedAny = true;
      const close = raw.indexOf("-->", i);
      if (close !== -1) {
        out += " ".repeat(close + 3 - i);
        state.inHtmlComment = false;
        i = close + 3;
      } else {
        out += " ".repeat(raw.length - i);
        break;
      }
      continue;
    }

    if (state.inObsidianComment) {
      strippedAny = true;
      const close = raw.indexOf("%%", i);
      if (close !== -1) {
        out += " ".repeat(close + 2 - i);
        state.inObsidianComment = false;
        i = close + 2;
      } else {
        out += " ".repeat(raw.length - i);
        break;
      }
      continue;
    }

    const ch = raw[i];

    // Preserve backslash escapes verbatim
    if (ch === "\\" && i + 1 < raw.length) {
      out += raw.slice(i, i + 2);
      i += 2;
      continue;
    }

    // Preserve inline code verbatim
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < raw.length && raw[i + ticks] === "`") ticks++;
      const closeEnd = findClosingBackticks(raw, i + ticks, ticks);
      if (closeEnd !== -1) {
        out += raw.slice(i, closeEnd);
        i = closeEnd;
      } else {
        out += raw.slice(i, i + ticks);
        i += ticks;
      }
      continue;
    }

    // Preserve inline math verbatim
    if (ch === "$") {
      if (raw[i + 1] === "$") {
        const closeEnd = findClosingDoubleDollar(raw, i + 2);
        if (closeEnd !== -1) {
          out += raw.slice(i, closeEnd);
          i = closeEnd;
        } else {
          out += "$$";
          i += 2;
        }
        continue;
      }
      const closeEnd = findClosingInlineDollar(raw, i + 1);
      if (closeEnd !== -1) {
        out += raw.slice(i, closeEnd);
        i = closeEnd;
        continue;
      }
    }

    if (raw.startsWith("<!--", i)) {
      strippedAny = true;
      const close = raw.indexOf("-->", i + 4);
      if (close !== -1) {
        out += " ".repeat(close + 3 - i);
        i = close + 3;
      } else {
        out += " ".repeat(raw.length - i);
        state.inHtmlComment = true;
        break;
      }
      continue;
    }

    if (raw.startsWith("%%", i)) {
      strippedAny = true;
      const close = raw.indexOf("%%", i + 2);
      if (close !== -1) {
        out += " ".repeat(close + 2 - i);
        i = close + 2;
      } else {
        out += " ".repeat(raw.length - i);
        state.inObsidianComment = true;
        break;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return { effective: out, strippedAny };
}

function extractInlineTags(effective: string): string[] {
  const tags: string[] = [];
  let i = 0;

  while (i < effective.length) {
    const ch = effective[i];

    if (ch === "\\" && i + 1 < effective.length) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < effective.length && effective[i + ticks] === "`") ticks++;
      const closeEnd = findClosingBackticks(effective, i + ticks, ticks);
      i = closeEnd !== -1 ? closeEnd : i + ticks;
      continue;
    }
    if (ch === "$") {
      if (effective[i + 1] === "$") {
        const closeEnd = findClosingDoubleDollar(effective, i + 2);
        i = closeEnd !== -1 ? closeEnd : i + 2;
        continue;
      }
      const closeEnd = findClosingInlineDollar(effective, i + 1);
      if (closeEnd !== -1) {
        i = closeEnd;
        continue;
      }
    }
    if (ch === "[" && effective[i + 1] === "[") {
      const closeEnd = findClosingWikiLink(effective, i);
      if (closeEnd !== -1) {
        i = closeEnd;
        continue;
      }
    }

    if (ch === "#") {
      const prev = i === 0 ? "" : effective[i - 1];
      if (i === 0 || /\s/.test(prev)) {
        let end = i + 1;
        while (end < effective.length && TAG_BODY_CHAR_RE.test(effective[end])) {
          end++;
        }
        const candidate = effective.slice(i, end).replace(/\/+$/, "");
        if (candidate.length > 1 && /[^\d/]/.test(candidate.slice(1))) {
          tags.push(candidate);
        }
        i = end;
        continue;
      }
    }

    i++;
  }

  return tags;
}

function isStandaloneFlashcardTagLine(effective: string, tags: readonly string[]): boolean {
  if (!tags.some(isFlashcardTag)) return false;
  const tokens = effective.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every(
    (tok) =>
      tok.startsWith("#") &&
      tok.length > 1 &&
      [...tok.slice(1)].every((c) => TAG_BODY_CHAR_RE.test(c)) &&
      /[^\d/]/.test(tok.slice(1)),
  );
}

function classifyBodyLines(lines: readonly string[], startIndex: number): ClassifiedBodyLine[] {
  const out: ClassifiedBodyLine[] = [];
  let codeFence: { char: string; len: number } | null = null;
  let inDisplayMath = false;
  const commentState = { inHtmlComment: false, inObsidianComment: false };

  for (let i = startIndex; i < lines.length; i++) {
    const raw = lines[i];

    if (codeFence) {
      const closeMatch = CODE_FENCE_CLOSE_RE.exec(raw);
      if (
        closeMatch &&
        closeMatch[1][0] === codeFence.char &&
        closeMatch[1].length >= codeFence.len
      ) {
        codeFence = null;
      }
      out.push({
        lineIndex: i,
        raw,
        effective: raw,
        kind: "opaque",
        hasFlashcardTag: false,
      });
      continue;
    }

    if (inDisplayMath) {
      if (raw.trim().includes("$$")) {
        inDisplayMath = false;
      }
      out.push({
        lineIndex: i,
        raw,
        effective: raw,
        kind: "opaque",
        hasFlashcardTag: false,
      });
      continue;
    }

    if (!commentState.inHtmlComment && !commentState.inObsidianComment) {
      const trimmed = raw.trim();
      if (!trimmed) {
        out.push({
          lineIndex: i,
          raw,
          effective: "",
          kind: "blank",
          hasFlashcardTag: false,
        });
        continue;
      }

      const fenceMatch = CODE_FENCE_OPEN_RE.exec(raw);
      if (fenceMatch && !(fenceMatch[1][0] === "`" && fenceMatch[2].includes("`"))) {
        codeFence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
        out.push({
          lineIndex: i,
          raw,
          effective: raw,
          kind: "opaque",
          hasFlashcardTag: false,
        });
        continue;
      }

      if (trimmed.startsWith("$$")) {
        const closeEnd = findClosingDoubleDollar(trimmed, 2);
        if (closeEnd === -1) {
          inDisplayMath = true;
          out.push({
            lineIndex: i,
            raw,
            effective: raw,
            kind: "opaque",
            hasFlashcardTag: false,
          });
          continue;
        }
        if (closeEnd === trimmed.length) {
          out.push({
            lineIndex: i,
            raw,
            effective: raw,
            kind: "opaque",
            hasFlashcardTag: false,
          });
          continue;
        }
      }
    }

    const hadComment = commentState.inHtmlComment || commentState.inObsidianComment;
    const { effective, strippedAny } = maskLineComments(raw, commentState);

    if (!effective.trim()) {
      out.push({
        lineIndex: i,
        raw,
        effective,
        kind: hadComment || strippedAny ? "comment" : "blank",
        hasFlashcardTag: false,
      });
      continue;
    }

    const headingMatch = ATX_HEADING_RE.exec(effective);
    if (headingMatch) {
      const headingTags = extractInlineTags(headingMatch[1]);
      out.push({
        lineIndex: i,
        raw,
        effective,
        kind: "heading",
        hasFlashcardTag: headingTags.some(isFlashcardTag),
      });
      continue;
    }

    const tags = extractInlineTags(effective);
    const hasFlashcardTag = tags.some(isFlashcardTag);
    const kind: BodyLineKind = isStandaloneFlashcardTagLine(effective, tags)
      ? "standalone-tag"
      : "normal";

    out.push({
      lineIndex: i,
      raw,
      effective,
      kind,
      hasFlashcardTag,
    });
  }

  return out;
}

function findSingleLineSeparator(
  effective: string,
): { column: number; length: number; isReversed: boolean } | null {
  let i = 0;

  while (i < effective.length) {
    const ch = effective[i];

    // Skip backslash-escaped sequences (`\:::`, `\::`, or `\.`)
    if (ch === "\\" && i + 1 < effective.length) {
      if (effective.startsWith(":::", i + 1)) {
        i += 4;
      } else if (effective.startsWith("::", i + 1)) {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }

    // Skip inline code spans (matching backtick run)
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < effective.length && effective[i + ticks] === "`") ticks++;
      const closeEnd = findClosingBackticks(effective, i + ticks, ticks);
      i = closeEnd !== -1 ? closeEnd : i + ticks;
      continue;
    }

    // Skip inline display math `$$...$$` and inline math `$...$`
    if (ch === "$") {
      if (effective[i + 1] === "$") {
        const closeEnd = findClosingDoubleDollar(effective, i + 2);
        if (closeEnd !== -1) {
          i = closeEnd;
          continue;
        }
        i += 2;
        continue;
      }
      const closeEnd = findClosingInlineDollar(effective, i + 1);
      if (closeEnd !== -1) {
        i = closeEnd;
        continue;
      }
    }

    // Skip wikilinks `[[...]]` (also covers embeds `![[...]]`)
    if (ch === "[" && effective[i + 1] === "[") {
      const closeEnd = findClosingWikiLink(effective, i);
      if (closeEnd !== -1) {
        i = closeEnd;
        continue;
      }
    }

    if (ch === ":" && effective[i + 1] === ":") {
      if (effective[i + 2] === ":") {
        return { column: i, length: 3, isReversed: true };
      }
      return { column: i, length: 2, isReversed: false };
    }

    i++;
  }

  return null;
}

function hasNonEmptyAnswer(text: string): boolean {
  return text.replace(BLOCK_ID_SUFFIX_RE, "").trim().length > 0;
}

function flushBlock(block: readonly ClassifiedBodyLine[], out: CardLineRange[]): void {
  if (block.length === 0) return;
  if (!block.some((bl) => bl.kind === "normal")) return;

  // 1. Multi-line card (`?` or `??`) — preserves `>` blockquote explanations in answers!
  let sepIdx = -1;
  let isReversed = false;
  let sepToken = "?";

  for (let i = 0; i < block.length; i++) {
    const bl = block[i];
    if (bl.kind !== "normal") continue;
    const trimmed = bl.effective.trim();
    if (trimmed === "??") {
      sepIdx = i;
      isReversed = true;
      sepToken = "??";
      break;
    }
    if (trimmed === "?") {
      sepIdx = i;
      isReversed = false;
      sepToken = "?";
      break;
    }
  }

  if (sepIdx > 0 && sepIdx + 1 < block.length) {
    const frontText = block
      .slice(0, sepIdx)
      .map((b) => b.effective)
      .join("\n")
      .trim();
    const backText = block
      .slice(sepIdx + 1)
      .map((b) => b.effective)
      .join("\n");

    if (frontText.length > 0 && hasNonEmptyAnswer(backText)) {
      const sepLine = block[sepIdx];
      const column = Math.max(0, sepLine.effective.indexOf(sepToken));
      out.push({
        start: block[0].lineIndex,
        end: block[block.length - 1].lineIndex,
        separator: sepLine.lineIndex,
        column,
        length: sepToken.length,
        isReversed,
      });
      return;
    }
  }

  // 2. Single-line cards (`::` or `:::`)
  for (const bl of block) {
    if (bl.kind !== "normal") continue;
    const sep = findSingleLineSeparator(bl.effective);
    if (!sep) continue;
    const front = bl.effective.slice(0, sep.column).trim();
    const back = bl.effective.slice(sep.column + sep.length);
    if (front.length > 0 && hasNonEmptyAnswer(back)) {
      out.push({
        start: bl.lineIndex,
        end: bl.lineIndex,
        separator: bl.lineIndex,
        column: sep.column,
        length: sep.length,
        isReversed: sep.isReversed,
      });
    }
  }
}

/**
 * Pure parser finding flashcard line ranges (0-based) for CodeMirror 6 live preview decorations.
 * Requires `#flashcards` (or `#flashcards/...`) in YAML frontmatter or note body.
 */
export function findCardRanges(text: string): CardLineRange[] {
  if (!/flashcards/i.test(text)) return [];
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lines = clean.split(/\r?\n/);

  const fm = parseFrontmatterTags(lines);
  const bodyLines = classifyBodyLines(lines, fm.bodyStart);

  const tagged = fm.hasFlashcardTag || bodyLines.some((bl) => bl.hasFlashcardTag);
  if (!tagged) return [];

  const cards: CardLineRange[] = [];
  let currentBlock: ClassifiedBodyLine[] = [];

  for (const bl of bodyLines) {
    if (
      bl.kind === "blank" ||
      bl.kind === "comment" ||
      bl.kind === "heading" ||
      bl.kind === "standalone-tag"
    ) {
      flushBlock(currentBlock, cards);
      currentBlock = [];
      continue;
    }
    currentBlock.push(bl);
  }
  flushBlock(currentBlock, cards);

  return cards;
}

/* ==========================================================================
   Module-Level CodeMirror 6 Facet, ViewPlugin & Cursor Listener
   ========================================================================== */

const cardLivePreviewOptionsFacet = Facet.define<CardLivePreviewOptions, CardLivePreviewOptions>({
  combine(values) {
    return values.length > 0 ? values[values.length - 1] : {};
  },
});

function intersectsVisibleRanges(
  from: number,
  to: number,
  visibleRanges: readonly { from: number; to: number }[],
): boolean {
  if (visibleRanges.length === 0) return true;
  for (const range of visibleRanges) {
    if (range.to >= from && range.from <= to) return true;
  }
  return false;
}

function buildCardDecorations(view: EditorView, cards: readonly CardLineRange[]): DecorationSet {
  if (cards.length === 0) return Decoration.none;

  const { state } = view;
  const { doc, selection } = state;
  const visibleRanges = view.visibleRanges;
  const ranges: Range<Decoration>[] = [];

  for (let index = 0; index < cards.length; index++) {
    const card = cards[index];
    if (card.start < 0 || card.end >= doc.lines || card.start > card.end) continue;

    const firstLine = doc.line(card.start + 1);
    const lastLine = doc.line(card.end + 1);
    if (!intersectsVisibleRanges(firstLine.from, lastLine.to, visibleRanges)) {
      continue;
    }

    const single = card.start === card.end;
    const questionLabel = `题目 ${String(index + 1).padStart(2, "0")}`;

    for (let i = card.start; i <= card.end; i++) {
      const line = doc.line(i + 1);
      const classes: string[] = ["mw-flashcard"];
      if (single) {
        classes.push("mw-fc-single");
      } else if (i < card.separator) {
        classes.push("mw-fc-question");
      } else if (i === card.separator) {
        classes.push("mw-fc-divider");
      }
      if (i === card.start) classes.push("mw-fc-start");
      if (!single && i === card.separator - 1) classes.push("mw-fc-question-end");
      if (i === card.end) classes.push("mw-fc-end");

      const attributes: Record<string, string> =
        i === card.start ? { "data-question": questionLabel } : {};
      ranges.push(
        Decoration.line({
          class: classes.join(" "),
          attributes,
        }).range(line.from),
      );

      if (i !== card.separator) continue;
      const from = line.from + card.column;
      const to = from + card.length;
      if (from < line.from || to > line.to || from >= to) continue;

      const editing = selection.ranges.some((r) => r.from <= to && r.to >= from);
      ranges.push(
        Decoration.mark({
          class: editing ? "mw-fc-marker is-editing" : "mw-fc-marker",
        }).range(from, to),
      );
    }
  }

  return ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
}

const cardLivePreviewViewPlugin = ViewPlugin.fromClass(
  class {
    doc: Text | null = null;
    cards: CardLineRange[] = [];
    decorations: DecorationSet = Decoration.none;

    constructor(view: EditorView) {
      this.sync(view, true);
    }

    update(update: ViewUpdate) {
      const prevEnabled = update.startState.facet(cardLivePreviewOptionsFacet).enabled ?? true;
      const nextEnabled = update.state.facet(cardLivePreviewOptionsFacet).enabled ?? true;
      const enabledChanged = prevEnabled !== nextEnabled;

      if (enabledChanged || update.docChanged || update.selectionSet || update.viewportChanged) {
        this.sync(update.view, enabledChanged || update.docChanged);
      }
    }

    private sync(view: EditorView, forceReparse: boolean) {
      const enabled = view.state.facet(cardLivePreviewOptionsFacet).enabled ?? true;
      if (!enabled) {
        this.doc = null;
        this.cards = [];
        this.decorations = Decoration.none;
        return;
      }

      if (forceReparse || this.doc !== view.state.doc) {
        this.doc = view.state.doc;
        this.cards = findCardRanges(view.state.doc.toString());
      }

      this.decorations = buildCardDecorations(view, this.cards);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  },
);

const cardCursorLineUpdateListener = EditorView.updateListener.of((update) => {
  if (!update.selectionSet && !update.docChanged) return;
  const options = update.state.facet(cardLivePreviewOptionsFacet);
  if (!options.onCursorLineChange) return;

  const prevLine = update.startState.doc.lineAt(update.startState.selection.main.head).number;
  const nextLine = update.state.doc.lineAt(update.state.selection.main.head).number;
  if (prevLine === nextLine) return;

  try {
    options.onCursorLineChange(nextLine);
  } catch {
    // Never disrupt live editing if a preview listener fails.
  }
});

/**
 * Pure CodeMirror 6 extension that renders warm flashcard live preview bands
 * and emits 1-based cursor line updates for cursor-following preview panes.
 */
export function createCardLivePreviewExtension(options: CardLivePreviewOptions = {}): Extension {
  return [
    cardLivePreviewOptionsFacet.of(options),
    cardLivePreviewViewPlugin,
    cardCursorLineUpdateListener,
  ];
}
