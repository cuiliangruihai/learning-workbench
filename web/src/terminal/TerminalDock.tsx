import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { resolveDocumentTheme, subscribeDocumentTheme } from "@/tablet/documentTheme";
import { positionTerminal, type Placement } from "./ipc";
import "./dock.css";

// Serialize native view creation and placement, including a collapse during startup.
let placement = Promise.resolve();

function syncTheme() {
  void emitTo("terminal", "terminal-theme", resolveDocumentTheme());
}

export function TerminalDock({ open, onHide }: { open: boolean; onHide: () => void }) {
  const host = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<Placement>("right");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // A new child loads asynchronously and can miss events sent during creation.
    const ready = listen("terminal-ready", syncTheme);
    const stop = subscribeDocumentTheme(syncTheme);
    return () => {
      stop();
      void ready.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    const unsubscribe = listen<Placement | "hide">("terminal-layout", ({ payload }) => {
      if (payload === "hide") onHide();
      else if (payload === "right" || payload === "bottom" || payload === "full")
        setLayout(payload);
    });
    return () => {
      void unsubscribe.then((stop) => stop());
    };
  }, [onHide]);

  useEffect(() => {
    if (!open) return;
    const element = host.current!;
    let disposed = false;
    let visible = false;
    let revision = 0;
    const update = () => {
      const latest = ++revision;
      placement = placement.then(async () => {
        if (disposed || latest !== revision) return;
        const rect = element.getBoundingClientRect();
        const bounds =
          rect.width && rect.height
            ? {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              }
            : null;
        try {
          await positionTerminal(bounds, !!bounds && !visible);
          if (bounds && !visible) syncTheme();
          visible = !!bounds;
        } catch {
          if (!disposed) setFailed(true);
        }
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    update();
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      placement = placement.then(() => positionTerminal(null)).catch(() => {});
    };
  }, [attempt, open]);

  if (!open) return null;
  return (
    <aside className="terminal-dock" ref={host} aria-label="终端面板" data-layout={layout}>
      {failed && (
        <div role="alert">
          无法打开终端。
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          >
            重试
          </button>
          <button type="button" onClick={onHide}>
            收起
          </button>
        </div>
      )}
    </aside>
  );
}
