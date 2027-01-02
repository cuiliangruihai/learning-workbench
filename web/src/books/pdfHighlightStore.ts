import { serviceOrigin } from "@/contracts/serviceOrigin";

export type PdfHighlightColor = "yellow" | "green" | "blue" | "pink";
export type PdfHighlightKind = "text" | "area";

export interface PdfHighlightRect {
  /** Normalized coordinates (0..1) relative to the rendered PDF page box. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlight {
  id: string;
  page: number;
  kind: PdfHighlightKind;
  color: PdfHighlightColor;
  rects: PdfHighlightRect[];
  text: string;
  createdAt: number;
}

export interface PdfHighlightColorSpec {
  id: PdfHighlightColor;
  label: string;
  dot: string;
  lightBg: string;
  darkBg: string;
}

export const PDF_HIGHLIGHT_COLORS: readonly PdfHighlightColorSpec[] = [
  {
    id: "yellow",
    label: "荧光黄",
    dot: "#F2C94C",
    lightBg: "rgba(255, 224, 71, 0.44)",
    darkBg: "rgba(245, 200, 66, 0.30)",
  },
  {
    id: "green",
    label: "荧光绿",
    dot: "#52C478",
    lightBg: "rgba(104, 219, 138, 0.40)",
    darkBg: "rgba(82, 196, 120, 0.28)",
  },
  {
    id: "blue",
    label: "荧光蓝",
    dot: "#4CA3F5",
    lightBg: "rgba(102, 184, 255, 0.38)",
    darkBg: "rgba(76, 163, 245, 0.28)",
  },
  {
    id: "pink",
    label: "荧光粉",
    dot: "#F279A8",
    lightBg: "rgba(255, 133, 181, 0.38)",
    darkBg: "rgba(242, 121, 168, 0.28)",
  },
];

export const PDF_HIGHLIGHT_COLOR_MAP: Readonly<Record<PdfHighlightColor, PdfHighlightColorSpec>> = {
  yellow: PDF_HIGHLIGHT_COLORS[0],
  green: PDF_HIGHLIGHT_COLORS[1],
  blue: PDF_HIGHLIGHT_COLORS[2],
  pink: PDF_HIGHLIGHT_COLORS[3],
};

const VALID_COLORS = new Set<string>(["yellow", "green", "blue", "pink"]);
const DB_NAME = "lw-pdf-highlights-v1";
const DB_STORE = "books";
const MAX_RECTS_PER_HIGHLIGHT = 200;
const MAX_TEXT_LENGTH = 500;
const HIGHLIGHTS_API = "/api/practice/books/highlights";
const MIGRATION_FLAG_PREFIX = "lw:pdf-hl-migrated:v1:";

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function isRemoteSyncable(bookKey: string): boolean {
  return Boolean(bookKey) && !bookKey.startsWith("local:");
}

function markMigrated(bookKey: string): void {
  try {
    localStorage.setItem(`${MIGRATION_FLAG_PREFIX}${bookKey}`, "1");
  } catch {
    // Ignore storage errors.
  }
}

function isMigrated(bookKey: string): boolean {
  try {
    return localStorage.getItem(`${MIGRATION_FLAG_PREFIX}${bookKey}`) === "1";
  } catch {
    return false;
  }
}

export function createHighlightId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return `hl_${cryptoApi.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  return `hl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Merges fragmented client rects on the same visual line into smooth fluorescent bands
 * and drops zero-area specks. All coordinates are clamped to `[0, 1]`.
 */
export function mergeHighlightRects(rects: readonly PdfHighlightRect[]): PdfHighlightRect[] {
  const cleaned: PdfHighlightRect[] = [];
  for (const r of rects) {
    if (
      !Number.isFinite(r.x) ||
      !Number.isFinite(r.y) ||
      !Number.isFinite(r.w) ||
      !Number.isFinite(r.h)
    ) {
      continue;
    }
    const left = clamp01(r.x);
    const top = clamp01(r.y);
    const right = clamp01(r.x + r.w);
    const bottom = clamp01(r.y + r.h);
    const w = right - left;
    const h = bottom - top;
    if (w < 0.0015 || h < 0.0015) continue;
    cleaned.push({ x: left, y: top, w, h });
  }
  if (cleaned.length <= 1) {
    return cleaned.map((r) => ({ x: round4(r.x), y: round4(r.y), w: round4(r.w), h: round4(r.h) }));
  }

  cleaned.sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: PdfHighlightRect[] = [cleaned[0]];

  for (let i = 1; i < cleaned.length; i += 1) {
    const cur = cleaned[i];
    const prev = merged[merged.length - 1];
    const overlapY = Math.min(prev.y + prev.h, cur.y + cur.h) - Math.max(prev.y, cur.y);
    const minH = Math.min(prev.h, cur.h);
    const sameLine = minH > 0 && overlapY >= minH * 0.5;
    const gapX = Math.max(cur.x - (prev.x + prev.w), prev.x - (cur.x + cur.w));
    if (sameLine && gapX <= 0.008) {
      const left = Math.min(prev.x, cur.x);
      const top = Math.min(prev.y, cur.y);
      const right = Math.max(prev.x + prev.w, cur.x + cur.w);
      const bottom = Math.max(prev.y + prev.h, cur.y + cur.h);
      prev.x = left;
      prev.y = top;
      prev.w = right - left;
      prev.h = bottom - top;
    } else {
      merged.push(cur);
    }
  }

  return merged
    .slice(0, MAX_RECTS_PER_HIGHLIGHT)
    .map((r) => ({ x: round4(r.x), y: round4(r.y), w: round4(r.w), h: round4(r.h) }));
}

export function sortHighlights(items: readonly PdfHighlight[]): PdfHighlight[] {
  return [...items].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const ay = a.rects[0]?.y ?? 0;
    const by = b.rects[0]?.y ?? 0;
    if (Math.abs(ay - by) > 0.003) return ay - by;
    const ax = a.rects[0]?.x ?? 0;
    const bx = b.rects[0]?.x ?? 0;
    return ax - bx || a.createdAt - b.createdAt;
  });
}

