import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { clearTrajectoryForTest, getRecentTrajectory } from "@/analytics";
import { ProjectLinks } from "../ProjectLinks";
import { useProjects, type Project, type ProjectId } from "../projects";

function makeStates(
  overrides: Partial<Record<ProjectId, Project>> = {},
): Partial<Record<ProjectId, Project>> {
  return {
    english: {
      id: "english",
      url: "http://127.0.0.1:6789/",
      availability: { status: "available", message: "项目正在运行。" },
      today: {
        message: "ok",
        data: {
          pending: 12,
          completed: 3,
          total: 15,
          percent: 20,
          reviewCount: 10,
          newCount: 2,
          overdue: 1,
          nextAction: "继续今日练习",
          skills: [],
        },
      },
    },
    math: {
      id: "math",
      url: "http://127.0.0.1:5173/",
      availability: { status: "offline", message: "服务未启动。" },
      today: null,
    },
    computer: {
      id: "computer",
      url: "",
      availability: { status: "error", message: "超时" },
      today: null,
    },
    ...overrides,
  };
}

describe("ProjectLinks", () => {
  beforeEach(() => {
    clearTrajectoryForTest();
    // Polyfill dialog modal methods for jsdom.
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  afterEach(() => {
    clearTrajectoryForTest();
  });

  it("checks only visible projects, pauses in the background and ignores timestamp-only updates", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const requests: string[] = [];
    const states = makeStates();
    vi.stubGlobal("fetch", async (url: string) => {
      const id = url.split("/").pop() as ProjectId;
      requests.push(id);
      return Response.json({ ...states[id], checkedAt: new Date().toISOString() });
    });
    const { result, rerender, unmount } = renderHook(
      ({ view }: { view: "home" | "english" | null }) => useProjects(view),
      { initialProps: { view: "home" } },
    );
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(0);
    const initial = result.current.states;
    expect(requests.splice(0)).toEqual(["english", "math", "computer"]);
    await advance(60_000);
    expect(requests.splice(0)).toEqual(["english", "math", "computer"]);
    expect(result.current.states).toBe(initial);
    rerender({ view: null });
    await advance(300_000);
    expect(requests).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    rerender({ view: "english" });
    await advance(60_000);
    expect(requests.splice(0)).toEqual(["english", "english"]);
    hidden.mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await advance(120_000);
    expect(requests).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await advance(0);
    expect(requests.splice(0)).toEqual(["english"]);
    rerender({ view: "home" });
    await advance(0);
    expect(requests).toEqual(["english", "math", "computer"]);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("renders project statuses, records link clicks and manual refresh, and shows offline/error notices", () => {
    const refresh = vi.fn(async () => {});
    const recordManualRefresh = vi.fn();
    render(
      <ProjectLinks
        states={makeStates()}
        checking={false}
        refresh={refresh}
        recordManualRefresh={recordManualRefresh}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("计算机项目检查失败");
    expect(screen.getByText(/数学，服务未启动/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: /英语/ }));
    fireEvent.click(screen.getByRole("button", { name: "刷新项目状态" }));

    expect(recordManualRefresh).toHaveBeenCalledWith("home");
    expect(refresh).toHaveBeenCalledWith(false, "manual");
    expect(getRecentTrajectory().some((e) => e.event === "project_opened")).toBe(true);
  });

  it("loads, edits, reverts, saves, and handles load/save errors in the connection settings dialog", async () => {
    const refresh = vi.fn(async () => {});
    const configPayload = {
      version: 1,
      projects: {
        english: { url: "http://127.0.0.1:6789/", apiUrl: "http://127.0.0.1:8000/" },
        math: { url: "" },
        computer: { url: "" },
      },
    };
    const fetchMock = vi
      .fn()
      // 1. Load error
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      // 2. Load ok
      .mockResolvedValueOnce(Response.json(configPayload))
      // 3. Save error
      .mockResolvedValueOnce(Response.json({ error: "仅支持本机网址" }, { status: 400 }))
      // 4. Save ok
      .mockResolvedValueOnce(Response.json(configPayload));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ProjectLinks
        states={makeStates()}
        checking={false}
        refresh={refresh}
        recordManualRefresh={vi.fn()}
      />,
    );

    // First open -> load error, then cancel
    fireEvent.click(screen.getByRole("button", { name: "连接设置" }));
    expect(await screen.findByText("无法读取连接设置，启动工作台服务后重试。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    // Second open -> load ok, edit & revert a field, fail once, then save successfully
    fireEvent.click(screen.getByRole("button", { name: "连接设置" }));
    const mathInput = await screen.findByLabelText("数学网址");
    const apiInput = screen.getByLabelText("英语 API 根地址");
    fireEvent.change(mathInput, { target: { value: "http://127.0.0.1:5173/" } });
    fireEvent.change(mathInput, { target: { value: "" } });
    fireEvent.change(apiInput, { target: { value: "http://127.0.0.1:8001/" } });

    fireEvent.click(screen.getByRole("button", { name: "保存并检查" }));
    expect(await screen.findByText("仅支持本机网址")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存并检查" }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledWith(true, "settings_saved");
    });

    const events = getRecentTrajectory().map((e) => e.event);
    expect(events).toContain("connection_settings_failed");
    expect(events).toContain("connection_settings_saved");
    expect(events).toContain("connection_settings_closed");
  });
});
