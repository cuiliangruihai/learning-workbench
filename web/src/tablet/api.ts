import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { OtdStatus, TabletDriverPort, TabletLockAreaInput, TabletRestoreInput } from "./types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${serviceOrigin}${url}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || `请求失败 (${res.status})`), {
      status: res.status,
    });
  }
  return res.json() as Promise<T>;
}

/**
 * Production HTTP adapter for the local tablet mapping endpoints (`/api/practice/otd/*`).
 */
export const tabletApi: TabletDriverPort = {
  getStatus(refresh = false): Promise<OtdStatus> {
    return requestJson<OtdStatus>(`/api/practice/otd/status${refresh ? "?refresh=1" : ""}`);
  },

  lockArea(payload: TabletLockAreaInput): Promise<OtdStatus> {
    return requestJson<OtdStatus>("/api/practice/otd/lock", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  heartbeat(clientId: string): Promise<OtdStatus> {
    return requestJson<OtdStatus>("/api/practice/otd/heartbeat", {
      method: "POST",
      body: JSON.stringify({ clientId }),
    });
  },

  restore(payload: TabletRestoreInput = {}, keepalive = false): Promise<OtdStatus> {
    return requestJson<OtdStatus>("/api/practice/otd/restore", {
      method: "POST",
      body: JSON.stringify(payload),
      ...(keepalive ? { keepalive: true } : {}),
    });
  },

  restart(): Promise<OtdStatus> {
    return requestJson<OtdStatus>("/api/practice/otd/restart", {
      method: "POST",
      body: "{}",
    });
  },
};
