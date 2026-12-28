import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyInkDocument,
  type InkDocumentV1,
  type InkEngine,
  type InkStroke,
} from "@/practice/ink";
import {
  shouldPreferServerDraft,
  useInkDraftPersistence,
  type InkDraftStoragePort,
} from "../components/useInkDraftPersistence";

function makeDoc(strokeIds: string[], updatedAt: string): InkDocumentV1 {
  const doc = createEmptyInkDocument("dot");
  doc.updatedAt = updatedAt;
  doc.pages[0].strokes = strokeIds.map<InkStroke>((id, idx) => ({
    id,
    tool: "pen",
    color: "ink",
    width: 3,
    points: [10 + idx * 10, 10, 0.5, 40, 40, 0.5],
    bbox: [10, 10, 40, 40],
    createdAt: idx + 1,
  }));
  return doc;
}

function makeFakeEngine() {
  const loaded: InkDocumentV1[] = [];
  const engine = {
    loadDocument: vi.fn((doc: InkDocumentV1) => {
      loaded.push(doc);
    }),
  } as unknown as InkEngine;
  return { engine, loaded };
}

describe("useInkDraftPersistence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reconciles server vs local drafts by timestamp and stroke presence", () => {
    const older = makeDoc(["s1"], "2026-12-28T10:00:00.000Z");
    const newer = makeDoc(["s2"], "2026-12-28T10:05:00.000Z");
    const empty = makeDoc([], "2026-12-28T10:05:00.000Z");

    expect(shouldPreferServerDraft(older, null)).toBe(true);
    expect(shouldPreferServerDraft(newer, older)).toBe(true);
    expect(shouldPreferServerDraft(older, newer)).toBe(false);
    expect(shouldPreferServerDraft(newer, empty)).toBe(true);
  });

  it("hydrates local draft immediately, prefers newer server draft, and caches server draft locally", async () => {
    const localDoc = makeDoc(["local-1"], "2026-12-28T10:00:00.000Z");
    const serverDoc = makeDoc(["server-1"], "2026-12-28T10:05:00.000Z");
    let resolveServer!: (v: { ok: true; document: InkDocumentV1 | null }) => void;

    const storage: InkDraftStoragePort = {
      loadLocal: vi.fn(async () => localDoc),
      saveLocal: vi.fn(async () => {}),
      deleteLocal: vi.fn(async () => {}),
      loadServer: vi.fn(
        () =>
          new Promise<{ ok: true; document: InkDocumentV1 | null }>((resolve) => {
            resolveServer = resolve;
          }),
      ),
      saveServer: vi.fn(async () => {}),
    };
    const { engine, loaded } = makeFakeEngine();
    const onHasInkChange = vi.fn();

    const { result } = renderHook(() =>
      useInkDraftPersistence({
        engine,
        source: "mock",
        questionId: "q1",
        defaultPaper: "dot",
        worldDims: { width: 1000, height: 600 },
        onHasInkChange,
        storage,
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(loaded.at(-1)).toBe(localDoc);
    expect(result.current.saveStatus).toBe("local");
    expect(onHasInkChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      resolveServer({ ok: true, document: serverDoc });
      await Promise.resolve();
    });
    expect(loaded.at(-1)).toBe(serverDoc);
    expect(result.current.saveStatus).toBe("saved");
    expect(storage.saveLocal).toHaveBeenCalledWith("mock", "q1", serverDoc);
  });

  it("debounces local (250ms) and server (1200ms) saves and flushes pending edits on unmount", async () => {
    const storage: InkDraftStoragePort = {
      loadLocal: vi.fn(async () => null),
      saveLocal: vi.fn(async () => {}),
      deleteLocal: vi.fn(async () => {}),
      loadServer: vi.fn(async () => ({ ok: true, document: null })),
      saveServer: vi.fn(async () => {}),
    };
    const { engine } = makeFakeEngine();
    const doc = makeDoc(["s1"], "2026-12-28T11:00:00.000Z");

    const { result, unmount } = renderHook(() =>
      useInkDraftPersistence({
        engine,
        source: "vault",
        questionId: "q2",
        defaultPaper: "dot",
        worldDims: { width: 1000, height: 600 },
        storage,
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.handleDocumentChange(doc);
    });
    expect(result.current.saveStatus).toBe("local");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(storage.saveLocal).toHaveBeenCalledWith("vault", "q2", doc);
    expect(storage.saveServer).not.toHaveBeenCalled();

    // Unmounting before 1200ms immediately flushes the pending server write
    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(storage.saveServer).toHaveBeenCalledWith("vault", "q2", doc);
  });

  it("does not overwrite user edits if a slow server load resolves after drawing starts", async () => {
    let resolveServer!: (v: { ok: true; document: InkDocumentV1 | null }) => void;
    const staleServerDoc = makeDoc(["stale"], "2026-12-28T12:00:00.000Z");
    const freshDoc = makeDoc(["fresh"], "2026-12-28T11:59:00.000Z");

    const storage: InkDraftStoragePort = {
      loadLocal: vi.fn(async () => null),
      saveLocal: vi.fn(async () => {}),
      deleteLocal: vi.fn(async () => {}),
      loadServer: vi.fn(
        () =>
          new Promise<{ ok: true; document: InkDocumentV1 | null }>((resolve) => {
            resolveServer = resolve;
          }),
      ),
      saveServer: vi.fn(async () => {}),
    };
    const { engine, loaded } = makeFakeEngine();

    const { result } = renderHook(() =>
      useInkDraftPersistence({
        engine,
        source: "mock",
        questionId: "q3",
        defaultPaper: "dot",
        worldDims: { width: 1000, height: 600 },
        storage,
      }),
    );

    act(() => {
      result.current.handleDocumentChange(freshDoc);
    });

    await act(async () => {
      resolveServer({ ok: true, document: staleServerDoc });
      await Promise.resolve();
    });

    // Only the initial blank load occurred; stale server doc was discarded
    expect(loaded).toHaveLength(1);
  });
});
