import {
  createInkPage,
  loadLocalInkDraft,
  saveLocalInkDraft,
  type InkDocumentV1,
  type InkStroke,
} from "@workbench/ink-kit";
import * as inkKit from "@workbench/ink-kit";
import { serviceOrigin } from "@/contracts/serviceOrigin";

const NOTES_SCOPE = "pdf-notes";
const SCRATCH_SCOPE = "pdf-scratch";
const PAGE_ID_PREFIX = "pdf-p-";
const ANNOTATIONS_API = "/api/practice/books/annotations";
const NOTES_MIGRATION_PREFIX = "lw:pdf-ink-migrated:v1:";
const SCRATCH_MIGRATION_PREFIX = "lw:pdf-scratch-migrated:v1:";

export type PdfAnnotationsMap = Record<number, InkStroke[]>;

interface OptionalBinaryCodec {
  encodeInkDocumentBase64Url?: (doc: InkDocumentV1) => string;
  decodeInkDocumentBase64Url?: (encoded: string) => InkDocumentV1 | null;
}

const binaryCodec = inkKit as unknown as OptionalBinaryCodec;

function isRemoteSyncable(bookKey: string): boolean {
  return Boolean(bookKey) && !bookKey.startsWith("local:");
}

function isMigrated(prefix: string, bookKey: string): boolean {
  try {
    return localStorage.getItem(`${prefix}${bookKey}`) === "1";
  } catch {
    return false;
  }
}

function markMigrated(prefix: string, bookKey: string): void {
  try {
    localStorage.setItem(`${prefix}${bookKey}`, "1");
  } catch {
    // Ignore storage errors.
  }
}

function docToAnnotationsMap(doc: InkDocumentV1 | null): PdfAnnotationsMap {
  if (!doc || !Array.isArray(doc.pages)) return {};
  const map: PdfAnnotationsMap = {};
  for (const page of doc.pages) {
    if (!page.id.startsWith(PAGE_ID_PREFIX)) continue;
    const pageNum = Number.parseInt(page.id.slice(PAGE_ID_PREFIX.length), 10);
    if (Number.isInteger(pageNum) && pageNum > 0 && page.strokes.length > 0) {
      map[pageNum] = page.strokes;
    }
  }
  return map;
}

function annotationsMapToDoc(
  annotations: PdfAnnotationsMap,
  baseSize: { w: number; h: number },
): InkDocumentV1 | null {
  const pageNums = Object.keys(annotations)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isInteger(n) && n > 0 && (annotations[n]?.length ?? 0) > 0)
    .sort((a, b) => a - b);

  if (pageNums.length === 0) return null;

  const pages = pageNums.map((num) => ({
    ...createInkPage("review", "blank", `p.${num}`, {
      width: Math.max(320, Math.round(baseSize.w || 595)),
      height: Math.max(320, Math.round(baseSize.h || 842)),
    }),
    id: `${PAGE_ID_PREFIX}${num}`,
    strokes: annotations[num] ?? [],
  }));

  return {
    version: 1,
    activePageId: pages[0].id,
    pages,
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeAnnotationsMap(raw: unknown): PdfAnnotationsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: PdfAnnotationsMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const pageNum = Number.parseInt(k, 10);
    if (Number.isInteger(pageNum) && pageNum > 0 && Array.isArray(v) && v.length > 0) {
      out[pageNum] = v as InkStroke[];
    }
  }
  return out;
}

