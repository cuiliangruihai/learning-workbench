import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StandaloneEditor } from "../StandaloneEditor";
import { buildNoteRecord } from "@/contracts/noteRecord";
import { EditorFiles, type NativeEditor } from "../files";
import { openEditorWindow, takeNote } from "../windowSession";

const button = (name: string) => screen.getByRole("button", { name });
function command(action: string) {
  fireEvent(window, new CustomEvent("markdown-command", { detail: action }));
}

vi.mock("../EditorSurface", () => ({
  default: ({
    document: doc,
    mode,
    onChange,
    onModeChange,
    minimal,
  }: {
    document: { path: string; content: string };
    mode: string;
    minimal?: boolean;
    onChange?: (value: string, path: string) => void;
    onModeChange?: (next: string) => void;
  }) => (
    <textarea
      data-testid="live-surface"
      data-mode={mode}
      data-minimal={String(Boolean(minimal))}
      data-locked={String(Boolean(onModeChange))}
      defaultValue={doc.content}
      onChange={(event) => onChange?.(event.target.value, doc.path)}
    />
  ),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("独立 Markdown", () => {
  it("固定实时预览并移除预览、阅读、源码、插入工作台、保存和另存为按钮", async () => {
    render(<StandaloneEditor />);
    const surface = screen.getByTestId("live-surface");
    expect(surface).toHaveAttribute("data-mode", "live");
    expect(surface).toHaveAttribute("data-locked", "true");
    for (const label of ["预览", "阅读", "源码", "插入工作台", "保存", "另存为"]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
    expect(button("新建笔记")).toBeVisible();
    expect(button("打开文件")).toBeVisible();
  });

  it("已打开的文件自动保存，失败时暂停重试直到下次编辑", async () => {
    vi.useFakeTimers();
    let failSave = true;
    const postMessage = vi.fn<NativeEditor["postMessage"]>(async ({ action }) => {
      if (action === "openFile") return { name: "随记.md", content: "# 旧稿" };
      if (action === "save") {
        if (failSave) throw new Error("文件已在外部修改，已暂停自动保存。");
        return "随记.md";
      }
      return null;
    });
    render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
    expect(postMessage).toHaveBeenCalledWith({ action: "ready" });
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("live-surface")).toHaveAttribute("data-minimal", "true");

    // 未命名文件不会在输入时弹出保存面板
    fireEvent.change(screen.getByTestId("live-surface"), { target: { value: "暂存草稿" } });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: "save" }));
    expect(document.title).toMatch(/^• /);

    // 打开文件后切到已绑定状态
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await act(async () => {
      command("openFile");
    });
    expect(document.title).toBe("随记.md — Markdown");
    const surface = screen.getByTestId("live-surface");
    expect(surface).toHaveValue("# 旧稿");

    // 连续编辑合并为一次自动保存，失败时提示并保留未保存状态
    fireEvent.change(surface, { target: { value: "新稿 1" } });
    fireEvent.change(surface, { target: { value: "新稿 2" } });
    expect(postMessage).toHaveBeenCalledWith({ action: "dirty", dirty: true });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(postMessage).toHaveBeenCalledWith({ action: "save", content: "新稿 2" });
    expect(screen.getByRole("alert")).toHaveTextContent("外部修改");
    expect(surface).toHaveValue("新稿 2");
    expect(document.title).toMatch(/^• /);

    // 失焦不再重复重试失败的自动保存
    const saveCalls = postMessage.mock.calls.filter(([msg]) => msg.action === "save").length;
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      vi.advanceTimersByTime(1000);
    });
    expect(postMessage.mock.calls.filter(([msg]) => msg.action === "save")).toHaveLength(saveCalls);

    // 恢复可写后再次编辑自动保存并清除错误与未保存圆点
    failSave = false;
    fireEvent.change(surface, { target: { value: "新稿 3" } });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(postMessage).toHaveBeenCalledWith({ action: "save", content: "新稿 3" });
    expect(postMessage).toHaveBeenCalledWith({ action: "dirty", dirty: false });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.title).not.toMatch(/^• /);

    // 独立模式禁用 Cmd+Shift+S 另存为
    await act(async () => {
      fireEvent.keyDown(surface, { key: "S", ctrlKey: true, shiftKey: true });
      command("saveAs");
    });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: "saveAs" }));

    // 新建后清空内容并停止自动保存
    await act(async () => {
      command("new");
    });
    expect(document.title).toBe("未命名.md — Markdown");
    expect(screen.getByTestId("live-surface")).toHaveValue("");
  });

  it("窗口失焦时立即刷出待自动保存的修改", async () => {
    vi.useFakeTimers();
    const postMessage = vi.fn<NativeEditor["postMessage"]>(async ({ action }) => {
      if (action === "openFile") return { name: "随记.md", content: "旧" };
      if (action === "save") return "随记.md";
      return null;
    });
    render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
    await act(async () => {
      command("openFile");
    });
    fireEvent.change(screen.getByTestId("live-surface"), { target: { value: "失焦前" } });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: "save" }));
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(postMessage).toHaveBeenCalledWith({ action: "save", content: "失焦前" });
    expect(document.title).not.toMatch(/^• /);
  });

  it("取消新建或选文件时不丢失当前草稿", async () => {
    const postMessage = vi.fn<NativeEditor["postMessage"]>(async () => null);
    render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
    const surface = screen.getByTestId("live-surface");
    fireEvent.change(surface, { target: { value: "这段还没保存" } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.keyDown(surface, { key: "n", ctrlKey: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(postMessage).not.toHaveBeenCalledWith({ action: "new" });
    confirm.mockReturnValue(true);
    await act(async () => {
      fireEvent.keyDown(surface, { key: "o", metaKey: true });
    });
    expect(postMessage).toHaveBeenCalledWith({ action: "open" });
    expect(surface).toHaveValue("这段还没保存");
    expect(document.title).toMatch(/^• /);
  });

  it("在浏览器中放弃未保存草稿前提示，取消文件选择没有错误提示", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      vi.fn().mockRejectedValue(new DOMException("cancel", "AbortError")),
    );
    render(<StandaloneEditor />);
    fireEvent.click(button("打开文件"));
    await waitFor(() => expect(button("打开文件")).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByTestId("live-surface"), { target: { value: "这段还没保存" } });
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  });
});

