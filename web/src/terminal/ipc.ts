import { invoke } from "@tauri-apps/api/core";

export type Tool = "codex" | "agy" | "shell";
export type Placement = "right" | "bottom" | "full";
export type Bounds = { x: number; y: number; width: number; height: number };

export function positionTerminal(bounds: Bounds | null, focus = false) {
  return invoke<void>("terminal_panel", { bounds, focus });
}

// These calls are accepted only from the native terminal webview.
export const terminal = {
  directory: () => invoke<string>("terminal_directory"),
  start: (id: number, tool: Tool, directory: string, cols: number, rows: number) =>
    invoke<void>("terminal_start", { id, tool, directory, cols, rows }),
  read: (id: number) => invoke<ArrayBuffer>("terminal_read", { id }),
  write: (id: number, data: string) => invoke<void>("terminal_write", { id, data }),
  resize: (id: number, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { id, cols, rows }),
  close: (id: number) => invoke<void>("terminal_close", { id }),
};
