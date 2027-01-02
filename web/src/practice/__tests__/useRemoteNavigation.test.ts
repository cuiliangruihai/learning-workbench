import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRemoteNavigation, type RemoteNavigationCommand } from "../useRemoteNavigation";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emit(payload: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }

  close() {
    this.closed = true;
  }
}

describe("useRemoteNavigation", () => {
  afterEach(() => {
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
  });

  it("subscribes to navigation stream, forwards valid commands, and ignores invalid ones", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const received: RemoteNavigationCommand[] = [];

    const { unmount } = renderHook(() =>
      useRemoteNavigation(true, (cmd) => {
        received.push(cmd);
      }),
    );

    expect(FakeEventSource.instances).toHaveLength(1);
    const stream = FakeEventSource.instances[0];
    expect(stream.url).toMatch(/\/api\/practice\/navigation$/);

    stream.emit({ id: "bad-view", view: "nope" });
    stream.emit({ id: "bad-id", view: "practice", roadmapId: "../evil" });
    stream.emit({ id: "bad-ill-missing", view: "illustration" });
    stream.emit({ id: "bad-ill-id", view: "illustration", pageId: "../evil" });
    stream.emit({
      id: "cmd-1",
      view: "practice",
      source: "vault",
      refresh: true,
      roadmapId: "linear-algebra",
      milestoneId: "m-1-1-mul",
    });
    stream.emit({
      id: "cmd-2",
      view: "illustration",
      pageId: "linear-eigen",
    });

    expect(received).toEqual([
      {
        id: "cmd-1",
        view: "practice",
        source: "vault",
        refresh: true,
        roadmapId: "linear-algebra",
        milestoneId: "m-1-1-mul",
        startDeck: undefined,
        pageId: undefined,
      },
      {
        id: "cmd-2",
        view: "illustration",
        source: undefined,
        refresh: false,
        roadmapId: undefined,
        milestoneId: undefined,
        startDeck: undefined,
        pageId: "linear-eigen",
      },
    ]);

    unmount();
    expect(stream.closed).toBe(true);
  });
});
