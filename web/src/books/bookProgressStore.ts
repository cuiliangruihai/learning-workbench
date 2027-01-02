import { serviceOrigin } from "@/contracts/serviceOrigin";

export interface BookProgressEntry {
  page: number;
  offsetRatio: number;
  numPages?: number;
  updatedAt: number;
}

export type BookProgressMap = Record<string, BookProgressEntry>;

const PROGRESS_STORAGE_KEY = "myworld:book-progress:v1";
const LEGACY_RECENT_KEY = "myworld:recent-books:v1";

function sanitizeEntry(raw: unknown): BookProgressEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<BookProgressEntry>;
  const page = Number(item.page);
  if (!Number.isInteger(page) || page < 1) return null;
  const ratioRaw = Number(item.offsetRatio);
  const offsetRatio = Number.isFinite(ratioRaw)
    ? Math.max(0, Math.min(1, Math.round(ratioRaw * 10000) / 10000))
    : 0;
  const numPagesRaw = Number(item.numPages);
  const numPages = Number.isInteger(numPagesRaw) && numPagesRaw >= page ? numPagesRaw : undefined;
  const updatedRaw = Number(item.updatedAt);
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw > 0 ? Math.trunc(updatedRaw) : 0;
  return numPages === undefined
    ? { page, offsetRatio, updatedAt }
    : { page, offsetRatio, numPages, updatedAt };
}

export function loadLocalBookProgress(): BookProgressMap {
  const result: BookProgressMap = {};
  try {
    const legacyRaw = localStorage.getItem(LEGACY_RECENT_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const path = (item as { path?: unknown }).path;
          const page = (item as { page?: unknown }).page;
          const openedAt = (item as { openedAt?: unknown }).openedAt;
          if (typeof path !== "string" || !path) continue;
          const entry = sanitizeEntry({ page, offsetRatio: 0, updatedAt: openedAt });
          if (entry) result[path] = entry;
        }
      }
    }
  } catch {
    // Ignore malformed legacy storage.
  }

  try {
    const raw = localStorage.getItem(PROGRESS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          const entry = sanitizeEntry(value);
          if (entry) result[key] = entry;
        }
      }
    }
  } catch {
    // Ignore storage errors.
  }
  return result;
}

export function saveLocalBookProgressMap(map: BookProgressMap): void {
  try {
    localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota or private-mode errors.
  }
}

export function mergeBookProgress(
  local: BookProgressMap,
  remote: BookProgressMap,
): BookProgressMap {
  const merged: BookProgressMap = { ...local };
  for (const [key, entry] of Object.entries(remote)) {
    const current = merged[key];
    if (!current || entry.updatedAt > current.updatedAt) {
      merged[key] = entry;
    } else if (
      entry.updatedAt === current.updatedAt &&
      current.numPages === undefined &&
      entry.numPages !== undefined
    ) {
      merged[key] = { ...current, numPages: entry.numPages };
    }
  }
  return merged;
}

export async function fetchRemoteBookProgress(): Promise<BookProgressMap | null> {
  try {
    const res = await fetch(`${serviceOrigin}/api/practice/books/progress`);
    if (!res.ok) return null;
    const payload = (await res.json()) as { progress?: unknown };
    if (!payload?.progress || typeof payload.progress !== "object") return null;
    const out: BookProgressMap = {};
    for (const [key, value] of Object.entries(payload.progress as Record<string, unknown>)) {
      const entry = sanitizeEntry(value);
      if (entry) out[key] = entry;
    }
    return out;
  } catch {
    return null;
  }
}

export function pushRemoteBookProgress(bookKey: string, entry: BookProgressEntry): void {
  if (!bookKey || bookKey.startsWith("local:")) return;
  try {
    void fetch(`${serviceOrigin}/api/practice/books/progress`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: bookKey, ...entry }),
      keepalive: true,
    }).catch(() => {
      // Offline or mock test environment; local copy stays intact.
    });
  } catch {
    // Ignore synchronous fetch stubs.
  }
}
