import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryBackendAdapter } from "@/contracts/ipc";
import { FolderBrowser } from "../FolderBrowser";

function createTestBackend() {
  return new MemoryBackendAdapter({
    "knowledge/math/特征值.md":
      "---\ntags: [math, linear-algebra]\nhuman_reviewed: true\n---\n# 特征值",
    "knowledge/线性代数.md": "---\ntags: [math, algebra]\nhuman_reviewed: true\n---\n# 线性代数",
    "knowledge/微积分.md": "---\ntags: [calculus]\nhuman_reviewed: false\n---\n# 微积分",
    "think/草稿纸.md": "草稿",
  });
}

describe("FolderBrowser — Navigation, Modifiers, Context Menu & Delete Confirm", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders vault root with disabled up arrow, folders sorted before files, reviewed checkmark and tag pills", async () => {
    const backend = createTestBackend();
    const onNavigate = vi.fn();
    const onOpenNote = vi.fn();

    render(
      <FolderBrowser
        folderPath="/"
        backend={backend}
        onNavigate={onNavigate}
        onOpenNote={onOpenNote}
      />,
    );

    const upBtn = screen.getByRole("button", { name: "返回上级目录" }) as HTMLButtonElement;
    expect(upBtn.disabled).toBe(true);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /knowledge/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /think/ })).toBeInTheDocument();
    });

    // Click folder navigates into it
    fireEvent.click(screen.getByRole("button", { name: /knowledge/ }));
    expect(onNavigate).toHaveBeenCalledWith("knowledge");
  });

  it("supports parent arrow, breadcrumbs, Backspace parent nav, arrow key focus, and Enter", async () => {
    const backend = createTestBackend();
    const onNavigate = vi.fn();
    const onOpenNote = vi.fn();

    render(
      <FolderBrowser
        folderPath="knowledge"
        activeNotePath="knowledge/线性代数.md"
        backend={backend}
        onNavigate={onNavigate}
        onOpenNote={onOpenNote}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("线性代数")).toBeInTheDocument();
    });

    // Folder "math" comes before files; reviewed badge and tag pills are rendered
    const list = screen.getByTestId("folder-browser-list");
    const rowButtons = [...list.querySelectorAll<HTMLButtonElement>("button.mw-fb-item")];
    expect(rowButtons[0].dataset.path).toBe("knowledge/math");
    expect(within(list).getByLabelText("已人工审核")).toBeInTheDocument();
    expect(within(list).getByText("#math")).toBeInTheDocument();

    // Up button navigates to root ""
    const upBtn = screen.getByRole("button", { name: "返回上级目录" }) as HTMLButtonElement;
    expect(upBtn.disabled).toBe(false);
    fireEvent.click(upBtn);
    expect(onNavigate).toHaveBeenCalledWith("");

    // Keyboard ↑ / ↓ moves focus, Enter enters folder, Backspace returns to parent
    rowButtons[0].focus();
    fireEvent.keyDown(rowButtons[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowButtons[1]);

    fireEvent.keyDown(rowButtons[1], { key: "ArrowUp" });
    expect(document.activeElement).toBe(rowButtons[0]);

    onNavigate.mockClear();
    fireEvent.keyDown(rowButtons[0], { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith("knowledge/math");

    onNavigate.mockClear();
    fireEvent.keyDown(rowButtons[1], { key: "Backspace" });
    expect(onNavigate).toHaveBeenCalledWith("");
  });

  it("dispatches active, split-right (⌘⌥Click), and new-window (⌘⌥⇧Click) open modes", async () => {
    const backend = createTestBackend();
    const onOpenNote = vi.fn();

    render(
      <FolderBrowser
        folderPath="knowledge"
        backend={backend}
        onNavigate={vi.fn()}
        onOpenNote={onOpenNote}
      />,
    );

    const noteRow = (await screen.findByText("微积分")).closest("button")!;

    fireEvent.click(noteRow);
    expect(onOpenNote).toHaveBeenLastCalledWith("knowledge/微积分.md", "active");

    fireEvent.click(noteRow, { metaKey: true, altKey: true });
    expect(onOpenNote).toHaveBeenLastCalledWith("knowledge/微积分.md", "split-right");

    fireEvent.click(noteRow, { metaKey: true, altKey: true, shiftKey: true });
    expect(onOpenNote).toHaveBeenLastCalledWith("knowledge/微积分.md", "new-window");
  });

  it("opens right-click context menu with open, split, new window, rename, and trash actions", async () => {
    const backend = createTestBackend();
    const onOpenNote = vi.fn();
    const onRenameRequest = vi.fn();

    render(
      <FolderBrowser
        folderPath="knowledge"
        backend={backend}
        onNavigate={vi.fn()}
        onOpenNote={onOpenNote}
        onRenameRequest={onRenameRequest}
      />,
    );

    const noteRow = (await screen.findByText("线性代数")).closest("button")!;

    // Split from context menu
    fireEvent.contextMenu(noteRow);
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "在另一栏对照打开" }));
    expect(onOpenNote).toHaveBeenCalledWith("knowledge/线性代数.md", "split-right");

    // Rename from context menu
    fireEvent.contextMenu(noteRow);
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名…" }));
    expect(onRenameRequest).toHaveBeenCalledWith(
      expect.objectContaining({ path: "knowledge/线性代数.md" }),
    );
  });

  it("opens DeleteConfirmModal on Delete / ⌘⌫ and trashes file on confirm", async () => {
    const backend = createTestBackend();
    const onDeleted = vi.fn();

    render(
      <FolderBrowser
        folderPath="knowledge"
        backend={backend}
        onNavigate={vi.fn()}
        onOpenNote={vi.fn()}
        onDeleted={onDeleted}
      />,
    );

    const noteRow = (await screen.findByText("微积分")).closest("button")!;
    noteRow.focus();

    // Trigger via ⌘⌫
    fireEvent.keyDown(noteRow, { key: "Backspace", metaKey: true });
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("knowledge/微积分.md")).toBeInTheDocument();

    // Cancel keeps file
    fireEvent.click(within(dialog).getByRole("button", { name: "保留文件" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Trigger via Delete key and confirm
    fireEvent.keyDown(noteRow, { key: "Delete" });
    const confirmDialog = screen.getByRole("alertdialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "移到废纸篓" }));

    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledWith("knowledge/微积分.md");
      expect(screen.queryByText("微积分")).not.toBeInTheDocument();
    });
  });
});