export function hitTestHighlights(
  items: readonly PdfHighlight[],
  nx: number,
  ny: number,
  padding = 0.003,
): PdfHighlight | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    for (const r of item.rects) {
      if (
        nx >= r.x - padding &&
        nx <= r.x + r.w + padding &&
        ny >= r.y - padding &&
        ny <= r.y + r.h + padding
      ) {
        return item;
      }
    }
  }
  return null;
}

function normalizeHighlight(raw: unknown): PdfHighlight | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const page = Number(obj.page);
  if (!Number.isInteger(page) || page < 1) return null;
  const color =
    typeof obj.color === "string" && VALID_COLORS.has(obj.color)
      ? (obj.color as PdfHighlightColor)
      : "yellow";
  const kind: PdfHighlightKind = obj.kind === "area" ? "area" : "text";
  if (!Array.isArray(obj.rects)) return null;
  const rects = mergeHighlightRects(obj.rects as PdfHighlightRect[]);
  if (rects.length === 0) return null;
  const id = typeof obj.id === "string" && obj.id ? obj.id : createHighlightId();
  const text = typeof obj.text === "string" ? obj.text.trim().slice(0, MAX_TEXT_LENGTH) : "";
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : Date.now();
  return { id, page, kind, color, rects, text, createdAt };
}

interface StoredHighlights {
  key: string;
  items: PdfHighlight[];
  savedAt: string;
}

