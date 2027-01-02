import { useEffect, useId, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { applyTheme, restoreFocus } from "@/design-system";
import {
  ArrowUpRight,
  ChevronDown,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Plus,
  SquareTerminal,
  X,
} from "lucide-react";
import { SessionView, type Session } from "./SessionView";
import { terminal, type Placement, type Tool } from "./ipc";
import "./terminal.css";

const names = { codex: "Codex", agy: "Antigravity", shell: "Shell" };
const hide = () => void emitTo("main", "terminal-layout", "hide");

export function TerminalWorkspace() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [directory, setDirectory] = useState("");
  const [error, setError] = useState("");
  const [layout, setLayout] = useState<Placement>("right");
  const previousLayout = useRef<Placement>("right");
  const counter = useRef(0);
  const activeTab = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const cwdInputRef = useRef<HTMLInputElement>(null);
  const cwdId = useId();
  const cwdErrorId = useId();
  const limitStatusId = useId();

  useEffect(() => {
    const themeListener = listen("terminal-theme", ({ payload }) => {
      if (payload === "light" || payload === "dark") applyTheme(payload);
    });
    void themeListener.then(() => emitTo("main", "terminal-ready"));
    void terminal.directory().then(setDirectory, (e) => {
      console.warn("[TerminalWorkspace] directory lookup failed:", e);
      setError("无法获取默认工作目录，手动输入路径后启动。");
    });
    function shortcut(e: KeyboardEvent) {
      if (e.ctrlKey && e.code === "Backquote" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) hide();
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => {
      window.removeEventListener("keydown", shortcut, true);
      void themeListener.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  function place(next: Placement) {
    if (layout !== "full") previousLayout.current = layout;
    setLayout(next);
    void emitTo("main", "terminal-layout", next);
    document
      .querySelector<HTMLTextAreaElement>(".terminal-session:not([hidden]) textarea")
      ?.focus();
  }

  function start(tool: Tool, replacing?: Session) {
    const cleanedDir = (replacing?.directory ?? directory).trim();
    if (!cleanedDir) {
      setError("输入工作目录后再启动。");
      cwdInputRef.current?.focus();
      return;
    }
    if (!replacing && sessions.length >= 8) {
      return;
    }
    setError("");
    const id = ++counter.current;
    const duplicate = sessions.some((s) => s.tool === tool);
    const title = replacing?.title ?? (duplicate ? names[tool] + " " + id : names[tool]);
    const session = { id, tool, title, directory: cleanedDir };
    setSessions(
      replacing ? sessions.map((s) => (s === replacing ? session : s)) : [...sessions, session],
    );
    setActive(id);
  }

  function close(id: number) {
    const index = sessions.findIndex((s) => s.id === id);
    const rest = sessions.filter((s) => s.id !== id);
    if (id === active) {
      setActive(rest[Math.min(index, rest.length - 1)]?.id ?? null);
    }
    setSessions(rest);
    window.requestAnimationFrame(() => {
      const tabButtons = [
        ...(tabsRef.current?.querySelectorAll<HTMLButtonElement>(
          ".terminal-tab button:first-child",
        ) ?? []),
      ];
      const nextBtn = tabButtons[Math.min(Math.max(0, index), tabButtons.length - 1)];
      restoreFocus(nextBtn, cwdInputRef.current);
    });
  }

  const bottom = layout === "bottom";
  const full = layout === "full";
  return (
    <main className="terminal-workspace" data-layout={layout}>
      <header>
        <div className="terminal-tabs" ref={tabsRef}>
          {!sessions.length && (
            <span className="terminal-label">
              <SquareTerminal size={16} />
              终端
            </span>
          )}
          {sessions.map((s) => (
            <div key={s.id} className="terminal-tab" data-active={active === s.id}>
              <button
                type="button"
                ref={active === s.id ? activeTab : undefined}
                aria-pressed={active === s.id}
                title={s.directory}
                onClick={() => setActive(s.id)}
              >
                {s.title}
              </button>
              <button
                type="button"
                aria-label={"结束 " + s.title}
                title="结束会话"
                onClick={() => close(s.id)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
        {!!sessions.length && (
          <button
            type="button"
            title="新建终端"
            aria-label="新建终端"
            onClick={() => setActive(null)}
          >
            <Plus size={16} />
          </button>
        )}
        <div className="terminal-actions">
          {!full && (
            <button
              type="button"
              title={bottom ? "移到右侧" : "移到底部"}
              aria-label={bottom ? "移到右侧" : "移到底部"}
              onClick={() => place(bottom ? "right" : "bottom")}
            >
              {bottom ? <PanelRight size={15} /> : <PanelBottom size={15} />}
            </button>
          )}
          <button
            type="button"
            title={full ? "还原分栏" : "展开终端"}
            aria-label={full ? "还原分栏" : "展开终端"}
            onClick={() => place(full ? previousLayout.current : "full")}
          >
            {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button type="button" title="收起终端" aria-label="收起终端" onClick={hide}>
            <ChevronDown size={17} />
          </button>
        </div>
      </header>
      {active === null && (
        <section className="terminal-launcher">
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              start("shell");
            }}
          >
            <label htmlFor={cwdId}>
              <FolderOpen size={15} aria-hidden="true" />
              工作目录
            </label>
            <input
              ref={cwdInputRef}
              id={cwdId}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={
                sessions.length >= 8 ? `${cwdErrorId} ${limitStatusId}` : cwdErrorId
              }
              value={directory}
              onBlur={() => {
                if (!directory.trim()) setError("输入工作目录后再启动。");
              }}
              onChange={(event) => {
                const next = event.target.value;
                setDirectory(next);
                if (error && next.trim()) setError("");
              }}
            />
            <span
              id={cwdErrorId}
              className={`wb-field-feedback${error ? " is-error" : ""}`}
              role={error ? "alert" : undefined}
            >
              {error}
            </span>
            <div className="terminal-tools">
              {(["codex", "agy", "shell"] as const).map((tool) => (
                <button
                  type="button"
                  key={tool}
                  onClick={() => start(tool)}
                  aria-disabled={sessions.length >= 8 || undefined}
                >
                  {names[tool]} <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
            <span
              id={limitStatusId}
              className="wb-field-feedback"
              role={sessions.length >= 8 ? "status" : undefined}
            >
              {sessions.length >= 8 ? "已达 8 个会话上限，先结束一个会话再新建。" : ""}
            </span>
          </form>
        </section>
      )}
      {sessions.map((s) => (
        <SessionView
          key={s.id}
          session={s}
          active={s.id === active}
          onRestart={() => start(s.tool, s)}
        />
      ))}
    </main>
  );
}
