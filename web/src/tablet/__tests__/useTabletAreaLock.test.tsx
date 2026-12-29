import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useTabletAreaLock,
  type OtdStatus,
  type TabletDriverPort,
  type TabletLockAreaInput,
  type TabletRestoreInput,
} from "../index";

function createFakeDriver(initial?: Partial<OtdStatus>) {
  let state: OtdStatus = {
    supported: true,
    enabled: true,
    available: true,
    daemonRunning: true,
    tablet: "Huion L310",
    outputMode: "Absolute Mode",
    display: { x: 0, y: 0, width: 1440, height: 900 },
    displays: [],
    tabletArea: { width: 160, height: 100, x: 80, y: 50 },
    displayPhysical: { mmWidth: 290, mmHeight: 181, pxPerMm: 5.06 },
    currentArea: null,
    baselineArea: null,
    locked: false,
    lockedArea: null,
    error: null,
    ...initial,
  };

  const calls: Array<{ op: string; payload?: unknown }> = [];
  let failNextLock: Error | null = null;
  let pendingLockResolve: ((status: OtdStatus) => void) | null = null;

  const driver: TabletDriverPort = {
    async getStatus(refresh = false) {
      calls.push({ op: "status", payload: refresh });
      return { ...state };
    },
    async lockArea(payload: TabletLockAreaInput) {
      calls.push({ op: "lock", payload });
      if (failNextLock) {
        const err = failNextLock;
        failNextLock = null;
        throw err;
      }
      if (pendingLockResolve) {
        return new Promise<OtdStatus>((resolve) => {
          pendingLockResolve = resolve;
        });
      }
      state = {
        ...state,
        locked: true,
        lockedArea: {
          width: payload.width,
          height: payload.height,
          x: payload.left + payload.width / 2,
          y: payload.top + payload.height / 2,
        },
        error: null,
      };
      return { ...state };
    },
    async heartbeat(clientId: string) {
      calls.push({ op: "heartbeat", payload: clientId });
      return { ...state };
    },
    async restore(payload?: TabletRestoreInput, keepalive?: boolean) {
      calls.push({ op: "restore", payload: { ...payload, keepalive } });
      state = { ...state, locked: false, lockedArea: null };
      return { ...state };
    },
    async restart() {
      calls.push({ op: "restart" });
      state = { ...state, available: true, locked: false, lockedArea: null, error: null };
      return { ...state };
    },
  };

  return {
    driver,
    calls,
    setState(patch: Partial<OtdStatus>) {
      state = { ...state, ...patch };
    },
    failNextLockWith(message: string) {
      failNextLock = new Error(message);
    },
    holdNextLock() {
      let release!: () => void;
      const promise = new Promise<OtdStatus>((resolve) => {
        release = () => {
          state = { ...state, locked: true };
          resolve({ ...state });
        };
      });
      driver.lockArea = async (payload: TabletLockAreaInput) => {
        calls.push({ op: "lock", payload });
        return promise;
      };
      return release;
    },
  };
}

