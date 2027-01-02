import { useEffect, useRef, useState } from "react";
import { ExternalLink, FilePlus, FolderOpen, Save, SaveAll } from "lucide-react";
import { buildNoteRecord } from "@/contracts/noteRecord";
import type { NoteDocument } from "@/contracts/types";
import EditorSurface from "./EditorSurface";
import { EditorFiles, type OpenedFile } from "./files";
import { createClientSenderId, openToolSessionChannel } from "./sessionSync";
import type { WindowSession } from "./windowSession";
import "./standalone.css";

function note({ name, content }: OpenedFile, untitled = false): NoteDocument {
  const meta = buildNoteRecord(name, content, Date.now());
  if (untitled) meta.title = "";
  return { path: name, content, mtimeMs: meta.mtimeMs, size: meta.size, meta };
}

function formatEditorError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/[\u4e00-\u9fff]/.test(msg)) return msg;
  }
  console.warn("[StandaloneEditor]", err);
  return fallback;
}

const blank = { name: "未命名.md", content: "" };
const AUTOSAVE_DELAY_MS = 500;
const lockLiveMode = () => {};
type Action = "openFile" | "new" | "open" | "save" | "saveAs" | "dock";
type Props = { session?: WindowSession | null; files?: EditorFiles };

export function StandaloneEditor({ session, files: injected }: Props) {
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [files] = useState(() => injected ?? new EditorFiles());
  const [doc, setDoc] = useState(() => session?.doc ?? note(blank, Boolean(files.native)));
  const [dirty, setDirty] = useState(session?.dirty ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Action | null>(null);
  const [revision, setRevision] = useState(0);
  const cursor = useRef(session?.cursor ?? { path: "", anchor: 0, head: 0 });
  const draft = useRef(session?.text ?? doc.content);
  const saved = useRef(doc.content);
  const docPathRef = useRef(doc.path);
  docPathRef.current = doc.path;
  const dirtyRef = useRef(dirty);
  const pending = useRef(false);
  const returning = useRef(false);
  const autoSaveTimer = useRef<number | null>(null);
  const autoSavePaused = useRef(false);
  const autoSaveQueued = useRef(false);
  const parentAlive = () => {
    if (!session?.connected) return false;
    if (window.opener) return !window.opener.closed;
    return Boolean(session.sessionId);
  };
  const [linked, setLinked] = useState(parentAlive);
  const native = files.native;
  const mode = session ? session.mode : "live";

  function clearAutoSave() {
    if (autoSaveTimer.current !== null) {
      window.clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = null;
    }
  }
  function markDirty(value: boolean) {
    if (dirtyRef.current === value) return;
    dirtyRef.current = value;
    setDirty(value);
    if (session) session.dirty = value;
    void native?.postMessage({ action: "dirty", dirty: value });
  }
  function canAutoSaveNow() {
    return !parentAlive() && files.canAutoSave;
  }
  async function persist(asCopy: boolean, silent: boolean) {
    const content = draft.current;
    if (parentAlive()) {
      const updated = await session!.save(content);
      session!.doc = updated;
      setDoc(updated);
    } else {
      const name = await files.save(docPathRef.current.split("/").pop()!, content, asCopy);
      if (!name) return;
      if (!silent || name !== docPathRef.current) {
        cursor.current.path = name;
        docPathRef.current = name;
        setDoc(note({ name, content }));
      }
    }
    saved.current = content;
    setError("");
    autoSavePaused.current = false;
    markDirty(content !== draft.current);
    if (draft.current !== content) {
      scheduleAutoSave();
    }
  }
  async function flushAutoSave() {
    clearAutoSave();
    if (!dirtyRef.current || autoSavePaused.current || !canAutoSaveNow()) return;
    if (pending.current) {
      autoSaveQueued.current = true;
      return;
    }
    pending.current = true;
    try {
      await persist(false, true);
    } catch (e) {
      autoSavePaused.current = true;
      if ((e as Error)?.name !== "AbortError") {
        setError(formatEditorError(e, "无法保存文件，检查权限后重试或另存副本。"));
      }
    } finally {
      pending.current = false;
      if (autoSaveQueued.current) {
        autoSaveQueued.current = false;
        if (!autoSavePaused.current) void flushAutoSave();
      }
    }
  }
  function scheduleAutoSave() {
    if (!canAutoSaveNow() || autoSavePaused.current) return;
    clearAutoSave();
    autoSaveTimer.current = window.setTimeout(() => {
      autoSaveTimer.current = null;
      void flushAutoSave();
    }, AUTOSAVE_DELAY_MS);
  }
  function changed(content: string) {
    draft.current = content;
    if (session) session.text = content;
    autoSavePaused.current = false;
    const nextDirty = pending.current || content !== saved.current;
    markDirty(nextDirty);
    if (session?.syncState) {
      session.syncState({
        doc,
        text: content,
        mode,
        cursor: cursor.current,
        dirty: nextDirty,
      });
    }
    if (dirtyRef.current) scheduleAutoSave();
    else {
      clearAutoSave();
      setError("");
    }
  }
  function replace(file: OpenedFile) {
    clearAutoSave();
    autoSavePaused.current = false;
    autoSaveQueued.current = false;
    cursor.current = { path: "", anchor: 0, head: 0 };
    draft.current = saved.current = file.content;
    setError("");
    docPathRef.current = file.name;
    setDoc(note(file, Boolean(native && file === blank)));
    setRevision((n) => n + 1);
    markDirty(false);
  }
  function release() {
    if (!parentAlive()) return;
    returning.current = true;
    session!.release();
    window.close();
  }
  async function run(action: Action) {
    if (pending.current) return;
    clearAutoSave();
    autoSaveQueued.current = false;
    pending.current = true;
    setBusy(action);
    try {
      if (action === "dock") {
        if (parentAlive()) release();
        return;
      } else if (action === "open" || action === "openFile" || action === "new") {
        if (parentAlive()) return;
        const fileName = docPathRef.current.split("/").pop() || "未命名.md";
        if (dirtyRef.current && !window.confirm(`放弃「${fileName}」的未保存修改？`)) return;
        if (action === "new") {
          await files.clear();
          replace(blank);
        } else {
          const file = await files.open(action);
          if (file) replace(file);
        }
      } else {
        await persist(action === "saveAs", false);
      }
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") {
        if (action === "save" || action === "saveAs") autoSavePaused.current = true;
        const fallback =
          action === "open" || action === "openFile"
            ? "无法打开文件，重试或选择其他 Markdown 文件。"
            : "无法保存文件，检查权限后重试或另存副本。";
        setError(formatEditorError(e, fallback));
      }
    } finally {
      pending.current = false;
      setBusy(null);
      if (autoSaveQueued.current) {
        autoSaveQueued.current = false;
        if (!autoSavePaused.current) void flushAutoSave();
      } else if (dirtyRef.current && action !== "dock") {
        scheduleAutoSave();
      }
    }
  }

  const commands = useRef(run);
  commands.current = run;
  const autoFlushRef = useRef(flushAutoSave);
  autoFlushRef.current = flushAutoSave;
  useEffect(() => {
    document.title = (dirty ? "• " : "") + doc.path + " — Markdown";
  }, [doc.path, dirty]);
  useEffect(() => {
    function command(e: KeyboardEvent) {
      if (!e.metaKey && !e.ctrlKey) return;
      const key = e.key.toLowerCase();
      const action =
        key === "n"
          ? "new"
          : key === "o"
            ? "open"
            : key === "s"
              ? e.shiftKey
                ? session
                  ? "saveAs"
                  : null
                : "save"
              : null;
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      void commands.current(action);
    }
    function beforeUnload(e: BeforeUnloadEvent) {
      if (dirtyRef.current && !returning.current && !parentAlive() && !native) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    function flushOnLeave() {
      void autoFlushRef.current();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") void autoFlushRef.current();
      else checkOwner();
    }
    function returnNote() {
      // A closed popup may never unmount React. Remove its listener from the owner now.
      ownerWatch?.abort();
      if (parentAlive()) session!.release();
    }
    function checkOwner() {
      if (!parentAlive()) setLinked(false);
    }
    function nativeAction(event: Event) {
      const action = (event as CustomEvent).detail;
      if (action === "openFile" && native) void commands.current("openFile");
      else if (["save", "open", "new"].includes(action)) void commands.current(action);
    }
    window.addEventListener("keydown", command, true);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", returnNote);
    window.addEventListener("blur", flushOnLeave);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // The same-origin workbench disconnects the session on pagehide. A focus
    // or visibility change also catches a window that exited without that event.
    const ownerWatch = session ? new AbortController() : null;
    if (ownerWatch) {
      window.addEventListener("focus", checkOwner, { signal: ownerWatch.signal });
      if (parentAlive() && window.opener) {
        window.opener.addEventListener("pagehide", checkOwner, {
          once: true,
          signal: ownerWatch.signal,
        });
      } else checkOwner();
    }
    const syncChannel = session?.sessionId
      ? openToolSessionChannel(session.sessionId, createClientSenderId(), (msg) => {
          if (msg.type === "pong") {
            session.connected = true;
            setLinked(true);
          } else if (msg.type === "owner-gone") {
            session.connected = false;
            setLinked(false);
          }
        })
      : null;
    window.addEventListener("markdown-command", nativeAction);
    void native?.postMessage({ action: "ready" });
    return () => {
      clearAutoSave();
      window.removeEventListener("keydown", command, true);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", returnNote);
      window.removeEventListener("blur", flushOnLeave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      ownerWatch?.abort();
      syncChannel?.close();
      window.removeEventListener("markdown-command", nativeAction);
    };
  }, [native, session]);
  const actions = linked
    ? ([["save", "保存笔记", Save]] as const)
    : session
      ? ([
          ["new", "新建笔记", FilePlus],
          ["open", "打开文件", FolderOpen],
          ["saveAs", "另存副本", SaveAll],
        ] as const)
      : ([
          ["new", "新建笔记", FilePlus],
          ["open", "打开文件", FolderOpen],
        ] as const);
  return (
    <div className="md-layout">
      <main className="mw-app md-tool" data-native={native ? "" : undefined}>
        {!native && (
          <header className="md-header">
            <div className="md-file">
              {actions.map(([action, text, Icon]) => (
                <button
                  key={action}
                  type="button"
                  className="mw-icon-btn"
                  aria-disabled={!!busy || undefined}
                  aria-busy={busy === action || undefined}
                  aria-label={text}
                  title={text}
                  onClick={() => void run(action)}
                >
                  <Icon size={16} aria-hidden="true" />
                </button>
              ))}
              <span className="md-filename" title={doc.path}>
                {doc.path.split("/").pop()}
              </span>
              {dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
            </div>
            <div className="md-tools-host" ref={setToolbarHost} />
            {linked && (
              <button
                type="button"
                aria-disabled={!!busy || undefined}
                aria-busy={busy === "dock" || undefined}
                className="md-dock"
                onClick={() => void run("dock")}
              >
                <ExternalLink size={15} aria-hidden="true" /> 插回工作台
              </button>
            )}
          </header>
        )}
        {error && (
          <div role="alert" className="md-error">
            <span>{error}</span>
            {dirty && !linked && (
              <button
                type="button"
                aria-disabled={!!busy || undefined}
                aria-busy={busy === "saveAs" || undefined}
                onClick={() => void run("saveAs")}
              >
                另存副本
              </button>
            )}
          </div>
        )}
        <div
          className="mw-editor-surface"
          inert={busy === "open" || busy === "openFile" || busy === "new"}
        >
          <EditorSurface
            autoFocus
            minimal={Boolean(native)}
            toolbarHost={toolbarHost}
            key={revision}
            document={draft.current === doc.content ? doc : { ...doc, content: draft.current }}
            cursor={cursor.current}
            mode={mode}
            onModeChange={session ? undefined : lockLiveMode}
            onChange={changed}
          />
        </div>
      </main>
    </div>
  );
}
