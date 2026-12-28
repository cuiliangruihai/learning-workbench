import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBarrelRadialMenu } from "../index";

describe("useBarrelRadialMenu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(opts?: { onInstantDown?: () => boolean }) {
    const container = document.createElement("div");
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 240));
    const onPickSector = vi.fn();
    const sectorFromDelta = (dx: number, dy: number) => {
      if (Math.hypot(dx, dy) < 20) return null;
      return dx >= 0 ? 1 : 3;
    };

    const hook = renderHook(() =>
      useBarrelRadialMenu({
        containerRef: { current: container },
        outerRadius: 80,
        edgePadding: 10,
        sectorFromDelta,
        onPickSector,
        onInstantDown: opts?.onInstantDown,
      }),
    );
    return { ...hook, onPickSector };
  }

  it("clamps center inside container, tracks hover while holding, and triggers sector on release", () => {
    const { result, onPickSector } = setup();

    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 20, cssY: 20 });
    });
    expect(result.current.radialMenu).toMatchObject({
      x: 90,
      y: 90,
      originX: 20,
      originY: 20,
      mode: "holding",
      hoveredIndex: null,
    });

    act(() => {
      result.current.handleSecondaryBarrel({ phase: "move", cssX: 60, cssY: 20 });
    });
    expect(result.current.radialMenu?.hoveredIndex).toBe(1);

    act(() => {
      result.current.handleSecondaryBarrel({ phase: "up", cssX: 60, cssY: 20 });
    });
    expect(onPickSector).toHaveBeenCalledWith(1);
    expect(result.current.radialMenu).toBeNull();
  });

  it("pins on quick deadzone tap and dismisses on second tap or slow release", () => {
    const { result, onPickSector } = setup();

    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 200, cssY: 120 });
      vi.advanceTimersByTime(100);
      result.current.handleSecondaryBarrel({ phase: "up", cssX: 202, cssY: 120 });
    });
    expect(result.current.radialMenu?.mode).toBe("pinned");
    expect(onPickSector).not.toHaveBeenCalled();

    // Second tap closes pinned menu
    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 200, cssY: 120 });
    });
    expect(result.current.radialMenu).toBeNull();

    // Long hold released inside deadzone closes without pinning
    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 200, cssY: 120 });
      vi.advanceTimersByTime(500);
      result.current.handleSecondaryBarrel({ phase: "up", cssX: 200, cssY: 120 });
    });
    expect(result.current.radialMenu).toBeNull();
  });

  it("supports cancel and onInstantDown bypass", () => {
    const instant = vi.fn(() => true);
    const { result } = setup({ onInstantDown: instant });

    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 200, cssY: 120 });
    });
    expect(instant).toHaveBeenCalledTimes(1);
    expect(result.current.radialMenu).toBeNull();

    instant.mockReturnValue(false);
    act(() => {
      result.current.handleSecondaryBarrel({ phase: "down", cssX: 200, cssY: 120 });
      result.current.handleSecondaryBarrel({ phase: "cancel", cssX: 200, cssY: 120 });
    });
    expect(result.current.radialMenu).toBeNull();
  });
});
