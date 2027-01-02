// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  clipDisplayAreaToBounds,
  computeAspectMatchedTabletArea,
  computeRotatedTabletArea,
  computeStrokeBBox,
  HistoryManager,
  mapNormalizedTabletPoint,
  normalizeTabletRotation,
  tabletAreasClose,
  type InkStroke,
} from "../index";

function makeStroke(id: string): InkStroke {
  const points = [10, 20, 0.5, 40, 50, 0.6];
  return {
    id,
    tool: "pen",
    color: "ink",
    width: 2.5,
    points,
    bbox: computeStrokeBBox(points, 2.5),
    createdAt: 1,
  };
}

describe("HistoryManager", () => {
  it("isolates undo/redo stacks per page and enforces configurable depth", () => {
    const history = new HistoryManager(3);
    expect(history.getLimit()).toBe(3);

    history.push("p1", { type: "add", stroke: makeStroke("s1") });
    history.push("p1", { type: "add", stroke: makeStroke("s2") });
    history.push("p1", { type: "add", stroke: makeStroke("s3") });
    history.push("p1", { type: "add", stroke: makeStroke("s4") });

    // Depth capped at 3: s1 evicted
    expect(history.getDepth("p1")).toEqual({ undo: 3, redo: 0 });
    expect(history.canUndo("p2")).toBe(false);

    history.push("p2", { type: "add", stroke: makeStroke("p2_s1") });
    expect(history.getDepth("p2")).toEqual({ undo: 1, redo: 0 });

    const undone = history.undo("p1");
    expect(undone?.type === "add" && undone.stroke.id).toBe("s4");
    expect(history.canRedo("p1")).toBe(true);
    expect(history.canRedo("p2")).toBe(false);

    const redone = history.redo("p1");
    expect(redone?.type === "add" && redone.stroke.id).toBe("s4");

    // Pushing after undo clears redo branch
    history.undo("p1");
    history.push("p1", { type: "add", stroke: makeStroke("s5") });
    expect(history.canRedo("p1")).toBe(false);

    history.clearPage("p1");
    expect(history.canUndo("p1")).toBe(false);
    expect(history.canUndo("p2")).toBe(true);

    history.clear();
    expect(history.canUndo("p2")).toBe(false);
  });
});

describe("tabletArea shared math", () => {
  it("matches OTD and Bluetooth rotation + aspect-ratio math across orientations", () => {
    expect(normalizeTabletRotation(-90)).toBe(270);
    expect(normalizeTabletRotation(450)).toBe(90);

    const base = { width: 160, height: 100, x: 80.25, y: 50.75, rotation: 0 };
    expect(computeRotatedTabletArea(base, 90)).toEqual({
      width: 100,
      height: 160,
      x: 80.3,
      y: 50.8,
      rotation: 90,
    });

    const wide = computeAspectMatchedTabletArea(base, 0, { width: 1038, height: 549 });
    expect(wide?.width).toBe(160);
    expect(Math.abs((wide?.height ?? 0) - 84.6)).toBeLessThanOrEqual(0.1);

    const narrow = computeAspectMatchedTabletArea(base, 0, { width: 603, height: 496 });
    expect(narrow?.height).toBe(100);
    expect(Math.abs((narrow?.width ?? 0) - 121.6)).toBeLessThanOrEqual(0.1);

    expect(
      tabletAreasClose(
        { width: 160, height: 100, x: 80, y: 50, rotation: 0 },
        { width: 160.2, height: 99.8, x: 80.1, y: 49.9, rotation: 360 },
      ),
    ).toBe(true);

    // Bluetooth point mapping parity for landscape and portrait hardware
    expect(mapNormalizedTabletPoint(0.25, 0.75, 16000, 10000, 0)).toEqual({ x: 0.25, y: 0.75 });
    expect(mapNormalizedTabletPoint(0.25, 0.75, 16000, 10000, 90)).toEqual({ x: 0.25, y: 0.25 });
    expect(mapNormalizedTabletPoint(0.25, 0.75, 16000, 10000, 270)).toEqual({ x: 0.75, y: 0.75 });
    expect(mapNormalizedTabletPoint(0.25, 0.75, 10000, 16000, 90)).toEqual({ x: 0.25, y: 0.75 });

    // Aspect lock produces circular mapping on square display
    const pTop = mapNormalizedTabletPoint(0.5, 0.2, 16000, 10000, 0, {
      displayWidth: 600,
      displayHeight: 600,
      lockAspectRatio: true,
    });
    const pRight = mapNormalizedTabletPoint(0.5 + 0.3 * (10000 / 16000), 0.5, 16000, 10000, 0, {
      displayWidth: 600,
      displayHeight: 600,
      lockAspectRatio: true,
    });
    expect(Math.abs(pRight.x - 0.5 - (0.5 - pTop.y))).toBeLessThan(1e-6);

    const clipped = clipDisplayAreaToBounds(
      { left: -50, top: 20, width: 400, height: 300 },
      { x: 0, y: 0, width: 1280, height: 800 },
    );
    expect(clipped).toEqual({ left: 0, top: 20, width: 350, height: 300, x: 175, y: 170 });
  });
});