describe("独立窗口", () => {
  it("通过来源窗口关闭事件切换到另存，不轮询或丢弃草稿", () => {
    vi.useFakeTimers();
    const owner = Object.assign(new EventTarget(), { closed: false });
    vi.stubGlobal("opener", owner);
    const path = "草稿.md";
    const meta = buildNoteRecord(path, "原稿", 0);
    const session = {
      doc: { path, content: "原稿", meta, mtimeMs: 0, size: meta.size },
      text: "未保存的草稿",
      cursor: { path, anchor: 0, head: 0 },
      mode: "source" as const,
      connected: true,
      dirty: true,
      save: vi.fn(),
      release: vi.fn(),
    };
    render(<StandaloneEditor session={session} />);
    expect(button("插回工作台")).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
    session.connected = false;
    act(() => {
      owner.dispatchEvent(new Event("pagehide"));
    });
    expect(button("另存副本")).toBeVisible();
    expect(screen.getByTestId("live-surface")).toHaveValue("未保存的草稿");
    expect(session.release).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("弹窗被拦截或超时不拿走原稿", () => {
    vi.useFakeTimers();
    const claim = vi.fn();
    const fail = vi.fn();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    openEditorWindow(claim, fail);
    expect(fail).toHaveBeenCalledOnce();
    const close = vi.fn();
    open.mockReturnValue({ closed: false, close } as unknown as Window);
    openEditorWindow(claim, fail);
    vi.advanceTimersByTime(15001);
    expect(close).toHaveBeenCalledOnce();
    expect(fail).toHaveBeenCalledTimes(2);
    expect(claim).not.toHaveBeenCalled();
    expect(takeNote()).toBeNull();
  });
  it("只有预期窗口能接手一次", () => {
    const claim = vi.fn(() => null);
    vi.spyOn(window, "open").mockReturnValue(window);
    vi.stubGlobal("opener", window);
    window.history.replaceState(null, "", "#detach");
    try {
      openEditorWindow(claim, vi.fn());
      const owner = window as Window & { takeNote?: (child: Window) => unknown };
      expect(owner.takeNote?.({} as Window)).toBeNull();
      expect(claim).not.toHaveBeenCalled();
      takeNote();
      takeNote();
      expect(claim).toHaveBeenCalledOnce();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});

it("首次保存时继续输入，拿到写权限后自动补写最新稿", async () => {
  vi.useFakeTimers();
  let finish!: (name: string) => void;
  const selected = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const postMessage = vi.fn<NativeEditor["postMessage"]>(async ({ action }) =>
    action === "save" ? selected : null,
  );
  render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
  const surface = screen.getByTestId("live-surface");
  fireEvent.change(surface, { target: { value: "第一版" } });
  command("save");
  fireEvent.change(surface, { target: { value: "第二版" } });
  await act(async () => {
    finish("草稿.md");
  });
  expect(document.title).toMatch(/^• /);
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
  expect(postMessage).toHaveBeenCalledWith({ action: "save", content: "第二版" });
  expect(document.title).not.toMatch(/^• /);
});

it("外部冲突后可取消另存再重试，成功后自动保存指向副本", async () => {
  vi.useFakeTimers();
  let copied = false,
    cancelled = true;
  const postMessage = vi.fn<NativeEditor["postMessage"]>(async (msg) => {
    if (msg.action === "openFile") return { name: "原稿.md", content: "初稿" };
    if (msg.action === "saveAs") {
      if (cancelled) return null;
      copied = true;
      return "副本.md";
    }
    if (msg.action === "save") {
      if (!copied) throw new Error("文件已在外部修改");
      return "副本.md";
    }
    return null;
  });
  render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
  await act(async () => {
    command("openFile");
  });
  const surface = screen.getByTestId("live-surface");
  fireEvent.change(surface, { target: { value: "本地稿" } });
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
  await act(async () => {
    fireEvent.click(button("另存副本"));
  });
  expect(surface).toHaveValue("本地稿");
  expect(screen.getByRole("alert")).toHaveTextContent("外部修改");
  expect(document.title).toMatch(/^• /);
  cancelled = false;
  await act(async () => {
    fireEvent.click(button("另存副本"));
  });
  expect(postMessage).toHaveBeenCalledWith({ action: "saveAs", content: "本地稿" });
  expect(document.title).toBe("副本.md — Markdown");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(surface, { target: { value: "继续编辑副本" } });
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
  expect(postMessage).toHaveBeenCalledWith({ action: "save", content: "继续编辑副本" });
  expect(document.title).not.toMatch(/^• /);
});
