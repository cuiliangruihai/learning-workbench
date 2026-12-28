import { expect, it, vi } from "vitest";
import { MemoryBackendAdapter, WebFsAdapter } from "@/contracts/ipc";

async function openTestVault() {
  const source = { size: 11, lastModified: 101, text: async () => "Hello world" };
  const note = { kind: "file", getFile: vi.fn(async () => source) };
  const writer = { write: vi.fn(), close: vi.fn() };
  const backup = { getFile: async () => ({ size: 11 }), createWritable: async () => writer };
  const trash = {
    getDirectoryHandle: vi.fn(async () => trash),
    getFileHandle: vi.fn(async (_name: string, options?: { create: boolean }) => {
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      return backup;
    }),
  };
  const root = {
    name: "notes",
    async *entries() {
      yield ["note.md", note];
    },
    getDirectoryHandle: vi.fn(async () => trash),
    getFileHandle: vi.fn(async () => note),
    removeEntry: vi.fn(),
  };
  vi.stubGlobal("showDirectoryPicker", async () => root);
  const vault = new WebFsAdapter();
  await vault.openVault();
  return { vault, root, source, writer };
}
it("retains the original file bytes under .trash before removal", async () => {
  const { vault, root, source, writer } = await openTestVault();
  await vault.trashPath("note.md");
  expect(root.getDirectoryHandle).toHaveBeenCalledWith(".trash", { create: true });
  expect(writer.write).toHaveBeenCalledWith(source);
  expect(writer.close.mock.invocationCallOrder[0]).toBeLessThan(
    root.removeEntry.mock.invocationCallOrder[0],
  );
  expect(root.removeEntry).toHaveBeenCalledWith("note.md");
  expect(await vault.listNotes()).toHaveLength(0);
});
it("preserves the original after a failed copy and refuses name collisions", async () => {
  const { vault, root, writer } = await openTestVault();
  writer.close.mockRejectedValueOnce(new Error("quota"));
  await expect(vault.trashPath("note.md")).rejects.toThrow("quota");
  await expect(vault.createNote("", "note", "")).rejects.toThrow("同名文件");
  expect(root.removeEntry).not.toHaveBeenCalled();
  expect(await vault.listNotes()).toHaveLength(1);
});

it("reads Markdown in bounded batches while retaining traversal order across directories", async () => {
  let active = 0;
  let peak = 0;
  const file = (index: number) => ({
    kind: "file",
    async getFile() {
      active++;
      peak = Math.max(peak, active);
      return {
        lastModified: index,
        async text() {
          if (index === 0) await Promise.resolve();
          active--;
          return `# Note ${index}`;
        },
      };
    },
  });
  const ignored = { kind: "file", getFile: vi.fn() };
  const folder = {
    kind: "directory",
    async *entries() {
      for (let i = 1; i < 18; i++) yield [`${i}.md`, file(i)];
    },
  };
  vi.stubGlobal("showDirectoryPicker", async () => ({
    name: "notes",
    async *entries() {
      yield ["first.MD", file(0)];
      yield [".trash", folder];
      yield ["node_modules", folder];
      yield ["knowledge", folder];
      yield ["image.png", ignored];
    },
  }));

  const vault = new WebFsAdapter();
  expect(await vault.openVault()).toMatchObject({
    markdownFiles: 18,
    knowledgeFiles: 17,
    totalFiles: 20,
  });
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(8);
  expect(ignored.getFile).not.toHaveBeenCalled();
  expect((await vault.listNotes()).map((note) => note.mtimeMs)).toEqual(
    Array.from({ length: 18 }, (_, i) => i),
  );
});

it("retains the current vault and scratchpad if indexing another directory fails", async () => {
  const { vault } = await openTestVault();
  await vault.writeReviewScratch("draft");
  vi.stubGlobal("showDirectoryPicker", async () => ({
    name: "unreadable",
    async *entries() {
      yield [
        "bad.md",
        {
          kind: "file",
          getFile: async () => {
            throw new Error("denied");
          },
        },
      ];
    },
  }));
  await expect(vault.openVault()).rejects.toThrow("denied");
  expect(await vault.getVaultStats()).toMatchObject({ vaultRoot: "notes", markdownFiles: 1 });
  expect(await vault.readReviewScratch()).toBe("draft");
  expect((await vault.readNote("note.md")).content).toBe("Hello world");
});

