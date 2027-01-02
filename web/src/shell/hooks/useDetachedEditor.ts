import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { WorkbenchBackend } from "@/contracts/ipc";
import type { NoteDocument } from "@/contracts/types";
import type { EditorMode } from "@/editor/EditorModeSwitch";
import type { EditorCursor } from "@/editor/EditorialEditor";
import {
  createClientSenderId,
  createToolSessionId,
  deleteRemoteToolSession,
  openToolSessionChannel,
  saveRemoteToolSession,
  type MarkdownToolSessionPayload,
  type ToolSessionChannel,
  type ToolSessionSnapshot,
} from "@/editor/sessionSync";
import { openEditorWindow, type WindowSession } from "@/editor/windowSession";
import type { ConflictBanner } from "./useVaultNotes";
import type { ToastEntry } from "./useToasts";

export interface UseDetachedEditorOptions {
  backend: WorkbenchBackend;
  detachedRef: RefObject<Window | null>;
  activeDocRef: RefObject<NoteDocument | null>;
  draftContentRef: RefObject<string>;
  dirtyPathsRef: RefObject<Set<string>>;
  editorModeRef: RefObject<EditorMode>;
  editorCursorRef: RefObject<EditorCursor>;
  mainViewRef: RefObject<string>;
  setConflict: (conflict: ConflictBanner | null) => void;
  setDrawerOpen: (open: boolean) => void;
  onExitEditorView: () => void;
  refreshMetadata: () => Promise<unknown>;
  onReturnSession: (
    path: string,
    returned: { doc: NoteDocument; text: string; dirty: boolean; mode: EditorMode },
  ) => void;
  notify: (message: string, tone?: ToastEntry["tone"]) => void;
}

export function useDetachedEditor({
  backend,
  detachedRef,
  activeDocRef,
  draftContentRef,
  dirtyPathsRef,
  editorModeRef,
  editorCursorRef,
  mainViewRef,
  setConflict,
  setDrawerOpen,
  onExitEditorView,
  refreshMetadata,
  onReturnSession,
  notify,
}: UseDetachedEditorOptions) {
  const [moving, setMoving] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const popOut = useCallback(
    (doc: NoteDocument) => {
      setMoving(true);
      const sessionId = createToolSessionId("markdown");
      const ownerId = createClientSenderId();

      openEditorWindow(
        (child) => {
          setMoving(false);
          const current = activeDocRef.current;
          if (!current || current.path !== doc.path || detachedRef.current) return null;
          const path = current.path;
          let revision = 1;
          let remoteSyncTimer: number | null = null;
          let channel: ToolSessionChannel | null = null;

          const makeSnapshot = (
            s: WindowSession,
          ): ToolSessionSnapshot<MarkdownToolSessionPayload> => ({
            sessionId,
            kind: "markdown",
            title: s.doc.meta.title || s.doc.path,
            revision,
            updatedAt: Date.now(),
            ownerId,
            payload: {
              doc: s.doc,
              text: s.text,
              mode: s.mode,
              cursor: s.cursor,
              dirty: s.dirty,
            },
          });

          const pushRemoteSync = (s: WindowSession, immediate = false) => {
            if (remoteSyncTimer !== null) {
              window.clearTimeout(remoteSyncTimer);
              remoteSyncTimer = null;
            }
            const snap = makeSnapshot(s);
            channel?.post({ type: "sync", sessionId, senderId: ownerId, snapshot: snap });
            if (immediate) {
              void saveRemoteToolSession(snap);
              return;
            }
            remoteSyncTimer = window.setTimeout(() => {
              remoteSyncTimer = null;
              void saveRemoteToolSession(makeSnapshot(s));
            }, 350);
          };

          const session: WindowSession = {
            sessionId,
            connected: true,
            doc: current,
            text: draftContentRef.current,
            mode: editorModeRef.current,
            cursor: editorCursorRef.current,
            dirty: dirtyPathsRef.current.has(path),
            save: async (content) => {
              const disk = await backend.readNote(path);
              if (disk.content !== session.doc.content && disk.content !== content) {
                setConflict({ path, diskContent: disk.content });
                throw new Error("文件已在外部修改，插回工作台核对版本。");
              }
              const updated = await backend.writeNote(path, content);
              session.doc = updated;
              session.text = content;
              session.dirty = false;
              revision += 1;
              pushRemoteSync(session, true);
              void refreshMetadata();
              return updated;
            },
            syncState: (patch) => {
              session.doc = patch.doc;
              session.text = patch.text;
              session.mode = patch.mode;
              session.cursor = patch.cursor;
              session.dirty = patch.dirty;
              revision += 1;
              pushRemoteSync(session, false);
            },
            release: () => {
              if (detachedRef.current !== child) return;
              disconnect();
              void deleteRemoteToolSession(sessionId, { keepalive: true });
              onReturnSession(path, {
                doc: session.doc,
                text: session.text,
                dirty: session.dirty,
                mode: session.mode,
              });
            },
          };

          detachedRef.current = child;

          channel = openToolSessionChannel(sessionId, ownerId, (msg) => {
            if (msg.type === "ping") {
              channel?.post({ type: "pong", sessionId, senderId: ownerId });
            } else if (msg.type === "sync" && msg.snapshot.kind === "markdown") {
              const payload = msg.snapshot.payload as MarkdownToolSessionPayload;
              if (msg.snapshot.revision > revision && payload) {
                revision = msg.snapshot.revision;
                session.doc = payload.doc;
                session.text = payload.text;
                session.mode = payload.mode;
                session.cursor = payload.cursor;
                session.dirty = payload.dirty;
              }
            } else if (msg.type === "dock" && msg.snapshot.kind === "markdown") {
              const payload = msg.snapshot.payload as MarkdownToolSessionPayload;
              if (payload) {
                session.doc = payload.doc;
                session.text = payload.text;
                session.mode = payload.mode;
                session.cursor = payload.cursor;
                session.dirty = payload.dirty;
              }
              session.release();
            }
          });

          // Persist initial detached session snapshot to server so refresh/cross-tab recovery works.
          void saveRemoteToolSession(makeSnapshot(session));

          function disconnect() {
            session.connected = false;
            detachedRef.current = null;
            if (remoteSyncTimer !== null) {
              window.clearTimeout(remoteSyncTimer);
              remoteSyncTimer = null;
            }
            channel?.post({ type: "owner-gone", sessionId, senderId: ownerId });
            channel?.close();
            channel = null;
            window.removeEventListener("pagehide", disconnect);
            window.clearInterval(watch);
            cleanupRef.current = null;
          }

          cleanupRef.current = disconnect;
          window.addEventListener("pagehide", disconnect);
          const watch = window.setInterval(() => {
            if (child.closed) session.release();
          }, 750);
          setDrawerOpen(false);
          if (mainViewRef.current === "editor") onExitEditorView();
          return session;
        },
        () => {
          setMoving(false);
          notify("无法打开独立窗口，允许浏览器弹出窗口后重试。", "error");
        },
        { sessionId },
      );
    },
    [
      activeDocRef,
      backend,
      detachedRef,
      dirtyPathsRef,
      draftContentRef,
      editorCursorRef,
      editorModeRef,
      mainViewRef,
      notify,
      onExitEditorView,
      onReturnSession,
      refreshMetadata,
      setConflict,
      setDrawerOpen,
    ],
  );

  return { moving, popOut };
}
