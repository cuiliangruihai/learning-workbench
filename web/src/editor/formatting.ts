import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";

const markers = {
  bold: "**",
  italic: "*",
  strike: "~~",
  highlight: "==",
  inlineCode: "`",
  formula: "$",
};

const prefixes = {
  h1: "# ",
  h2: "## ",
  h3: "### ",
  quote: "> ",
  bullet: "- ",
  ordered: "1. ",
  task: "- [ ] ",
};

export type Format =
  keyof typeof markers | keyof typeof prefixes | "link" | "code" | "math" | "table";

function inserted(state: EditorState, insert: string, offset: number, length = 0): TransactionSpec {
  const { from, to, anchor, head } = state.selection.main;
  const start = from + offset;
  const end = start + length;
  return {
    changes: { from, to, insert },
    selection: anchor <= head ? { anchor: start, head: end } : { anchor: end, head: start },
  };
}

function inline(state: EditorState, marker: string): TransactionSpec {
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const n = marker.length;
  const wrapped = (s: string) =>
    s.length >= 2 * n &&
    s.startsWith(marker) &&
    s.endsWith(marker) &&
    (marker !== "*" || !s.startsWith("**") || s.startsWith("***"));
  // Toggling again works whether the delimiters are selected or just outside the selection.
  if (wrapped(selected)) return inserted(state, selected.slice(n, -n), 0, selected.length - 2 * n);
  if (
    from >= n &&
    to + n <= state.doc.length &&
    state.sliceDoc(from - n, from) === marker &&
    state.sliceDoc(to, to + n) === marker &&
    !(
      marker === "*" &&
      from >= 2 &&
      state.sliceDoc(from - 2, from) === "**" &&
      (from < 3 || state.sliceDoc(from - 3, from) !== "***")
    )
  ) {
    return {
      changes: [
        { from: from - n, to: from },
        { from: to, to: to + n },
      ],
    };
  }
  return inserted(state, marker + selected + marker, n, selected.length);
}

function lines(state: EditorState, format: keyof typeof prefixes): TransactionSpec {
  const { doc, selection } = state;
  const { from, to, empty } = selection.main;
  const first = doc.lineAt(from);
  const last = doc.lineAt(empty ? to : to - 1);
  const targets = [];
  for (let i = first.number; i <= last.number; i++) {
    const line = doc.line(i);
    if (first.number !== last.number && !line.text.trim()) continue;
    const indent = /^\s*/.exec(line.text)![0].length;
    const rest = line.text.slice(indent);
    const current = /^(?:#{1,6}|>|[-+*](?: \[[ xX]\])?|\d+[.)])[ \t]+/.exec(rest)?.[0] ?? "";
    const same =
      format === "task"
        ? /^[-+*] \[/.test(current)
        : format === "bullet"
          ? /^[-+*]\s+$/.test(current)
          : format === "ordered"
            ? /^\d/.test(current)
            : current.trimEnd() === prefixes[format].trimEnd();
    targets.push({ from: line.from + indent, current, same });
  }
  const remove = targets.every((entry) => entry.same);
  const changes = state.changes(
    targets.map(({ from, current, same }, i) => ({
      from,
      to: from + current.length,
      insert: remove ? "" : same ? current : format === "ordered" ? `${i + 1}. ` : prefixes[format],
    })),
  );
  const { anchor, head } = selection.main;
  return {
    changes,
    selection: EditorSelection.single(changes.mapPos(anchor, 1), changes.mapPos(head, 1)),
  };
}

function formatChange(state: EditorState, format: Format): TransactionSpec {
  if (format in prefixes) return lines(state, format as keyof typeof prefixes);
  if (format in markers) return inline(state, markers[format as keyof typeof markers]);
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  if (format === "link") {
    if (/^https?:\/\/\S+$/i.test(text)) return inserted(state, `[](${text})`, 1);
    return inserted(state, `[${text}](https://)`, text ? text.length + 3 : 1, text ? 8 : 0);
  }
  const before = from === state.doc.lineAt(from).from ? "" : "\n";
  const after = to === state.doc.lineAt(to).to ? "" : "\n";
  if (format === "table") {
    const label = text.replace(/\|/g, "\\|").replace(/\n/g, " ") || "列一";
    return inserted(
      state,
      `${before}| ${label} | 列二 |\n| --- | --- |\n|  |  |${after}`,
      before.length + 2,
      label.length,
    );
  }
  let width = 3;
  for (const [run] of text.matchAll(/`+/g)) width = Math.max(width, run.length + 1);
  const fence = format === "math" ? "$$" : "`".repeat(width);
  return inserted(
    state,
    `${before}${fence}\n${text}\n${fence}${after}`,
    before.length + fence.length + 1,
    text.length,
  );
}

export function applyFormat(view: EditorView, format: Format) {
  if (view.state.readOnly || view.composing) return false;
  view.dispatch({
    ...formatChange(view.state, format),
    annotations: isolateHistory.of("full"),
    userEvent: "input.format",
    scrollIntoView: true,
  });
  view.focus();
  return true;
}
