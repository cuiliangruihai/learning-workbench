import { useCallback, useRef, useState } from "react";

export interface ToastEntry {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
}

export function formatUiError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/[\u4e00-\u9fff]/.test(msg) && !/^请求失败\s*\(\d+\)$/.test(msg)) {
      return msg.replace(/^请(?=[\u4e00-\u9fff])/, "");
    }
  }
  console.warn("[Workbench]", err);
  return fallback;
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const toastSeq = useRef(1);

  const notify = useCallback((message: string, tone: ToastEntry["tone"] = "info") => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  return { toasts, notify };
}
