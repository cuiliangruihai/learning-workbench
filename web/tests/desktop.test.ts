// @vitest-environment node
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { TauriAdapter } from "@/contracts/ipc";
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
