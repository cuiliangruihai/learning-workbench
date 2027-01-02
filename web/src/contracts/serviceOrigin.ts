import { invoke } from "@tauri-apps/api/core";

// The packaged macOS app reads project status from the local service.
// Configuration writes stay on the same origin as the Node service.
const DEFAULT_DESKTOP_ORIGIN = "http://127.0.0.1:5188";
const DEFAULT_DESKTOP_PORT = 5188;

function isTauriProtocol(): boolean {
  return typeof location !== "undefined" && location.protocol === "tauri:";
}

function hasTauriInternals(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export const serviceOrigin = isTauriProtocol() ? DEFAULT_DESKTOP_ORIGIN : "";

export interface DesktopServiceStatus {
  running: boolean;
  managed: boolean;
  origin: string;
  port: number;
  error: string | null;
}

export function getDesktopServiceStatus(): Promise<DesktopServiceStatus> {
  return invoke<DesktopServiceStatus>("get_service_status");
}

export function ensureDesktopServiceRunning(): Promise<DesktopServiceStatus> {
  return invoke<DesktopServiceStatus>("ensure_service_running");
}

let inFlightReady: Promise<DesktopServiceStatus> | null = null;

/**
 * Ensures the local workbench Node service is reachable when running inside the Tauri desktop app.
 * In regular browser mode, resolves immediately without invoking Tauri IPC.
 */
export function ensureDesktopServiceReady(): Promise<DesktopServiceStatus> {
  if (!isTauriProtocol() && !hasTauriInternals()) {
    const port =
      typeof location !== "undefined" && location.port
        ? Number(location.port)
        : DEFAULT_DESKTOP_PORT;
    return Promise.resolve({
      running: true,
      managed: false,
      origin: serviceOrigin,
      port: Number.isFinite(port) && port > 0 ? port : DEFAULT_DESKTOP_PORT,
      error: null,
    });
  }
  if (!inFlightReady) {
    inFlightReady = ensureDesktopServiceRunning().finally(() => {
      inFlightReady = null;
    });
  }
  return inFlightReady;
}
