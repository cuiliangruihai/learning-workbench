import { useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CaseSensitive, ChevronRight, X } from "lucide-react";
import { Compartment, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";

interface Query {
  text: string;
  exact: boolean;
}
interface Match {
  from: number;
  to: number;
}

function matches(doc: Text, { text, exact }: Query): Match[] {
  if (!text) return [];
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(doc.toString().matchAll(new RegExp(literal, exact ? "gu" : "giu")), (hit) => ({
    from: hit.index,
    to: hit.index + hit[0].length,
  }));
}

const searchFor = StateEffect.define<Query>();
const matchState = StateField.define<{ query: Query; hits: Match[] }>({
  create: () => ({ query: { text: "", exact: false }, hits: [] }),
  update(prev, tr) {
    const query = tr.effects.find((e) => e.is(searchFor))?.value ?? prev.query;
    if (query === prev.query && (!tr.docChanged || !query.text)) return prev;
    return { query, hits: matches(tr.newDoc, query) };
  },
});

function indexAt(hits: Match[], pos: number) {
  let lo = 0,
    hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hits[mid].from < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const highlight = Decoration.mark({ class: "ce-hit" });
const current = Decoration.mark({ class: "ce-hit-current" });

function visibleHits(view: EditorView) {
  const { hits } = view.state.field(matchState);
  const selection = view.state.selection.main;
  const ranges = [];
  for (const { from, to } of view.visibleRanges) {
    for (let i = indexAt(hits, from); i < hits.length && hits[i].from < to; i++) {
      const hit = hits[i];
      const active = hit.from === selection.from && hit.to === selection.to;
      ranges.push((active ? current : highlight).range(hit.from, hit.to));
    }
  }
  return Decoration.set(ranges);
}

const counter = new Compartment();
export const searchExtension = [
  counter.of([]),
  matchState,
  ViewPlugin.fromClass(
    class {
      decorations;
      constructor(view: EditorView) {
        this.decorations = visibleHits(view);
      }
      update(update: ViewUpdate) {
        const state = update.state.field(matchState);
        if (
          state !== update.startState.field(matchState) ||
          (state.hits.length && (update.viewportChanged || update.selectionSet))
        ) {
          this.decorations = visibleHits(update.view);
        }
      }
    },
    { decorations: (p) => p.decorations },
  ),
];

function count(view: EditorView) {
  const { hits } = view.state.field(matchState);
  const { from, to } = view.state.selection.main;
  const index = indexAt(hits, from);
  return {
    total: hits.length,
    active: hits[index]?.from === from && hits[index].to === to ? index + 1 : 0,
  };
}

function select(view: EditorView, hit: Match | undefined) {
  if (!hit) return;
  view.dispatch({
    selection: { anchor: hit.from, head: hit.to },
    effects: EditorView.scrollIntoView(hit.from, { y: "center" }),
  });
}

export function EditorSearch({ view, onClose }: { view: EditorView; onClose: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState(() => {
    const { from, to } = view.state.selection.main;
    const text = to - from <= 256 ? view.state.sliceDoc(from, to) : "";
    return { text: text.includes("\n") ? "" : text, exact: false };
  });
  const [replacement, setReplacement] = useState("");
  const [{ total, active }, setCounts] = useState(() => count(view));
  const input = useRef<HTMLInputElement>(null);
  const replacementInput = useRef<HTMLInputElement>(null);
  const replaceRowId = useId();

  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
    const listener = EditorView.updateListener.of((update) => {
      if (
        !update.selectionSet &&
        update.state.field(matchState) === update.startState.field(matchState)
      )
        return;
      const next = count(view);
      setCounts((prev) => (prev.total === next.total && prev.active === next.active ? prev : next));
    });
    view.dispatch({ effects: counter.reconfigure(listener) });
    return () => {
      view.dispatch({
        effects: [counter.reconfigure([]), searchFor.of({ text: "", exact: false })],
      });
    };
  }, [view]);

  useLayoutEffect(() => {
    view.dispatch({ effects: searchFor.of(query) });
    const { hits } = view.state.field(matchState);
    select(view, hits[indexAt(hits, view.state.selection.main.from)] ?? hits[0]);
  }, [view, query]);

  function step(direction: number) {
    const { hits } = view.state.field(matchState);
    if (!hits.length) return;
    const index = indexAt(hits, view.state.selection.main.from);
    const next = direction === 1 && !active ? index : index + direction;
    select(view, hits[(next + hits.length) % hits.length]);
  }

  function replace(all: boolean) {
    const { hits } = view.state.field(matchState);
    if (!hits.length || view.state.readOnly) return;
    replacementInput.current?.focus();
    const { from } = view.state.selection.main;
    if (!all && !active) return step(1);
    const changes = view.state.changes(
      (all ? hits : [hits[active - 1]]).map((hit) => ({ ...hit, insert: replacement })),
    );
    const after = changes.mapPos(from, 1);
    view.dispatch({
      changes,
      selection: { anchor: after },
      annotations: isolateHistory.of("full"),
      userEvent: "input.replace",
      scrollIntoView: true,
    });
    if (!all) {
      const next = view.state.field(matchState).hits;
      select(view, next[indexAt(next, after)] ?? next[0]);
    }
  }

  return (
    <div role="search" aria-label="查找和替换" className="ce-find">
      <div>
        <button
          type="button"
          aria-label={expanded ? "收起替换" : "展开替换"}
          title={expanded ? "收起替换" : "展开替换"}
          aria-expanded={expanded}
          aria-controls={expanded ? replaceRowId : undefined}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <input
          ref={input}
          type="text"
          enterKeyHint="search"
          aria-label="查找内容"
          placeholder="查找"
          spellCheck={false}
          value={query.text}
          onChange={(e) => setQuery({ ...query, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <button
          type="button"
          aria-label="区分大小写"
          aria-pressed={query.exact}
          title="区分大小写"
          onClick={() => setQuery({ ...query, exact: !query.exact })}
        >
          <CaseSensitive size={17} aria-hidden="true" />
        </button>
        <output>{query.text && `${active} / ${total}`}</output>
        <button
          type="button"
          aria-disabled={!total || undefined}
          aria-label="上一处匹配"
          title="上一处匹配（Shift+Enter）"
          onClick={() => step(-1)}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-disabled={!total || undefined}
          aria-label="下一处匹配"
          title="下一处匹配（Enter）"
          onClick={() => step(1)}
        >
          <ArrowDown size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="关闭查找和替换"
          title="关闭查找和替换（Esc）"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      {expanded && (
        <div id={replaceRowId}>
          <input
            ref={replacementInput}
            type="text"
            aria-label="替换为"
            placeholder="替换为"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                replace(false);
              }
            }}
          />
          <button type="button" aria-disabled={!total || undefined} onClick={() => replace(false)}>
            替换
          </button>
          <button type="button" aria-disabled={!total || undefined} onClick={() => replace(true)}>
            全部替换
          </button>
        </div>
      )}
    </div>
  );
}
