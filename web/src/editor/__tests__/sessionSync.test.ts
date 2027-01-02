import { afterEach, describe, expect, it, vi } from "vitest";
import { buildNoteRecord } from "@/contracts/noteRecord";
import {
  createToolSessionId,
  deleteRemoteToolSession,
  loadRemoteToolSession,
  saveRemoteToolSession,
  type MarkdownToolSessionPayload,
  type ToolSessionSnapshot,
} from "../sessionSync";
import { parseEditorHash, restoreRemoteNoteSession } from "../windowSession";

describe("sessionSync & hybrid dockable session recovery", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses detach and session hashes accurately", () => {
    expect(parseEditorHash("#detach")).toEqual({ detached: true, sessionId: null });
    expect(parseEditorHash("#detach:markdown_abc123")).toEqual({
      detached: true,
      sessionId: "markdown_abc123",
    });
    expect(parseEditorHash("#session=ink_xyz")).toEqual({
      detached: false,
      sessionId: "ink_xyz",
    });
    expect(parseEditorHash("")).toEqual({ detached: false, sessionId: null });
  });

  it("saves, loads, and deletes tool sessions via /api/practice/sessions/sync", async () => {
    const id = createToolSessionId("markdown");
    const meta = buildNoteRecord("knowledge/test.md", "# Title", 100);
    const snapshot: ToolSessionSnapshot<MarkdownToolSessionPayload> = {
      sessionId: id,
      kind: "markdown",
      title: "test",
      revision: 1,
      updatedAt: 1000,
      ownerId: "cli_1",
      payload: {
        doc: { path: "knowledge/test.md", content: "# Title", mtimeMs: 100, size: 7, meta },
        text: "# Title\nDraft",
        mode: "source",
        cursor: { path: "knowledge/test.md", anchor: 3, head: 3 },
        dirty: true,
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/practice/sessions/sync") && init?.method === "PUT") {
        return Response.json({ ok: true, session: { ...snapshot, revision: 2 } });
      }
      if (url.includes("/api/practice/sessions/sync") && (!init?.method || init.method === "GET")) {
        return Response.json({ session: { ...snapshot, revision: 2 } });
      }
      if (url.includes("/api/practice/sessions/sync") && init?.method === "DELETE") {
        return Response.json({ ok: true, sessionId: id, deleted: true });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const saved = await saveRemoteToolSession(snapshot);
    expect(saved?.revision).toBe(2);

    const loaded = await loadRemoteToolSession(id);
    expect(loaded?.sessionId).toBe(id);
    expect((loaded?.payload as MarkdownToolSessionPayload).text).toBe("# Title\nDraft");

    const restored = await restoreRemoteNoteSession(id);
    expect(restored).not.toBeNull();
    expect(restored?.text).toBe("# Title\nDraft");
    expect(restored?.mode).toBe("source");
    expect(restored?.dirty).toBe(true);

    const updatedDoc = await restored!.save("# Saved");
    expect(updatedDoc.content).toBe("# Saved");
    expect(restored?.dirty).toBe(false);

    restored?.release();
    expect(await deleteRemoteToolSession(id)).toBe(true);
  });
});
