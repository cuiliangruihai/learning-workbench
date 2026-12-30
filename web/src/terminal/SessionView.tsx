import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { terminal, type Tool } from "./ipc";
import "@xterm/xterm/css/xterm.css";

export type Session = { id: number; tool: Tool; directory: string; title: string };

export function SessionView({
  session,
  active,
  onRestart,
}: {
  session: Session;
  active: boolean;
  onRestart: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const emulator = useRef<Terminal | null>(null);
  const [status, setStatus] = useState("");

  useEffect(() => {
    const { id, tool, directory } = session;
    const element = host.current!;
    const term = new Terminal({
      fontFamily: '"Maple Mono NF CN", "MesloLGS Nerd Font Mono", Menlo, "SF Mono", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: "#191918",
        foreground: "#eeeeec",
        cursor: "#ffaf87",
        selectionBackground: "#484848",
      },
      linkHandler: { activate() {} },
    });
    emulator.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    fit.fit();
    let disposed = false;
    let live = false;
    const { cols, rows } = term;
    const started = terminal.start(id, tool, directory, cols, rows);
    let input = started;

    function close() {
      if (!live) return;
      live = false;
      void terminal.close(id).catch((err) => {
        if (!disposed) setStatus(String(err));
      });
    }

    function finish(message: string) {
      if (disposed) return;
      close();
      term.options.disableStdin = true;
      setStatus(message);
    }
    function fail(error: unknown) {
      finish(String(error));
    }
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    });
    observer.observe(element);
    term.onResize(({ cols, rows }) => {
      if (live) void terminal.resize(id, cols, rows).catch(fail);
    });
    term.onData((data) => {
      // Preserve keystroke order even when a paste is still being written.
      input = input
        .then(async () => {
          if (live) await terminal.write(id, data);
        })
        .catch(fail);
    });

    async function run() {
      await started;
      live = true;
      if (disposed) return close();
      if (cols !== term.cols || rows !== term.rows) await terminal.resize(id, term.cols, term.rows);
      while (live) {
        const bytes = new Uint8Array(await terminal.read(id));
        if (!live) return;
        if (!bytes.length) return finish("会话已结束");
        await new Promise<void>((resolve) => term.write(bytes, resolve));
      }
    }
    void run().catch(fail);
    return () => {
      disposed = true;
      close();
      observer.disconnect();
      term.dispose();
      emulator.current = null;
    };
  }, [session]);

  useEffect(() => {
    if (!active) return;
    const focus = () => emulator.current?.focus();
    focus();
    const unsubscribe = listen("terminal-focus", focus);
    return () => {
      void unsubscribe.then((stop) => stop());
    };
  }, [active]);

  return (
    <div className="terminal-session" hidden={!active} aria-label={session.title}>
      <div ref={host} className="terminal-screen" />
      {status && (
        <div className="terminal-status" role="status">
          <span>{status}</span>
          <button type="button" onClick={onRestart}>
            重新启动
          </button>
        </div>
      )}
    </div>
  );
}