describe("useTabletAreaLock", () => {
  let targetEl: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    targetEl = document.createElement("div");
    vi.spyOn(targetEl, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 80, 500, 300));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it("locks on mount, deduplicates unchanged syncs, sends heartbeats, restores on blur/hide/unmount", async () => {
    const fake = createFakeDriver();
    const targetRef = { current: targetEl };

    const { result, unmount } = renderHook(
      ({ enabled, syncKey }: { enabled: boolean; syncKey: string }) =>
        useTabletAreaLock({
          targetRef,
          enabled,
          rotation: 90,
          lockAspectRatio: true,
          syncKey,
          driver: fake.driver,
        }),
      { initialProps: { enabled: true, syncKey: "a" } },
    );

    await advance(0);
    await advance(150);
    expect(result.current.locked).toBe(true);
    expect(fake.calls.filter((c) => c.op === "lock")).toHaveLength(1);
    expect(fake.calls.find((c) => c.op === "lock")?.payload).toMatchObject({
      width: 500,
      height: 300,
      tabletRotation: 90,
      lockAspectRatio: true,
    });

    // Heartbeat runs every 15s while locked and focused
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fake.calls.filter((c) => c.op === "heartbeat")).toHaveLength(1);

    // Blur waits 180ms grace period before restoring; rapid focus cancels restore
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(100);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fake.calls.filter((c) => c.op === "restore")).toHaveLength(0);

    // Sustained blur restores the tablet area
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fake.calls.filter((c) => c.op === "restore")).toHaveLength(1);
    expect(result.current.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Focus re-locks, and unmount cleanly restores
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(result.current.locked).toBe(true);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(0);
    expect(result.current.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(150);
    expect(result.current.locked).toBe(true);

    unmount();
    expect(fake.calls.filter((c) => c.op === "restore")).toHaveLength(3);
  });

  it("reports lockError without conflating initial disconnected status.error, and notifies onLockError", async () => {
    const fake = createFakeDriver({
      available: false,
      error: "未检测到手绘板",
    });
    const onLockError = vi.fn();
    const targetRef = { current: targetEl };

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useTabletAreaLock({
          targetRef,
          enabled,
          driver: fake.driver,
          onLockError,
        }),
      { initialProps: { enabled: true } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.available).toBe(false);
    expect(result.current.lockError).toBeNull();
    expect(result.current.syncError).toBe("未检测到手绘板");

    // Reconnect happens after mount -> 4s poll discovers device, then simulated lock fails
    fake.setState({ available: true, error: null });
    fake.failNextLockWith("写入 OpenTabletDriver 映射区域失败");
    await advance(4_100);
    await advance(150);

    expect(result.current.locked).toBe(false);
    expect(result.current.lockError).toBe("写入 OpenTabletDriver 映射区域失败");
    expect(onLockError).toHaveBeenCalledWith("写入 OpenTabletDriver 映射区域失败");

    // Re-enabling clears lockError once lock succeeds
    rerender({ enabled: false });
    rerender({ enabled: true });
    await advance(150);
    expect(result.current.locked).toBe(true);
    expect(result.current.lockError).toBeNull();
  });

  it("backs off disconnected probes and wakes on focus or pen input", async () => {
    const fake = createFakeDriver({ available: false });
    const targetRef = { current: targetEl };
    const { result, unmount } = renderHook(() =>
      useTabletAreaLock({ targetRef, enabled: true, driver: fake.driver }),
    );
    await advance(0);
    await advance(300_000);
    // Initial check, then 4s, 8s, 16s and at most one check every 30s.
    expect(fake.calls.filter((c) => c.op === "status")).toHaveLength(13);
    window.dispatchEvent(new Event("blur"));
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    window.dispatchEvent(new Event("focus"));
    await advance(0);
    expect(fake.calls).toHaveLength(14);
    fake.setState({ available: true });
    await advance(2_000);
    window.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "pen" }));
    await advance(0);
    await advance(150);
    expect(result.current.locked).toBe(true);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not queue another disconnected probe while waiting for a slow driver", async () => {
    const fake = createFakeDriver({ available: false });
    const targetRef = { current: targetEl };
    const { unmount } = renderHook(() =>
      useTabletAreaLock({ targetRef, enabled: true, driver: fake.driver }),
    );
    await advance(0);
    let resolve!: (status: OtdStatus) => void;
    const pending = new Promise<OtdStatus>((done) => {
      resolve = done;
    });
    const probe = vi.spyOn(fake.driver, "getStatus").mockReturnValue(pending);
    await advance(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(probe).toHaveBeenCalledTimes(1);
    unmount();
    resolve(await createFakeDriver().driver.getStatus());
    await advance(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rolls back a stale in-flight lock response if disabled or unmounted before resolution", async () => {
    const fake = createFakeDriver();
    const releaseLock = fake.holdNextLock();
    const targetRef = { current: targetEl };

    const { unmount } = renderHook(() =>
      useTabletAreaLock({
        targetRef,
        enabled: true,
        driver: fake.driver,
      }),
    );

    await advance(0);
    await advance(150);
    expect(fake.calls.filter((c) => c.op === "lock")).toHaveLength(1);

    unmount();
    await act(async () => {
      releaseLock();
      await Promise.resolve();
    });

    expect(fake.calls.filter((c) => c.op === "restore")).toHaveLength(1);
  });

  it("supports scroll tracking, pagehide keepalive restore, restoreFull, and restartDaemon", async () => {
    const fake = createFakeDriver();
    const targetRef = { current: targetEl };

    const { result } = renderHook(() =>
      useTabletAreaLock({
        targetRef,
        enabled: true,
        trackScroll: true,
        driver: fake.driver,
      }),
    );

    await advance(0);
    await advance(150);
    expect(result.current.locked).toBe(true);

    // Move rect and trigger scroll -> re-locks with updated coordinates
    vi.spyOn(targetEl, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 140, 500, 300));
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(fake.calls.filter((c) => c.op === "lock")).toHaveLength(2);

    // pagehide uses keepalive: true
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect(fake.calls.at(-1)).toMatchObject({
      op: "restore",
      payload: { keepalive: true },
    });

    await act(async () => {
      await result.current.restoreFull();
    });
    expect(fake.calls.at(-1)).toMatchObject({
      op: "restore",
      payload: { force: true },
    });

    await act(async () => {
      await result.current.restartDaemon();
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fake.calls.some((c) => c.op === "restart")).toBe(true);
    expect(result.current.locked).toBe(true);
  });
});
