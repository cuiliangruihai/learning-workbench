// @vitest-environment node
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { TauriAdapter } from "@/contracts/ipc";
import {
  ensureDesktopServiceReady,
  ensureDesktopServiceRunning,
  getDesktopServiceStatus,
} from "@/contracts/serviceOrigin";
import { positionTerminal, terminal } from "@/terminal/ipc";
import commands from "./desktop-commands.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const desktop = new TauriAdapter();
const calls = {
  terminal_panel: () => positionTerminal({ x: 700, y: 0, width: 600, height: 800 }, true),
  terminal_directory: () => terminal.directory(),
  terminal_start: () => terminal.start(1, "shell", "$TEMP_VAULT", 80, 24),
  terminal_write: () => terminal.write(1, "echo 你好\r"),
  terminal_read: () => terminal.read(1),
  terminal_resize: () => terminal.resize(1, 100, 30),
  terminal_close: () => terminal.close(1),
  get_service_status: () => getDesktopServiceStatus(),
  ensure_service_running: () => ensureDesktopServiceRunning(),
  get_default_vault_path: () => desktop.getDefaultVaultPath(),
  open_vault: () => desktop.openVault("$TEMP_VAULT"),
  get_vault_stats: () => desktop.getVaultStats(),
  create_note: () => desktop.createNote("check", "draft", "初稿"),
  write_note: () => desktop.writeNote("check/draft.md", commands.write_note.content),
  read_note: () => desktop.readNote("check/draft.md"),
  list_all_notes: () => desktop.listNotes(),
  list_folder: () => desktop.listFolder("check"),
  search_notes: () => desktop.searchVault({ text: "apple", limit: 5 }),
  get_all_properties: () => desktop.getAllProperties(),
  get_backlinks: () => desktop.getBacklinks("check/draft.md"),
  resolve_asset: () => desktop.resolveAssetUrl("apple.svg", "check/draft.md"),
  list_review_decks: () => desktop.listReviewDecks(),
  get_review_queue: () => desktop.getReviewQueue("#flashcards/words"),
  parse_note_cards: () =>
    desktop.parseNoteCards("check/draft.md", commands.parse_note_cards.contentOverride),
  rate_flashcard: () => desktop.rateFlashcard({ ...commands.rate_flashcard.input, rating: 3 }),
  undo_last_rating: () => desktop.undoLastRating(),
  update_review_settings: () => desktop.updateReviewSettings({ showIntervals: true }),
  write_review_scratch: () => desktop.writeReviewScratch("第一步"),
  read_review_scratch: () => desktop.readReviewScratch(),
  create_learning_attempt: () =>
    desktop.createLearningAttempt(commands.create_learning_attempt.input),
  rename_path: () => desktop.renamePath("check/draft.md", "check/final.md"),
  move_path: () => desktop.movePath("check/final.md", "knowledge"),
  trash_path: () => desktop.trashPath("../外部笔记.md"),
} satisfies Record<keyof typeof commands, () => Promise<unknown>>;

it("桌面命令失败时保留 Rust 返回的错误文本", async () => {
  const error = "path escapes vault root: ../外部笔记.md";
  vi.mocked(invoke).mockRejectedValueOnce(error);
  await expect(calls.trash_path()).rejects.toBe(error);
});

it("批量变更期间合并重复的全库读取，最后一次读取包含排队期间的更新", async () => {
  const spy = vi.mocked(invoke).mockClear();
  const adapter = new TauriAdapter();
  spy.mockResolvedValue(1);
  try {
    const metadata = () =>
      Promise.all([adapter.getVaultStats(), adapter.listNotes(), adapter.getAllProperties()]);
    const first = metadata();
    const burst = Array.from({ length: 99 }, metadata);
    expect(spy).toHaveBeenCalledTimes(3);
    spy.mockResolvedValue(2);
    expect(await first).toEqual([1, 1, 1]);
    expect(await Promise.all(burst)).toEqual(Array(99).fill([2, 2, 2]));
    expect(spy).toHaveBeenCalledTimes(6);
    spy.mockResolvedValue(3);
    expect(await metadata()).toEqual([3, 3, 3]);
  } finally {
    spy.mockReset();
  }
});

it("前一次笔记列表读取失败也会执行排队的请求，不缓存失败", async () => {
  const adapter = new TauriAdapter();
  const spy = vi
    .mocked(invoke)
    .mockClear()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValueOnce([{ path: "updated.md" }]);
  const first = adapter.listNotes();
  const next = adapter.listNotes();
  await expect(first).rejects.toThrow("busy");
  await expect(next).resolves.toEqual([{ path: "updated.md" }]);
  expect(spy).toHaveBeenCalledTimes(2);
});

for (const [name, call] of Object.entries(calls)) {
  it(`桌面命令 ${name} 与 Rust 共用同一请求`, async () => {
    const spy = vi.mocked(invoke).mockClear();
    await call();
    expect(spy).toHaveBeenCalledTimes(1);
    const [command, args = {}] = spy.mock.calls[0];
    expect(command).toBe(name);
    expect(args).toStrictEqual(commands[name as keyof typeof commands]);
  });
}

it("非桌面环境调用 ensureDesktopServiceReady 时直接返回就绪且不触发 IPC", async () => {
  const spy = vi.mocked(invoke).mockClear();
  const status = await ensureDesktopServiceReady();
  expect(status.running).toBe(true);
  expect(status.managed).toBe(false);
  expect(status.error).toBeNull();
  expect(spy).not.toHaveBeenCalled();
});

it("桌面运行时调用 ensureDesktopServiceReady 合并并发请求并触发 ensure_service_running", async () => {
  const prevWindow = globalThis.window;
  const spy = vi.mocked(invoke).mockClear();
  const ready = {
    running: true,
    managed: true,
    origin: "http://127.0.0.1:5188",
    port: 5188,
    error: null,
  };
  spy.mockResolvedValueOnce(ready);
  (globalThis as unknown as { window?: Record<string, unknown> }).window = {
    __TAURI_INTERNALS__: {},
  };
  try {
    const [a, b] = await Promise.all([ensureDesktopServiceReady(), ensureDesktopServiceReady()]);
    expect(a).toEqual(ready);
    expect(b).toEqual(ready);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("ensure_service_running");
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
    spy.mockReset();
  }
});
