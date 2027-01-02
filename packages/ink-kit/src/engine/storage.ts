import { computeStrokeBBox, createInkId } from './geometry';
import { computeImageBBox, isSafeImageDataUrl } from './image';
import { computeTextBBox, DEFAULT_TEXT_FONT_SIZE } from './text';
import type {
  InkColorRole,
  InkDocumentV1,
  InkImageItem,
  InkPage,
  InkPageRole,
  InkPaperTemplate,
  InkStroke,
  InkTextItem,
} from './types';

export const INK_DB_NAME = 'lw-practice-ink-v1';
export const INK_DB_STORE = 'drafts';
export const DEFAULT_PAGE_WIDTH = 1600;
export const DEFAULT_PAGE_HEIGHT = 1400;
export const TABLET_WIDTH_MM = 160;
export const TABLET_HEIGHT_MM = 100;
export const TABLET_ASPECT_RATIO = TABLET_WIDTH_MM / TABLET_HEIGHT_MM;
export const TABLET_PAGE_WIDTH = 1600;
export const TABLET_PAGE_HEIGHT = 1000;

const PAGE_ROLES: readonly InkPageRole[] = ['scratch', 'solution', 'review'];
const PAPERS: readonly InkPaperTemplate[] = ['dot', 'grid', 'ruled', 'blank'];
const COLORS: readonly InkColorRole[] = ['ink', 'blue', 'accent', 'highlight'];

export const DEFAULT_PAGE_LABELS: Readonly<Record<InkPageRole, string>> = {
  scratch: '演草',
  solution: '过程',
  review: '复盘',
};

/* ------------------------------------------------------------------ */
/* Document helpers                                                    */
/* ------------------------------------------------------------------ */

export function createInkPage(
  role: InkPageRole = 'scratch',
  paper: InkPaperTemplate = 'dot',
  label: string = DEFAULT_PAGE_LABELS[role],
  dims?: { width?: number; height?: number },
): InkPage {
  return {
    id: createInkId('p'),
    role,
    label,
    paper,
    width: Math.max(320, dims?.width ?? DEFAULT_PAGE_WIDTH),
    height: Math.max(320, dims?.height ?? DEFAULT_PAGE_HEIGHT),
    strokes: [],
  };
}

export function createEmptyInkDocument(
  defaultPaper: InkPaperTemplate = 'dot',
  dims?: { width?: number; height?: number },
): InkDocumentV1 {
  const page = createInkPage(
    'scratch',
    defaultPaper,
    DEFAULT_PAGE_LABELS.scratch,
    dims,
  );
  return {
    version: 1,
    activePageId: page.id,
    pages: [page],
    updatedAt: new Date().toISOString(),
  };
}

export function countDocumentStrokes(doc: InkDocumentV1 | null): number {
  if (!doc) return 0;
  let total = 0;
  for (const page of doc.pages) total += page.strokes.length;
  return total;
}

export function countDocumentTexts(doc: InkDocumentV1 | null): number {
  if (!doc) return 0;
  let total = 0;
  for (const page of doc.pages) total += page.texts?.length ?? 0;
  return total;
}

export function countDocumentImages(doc: InkDocumentV1 | null): number {
  if (!doc) return 0;
  let total = 0;
  for (const page of doc.pages) total += page.images?.length ?? 0;
  return total;
}