async function fetchRemoteAnnotations(
  bookKey: string,
  scope: "notes" | "scratchpad",
): Promise<{
  annotations: PdfAnnotationsMap;
  baseSize: { w: number; h: number };
  scratchpad: InkDocumentV1 | null;
  updatedAt: string | null;
  revision: number;
} | null> {
  if (!isRemoteSyncable(bookKey) || typeof fetch !== "function") return null;
  try {
    const url = `${serviceOrigin}${ANNOTATIONS_API}?${new URLSearchParams({ bookKey, scope })}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return null;
    const hasExpectedShape =
      "revision" in data || "annotations" in data || "binaryData" in data || "scratchpad" in data;
    if (!hasExpectedShape) return null;

    const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : null;
    const revision =
      typeof data.revision === "number" && Number.isFinite(data.revision) ? data.revision : 0;
    const baseSizeRaw = data.baseSize as { w?: number; h?: number } | undefined;
    const baseSize = {
      w: typeof baseSizeRaw?.w === "number" && baseSizeRaw.w > 0 ? baseSizeRaw.w : 595,
      h: typeof baseSizeRaw?.h === "number" && baseSizeRaw.h > 0 ? baseSizeRaw.h : 842,
    };

    if (data.encoding === "binary-v1") {
      if (data.binaryData === null || data.binaryData === "") {
        return {
          annotations: sanitizeAnnotationsMap(data.annotations),
          baseSize,
          scratchpad:
            data.scratchpad && typeof data.scratchpad === "object"
              ? (data.scratchpad as InkDocumentV1)
              : null,
          updatedAt,
          revision,
        };
      }
      if (
        typeof data.binaryData !== "string" ||
        typeof binaryCodec.decodeInkDocumentBase64Url !== "function"
      ) {
        return null;
      }
      try {
        const decoded = binaryCodec.decodeInkDocumentBase64Url(data.binaryData);
        if (!decoded) return null;
        return {
          annotations: scope === "notes" ? docToAnnotationsMap(decoded) : {},
          baseSize,
          scratchpad: scope === "scratchpad" ? decoded : null,
          updatedAt,
          revision,
        };
      } catch {
        // Never fall through to empty annotations/scratchpad and wipe local IndexedDB.
        return null;
      }
    }

    const annotations = sanitizeAnnotationsMap(data.annotations);
    const scratchpad =
      data.scratchpad && typeof data.scratchpad === "object"
        ? (data.scratchpad as InkDocumentV1)
        : null;
    return { annotations, baseSize, scratchpad, updatedAt, revision };
  } catch {
    return null;
  }
}

async function pushRemoteNotes(
  bookKey: string,
  annotations: PdfAnnotationsMap,
  baseSize: { w: number; h: number },
  options?: { keepalive?: boolean },
): Promise<boolean> {
  if (!isRemoteSyncable(bookKey) || typeof fetch !== "function") return false;
  try {
    const doc = annotationsMapToDoc(annotations, baseSize);
    let body: Record<string, unknown> = {
      bookKey,
      scope: "notes",
      encoding: "json",
      annotations,
      baseSize,
    };
    if (doc && typeof binaryCodec.encodeInkDocumentBase64Url === "function") {
      try {
        const binaryData = binaryCodec.encodeInkDocumentBase64Url(doc);
        if (binaryData) {
          body = {
            bookKey,
            scope: "notes",
            encoding: "binary-v1",
            binaryData,
            annotations,
            baseSize,
          };
        }
      } catch {
        // Keep JSON payload if binary encoding throws.
      }
    }
    const url = `${serviceOrigin}${ANNOTATIONS_API}?${new URLSearchParams({
      bookKey,
      scope: "notes",
    })}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: options?.keepalive,
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function pushRemoteScratchpad(
  bookKey: string,
  doc: InkDocumentV1 | null,
  options?: { keepalive?: boolean },
): Promise<boolean> {
  if (!isRemoteSyncable(bookKey) || typeof fetch !== "function") return false;
  try {
    let body: Record<string, unknown> = {
      bookKey,
      scope: "scratchpad",
      encoding: "json",
      scratchpad: doc,
    };
    if (doc && typeof binaryCodec.encodeInkDocumentBase64Url === "function") {
      try {
        const binaryData = binaryCodec.encodeInkDocumentBase64Url(doc);
        if (binaryData) {
          body = {
            bookKey,
            scope: "scratchpad",
            encoding: "binary-v1",
            binaryData,
            scratchpad: doc,
          };
        }
      } catch {
        // Keep JSON payload if binary encoding fails.
      }
    }
    const url = `${serviceOrigin}${ANNOTATIONS_API}?${new URLSearchParams({
      bookKey,
      scope: "scratchpad",
    })}`;
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: options?.keepalive,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function loadPdfAnnotations(bookKey: string): Promise<PdfAnnotationsMap> {
  if (!bookKey) return {};
  const localDoc = await loadLocalInkDraft(NOTES_SCOPE, bookKey);
  const localMap = docToAnnotationsMap(localDoc);
  const remote = await fetchRemoteAnnotations(bookKey, "notes");
  if (!remote) return localMap;

  const isServerFresh = remote.revision === 0 && remote.updatedAt === null;
  const hasLocal = Object.keys(localMap).length > 0;
  if (isServerFresh && hasLocal && !isMigrated(NOTES_MIGRATION_PREFIX, bookKey)) {
    const firstPage = localDoc?.pages[0];
    const baseSize = { w: firstPage?.width ?? 595, h: firstPage?.height ?? 842 };
    const pushed = await pushRemoteNotes(bookKey, localMap, baseSize);
    if (pushed) markMigrated(NOTES_MIGRATION_PREFIX, bookKey);
    return localMap;
  }

  markMigrated(NOTES_MIGRATION_PREFIX, bookKey);
  const remoteDoc = annotationsMapToDoc(remote.annotations, remote.baseSize);
  await saveLocalInkDraft(NOTES_SCOPE, bookKey, remoteDoc);
  return remote.annotations;
}

export async function savePdfAnnotations(
  bookKey: string,
  annotations: PdfAnnotationsMap,
  baseSize: { w: number; h: number },
  options?: { keepalive?: boolean },
): Promise<void> {
  if (!bookKey) return;
  const doc = annotationsMapToDoc(annotations, baseSize);
  await saveLocalInkDraft(NOTES_SCOPE, bookKey, doc);
  const pushed = await pushRemoteNotes(bookKey, annotations, baseSize, options);
  if (pushed) markMigrated(NOTES_MIGRATION_PREFIX, bookKey);
}

export async function loadPdfScratchpad(bookKey: string): Promise<InkDocumentV1 | null> {
  if (!bookKey) return null;
  const local = await loadLocalInkDraft(SCRATCH_SCOPE, bookKey);
  const remote = await fetchRemoteAnnotations(bookKey, "scratchpad");
  if (!remote) return local;

  const isServerFresh = remote.revision === 0 && remote.updatedAt === null;
  if (isServerFresh && local && !isMigrated(SCRATCH_MIGRATION_PREFIX, bookKey)) {
    const pushed = await pushRemoteScratchpad(bookKey, local);
    if (pushed) markMigrated(SCRATCH_MIGRATION_PREFIX, bookKey);
    return local;
  }

  markMigrated(SCRATCH_MIGRATION_PREFIX, bookKey);
  await saveLocalInkDraft(SCRATCH_SCOPE, bookKey, remote.scratchpad);
  return remote.scratchpad;
}

export async function savePdfScratchpad(
  bookKey: string,
  doc: InkDocumentV1 | null,
  options?: { keepalive?: boolean },
): Promise<void> {
  if (!bookKey) return;
  await saveLocalInkDraft(SCRATCH_SCOPE, bookKey, doc);
  const pushed = await pushRemoteScratchpad(bookKey, doc, options);
  if (pushed) markMigrated(SCRATCH_MIGRATION_PREFIX, bookKey);
}
