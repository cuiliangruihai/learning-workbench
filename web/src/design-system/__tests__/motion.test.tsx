import { render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  EASING_CURVES,
  MOTION_DURATIONS,
  SPRING_CURVES,
  createDragTiltController,
  prefersReducedMotion,
  useFlipGroup,
  useSlidingIndicator,
} from "../motion";

describe("design-system motion primitives", () => {
  it("exposes valid linear() spring curves with strictly ordered weight overshoot", () => {
    const peaks: Record<string, number> = {};
    for (const [name, curve] of Object.entries(SPRING_CURVES)) {
      expect(curve.startsWith("linear(0,")).toBe(true);
      expect(curve.endsWith(", 1)")).toBe(true);
      const samples = curve
        .slice("linear(".length, -1)
        .split(",")
        .map((n) => Number(n.trim()));
      peaks[name] = Math.max(...samples);
    }
    // Heavy settle must have 0% overshoot; overshoot grows monotonically across weight classes
    expect(peaks.settle).toBeLessThanOrEqual(1);
    expect(peaks.gentle).toBeGreaterThan(1);
    expect(peaks.gentle).toBeLessThan(peaks.fluid);
    expect(peaks.fluid).toBeLessThan(peaks.snappy);
    expect(peaks.snappy).toBeLessThan(peaks.bouncy);
  });

  it("exposes directional easing curves and Enter > Exit duration hierarchy", () => {
    for (const curve of Object.values(EASING_CURVES)) {
      expect(curve.startsWith("cubic-bezier(")).toBe(true);
    }
    expect(MOTION_DURATIONS.hover).toBeLessThan(100);
    expect(MOTION_DURATIONS.open).toBeGreaterThan(MOTION_DURATIONS.close);
    expect(MOTION_DURATIONS.move).toBeGreaterThan(MOTION_DURATIONS.close);
  });

  it("detects prefers-reduced-motion safely", () => {
    const orig = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as typeof window.matchMedia;
    expect(prefersReducedMotion()).toBe(true);
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as typeof window.matchMedia;
    expect(prefersReducedMotion()).toBe(false);
    window.matchMedia = orig;
  });

  it("computes velocity-coupled tilt and pickup scale with clamping", () => {
    const el = document.createElement("div");
    const ctrl = createDragTiltController(() => el, { maxTiltDeg: 8 });
    ctrl.start(100, 100);
    ctrl.move(260, 100);
    for (let i = 0; i < 8; i++) {
      ctrl.step(1 / 60);
    }
    const mid = ctrl.getState();
    expect(mid.tiltDeg).toBeGreaterThan(0);
    expect(mid.tiltDeg).toBeLessThanOrEqual(8);
    expect(mid.scale).toBeGreaterThan(1);
    expect(el.style.transform).toContain("rotate(");

    // After pointer stops moving, tilt decays smoothly back toward 0
    for (let i = 0; i < 60; i++) {
      ctrl.step(1 / 60);
    }
    expect(Math.abs(ctrl.getState().tiltDeg)).toBeLessThan(0.5);
    ctrl.stop();
  });

  it("tracks active element geometry in useSlidingIndicator", () => {
    function Harness({ active }: { active: number }) {
      const ref = useRef<HTMLDivElement | null>(null);
      const glider = useSlidingIndicator(ref, active);
      return (
        <div ref={ref} data-testid="track">
          <span
            data-testid="pill"
            data-visible={String(glider.visible)}
            data-animated={String(glider.animated)}
            style={glider.style}
          />
          <button type="button" className={active === 0 ? "is-active" : ""}>
            A
          </button>
          <button type="button" className={active === 1 ? "is-active" : ""}>
            B
          </button>
        </div>
      );
    }

    const { getByTestId, rerender } = render(<Harness active={0} />);
    const track = getByTestId("track");
    const buttons = track.querySelectorAll("button");
    vi.spyOn(track, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      width: 200,
      height: 32,
      right: 210,
      bottom: 52,
      x: 10,
      y: 20,
      toJSON: () => ({}),
    });
    vi.spyOn(buttons[0], "getBoundingClientRect").mockReturnValue({
      left: 14,
      top: 22,
      width: 80,
      height: 28,
      right: 94,
      bottom: 50,
      x: 14,
      y: 22,
      toJSON: () => ({}),
    });
    vi.spyOn(buttons[1], "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 22,
      width: 90,
      height: 28,
      right: 190,
      bottom: 50,
      x: 100,
      y: 22,
      toJSON: () => ({}),
    });

    rerender(<Harness active={1} />);
    const pill = getByTestId("pill");
    expect(pill.dataset.visible).toBe("true");
    expect(pill.dataset.animated).toBe("false");
    expect(pill.style.transform).toBe("translate3d(90px, 2px, 0px)");
    expect(pill.style.width).toBe("90px");

    rerender(<Harness active={0} />);
    expect(pill.dataset.animated).toBe("true");
    expect(pill.style.transform).toBe("translate3d(4px, 2px, 0px)");
    expect(pill.style.width).toBe("80px");
  });

  it("calls WAAPI animate on moved FLIP items when animate is supported", () => {
    const animateSpy = vi.fn();

    function FlipHarness({ order }: { order: string[] }) {
      const ref = useRef<HTMLDivElement | null>(null);
      useFlipGroup(ref, order.join(","));
      return (
        <div ref={ref}>
          {order.map((id) => (
            <div key={id} data-flip-id={id} data-testid={`item-${id}`}>
              {id}
            </div>
          ))}
        </div>
      );
    }

    const { getByTestId, rerender } = render(<FlipHarness order={["a", "b"]} />);
    const a = getByTestId("item-a");
    const b = getByTestId("item-b");
    a.animate = animateSpy;
    b.animate = animateSpy;
    let posA = 0;
    vi.spyOn(a, "getBoundingClientRect").mockImplementation(() => ({
      left: posA,
      top: 0,
      width: 100,
      height: 40,
      right: posA + 100,
      bottom: 40,
      x: posA,
      y: 0,
      toJSON: () => ({}),
    }));

    rerender(<FlipHarness order={["a", "b"]} />);
    posA = 120;
    rerender(<FlipHarness order={["b", "a"]} />);

    expect(animateSpy).toHaveBeenCalled();
  });

  it("cancels an in-flight FLIP animation before starting a new retargeted glide", () => {
    let midFlightOffset = 0;
    const cancelSpy = vi.fn(() => {
      midFlightOffset = 0;
    });
    const animateSpy = vi.fn().mockImplementation(() => {
      midFlightOffset = 50;
      return {
        playState: "running",
        cancel: cancelSpy,
        onfinish: null,
      };
    });

    function FlipHarness({ order }: { order: string[] }) {
      const ref = useRef<HTMLDivElement | null>(null);
      useFlipGroup(ref, order.join(","));
      return (
        <div ref={ref}>
          {order.map((id) => (
            <div key={id} data-flip-id={id} data-testid={`item-${id}`}>
              {id}
            </div>
          ))}
        </div>
      );
    }

    const { getByTestId, rerender } = render(<FlipHarness order={["a", "b"]} />);
    const a = getByTestId("item-a");
    const b = getByTestId("item-b");
    a.animate = animateSpy;
    b.animate = animateSpy;
    let posA = 0;
    vi.spyOn(a, "getBoundingClientRect").mockImplementation(() => {
      const left = posA + midFlightOffset;
      return {
        left,
        top: 0,
        width: 100,
        height: 40,
        right: left + 100,
        bottom: 40,
        x: left,
        y: 0,
        toJSON: () => ({}),
      };
    });

    rerender(<FlipHarness order={["a", "b"]} />);
    posA = 120;
    rerender(<FlipHarness order={["b", "a"]} />);
    posA = 40;
    rerender(<FlipHarness order={["a", "b"]} />);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(animateSpy).toHaveBeenCalledTimes(2);
    expect(animateSpy.mock.calls[1][0][0]).toEqual({
      transform: "translate3d(50.0px, 0.0px, 0)",
    });
  });

  it("pauses drag-tilt rAF loop once settled and wakes cleanly on next pointer move", () => {
    const callbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    let nextId = 1;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return nextId++;
    });
    window.cancelAnimationFrame = vi.fn();

    try {
      const el = document.createElement("div");
      const ctrl = createDragTiltController(() => el);
      ctrl.start(100, 100);
      expect(window.requestAnimationFrame).toHaveBeenCalledTimes(1);

      let now = performance.now();
      for (let i = 0; i < 140 && callbacks.length > 0; i++) {
        const cb = callbacks.shift()!;
        now += 16.67;
        cb(now);
      }
      // Loop stopped on its own once tilt and pickup scale settled
      expect(callbacks).toHaveLength(0);

      const callsAtRest = vi.mocked(window.requestAnimationFrame).mock.calls.length;
      ctrl.move(220, 100);
      expect(vi.mocked(window.requestAnimationFrame).mock.calls.length).toBe(callsAtRest + 1);
      ctrl.stop();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });
});