/** Shallow structural copy: pages and item arrays are new, immutable items are shared. */
export function cloneInkDocument(doc: InkDocumentV1): InkDocumentV1 {
  return {
    version: 1,
    activePageId: doc.activePageId,
    pages: doc.pages.map((page) => ({
      ...page,
      strokes: page.strokes.slice(),
      ...(page.texts && page.texts.length > 0
        ? { texts: page.texts.slice() }
        : {}),
      ...(page.images && page.images.length > 0
        ? { images: page.images.slice() }
        : {}),
    })),
    updatedAt: doc.updatedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeStroke(value: unknown): InkStroke | null {
  if (!isRecord(value) || !Array.isArray(value.points)) return null;
  const points = value.points.filter((n): n is number => typeof n === 'number');
  if (points.length < 3 || points.length !== value.points.length) return null;
  const usable = points.slice(0, points.length - (points.length % 3));
  if (!usable.every(Number.isFinite)) return null;
  const tool = value.tool === 'highlighter' ? 'highlighter' : 'pen';
  const width = Math.max(0.2, finiteOr(value.width, 2.4));
  const color = COLORS.includes(value.color as InkColorRole)
    ? (value.color as InkColorRole)
    : 'ink';
  const bbox =
    Array.isArray(value.bbox) &&
    value.bbox.length === 4 &&
    value.bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? (value.bbox as [number, number, number, number])
      : computeStrokeBBox(usable, width);
  return {
    id: typeof value.id === 'string' && value.id ? value.id : createInkId('s'),
    tool,
    color,
    width,
    points: usable,
    bbox,
    createdAt: finiteOr(value.createdAt, Date.now()),
  };
}

function normalizeTextItem(value: unknown): InkTextItem | null {
  if (!isRecord(value) || typeof value.text !== 'string') return null;
  if (value.text.length === 0) return null;
  const x = finiteOr(value.x, NaN);
  const y = finiteOr(value.y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const fontSize = Math.max(
    10,
    Math.min(96, finiteOr(value.fontSize, DEFAULT_TEXT_FONT_SIZE)),
  );
  const maxWidth = Math.max(fontSize * 3, finiteOr(value.maxWidth, 480));
  const rawColor = COLORS.includes(value.color as InkColorRole)
    ? (value.color as InkColorRole)
    : 'ink';
  const color: InkColorRole = rawColor === 'highlight' ? 'ink' : rawColor;
  const bbox =
    Array.isArray(value.bbox) &&
    value.bbox.length === 4 &&
    value.bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? (value.bbox as [number, number, number, number])
      : computeTextBBox(x, y, value.text, fontSize, maxWidth);
  return {
    id: typeof value.id === 'string' && value.id ? value.id : createInkId('t'),
    text: value.text,
    x,
    y,
    fontSize,
    maxWidth,
    color,
    bbox,
    createdAt: finiteOr(value.createdAt, Date.now()),
  };
}

function normalizeImageItem(value: unknown): InkImageItem | null {
  if (!isRecord(value) || !isSafeImageDataUrl(value.src)) return null;
  const x = finiteOr(value.x, NaN);
  const y = finiteOr(value.y, NaN);
  const width = finiteOr(value.width, NaN);
  const height = finiteOr(value.height, NaN);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const naturalWidth = Math.max(
    1,
    Math.round(finiteOr(value.naturalWidth, width)),
  );
  const naturalHeight = Math.max(
    1,
    Math.round(finiteOr(value.naturalHeight, height)),
  );
  const bbox =
    Array.isArray(value.bbox) &&
    value.bbox.length === 4 &&
    value.bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? (value.bbox as [number, number, number, number])
      : computeImageBBox(x, y, width, height);
  return {
    id:
      typeof value.id === 'string' && value.id ? value.id : createInkId('img'),
    src: value.src,
    x,
    y,
    width,
    height,
    naturalWidth,
    naturalHeight,
    bbox,
    createdAt: finiteOr(value.createdAt, Date.now()),
  };
}

function normalizePage(value: unknown): InkPage | null {
  if (!isRecord(value)) return null;
  const role = PAGE_ROLES.includes(value.role as InkPageRole)
    ? (value.role as InkPageRole)
    : 'scratch';
  const strokes = Array.isArray(value.strokes)
    ? value.strokes
        .map(normalizeStroke)
        .filter((s): s is InkStroke => s !== null)
    : [];
  const texts = Array.isArray(value.texts)
    ? value.texts
        .map(normalizeTextItem)
        .filter((t): t is InkTextItem => t !== null)
    : [];
  const images = Array.isArray(value.images)
    ? value.images
        .map(normalizeImageItem)
        .filter((img): img is InkImageItem => img !== null)
    : [];
  return {
    id: typeof value.id === 'string' && value.id ? value.id : createInkId('p'),
    role,
    label:
      typeof value.label === 'string' && value.label
        ? value.label
        : DEFAULT_PAGE_LABELS[role],
    paper: PAPERS.includes(value.paper as InkPaperTemplate)
      ? (value.paper as InkPaperTemplate)
      : 'dot',
    width: Math.max(320, finiteOr(value.width, DEFAULT_PAGE_WIDTH)),
    height: Math.max(400, finiteOr(value.height, DEFAULT_PAGE_HEIGHT)),
    strokes,
    ...(texts.length > 0 ? { texts } : {}),
    ...(images.length > 0 ? { images } : {}),
  };
}

/** Validate untrusted JSON (server sidecar, IndexedDB) into a well-formed document, or null. */
export function normalizeInkDocument(value: unknown): InkDocumentV1 | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.pages))
    return null;
  const pages = value.pages
    .map(normalizePage)
    .filter((p): p is InkPage => p !== null);
  if (pages.length === 0) return null;
  const activePageId =
    typeof value.activePageId === 'string' &&
    pages.some((p) => p.id === value.activePageId)
      ? value.activePageId
      : pages[0].id;
  return {
    version: 1,
    activePageId,
    pages,
    updatedAt:
      typeof value.updatedAt === 'string'
        ? value.updatedAt
        : new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* IndexedDB draft store with in-memory fallback                        */
/* ------------------------------------------------------------------ */

interface StoredDraft {
  key: string;
  document: InkDocumentV1;
  savedAt: string;
}

const memoryStore = new Map<string, InkDocumentV1>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

export function inkDraftKey(scope: string, questionId: string): string {
  return `${scope}::${questionId}`;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed'));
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
      const request = factory.open(INK_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(INK_DB_STORE)) {
          db.createObjectStore(INK_DB_STORE, { keyPath: 'key' });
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
    const tx = db.transaction(INK_DB_STORE, mode);
    const value = await requestToPromise(run(tx.objectStore(INK_DB_STORE)));
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

export async function loadLocalInkDraft(
  scope: string,
  questionId: string,
): Promise<InkDocumentV1 | null> {
  const key = inkDraftKey(scope, questionId);
  const result = await withStore<StoredDraft | undefined>(
    'readonly',
    (store) => store.get(key) as IDBRequest<StoredDraft | undefined>,
  );
  if (result.ok)
    return result.value ? normalizeInkDocument(result.value.document) : null;
  const mem = memoryStore.get(key);
  return mem ? cloneInkDocument(mem) : null;
}

/** Save (or delete when `doc` is null / empty) a local hot draft. Never throws. */
export async function saveLocalInkDraft(
  scope: string,
  questionId: string,
  doc: InkDocumentV1 | null,
): Promise<void> {
  if (!doc) {
    await deleteLocalInkDraft(scope, questionId);
    return;
  }
  const key = inkDraftKey(scope, questionId);
  const snapshot = cloneInkDocument(doc);
  const record: StoredDraft = {
    key,
    document: snapshot,
    savedAt: new Date().toISOString(),
  };
  const result = await withStore('readwrite', (store) => store.put(record));
  if (!result.ok) memoryStore.set(key, snapshot);
}

export async function deleteLocalInkDraft(
  scope: string,
  questionId: string,
): Promise<void> {
  const key = inkDraftKey(scope, questionId);
  memoryStore.delete(key);
  await withStore('readwrite', (store) => store.delete(key));
}

/** Test hook: forget the cached database handle and the in-memory fallback. */
export function resetInkStorageForTests(): void {
  dbPromise = null;
  memoryStore.clear();
}
