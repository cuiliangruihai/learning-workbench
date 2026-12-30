import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ITerminalOptions } from "@xterm/xterm";
import { applyTheme } from "@/design-system";
import { TerminalWorkspace } from "@/terminal/TerminalWorkspace";
import { TerminalDock } from "@/terminal/TerminalDock";
import { positionTerminal, terminal } from "@/terminal/ipc";

const { emit, handlers, input, focus, output, screens } = vi.hoisted(() => ({
  screens: [] as ITerminalOptions[],
  emit: vi.fn(),
  handlers: new Map<string, (event: { payload: string }) => void>(),
  input: [] as ((data: string) => void)[],
  focus: vi.fn(),
  output: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: emit,
  listen: async (name: string, handler: (event: { payload: string }) => void) => {
    handlers.set(name, handler);
    return () => {
      if (handlers.get(name) === handler) handlers.delete(name);
    };
  },
}));
vi.mock("@/terminal/ipc", () => ({
  positionTerminal: vi.fn().mockResolvedValue(undefined),
  terminal: {
    directory: vi.fn().mockResolvedValue("/project"),
    start: vi.fn().mockResolvedValue(undefined),
    read: vi.fn(() => new Promise(() => {})),
    resize: vi.fn(),
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 95;
    rows = 32;
    constructor(public options: ITerminalOptions) {
      screens.push(options);
    }
    open() {}
    loadAddon() {}
    dispose() {}
    focus = focus;
    onResize() {}
    onData(cb: (data: string) => void) {
      input.push(cb);
    }
    write(data: Uint8Array, done: () => void) {
      output(data);
      done();
    }
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  input.length = 0;
  screens.length = 0;
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  applyTheme("light");
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("终端就绪时同步工作台当前主题，面板收起时也保持同步", async () => {
  applyTheme("dark");
  render(<TerminalDock open={false} onHide={vi.fn()} />);
  handlers.get("terminal-ready")!({ payload: "" });
  expect(emit).toHaveBeenCalledWith("terminal", "terminal-theme", "dark");
  applyTheme("light");
  await waitFor(() => expect(emit).toHaveBeenLastCalledWith("terminal", "terminal-theme", "light"));
});

it("切换主题时所有终端原地换色，保留当前会话和后台标签", async () => {
  render(
    <>
      <style>{`
        :root { --background-primary: #fafafa; --text-normal: #222222; }
        :root.theme-dark { --background-primary: #222222; --text-normal: #fafafa; --text-accent: #ee9966; }
      `}</style>
      <TerminalWorkspace />
    </>,
  );
  await screen.findByDisplayValue("/project");
  expect(emit).toHaveBeenCalledWith("main", "terminal-ready");
  click("Shell");
  click("新建终端");
  click("Codex");
  expect(screens).toHaveLength(2);
  expect(screens[0].theme).toMatchObject({ background: "#fafafa", foreground: "#222222" });
  const changeTheme = handlers.get("terminal-theme")!;
  changeTheme({ payload: "dark" });
  await waitFor(() => {
    for (const screen of screens) {
      expect(screen.theme).toMatchObject({
        background: "#222222",
        foreground: "#fafafa",
        cursor: "#ee9966",
      });
    }
  });
  changeTheme({ payload: "light" });
  await waitFor(() => expect(screens[1].theme?.background).toBe("#fafafa"));
  expect(terminal.start).toHaveBeenCalledTimes(2);
  expect(terminal.close).not.toHaveBeenCalled();
});

it("按目录启动独立标签，切换和收起不会结束会话，关闭只清理目标标签", async () => {
  render(<TerminalWorkspace />);
  const directory = await screen.findByDisplayValue("/project");
  expect(terminal.start).not.toHaveBeenCalled();
  fireEvent.change(directory, { target: { value: "/项目 一" } });
  click("Codex");
  await waitFor(() => expect(terminal.read).toHaveBeenCalledWith(1));
  expect(terminal.start).toHaveBeenCalledWith(1, "codex", "/项目 一", 95, 32);
  click("新建终端");
  click("Antigravity");
  await waitFor(() => expect(terminal.read).toHaveBeenCalledWith(2));
  expect(terminal.start).toHaveBeenCalledWith(2, "agy", "/项目 一", 95, 32);
  click("Codex");
  click("移到底部");
  expect(emit).toHaveBeenCalledWith("main", "terminal-layout", "bottom");
  click("展开终端");
  click("还原分栏");
  click("收起终端");
  expect(emit).toHaveBeenLastCalledWith("main", "terminal-layout", "hide");
  expect(terminal.close).not.toHaveBeenCalled();
  expect(terminal.start).toHaveBeenCalledTimes(2);
  focus.mockClear();
  handlers.get("terminal-focus")!({ payload: "" });
  expect(focus).toHaveBeenCalledOnce();
  input[0]("中文");
  input[0]("\r");
  await waitFor(() =>
    expect(vi.mocked(terminal.write).mock.calls).toEqual([
      [1, "中文"],
      [1, "\r"],
    ]),
  );
  click("结束 Codex");
  expect(terminal.close).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.getByRole("button", { name: "Antigravity" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

it("进程退出后保留输出，重新启动使用新的会话编号", async () => {
  const bytes = new TextEncoder().encode("你好");
  vi.mocked(terminal.read)
    .mockResolvedValueOnce(bytes.buffer)
    .mockResolvedValueOnce(new ArrayBuffer(0));
  render(<TerminalWorkspace />);
  await screen.findByDisplayValue("/project");
  click("Shell");
  expect(await screen.findByRole("status")).toHaveTextContent("会话已结束");
  expect(new TextDecoder().decode(output.mock.calls[0][0])).toBe("你好");
  expect(terminal.close).toHaveBeenCalledExactlyOnceWith(1);
  click("重新启动");
  expect(terminal.start).toHaveBeenLastCalledWith(2, "shell", "/project", 95, 32);
  expect(terminal.close).toHaveBeenCalledOnce();
});

it("启动完成前关闭标签也会清理进程，启动失败时可以重试", async () => {
  let resolve!: () => void;
  vi.mocked(terminal.start)
    .mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    )
    .mockRejectedValueOnce("工作目录不存在");
  render(<TerminalWorkspace />);
  await screen.findByDisplayValue("/project");
  click("Shell");
  click("结束 Shell");
  resolve();
  await waitFor(() => expect(terminal.close).toHaveBeenCalledExactlyOnceWith(1));
  expect(terminal.read).not.toHaveBeenCalled();
  click("Shell");
  expect(await screen.findByRole("status")).toHaveTextContent("工作目录不存在");
  click("重新启动");
  await waitFor(() => expect(terminal.read).toHaveBeenCalledWith(3));
});

it("从底部收起再打开仍保留布局，原生面板重新获取焦点", async () => {
  const onHide = vi.fn();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(50, 500, 950, 300),
  );
  const { rerender } = render(<TerminalDock open onHide={onHide} />);
  await waitFor(() =>
    expect(positionTerminal).toHaveBeenCalledWith({ x: 50, y: 500, width: 950, height: 300 }, true),
  );
  act(() => handlers.get("terminal-layout")!({ payload: "bottom" }));
  act(() => handlers.get("terminal-layout")!({ payload: "hide" }));
  expect(onHide).toHaveBeenCalledOnce();
  rerender(<TerminalDock open={false} onHide={onHide} />);
  await waitFor(() => expect(positionTerminal).toHaveBeenLastCalledWith(null));
  rerender(<TerminalDock open onHide={onHide} />);
  expect(screen.getByLabelText("终端面板")).toHaveAttribute("data-layout", "bottom");
  await waitFor(() => expect(positionTerminal).toHaveBeenLastCalledWith(expect.anything(), true));
});
