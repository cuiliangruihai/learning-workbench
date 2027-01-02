import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { NoteDocument } from "@/contracts/types";
import type { EditorMode } from "./EditorModeSwitch";
import type { EditorCursor } from "./EditorialEditor";

export type ToolSessionKind = "markdown" | "ink";

export interface MarkdownToolSessionPayload {
  doc: NoteDocument;
  text: string;
  mode: EditorMode;
  cursor: EditorCursor;
  dirty: boolean;
}

export interface InkToolSessionPayload {
  questionId?: string;
  bookKey?: string;
  document: unknown;
  activePageId?: string;
}

export interface ToolSessionSnapshot<
  T extends MarkdownToolSessionPayload | InkToolSessionPayload =
    MarkdownToolSessionPayload | InkToolSessionPayload,
> {
  sessionId: string;
  kind: ToolSessionKind;
  title?: string;
  revision: number;
  updatedAt: number;
  ownerId: string;
  payload: T;
}

export type SessionChannelMessage =
  | { type: "sync"; sessionId: string; senderId: string; snapshot: ToolSessionSnapshot }
  | { type: "dock"; sessionId: string; senderId: string; snapshot: ToolSessionSnapshot }
  | { type: "owner-gone"; sessionId: string; senderId: string }
  | { type: "ping"; sessionId: string; senderId: string }
  | { type: "pong"; sessionId: string; senderId: string };

const CHANNEL_NAME = "myworld-tool-session-v1";
const SESSION_SYNC_ENDPOINT = "/api/practice/sessions/sync";

export function createToolSessionId(prefix: ToolSessionKind = "markdown"): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return `${prefix}_${cryptoApi.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createClientSenderId(): string {
  return `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export interface ToolSessionChannel {
  post: (msg: SessionChannelMessage) => void;
  close: () => void;
}

export function openToolSessionChannel(
  sessionId: string,
  senderId: string,
  onMessage: (msg: SessionChannelMessage) => void,
): ToolSessionChannel {
  if (typeof BroadcastChannel === "undefined") {
    return { post: () => {}, close: () => {} };
  }
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as SessionChannelMessage | null;
      if (!data || typeof data !== "object") return;
      if (data.sessionId !== sessionId || data.senderId === senderId) return;
      onMessage(data);
    };
  } catch {
    channel = null;
  }
  return {
    post(msg) {
      try {
        channel?.postMessage(msg);
      } catch {
        // Channel may already be closed or unavailable in restricted sandboxes.
      }
    },
    close() {
      try {
        channel?.close();
      } catch {
        // Ignore close errors.
      }
      channel = null;
    },
  };
}

function parseTimestamp(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function normalizeRemoteSnapshot(raw: unknown, fallbackId: string): ToolSessionSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.session && typeof obj.session === "object" ? (obj.session as Record<string, unknown>) : obj;
  const payload =
    candidate.payload && typeof candidate.payload === "object"
      ? (candidate.payload as MarkdownToolSessionPayload | InkToolSessionPayload)
      : null;
  if (!payload) return null;
  const sessionId =
    typeof candidate.sessionId === "string" && candidate.sessionId
      ? candidate.sessionId
      : fallbackId;
  const kind: ToolSessionKind = candidate.kind === "ink" ? "ink" : "markdown";
  const title = typeof candidate.title === "string" ? candidate.title : undefined;
  const revision =
    typeof candidate.revision === "number" && Number.isFinite(candidate.revision)
      ? candidate.revision
      : 1;
  const updatedAt = parseTimestamp(candidate.updatedAt);
  const ownerId = typeof candidate.ownerId === "string" ? candidate.ownerId : "";
  return { sessionId, kind, title, revision, updatedAt, ownerId, payload };
}

export async function saveRemoteToolSession(
  snapshot: ToolSessionSnapshot,
  options?: { keepalive?: boolean; expectedRevision?: number },
): Promise<ToolSessionSnapshot | null> {
  if (!snapshot.sessionId) return null;
  try {
    const url = `${serviceOrigin}${SESSION_SYNC_ENDPOINT}?${new URLSearchParams({
      sessionId: snapshot.sessionId,
    })}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: snapshot.sessionId,
        kind: snapshot.kind,
        title: snapshot.title,
        payload: snapshot.payload,
        ...(typeof options?.expectedRevision === "number"
          ? { expectedRevision: options.expectedRevision }
          : {}),
      }),
      keepalive: options?.keepalive,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return normalizeRemoteSnapshot(data, snapshot.sessionId) ?? snapshot;
  } catch {
    return null;
  }
}

export async function loadRemoteToolSession(
  sessionId: string,
): Promise<ToolSessionSnapshot | null> {
  if (!sessionId) return null;
  try {
    const url = `${serviceOrigin}${SESSION_SYNC_ENDPOINT}?${new URLSearchParams({ sessionId })}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return normalizeRemoteSnapshot(data, sessionId);
  } catch {
    return null;
  }
}

export async function deleteRemoteToolSession(
  sessionId: string,
  options?: { keepalive?: boolean },
): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const url = `${serviceOrigin}${SESSION_SYNC_ENDPOINT}?${new URLSearchParams({ sessionId })}`;
    const res = await fetch(url, { method: "DELETE", keepalive: options?.keepalive });
    return res.ok;
  } catch {
    return false;
  }
}
