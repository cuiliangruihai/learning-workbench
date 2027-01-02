import type { NoteDocument } from "@/contracts/types";
import type { EditorMode } from "./EditorModeSwitch";
import type { EditorCursor } from "./EditorialEditor";
import {
  createClientSenderId,
  loadRemoteToolSession,
  openToolSessionChannel,
  saveRemoteToolSession,
  type MarkdownToolSessionPayload,
  type ToolSessionSnapshot,
} from "./sessionSync";

// Hand off only this document. Never put a vault path or draft in the URL or storage.
export interface WindowSession {
  sessionId?: string;
  doc: NoteDocument;
  text: string;
  mode: EditorMode;
  cursor: EditorCursor;
  dirty: boolean;
  connected: boolean;
  save: (content: string) => Promise<NoteDocument>;
  release: () => void;
  syncState?: (patch: {
    doc: NoteDocument;
    text: string;
    mode: EditorMode;
    cursor: EditorCursor;
    dirty: boolean;
  }) => void;
}

type ParentWindow = Window & {
  takeNote?: (child: Window) => WindowSession | null;
};

export interface ParsedEditorHash {
  detached: boolean;
  sessionId: string | null;
}

export function parseEditorHash(hash: string = location.hash): ParsedEditorHash {
  if (hash === "#detach") return { detached: true, sessionId: null };
  if (hash.startsWith("#detach:")) {
    const id = hash.slice("#detach:".length).trim();
    return { detached: true, sessionId: id || null };
  }
  if (hash.startsWith("#session=")) {
    const id = hash.slice("#session=".length).trim();
    return { detached: false, sessionId: id || null };
  }
  return { detached: false, sessionId: null };
}

export function takeNote(): WindowSession | null {
  const { detached } = parseEditorHash(location.hash);
  if (!detached || !window.opener) return null;
  try {
    return (window.opener as ParentWindow).takeNote?.(window) ?? null;
  } catch {
    return null;
  }
}

export async function restoreRemoteNoteSession(sessionId: string): Promise<WindowSession | null> {
  const snapshot = await loadRemoteToolSession(sessionId);
  if (!snapshot || snapshot.kind !== "markdown") return null;
  const payload = snapshot.payload as MarkdownToolSessionPayload;
  if (!payload?.doc || typeof payload.text !== "string") return null;

  const senderId = createClientSenderId();
  let revision = snapshot.revision;
  let ownerAlive = false;
  let channelClosed = false;

  const channel = openToolSessionChannel(sessionId, senderId, (msg) => {
    if (msg.type === "pong") {
      ownerAlive = true;
      session.connected = true;
    } else if (msg.type === "owner-gone") {
      ownerAlive = false;
      session.connected = false;
    }
  });
  channel.post({ type: "ping", sessionId, senderId });

  const buildSnapshot = (): ToolSessionSnapshot<MarkdownToolSessionPayload> => ({
    sessionId,
    kind: "markdown",
    title: session.doc.meta.title || session.doc.path,
    revision,
    updatedAt: Date.now(),
    ownerId: snapshot.ownerId,
    payload: {
      doc: session.doc,
      text: session.text,
      mode: session.mode,
      cursor: session.cursor,
      dirty: session.dirty,
    },
  });

  const session: WindowSession = {
    sessionId,
    doc: payload.doc,
    text: payload.text,
    mode: payload.mode ?? "live",
    cursor: payload.cursor ?? { path: payload.doc.path, anchor: 0, head: 0 },
    dirty: Boolean(payload.dirty),
    connected: ownerAlive,
    save: async (content: string) => {
      const updatedDoc: NoteDocument = {
        ...session.doc,
        content,
        mtimeMs: Date.now(),
        size: content.length,
      };
      session.doc = updatedDoc;
      session.text = content;
      session.dirty = false;
      revision += 1;
      const next = buildSnapshot();
      channel.post({ type: "sync", sessionId, senderId, snapshot: next });
      await saveRemoteToolSession(next);
      return updatedDoc;
    },
    syncState: (patch) => {
      session.doc = patch.doc;
      session.text = patch.text;
      session.mode = patch.mode;
      session.cursor = patch.cursor;
      session.dirty = patch.dirty;
      revision += 1;
      const next = buildSnapshot();
      channel.post({ type: "sync", sessionId, senderId, snapshot: next });
      void saveRemoteToolSession(next);
    },
    release: () => {
      revision += 1;
      const finalSnap = buildSnapshot();
      channel.post({ type: "dock", sessionId, senderId, snapshot: finalSnap });
      void saveRemoteToolSession(finalSnap, { keepalive: true });
      if (!channelClosed) {
        channelClosed = true;
        channel.close();
      }
      session.connected = false;
    },
  };

  return session;
}

export function openEditorWindow(
  claim: (child: Window) => WindowSession | null,
  onFailure: () => void,
  options?: { sessionId?: string },
) {
  const hash = options?.sessionId ? `#detach:${encodeURIComponent(options.sessionId)}` : "#detach";
  let child: Window | null;
  try {
    child = window.open(`/editor.html${hash}`, "_blank", "popup,width=910,height=800");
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
