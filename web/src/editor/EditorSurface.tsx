import { useLayoutEffect, useRef } from "react";
import type { EditorialEditorProps } from "@/editor/EditorialEditor";
import type { EditorMode } from "@/editor/EditorModeSwitch";
import { loadPanel } from "../loadPanel";

// Source mode remains usable even when the preview bundle is unavailable.
const Preview = loadPanel(() => import("../NoteEditor").then((m) => m.default));
export const preloadPreview = Preview.preload;

type Props = Omit<EditorialEditorProps, "extraCmExtensions" | "mode"> & {
  mode: EditorMode;
};

// One surface for the drawer, full screen, browser window and native WebView.
export default function EditorSurface({ mode, ...props }: Props) {
  const source = useRef<HTMLTextAreaElement>(null);
  const { document: doc, cursor } = props;
  // Keep keystrokes in the textarea. Only synchronize external changes or a
  // new document, without resetting undo or selection on parent renders.
  useLayoutEffect(() => {
    const input = source.current;
    if (input && input.value !== doc.content) input.value = doc.content;
  }, [doc.content, doc.path, mode]);
  useLayoutEffect(() => {
    if (props.autoFocus) source.current?.focus();
    if (!source.current || !cursor || cursor.path !== doc.path) return;
    const { anchor, head } = cursor;
    source.current.setSelectionRange(
      Math.min(anchor, head),
      Math.max(anchor, head),
      anchor > head ? "backward" : "forward",
    );
  }, [cursor, doc.path, mode, props.autoFocus]);
  if (mode === "source")
    return (
      <textarea
        ref={source}
        className="mw-source-editor"
        data-testid="source-editor"
        aria-label="Markdown 源码"
        spellCheck={false}
        onSelect={({ currentTarget }) => {
          if (!cursor) return;
          const { selectionStart: start, selectionEnd: end, selectionDirection } = currentTarget;
          const backward = selectionDirection === "backward";
          Object.assign(cursor, {
            path: doc.path,
            anchor: backward ? end : start,
            head: backward ? start : end,
          });
        }}
        onChange={(event) => props.onChange?.(event.target.value, doc.path)}
      />
    );
  return <Preview {...props} mode={mode} />;
}
