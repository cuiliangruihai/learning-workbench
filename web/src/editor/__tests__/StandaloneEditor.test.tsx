import { Profiler } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StandaloneEditor } from "../StandaloneEditor";
import { EditorFiles, type NativeEditor } from "../files";
import { openEditorWindow, takeNote } from "../windowSession";

const button = (name: string) => screen.getByRole("button", { name });
const selectSource = () => {
  fireEvent.click(button("源码"));
  return screen.getByTestId("source-editor");
};
function command(action: string) {
  fireEvent(window, new CustomEvent("markdown-command", { detail: action }));
}

describe("独立 Markdown", () => {
  it("连续输入不逐键渲染工具，切到阅读时展示最新正文", async () => {
    const renders = vi.fn();
    render(
      <Profiler id="editor" onRender={renders}>
        <StandaloneEditor />
      </Profiler>,
    );
    const source = selectSource();
    fireEvent.change(source, { target: { value: "初稿" } });
    renders.mockClear();
    for (const value of ["正文", "正文 1", "正文 12", "正文 123"]) {
      fireEvent.change(source, { target: { value } });
    }
    expect(renders).not.toHaveBeenCalled();
    fireEvent.click(button("阅读"));
    expect(await screen.findByTestId("reading-view")).toHaveTextContent("正文 123");
    expect(selectSource()).toHaveValue("正文 123");
  });
  it("复用原生文件命令，保存失败时保留草稿，插拔时不重建编辑区", async () => {
    const postMessage = vi.fn<NativeEditor["postMessage"]>(async ({ action }) => {
      if (action === "openFile") return { name: "随记.md", content: "# 旧稿" };
      if (action === "save") throw new Error("磁盘已满");
      if (action === "saveAs") return "副本.md";
      return null;
    });
    render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
    expect(postMessage).toHaveBeenCalledWith({ action: "ready" });
    command("openFile");
    await screen.findByText("随记.md");
    const source = selectSource();
    expect(source).toHaveValue("# 旧稿");
    fireEvent.change(source, { target: { value: "新稿" } });
    expect(postMessage).toHaveBeenCalledWith({ action: "dirty", dirty: true });
    command("dock");
    await screen.findByText("拔到独立窗口");
    fireEvent.click(button("拔到独立窗口"));
    await screen.findByText("插入工作台");
    expect(postMessage).toHaveBeenCalledWith({ action: "undock" });
    expect(screen.getByTestId("source-editor")).toBe(source);
    fireEvent.keyDown(source, { key: "s", metaKey: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("磁盘已满");
    expect(source).toHaveValue("新稿");
    expect(screen.getByLabelText("未保存")).toBeVisible();
    fireEvent.keyDown(source, { key: "S", ctrlKey: true, shiftKey: true });
    await screen.findByText("副本.md");
    expect(postMessage).toHaveBeenCalledWith({ action: "saveAs", content: "新稿" });
    expect(postMessage).toHaveBeenCalledWith({ action: "dirty", dirty: false });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByLabelText("未保存")).toBeNull();
    command("new");
    await screen.findByText("未命名.md");
    expect(screen.getByTestId("source-editor")).toHaveValue("");
  });
  it("取消新建、选文件或另存为时不丢失当前草稿", async () => {
    const postMessage = vi.fn<NativeEditor["postMessage"]>(async () => null);
    render(<StandaloneEditor files={new EditorFiles({ postMessage })} />);
    const source = selectSource();
    fireEvent.change(source, { target: { value: "这段还没保存" } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.keyDown(source, { key: "n", ctrlKey: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(postMessage).not.toHaveBeenCalledWith({ action: "new" });
    confirm.mockReturnValue(true);
    fireEvent.keyDown(source, { key: "o", metaKey: true });
    await waitFor(() => expect(button("打开")).toBeEnabled());
    expect(postMessage).toHaveBeenCalledWith({ action: "open" });
    fireEvent.click(button("另存为"));
    await waitFor(() => expect(button("保存")).toBeEnabled());
    expect(source).toHaveValue("这段还没保存");
    expect(screen.getByLabelText("未保存")).toBeVisible();
  });
  it("在浏览器中放弃未保存草稿前提示，取消文件选择没有错误提示", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      vi.fn().mockRejectedValue(new DOMException("cancel", "AbortError")),
    );
    render(<StandaloneEditor />);
    fireEvent.click(button("打开"));
    await waitFor(() => expect(button("打开")).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    const source = selectSource();
    fireEvent.change(source, { target: { value: "这段还没保存" } });
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  });
});

describe("独立窗口", () => {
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
