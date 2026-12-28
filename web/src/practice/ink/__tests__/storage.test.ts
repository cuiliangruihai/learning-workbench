// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cloneInkDocument,
  computeStrokeBBox,
  countDocumentStrokes,
  createEmptyInkDocument,
  createInkPage,
  deleteLocalInkDraft,
  loadLocalInkDraft,
  normalizeInkDocument,
  resetInkStorageForTests,
  saveLocalInkDraft,
  type InkDocumentV1,
} from "../index";

function makeSampleDoc(): InkDocumentV1 {
  const page = createInkPage("scratch", "grid", "演草");
  page.strokes.push({
    id: "s_1",
    tool: "pen",
    color: "blue",
    width: 2.5,
    points: [10, 20, 0.6, 50, 25, 0.8],
    bbox: computeStrokeBBox([10, 20, 0.6, 50, 25, 0.8], 2.5),
    createdAt: 1700000000000,
  });
  return {
    version: 1,
    activePageId: page.id,
    pages: [page],
    updatedAt: "2026-12-27T00:00:00.000Z",
  };
}

describe("ink storage", () => {
  beforeEach(() => {
    resetInkStorageForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetInkStorageForTests();
  });

  it("creates, counts, clones, and validates InkDocumentV1 safely", () => {
    const empty = createEmptyInkDocument("ruled");
    expect(empty.version).toBe(1);
    expect(empty.pages).toHaveLength(1);
    expect(empty.pages[0].paper).toBe("ruled");
    expect(countDocumentStrokes(empty)).toBe(0);
    expect(countDocumentStrokes(null)).toBe(0);

    const doc = makeSampleDoc();
    expect(countDocumentStrokes(doc)).toBe(1);

    const cloned = cloneInkDocument(doc);
    cloned.pages[0].strokes.push({ ...doc.pages[0].strokes[0], id: "s_2" });
    expect(doc.pages[0].strokes).toHaveLength(1);

    expect(normalizeInkDocument(null)).toBeNull();
    expect(normalizeInkDocument({ version: 2, pages: [] })).toBeNull();
    expect(normalizeInkDocument({ version: 1, pages: [] })).toBeNull();

    const repaired = normalizeInkDocument({
      version: 1,
      activePageId: "missing",
      pages: [
        {
          id: "p1",
          role: "invalid-role",
          paper: "invalid-paper",
          strokes: [
            { tool: "pen", color: "accent", width: 3, points: [0, 0, 0.5, 10, 10, 0.7] },
            { points: "bad" },
          ],
        },
      ],
    });
    expect(repaired).not.toBeNull();
    expect(repaired!.activePageId).toBe("p1");
    expect(repaired!.pages[0].role).toBe("scratch");
    expect(repaired!.pages[0].paper).toBe("dot");
    expect(repaired!.pages[0].strokes).toHaveLength(1);
    expect(repaired!.pages[0].strokes[0].bbox).toEqual(
      computeStrokeBBox([0, 0, 0.5, 10, 10, 0.7], 3),
    );
  });

  it("falls back cleanly to in-memory storage when indexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const doc = makeSampleDoc();

    await saveLocalInkDraft("mock", "q-1", doc);
    const loaded = await loadLocalInkDraft("mock", "q-1");
    expect(loaded).not.toBeNull();
    expect(countDocumentStrokes(loaded)).toBe(1);
    expect(loaded!.pages[0].strokes[0].color).toBe("blue");

    // Scope isolation.
    expect(await loadLocalInkDraft("vault", "q-1")).toBeNull();

    await deleteLocalInkDraft("mock", "q-1");
    expect(await loadLocalInkDraft("mock", "q-1")).toBeNull();

    // Passing null deletes the draft.
    await saveLocalInkDraft("mock", "q-2", doc);
    await saveLocalInkDraft("mock", "q-2", null);
    expect(await loadLocalInkDraft("mock", "q-2")).toBeNull();
  });

  it("persists drafts through IndexedDB when available", async () => {
    const storeMap = new Map<string, unknown>();
    const makeReq = <T>(getValue: () => T): IDBRequest<T> => {
      const req = {
        result: undefined as unknown as T,
        error: null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
      };
      queueMicrotask(() => {
        req.result = getValue();
        req.onsuccess?.(new Event("success"));
      });
      return req as unknown as IDBRequest<T>;
    };

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: vi.fn(),
      transaction: () => ({
        objectStore: () => ({
          get: (key: string) => makeReq(() => storeMap.get(key)),
          put: (value: { key: string }) =>
            makeReq(() => {
              storeMap.set(value.key, value);
              return value.key;
            }),
          delete: (key: string) =>
            makeReq(() => {
              storeMap.delete(key);
              return undefined;
            }),
        }),
      }),
    };

    const fakeIndexedDb = {
      open: () => {
        const req = {
          result: fakeDb,
          error: null,
          onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
          onsuccess: null as ((ev: Event) => void) | null,
          onerror: null as ((ev: Event) => void) | null,
          onblocked: null as ((ev: Event) => void) | null,
        };
        queueMicrotask(() => {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
          req.onsuccess?.(new Event("success"));
        });
        return req;
      },
    };

    vi.stubGlobal("indexedDB", fakeIndexedDb);
    const doc = makeSampleDoc();
    await saveLocalInkDraft("vault", "q-idb", doc);
    expect(storeMap.has("vault::q-idb")).toBe(true);

    const loaded = await loadLocalInkDraft("vault", "q-idb");
    expect(loaded).not.toBeNull();
    expect(loaded!.pages[0].strokes[0].id).toBe("s_1");

    await deleteLocalInkDraft("vault", "q-idb");
    expect(await loadLocalInkDraft("vault", "q-idb")).toBeNull();
  });

  it("falls back to memory store when IndexedDB open fails", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        const req = {
          result: null,
          error: new Error("blocked"),
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null as ((ev: Event) => void) | null,
          onblocked: null,
        };
        queueMicrotask(() => req.onerror?.(new Event("error")));
        return req;
      },
    });
    const doc = makeSampleDoc();
    await saveLocalInkDraft("mock", "q-err", doc);
    const loaded = await loadLocalInkDraft("mock", "q-err");
    expect(countDocumentStrokes(loaded)).toBe(1);
  });
});
