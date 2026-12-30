import type { NoteDocument } from "@/contracts/types";
import type { EditorMode } from "./EditorModeSwitch";
import type { EditorCursor } from "./EditorialEditor";

// Hand off only this document. Never put a vault path or draft in the URL or storage.
export interface WindowSession {
  doc: NoteDocument;
  text: string;
  mode: EditorMode;
  cursor: EditorCursor;
  dirty: boolean;
  connected: boolean;
  save: (content: string) => Promise<NoteDocument>;
  release: () => void;
}

type ParentWindow = Window & {
  takeNote?: (child: Window) => WindowSession | null;
};

export function takeNote(): WindowSession | null {
  if (location.hash !== "#detach" || !window.opener) return null;
  try {
    return (window.opener as ParentWindow).takeNote?.(window) ?? null;
  } catch {
    return null;
  }
}

export function openEditorWindow(
  claim: (child: Window) => WindowSession | null,
  onFailure: () => void,
) {
  let child: Window | null;
  try {
    child = window.open("/editor.html#detach", "_blank", "popup,width=910,height=800");
  } catch {
    onFailure();
    return;
  }
  if (!child) {
    onFailure();
    return;
  }
  const owner: ParentWindow = window;
  // The source stays editable until the expected, same-origin child has loaded.
  function cancel() {
    window.clearTimeout(timer);
    if (owner.takeNote === take) delete owner.takeNote;
  }
  const timer = window.setTimeout(() => {
    cancel();
    if (child && !child.closed) child.close();
    onFailure();
  }, 15000);
  function take(caller: Window) {
    if (caller !== child || caller.location.origin !== location.origin) return null;
    cancel();
    return claim(caller);
  }
  owner.takeNote = take;
  return cancel;
}