const memoryStore = new Map<string, PdfHighlight[]>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let factory: IDBFactory | undefined;
    try {
      factory = globalThis.indexedDB;
    } catch {
      factory = undefined;
    }
    if (!factory) {
      resolve(null);
      return;
    }
    try {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  const db = await openDb();
  if (!db) return { ok: false };
  try {
    const tx = db.transaction(DB_STORE, mode);
    const value = await requestToPromise(run(tx.objectStore(DB_STORE)));
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

async function loadLocalPdfHighlights(bookKey: string): Promise<PdfHighlight[]> {
  const res = await withStore<StoredHighlights | undefined>(
    "readonly",
    (store) => store.get(bookKey) as IDBRequest<StoredHighlights | undefined>,
  );
  const rawList = res.ok ? res.value?.items : memoryStore.get(bookKey);
  if (!Array.isArray(rawList)) return [];
  return sortHighlights(
    rawList.map(normalizeHighlight).filter((item): item is PdfHighlight => item !== null),
  );
}

async function saveLocalPdfHighlights(
  bookKey: string,
  items: readonly PdfHighlight[],
): Promise<void> {
  if (items.length === 0) {
    memoryStore.delete(bookKey);
    await withStore("readwrite", (store) => store.delete(bookKey));
    return;
  }
  const snapshot = sortHighlights(items);
  const record: StoredHighlights = {
    key: bookKey,
    items: snapshot,
    savedAt: new Date().toISOString(),
  };
  const res = await withStore("readwrite", (store) => store.put(record));
  if (!res.ok) memoryStore.set(bookKey, snapshot);
}

async function fetchRemotePdfHighlights(
  bookKey: string,
): Promise<{ items: PdfHighlight[]; updatedAt: string | null; revision: number } | null> {
  if (!isRemoteSyncable(bookKey) || typeof fetch !== "function") return null;
  try {
    const url = `${serviceOrigin}${HIGHLIGHTS_API}?${new URLSearchParams({ bookKey })}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      items?: unknown;
      updatedAt?: unknown;
      revision?: unknown;
    } | null;
    if (!data || !Array.isArray(data.items)) return null;
    const items = sortHighlights(
      data.items.map(normalizeHighlight).filter((item): item is PdfHighlight => item !== null),
    );
    const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : null;
    const revision =
      typeof data.revision === "number" && Number.isFinite(data.revision) ? data.revision : 0;
    return { items, updatedAt, revision };
  } catch {
    return null;
  }
}

async function pushRemotePdfHighlights(
  bookKey: string,
  items: readonly PdfHighlight[],
  options?: { keepalive?: boolean },
): Promise<boolean> {
  if (!isRemoteSyncable(bookKey) || typeof fetch !== "function") return false;
  try {
    const url = `${serviceOrigin}${HIGHLIGHTS_API}?${new URLSearchParams({ bookKey })}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookKey,
        items: sortHighlights(items),
        updatedAt: new Date().toISOString(),
      }),
      keepalive: options?.keepalive,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function loadPdfHighlights(bookKey: string): Promise<PdfHighlight[]> {
  if (!bookKey) return [];
  const local = await loadLocalPdfHighlights(bookKey);
  const remote = await fetchRemotePdfHighlights(bookKey);
  if (!remote) return local;

  const isServerFresh = remote.revision === 0 && remote.updatedAt === null;
  if (isServerFresh && local.length > 0 && !isMigrated(bookKey)) {
    const pushed = await pushRemotePdfHighlights(bookKey, local);
    if (pushed) markMigrated(bookKey);
    return local;
  }

  // Server has authoritative state; refresh local cache.
  markMigrated(bookKey);
  await saveLocalPdfHighlights(bookKey, remote.items);
  return remote.items;
}

export async function savePdfHighlights(
  bookKey: string,
  items: readonly PdfHighlight[],
  options?: { keepalive?: boolean },
): Promise<void> {
  if (!bookKey) return;
  const snapshot = sortHighlights(items);
  await saveLocalPdfHighlights(bookKey, snapshot);
  const pushed = await pushRemotePdfHighlights(bookKey, snapshot, options);
  if (pushed) markMigrated(bookKey);
}

export function resetPdfHighlightsForTests(): void {
  dbPromise = null;
  memoryStore.clear();
}
