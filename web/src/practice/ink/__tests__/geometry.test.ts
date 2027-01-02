// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildRulerPoints,
  buildStrokeOutline,
  clampScaleToBounds,
  clampTranslationToBounds,
  computeSelectionBounds,
  computeStrokeBBox,
  cornerPoint,
  createInkId,
  filterJitter,
  findStrokesHit,
  findStrokesInRect,
  hitTestResizeCorner,
  hitTestStroke,
  isPressureless,
  normalizeRect,
  oppositeCorner,
  pointInRect,
  PressureFilter,
  quantizeCoord,
  quantizePressure,
  radiusFor,
  scaleStroke,
  segmentIntersectsRect,
  shapePressure,
  smoothPressure,
  snapRulerEnd,
  splitStrokeByEraser,
  strokeIntersectsRect,
  StrokeStabilizer,
  translateStroke,
  velocityPressure,
  type InkStroke,
} from "../index";

function makeStroke(points: number[], width = 3, tool: InkStroke["tool"] = "pen"): InkStroke {
  return {
    id: createInkId("test"),
    tool,
    color: "ink",
    width,
    points,
    bbox: computeStrokeBBox(points, width),
    createdAt: 1700000000000,
  };
}

describe("ink geometry", () => {
  it("shapes stylus pressure with deadzone=0.02, gamma=0.75, and EMA smoothing", () => {
    expect(shapePressure(0)).toBe(0);
    expect(shapePressure(0.02)).toBe(0);
    expect(shapePressure(1)).toBeCloseTo(1, 6);

    const mid = shapePressure(0.5);
    expect(mid).toBeCloseTo(Math.pow((0.5 - 0.02) / 0.98, 0.75), 5);
    // Gamma < 1 boosts light/medium pressure above linear.
    expect(mid).toBeGreaterThan(0.5);

    const first = smoothPressure(null, 0.8);
    expect(first).toBeCloseTo(0.8, 6);
    const second = smoothPressure(first, 0.2);
    expect(second).toBeCloseTo(0.8 + 0.35 * (0.2 - 0.8), 6);
  });

  it("uses velocity-based taper fallback only for pressureless devices", () => {
    expect(isPressureless("mouse", 0.5)).toBe(true);
    expect(isPressureless("mouse", 0)).toBe(true);
    expect(isPressureless("touch", 0.5)).toBe(true);
    expect(isPressureless("pen", 0.5)).toBe(false);
    expect(isPressureless("pen", 0)).toBe(false);

    expect(velocityPressure(0)).toBeGreaterThan(velocityPressure(2));

    const mouseFilter = new PressureFilter("mouse", 0.5);
    expect(mouseFilter.usesVelocity).toBe(true);
    const pSlow = mouseFilter.next(10, 10, 0.5, 0);
    const pFast = mouseFilter.next(200, 10, 0.5, 20);
    expect(pFast).toBeLessThan(pSlow);

    const penFilter = new PressureFilter("pen", 0.2);
    expect(penFilter.usesVelocity).toBe(false);
    const pPen1 = penFilter.next(10, 10, 0.2, 0);
    const pPen2 = penFilter.next(12, 10, 0.9, 10);
    expect(pPen2).toBeGreaterThan(pPen1);

    // macOS Bluetooth pen reporting pressure: 0 falls back to velocity until live pressure arrives.
    const zeroPen = new PressureFilter("pen", 0);
    expect(zeroPen.usesVelocity).toBe(true);
    const pZero = zeroPen.next(10, 10, 0, 0);
    expect(pZero).toBeGreaterThan(0.3);
    const pLive = zeroPen.next(12, 10, 0.8, 10);
    expect(zeroPen.usesVelocity).toBe(false);
    expect(pLive).toBeGreaterThan(0);
  });

  it("quantizes coordinates and pressures accurately", () => {
    expect(quantizeCoord(12.349)).toBe(12.3);
    expect(quantizeCoord(12.351)).toBe(12.4);
    expect(quantizePressure(0.1236)).toBe(0.124);
    expect(quantizePressure(1.5)).toBe(1);
    expect(quantizePressure(-0.4)).toBe(0);
  });

  it("filters jitter while preserving endpoints and builds tapered polygon ribbon", () => {
    const raw = [0, 0, 0.4, 0.2, 0.2, 0.4, 0.3, 0.2, 0.4, 15, 0, 0.8, 30, 0, 0.5];
    const filtered = filterJitter(raw, 1);
    expect(filtered.length).toBe(9);
    expect(filtered.slice(-3)).toEqual([30, 0, 0.5]);

    const outline = buildStrokeOutline(filtered, 4, "pen");
    expect(outline.kind).toBe("polygon");
    if (outline.kind === "polygon") {
      expect(outline.points.length).toBeGreaterThan(20);
      expect(outline.points.every(Number.isFinite)).toBe(true);
    }

    // Highlighter maintains uniform nominal radius regardless of pressure.
    expect(radiusFor(0.1, 16, "highlighter")).toBe(8);
    expect(radiusFor(1.0, 16, "highlighter")).toBe(8);
    expect(radiusFor(0.1, 4, "pen")).toBeLessThan(radiusFor(1.0, 4, "pen"));
  });

  it("produces a crisp dot outline for taps shorter than 1.5px", () => {
    const single = buildStrokeOutline([42, 84, 0.6], 3, "pen");
    expect(single.kind).toBe("dot");
    if (single.kind === "dot") {
      expect(single.x).toBe(42);
      expect(single.y).toBe(84);
      expect(single.r).toBeCloseTo(radiusFor(0.6, 3, "pen"), 5);
    }

    const tinyTap = buildStrokeOutline([10, 20, 0.5, 10.6, 20.5, 0.7], 3, "pen");
    expect(tinyTap.kind).toBe("dot");
  });

  it("snaps straight-line ruler to 0/45/90 degrees within threshold", () => {
    const horizontal = snapRulerEnd(10, 20, 110, 24);
    expect(horizontal.snapped).toBe(true);
    expect(horizontal.y).toBe(20);
    expect(horizontal.x).toBeCloseTo(110, 4);

    const diagonal = snapRulerEnd(0, 0, 100, 103);
    expect(diagonal.snapped).toBe(true);
    expect(diagonal.x).toBeCloseTo(diagonal.y, 4);

    const vertical = snapRulerEnd(50, 10, 52, 160);
    expect(vertical.snapped).toBe(true);
    expect(vertical.x).toBe(50);

    const free = snapRulerEnd(0, 0, 100, 28);
    expect(free.snapped).toBe(false);
    expect(free.x).toBe(100);
    expect(free.y).toBe(28);

    const pts = buildRulerPoints(0, 0, 40, 0, 0.6, 10);
    expect(pts.length).toBe(5 * 3);
    expect(pts[0]).toBe(0);
    expect(pts[pts.length - 3]).toBe(40);
  });

  it("hit-tests strokes with bbox rejection and segment distance", () => {
    const stroke = makeStroke([0, 0, 0.8, 100, 0, 0.8], 4);
    const far = findStrokesHit([stroke], { ax: 50, ay: 40, bx: 50, by: 50, radius: 10 });
    expect(far).toHaveLength(0);

    const hit = findStrokesHit([stroke], { ax: 50, ay: -15, bx: 50, by: 15, radius: 6 });
    expect(hit).toHaveLength(1);
    expect(hit[0].id).toBe(stroke.id);

    const dot = makeStroke([20, 30, 0.7], 4);
    expect(hitTestStroke(dot, { ax: 25, ay: 30, bx: 30, by: 30, radius: 6 })).toBe(true);
    expect(hitTestStroke(dot, { ax: 40, ay: 30, bx: 45, by: 30, radius: 4 })).toBe(false);
  });

  it("splits intersected stroke into surviving pieces and discards tiny crumbs", () => {
    const stroke = makeStroke([0, 50, 0.8, 120, 50, 0.8], 3);

    // Miss returns null.
    expect(splitStrokeByEraser(stroke, { ax: 60, ay: 0, bx: 60, by: 10, radius: 8 })).toBeNull();

    // Slice through the middle yields two distinct strokes with fresh IDs and accurate bboxes.
    const split = splitStrokeByEraser(stroke, { ax: 60, ay: 40, bx: 60, by: 60, radius: 10 });
    expect(split).not.toBeNull();
    expect(split!).toHaveLength(2);
    expect(split![0].id).not.toBe(stroke.id);
    expect(split![1].id).not.toBe(stroke.id);
    expect(split![0].id).not.toBe(split![1].id);
    expect(split![0].bbox[2]).toBeLessThan(55);
    expect(split![1].bbox[0]).toBeGreaterThan(65);
    expect(split![0].tool).toBe("pen");
    expect(split![0].color).toBe("ink");

    // Erasing a tiny 6px stroke completely leaves no crumbs.
    const tiny = makeStroke([0, 0, 0.8, 6, 0, 0.8], 3);
    const wiped = splitStrokeByEraser(tiny, { ax: 3, ay: 0, bx: 3, by: 0, radius: 12 });
    expect(wiped).toEqual([]);
  });

  it("smooths slow jitter with StrokeStabilizer while preserving exact endpoints", () => {
    const off = new StrokeStabilizer("off");
    expect(off.next(10, 20, 0)).toEqual({ x: 10, y: 20 });
    expect(off.next(15, 25, 10)).toEqual({ x: 15, y: 25 });

    const smooth = new StrokeStabilizer("smooth");
    expect(smooth.next(10, 10, 0)).toEqual({ x: 10, y: 10 });
    // Slow small step is damped relative to raw displacement
    const slow = smooth.next(12, 10, 20);
    expect(slow.x).toBeGreaterThan(10);
    expect(slow.x).toBeLessThan(12);
    // Exact pen-lift finish avoids clipped tails
    expect(smooth.finish(30, 15)).toEqual({ x: 30, y: 15 });

    const light = new StrokeStabilizer("light");
    expect(light.next(0, 0, 0)).toEqual({ x: 0, y: 0 });
    const lightSlow = light.next(2, 0, 20);
    expect(lightSlow.x).toBeGreaterThan(slow.x - 10);
    // Fast stroke has minimal lag
    const fast = light.next(80, 0, 25);
    expect(fast.x).toBeGreaterThan(70);
  });

  it("selects strokes accurately with segment-vs-rect testing and translates immutably", () => {
    expect(normalizeRect(80, 90, 20, 30)).toEqual([20, 30, 80, 90]);
    expect(pointInRect(10, 15, [12, 12, 20, 20], 4)).toBe(true);
    expect(pointInRect(5, 15, [12, 12, 20, 20], 4)).toBe(false);

    // Diagonal stroke from (0, 0) to (100, 100): bottom-left corner of bbox is empty.
    const diag = makeStroke([0, 0, 0.7, 100, 100, 0.7], 4);
    const dot = makeStroke([200, 40, 0.8], 4);
    const cornerMiss: [number, number, number, number] = [0, 75, 25, 100];
    const centerHit: [number, number, number, number] = [40, 40, 60, 60];
    expect(segmentIntersectsRect(0, 0, 100, 100, cornerMiss)).toBe(false);
    expect(segmentIntersectsRect(0, 0, 100, 100, centerHit)).toBe(true);
    expect(strokeIntersectsRect(diag, cornerMiss)).toBe(false);
    expect(strokeIntersectsRect(diag, centerHit)).toBe(true);
    expect(strokeIntersectsRect(dot, [195, 35, 205, 45])).toBe(true);
    expect(findStrokesInRect([diag, dot], [190, 30, 210, 50]).map((s) => s.id)).toEqual([dot.id]);

    // Translation preserves original object and updates quantized points & bbox.
    expect(translateStroke(diag, 0, 0)).toBe(diag);
    const moved = translateStroke(diag, 15.24, -8.76);
    expect(moved).not.toBe(diag);
    expect(moved.id).toBe(diag.id);
    expect(moved.points).toEqual([15.2, -8.8, 0.7, 115.2, 91.2, 0.7]);
    expect(diag.points).toEqual([0, 0, 0.7, 100, 100, 0.7]);
    expect(moved.bbox[0]).toBeCloseTo(12.7, 1);
    expect(moved.bbox[2]).toBeCloseTo(117.7, 1);

    const bounds = computeSelectionBounds([diag, dot]);
    expect(bounds).not.toBeNull();
    expect(clampTranslationToBounds([10, 10, 50, 50], -30, 80, 100, 100, 2)).toEqual({
      dx: -8,
      dy: 48,
    });
    expect(clampTranslationToBounds([0, 0, 120, 40], 20, 10, 100, 100, 2)).toEqual({
      dx: 0,
      dy: 10,
    });

    // Resize corners & immutable uniform stroke scaling
    expect(cornerPoint([10, 20, 110, 120], "se")).toEqual({ x: 110, y: 120 });
    expect(oppositeCorner("se")).toBe("nw");
    expect(hitTestResizeCorner(117, 127, [10, 20, 110, 120], 6, 14)).toBe("se");
    expect(hitTestResizeCorner(60, 70, [10, 20, 110, 120], 6, 14)).toBeNull();

    const scaled = scaleStroke(makeStroke([10, 10, 0.7, 60, 60, 0.7], 4), 10, 10, 2);
    expect(scaled.points).toEqual([10, 10, 0.7, 110, 110, 0.7]);
    expect(scaled.width).toBe(8);
    expect(clampScaleToBounds([10, 10, 50, 50], 10, 10, 5, 0.2, 6, 100, 100, 2)).toBeCloseTo(
      2.2,
      2,
    );
  });
});