it("discards a slow index when another vault has already been selected", async () => {
  const { vault, root, source } = await openTestVault();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const getFile = vi.fn(async () => {
    await pending;
    return source;
  });
  vi.stubGlobal(
    "showDirectoryPicker",
    vi
      .fn()
      .mockResolvedValueOnce({
        name: "slow",
        async *entries() {
          yield ["late.md", { kind: "file", getFile }];
        },
      })
      .mockResolvedValueOnce(root),
  );
  const slow = vault.openVault();
  await vi.waitFor(() => expect(getFile).toHaveBeenCalled());
  await vault.openVault();
  finish();
  await expect(slow).rejects.toMatchObject({ name: "AbortError" });
  expect((await vault.listNotes()).map((note) => note.path)).toEqual(["note.md"]);
});

it("counts direct entries including assets and empty folders without counting deeper files", async () => {
  const image = { kind: "file" };
  function folder(entries: Record<string, unknown>) {
    return {
      kind: "directory",
      async *entries() {
        yield* Object.entries(entries);
      },
    };
  }
  vi.stubGlobal("showDirectoryPicker", async () =>
    folder({
      notes: folder({
        "image.png": image,
        nested: folder({ "more.png": image, "extra.png": image }),
      }),
      notes2: folder({}),
      "photo.jpg": image,
    }),
  );
  const vault = new WebFsAdapter();
  await vault.openVault();
  expect(await vault.listFolder("")).toMatchObject([
    { name: "notes", childCount: 2 },
    { name: "notes2", childCount: 0 },
    { name: "photo.jpg", childCount: null },
  ]);
  expect(await vault.listFolder("notes/")).toMatchObject([
    { name: "image.png", childCount: null },
    { name: "nested", childCount: 2 },
  ]);
});

it("keeps recursive note counts in the memory vault after a move", async () => {
  const vault = new MemoryBackendAdapter({
    "a/nested/one.md": "",
    "a/two.md": "",
    "ab/three.md": "",
  });
  expect(await vault.listFolder("")).toMatchObject([
    { name: "a", childCount: 2 },
    { name: "ab", childCount: 1 },
  ]);
  await vault.movePath("a/two.md", "ab");
  expect(await vault.listFolder("")).toMatchObject([
    { name: "a", childCount: 1 },
    { name: "ab", childCount: 2 },
  ]);
});

it("ranks before limiting and keeps original casing in excerpts and matched properties", async () => {
  const vault = new MemoryBackendAdapter({
    "notes/other.md": "---\nTopic: Example\n---\nneedle",
    "notes/Needle.md": "---\nTopic: Example\n---\nfirst   NEEDLE\nlast",
    "elsewhere/Needle.md": "---\nTopic: Example\n---\nneedle",
    "notes/nested/Needle.md": "needle",
  });
  const query = { text: "Needle", properties: ["topic"], folderScope: "NOTES", limit: 1 };
  expect(await vault.searchVault(query)).toMatchObject([
    {
      path: "notes/Needle.md",
      score: 160,
      snippet: "--- Topic: Example --- first NEEDLE last",
      matchedProperties: ["Topic"],
    },
  ]);
  await vault.writeNote("notes/Needle.md", "new body");
  expect(await vault.searchVault(query)).toMatchObject([{ path: "notes/other.md", score: 15 }]);
  expect(await vault.searchVault({ text: "", sortBy: "name", limit: 1 })).toMatchObject([
    {
      path: "notes/Needle.md",
      snippet: "new body",
      matchedProperties: [],
      score: 1,
    },
  ]);
});

it("searches the latest file contents after a disk read or switching vaults", async () => {
  const { vault, source } = await openTestVault();
  expect(await vault.searchVault({ text: "HELLO" })).toMatchObject([{ snippet: "Hello world" }]);
  source.text = async () => "New CONTENT";
  await vault.readNote("note.md");
  expect(await vault.searchVault({ text: "hello" })).toEqual([]);
  expect(await vault.searchVault({ text: "content" })).toMatchObject([{ snippet: "New CONTENT" }]);

  vi.stubGlobal("showDirectoryPicker", async () => ({
    name: "another",
    async *entries() {
      const next = { ...source, text: async () => "Other text" };
      yield ["note.md", { kind: "file", getFile: async () => next }];
    },
  }));
  await vault.openVault();
  expect(await vault.searchVault({ text: "content" })).toEqual([]);
  expect(await vault.searchVault({ text: "OTHER" })).toMatchObject([{ snippet: "Other text" }]);
});
