import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { subscribeDocumentTheme } from "@/tablet/documentTheme";
import { terminal, type Tool } from "./ipc";
import "@xterm/xterm/css/xterm.css";

export type Session = { id: number; tool: Tool; directory: string; title: string };

function terminalTheme(element: HTMLElement): ITheme {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const background = token("--background-primary");
  const foreground = token("--text-normal");
  return {
    background,
    foreground,
    cursor: token("--text-accent"),
    cursorAccent: background,
    selectionBackground: `rgba(${token("--interactive-accent-rgb")}, 0.26)`,
    selectionInactiveBackground: `rgba(${token("--interactive-accent-rgb")}, 0.13)`,
    selectionForeground: foreground,
    black: "#1f1e1b",
    red: token("--color-red"),
    green: token("--color-green"),
    yellow: token("--color-yellow"),
    blue: token("--color-blue"),
    magenta: `rgb(${token("--cb-indent-5")})`,
    cyan: `rgb(${token("--cb-indent-6")})`,
    white: "#eceae2",
    brightBlack: token("--text-muted"),
    brightRed: token("--terminal-red"),
    brightGreen: token("--terminal-green"),
    brightYellow: token("--terminal-yellow"),
    brightBlue: token("--terminal-blue"),
    brightMagenta: token("--terminal-magenta"),
    brightCyan: token("--terminal-cyan"),
    brightWhite: "#fdfcfa",
  };
}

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
      minimumContrastRatio: 4.5,
      theme: terminalTheme(element),
      linkHandler: { activate() {} },
    });
    emulator.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    const stopTheme = subscribeDocumentTheme(() => {
      term.options.theme = terminalTheme(element);
    });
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
        if (!bytes.length) return finish("会话已结束。");
        await new Promise<void>((resolve) => term.write(bytes, resolve));
      }
    }
    void run().catch(fail);
    return () => {
      disposed = true;
      close();
      stopTheme();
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
    <div className="terminal-session" role="region" hidden={!active} aria-label={session.title}>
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
