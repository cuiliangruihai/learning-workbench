import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { App } from "@/App";
import type { DesktopServiceStatus } from "@/contracts/serviceOrigin";
import { DesktopServiceGate } from "@/desktopServiceGate";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("桌面端在本地服务就绪前不请求数据，也不显示加载失败", async () => {
  let resolveEnsure: ((status: DesktopServiceStatus) => void) | undefined;
  vi.mocked(invoke).mockImplementation((command: string) => {
    if (command === "ensure_service_running") {
      return new Promise<DesktopServiceStatus>((resolve) => {
        resolveEnsure = resolve;
      });
    }
    if (command === "get_vault_stats") return Promise.reject(new Error("vault not opened"));
    return Promise.resolve(undefined);
  });
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/api/practice/bootstrap")) {
      return Response.json({ source: "mock", subjects: [] });
    }
    if (path.includes("/api/projects/")) {
      const id = path.split("/").pop();
      return Response.json({
        id,
        url: "",
        availability: { status: "unconfigured", message: "" },
        today: null,
      });
    }
    if (path.includes("/api/practice/workspace/state")) {
      return Response.json({
        version: 1,
        manualTodos: [],
        timeline: { version: 1, date: "2026-01-02", nodes: [] },
        subjectChecks: {},
        englishCheckedDate: null,
        updatedAt: null,
        revision: 0,
      });
    }
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", fetchSpy);
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
  try {
    render(
      <DesktopServiceGate>
        <App />
      </DesktopServiceGate>,
    );

    // 服务仍在启动时，不应发起必然失败的业务请求，也不应把一次性失败写进页面。
    expect(await screen.findByRole("status")).toHaveTextContent("正在启动本地服务");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/无法加载|无法连接工作台服务/)).not.toBeInTheDocument();

    await waitFor(() => expect(resolveEnsure).toBeDefined());
    await act(async () => {
      resolveEnsure?.({
        running: true,
        managed: true,
        origin: "http://127.0.0.1:5188",
        port: 5188,
        error: null,
      });
    });

    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some(([url]) => String(url).includes("/api/practice/bootstrap")),
      ).toBe(true),
    );
    expect(screen.queryByText(/无法加载|无法连接工作台服务/)).not.toBeInTheDocument();
  } finally {
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
  }
});
