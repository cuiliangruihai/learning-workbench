import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTodayTodos } from "../useTodayTodos";
import { localDateKey, useTimelinePlan } from "../useTimelinePlan";
import { resetWorkspaceStateSyncForTests } from "../workspaceStateSync";

describe("workspace state server sync (todos & timeline)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceStateSyncForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("loads remote todos and syncs new manual todos to /api/practice/workspace/state", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        url.includes("/api/practice/workspace/state") &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({
          version: 1,
          manualTodos: [{ id: "remote-1", text: "复习特征分解", done: false, createdAt: 100 }],
          timeline: { version: 1, date: localDateKey(), nodes: [] },
          subjectChecks: {},
          englishCheckedDate: null,
          updatedAt: "2027-01-02T10:00:00.000Z",
          revision: 3,
        });
      }
      if (url.includes("/api/practice/workspace/state") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return Response.json({
          ok: true,
          version: 1,
          manualTodos: body.manualTodos ?? [],
          timeline: body.timeline ?? { version: 1, date: localDateKey(), nodes: [] },
          subjectChecks: {},
          englishCheckedDate: body.englishCheckedDate ?? null,
          updatedAt: "2027-01-02T10:01:00.000Z",
          revision: 4,
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useTodayTodos({ source: "vault", scopeId: 1, subjects: [] }, undefined, true),
    );

    await waitFor(() => {
      expect(result.current.manualTodos).toHaveLength(1);
    });
    expect(result.current.manualTodos[0].text).toBe("复习特征分解");

    act(() => {
      result.current.addManual("完成格林公式证明");
    });

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).includes("/api/practice/workspace/state") && init?.method === "PUT",
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(String(putCall?.[1]?.body));
      expect(body.manualTodos).toHaveLength(2);
      expect(body.manualTodos[0].text).toBe("完成格林公式证明");
    });
  });

  it("migrates localStorage timeline plan once when server state is fresh", async () => {
    const today = localDateKey();
    localStorage.setItem(
      "mw_home_timeline_v1",
      JSON.stringify({
        version: 1,
        date: today,
        nodes: [
          {
            id: "manual:todo-local",
            ref: { kind: "manual", todoId: "todo-local" },
            parentId: null,
            minuteOfDay: 600,
            branchOrder: 0,
          },
        ],
      }),
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        url.includes("/api/practice/workspace/state") &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({
          version: 1,
          manualTodos: [],
          timeline: { version: 1, date: "", nodes: [] },
          subjectChecks: {},
          englishCheckedDate: null,
          updatedAt: null,
          revision: 0,
        });
      }
      if (url.includes("/api/practice/workspace/state") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return Response.json({
          ok: true,
          version: 1,
          manualTodos: [],
          timeline: body.timeline,
          subjectChecks: {},
          englishCheckedDate: null,
          updatedAt: "2027-01-02T10:02:00.000Z",
          revision: 1,
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useTimelinePlan(true));
    expect(result.current.nodes).toHaveLength(1);

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).includes("/api/practice/workspace/state") && init?.method === "PUT",
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(String(putCall?.[1]?.body));
      expect(body.timeline.date).toBe(today);
      expect(body.timeline.nodes).toHaveLength(1);
    });
  });
});
