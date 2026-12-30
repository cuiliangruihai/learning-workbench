import { createRoot } from "react-dom/client";
import { applyTheme } from "@/design-system";
import { TerminalWorkspace } from "./TerminalWorkspace";

// Separate entry point. No analytics, note HTML or workbench keyboard listeners.
if ("__TAURI_INTERNALS__" in window) {
  applyTheme("system");
  createRoot(document.getElementById("root")!).render(<TerminalWorkspace />);
}
