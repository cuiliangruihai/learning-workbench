import { useEffect, useRef, useState, type ComponentType } from "react";
import { ExternalLink, FilePlus, FolderOpen, PanelRightOpen, Save, SaveAll } from "lucide-react";
import { buildNoteRecord } from "@/contracts/noteRecord";
import type { NoteDocument } from "@/contracts/types";
import EditorSurface from "./EditorSurface";
import { EditorModeSwitch, type EditorMode } from "./EditorModeSwitch";
import { EditorFiles, type OpenedFile } from "./files";
import type { WindowSession } from "./windowSession";
import "./standalone.css";

function note({ name, content }: OpenedFile): NoteDocument {
  const meta = buildNoteRecord(name, content, Date.now());
  return { path: name, content, mtimeMs: meta.mtimeMs, size: meta.size, meta };
}

const blank = { name: "未命名.md", content: "" };
type Action = "openFile" | "new" | "open" | "save" | "saveAs" | "dock";
type Props = { session?: WindowSession | null; files?: EditorFiles };

export function StandaloneEditor({ session, files: injected }: Props) {
  const [files] = useState(() => injected ?? new EditorFiles());
  const [doc, setDoc] = useState(() => session?.doc ?? note(blank));
  const [mode, setMode] = useState<EditorMode>(session?.mode ?? "live");
  const [dirty, setDirty] = useState(session?.dirty ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Action | null>(null);
  const [revision, setRevision] = useState(0);
  const [docked, setDocked] = useState(false);
  const [Workspace, setWorkspace] = useState<ComponentType | null>(null);
  const cursor = useRef(session?.cursor ?? { path: "", anchor: 0, head: 0 });
  const draft = useRef(session?.text ?? doc.content);
  const dirtyRef = useRef(dirty);
  const pending = useRef(false);
  const returning = useRef(false);
  const parentAlive = () => Boolean(session?.connected && window.opener && !window.opener.closed);
  const [linked, setLinked] = useState(parentAlive);
  const native = files.native;

  function markDirty(value: boolean) {
    if (dirtyRef.current === value) return;
    dirtyRef.current = value;
    setDirty(value);
    if (session) session.dirty = value;
    void native?.postMessage({ action: "dirty", dirty: value });
  }
  function changed(content: string) {
    draft.current = content;
    if (session) session.text = content;
    markDirty(true);
  }
  function changeMode(next: EditorMode) {
    if (session) session.mode = next;
    setMode(next);
  }
  function replace(file: OpenedFile) {
    cursor.current = { path: "", anchor: 0, head: 0 };
    draft.current = file.content;
    setDoc(note(file));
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
    pending.current = true;
    setBusy(action);
    setError("");
    try {
      if (action === "dock") {
        if (parentAlive()) {
          release();
          return;
        }
        if (native) await native.postMessage({ action: docked ? "undock" : "dock" });
        else if (!Workspace && import.meta.env.MODE !== "markdown") {
          const { App } = await import("../App");
          setWorkspace(() => App);
        }
        setDocked(!docked);
      } else if (action === "open" || action === "openFile" || action === "new") {
        if (parentAlive()) return;
        if (dirtyRef.current && !window.confirm("放弃当前未保存的修改？")) return;
        if (action === "new") {
          await files.clear();
          replace(blank);
        } else {
          const file = await files.open(action);
          if (file) replace(file);
        }
      } else {
        const content = draft.current;
        let updated: NoteDocument;
        if (parentAlive()) {
          updated = await session!.save(content);
          session!.doc = updated;
        } else {
          const name = await files.save(doc.path.split("/").pop()!, content, action === "saveAs");
          if (!name) return;
          updated = note({ name, content });
        }
        cursor.current.path = updated.path;
        setDoc(updated);
        markDirty(content !== draft.current);
      }
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  const commands = useRef(run);
  commands.current = run;
  useEffect(() => {
    document.title = (dirty ? "• " : "") + doc.path + " · Markdown";
  }, [doc.path, dirty]);
  useEffect(() => {
    function command(e: KeyboardEvent) {
      if (!e.metaKey && !e.ctrlKey) return;
      if ((e.target as Element)?.closest?.(".md-workspace")) return;
      const key = e.key.toLowerCase();
      const action =
        key === "n"
          ? "new"
          : key === "o"
            ? "open"
            : key === "s"
              ? e.shiftKey
                ? "saveAs"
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
    function returnNote() {
      if (parentAlive()) session!.release();
    }
    function checkOwner() {
      if (!parentAlive()) setLinked(false);
    }
    function nativeAction(event: Event) {
      const action = (event as CustomEvent).detail;
      if (action === "undocked") setDocked(false);
      else if (action === "openFile" && native) void commands.current("openFile");
      else if (["save", "saveAs", "open", "new", "dock"].includes(action))
        void commands.current(action);
    }
    window.addEventListener("keydown", command, true);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", returnNote);
    window.addEventListener("focus", checkOwner);
    const timer = session ? window.setInterval(checkOwner, 750) : undefined;
    window.addEventListener("markdown-command", nativeAction);
    void native?.postMessage({ action: "ready" });
    return () => {
      window.removeEventListener("keydown", command, true);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", returnNote);
      window.removeEventListener("focus", checkOwner);
      window.clearInterval(timer);
      window.removeEventListener("markdown-command", nativeAction);
    };
  }, [native, session]);
  const actions = [
    ...(!linked
      ? ([
          ["new", "新建", FilePlus],
          ["open", "打开", FolderOpen],
        ] as const)
      : []),
    ["save", "保存", Save] as const,
    ...(!linked ? ([["saveAs", "另存为", SaveAll]] as const) : []),
  ];
  const moveLabel = linked ? "插回工作台" : docked ? "拔到独立窗口" : "插入工作台";
  return (
    <div className="md-layout">
      {Workspace && (
        <section className="md-workspace" hidden={!docked}>
          <Workspace />
        </section>
      )}
      <main className="mw-app md-tool">
        <header className="md-header">
          <div className="md-file">
            {actions.map(([action, text, Icon]) => (
              <button
                key={action}
                className="mw-icon-btn"
                disabled={!!busy}
                aria-label={text}
                title={text}
                onClick={() => void run(action)}
              >
                <Icon size={16} />
              </button>
            ))}
            <span className="md-filename" title={doc.path}>
              {doc.path.split("/").pop()}
            </span>
            {dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
          </div>
          <EditorModeSwitch mode={mode} onChange={changeMode} />
          <button disabled={!!busy} className="md-dock" onClick={() => void run("dock")}>
            {docked ? <ExternalLink size={15} /> : <PanelRightOpen size={15} />} {moveLabel}
          </button>
        </header>
        {error && (
          <div role="alert" className="md-error">
            {error}
          </div>
        )}
        <div
          className="mw-editor-surface"
          inert={busy === "open" || busy === "openFile" || busy === "new"}
        >
          <EditorSurface
            autoFocus
            key={revision}
            document={draft.current === doc.content ? doc : { ...doc, content: draft.current }}
            cursor={cursor.current}
            mode={mode}
            onModeChange={changeMode}
            onChange={changed}
          />
        </div>
      </main>
    </div>
  );
}
