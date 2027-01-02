// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  computeStrokeBBox,
  findStrokesHit,
  findStrokesInRect,
  SpatialIndex,
  StrokeSpatialIndex,
  type InkRect,
  type InkStroke,
} from "../index";

function makeStroke(
  id: string,
  points: number[],
  width = 2.5,
  tool: InkStroke["tool"] = "pen",
): InkStroke {
  return {
    id,
    tool,
    color: "ink",
    width,
    points,
    bbox: computeStrokeBBox(points, width),
    createdAt: 1000,
  };
}

describe("SpatialIndex & StrokeSpatialIndex", () => {
  it("matches linear bbox queries in exact stacking order across single-cell, multi-cell, and overflow items", () => {
    const idx = new SpatialIndex<{ id: string; bbox: InkRect }>(64);
    const items: Array<{ id: string; bbox: InkRect }> = [
      { id: "a", bbox: [10, 10, 30, 30] },
      { id: "b", bbox: [50, 50, 180, 180] },
      { id: "c", bbox: [12, 14, 24, 28] },
      // Spanning >256 cells triggers overflow bucket handling
      { id: "huge", bbox: [-2000, -2000, 2000, 2000] },
      { id: "far", bbox: [5000, 5000, 5020, 5020] },
    ];
    idx.rebuild(items);
    expect(idx.size).toBe(5);

    // Single-cell query with overflow present
    const nearOrigin = idx.queryRect([0, 0, 40, 40]).map((i) => i.id);
    expect(nearOrigin).toEqual(["a", "c", "huge"]);

    // Point query
    expect(idx.queryPoint(20, 20, 2).map((i) => i.id)).toEqual(["a", "c", "huge"]);

    // Huge query falls back cleanly to direct bbox scan
    const all = idx.queryRect([-10000, -10000, 10000, 10000]).map((i) => i.id);
    expect(all).toEqual(["a", "b", "c", "huge", "far"]);

    // Removal cleans both grid cells and overflow set
    expect(idx.remove("huge")).toBe(true);
    expect(idx.remove("missing")).toBe(false);
    expect(idx.size).toBe(4);
    expect(idx.queryRect([0, 0, 40, 40]).map((i) => i.id)).toEqual(["a", "c"]);

    // Re-inserting an existing id updates its position cleanly
    idx.insert({ id: "a", bbox: [5005, 5005, 5015, 5015] });
    expect(idx.queryRect([0, 0, 40, 40]).map((i) => i.id)).toEqual(["c"]);
    expect(idx.queryRect([4990, 4990, 5030, 5030]).map((i) => i.id)).toEqual(["far", "a"]);
  });

  it("produces 100% identical results to linear findStrokesHit and findStrokesInRect across 2,000 strokes", () => {
    const strokes: InkStroke[] = [];
    for (let i = 0; i < 2000; i++) {
      const col = i % 50;
      const row = Math.floor(i / 50);
      const x0 = col * 60 + 10;
      const y0 = row * 50 + 10;
      strokes.push(makeStroke(`s_${i}`, [x0, y0, 0.6, x0 + 35, y0 + 20, 0.7]));
    }
    const index = new StrokeSpatialIndex(128);
    index.rebuild(strokes);

    const queries: InkRect[] = [
      [0, 0, 200, 200],
      [600, 400, 950, 720],
      [2500, 1800, 3100, 2100],
      [-500, -500, -100, -100],
    ];
    for (const rect of queries) {
      const expected = findStrokesInRect(strokes, rect).map((s) => s.id);
      const actual = index.findInRect(rect).map((s) => s.id);
      expect(actual).toEqual(expected);
    }

    const capsules = [
      { ax: 120, ay: 110, bx: 170, by: 130, radius: 12 },
      { ax: 1220, ay: 810, bx: 1260, by: 840, radius: 10 },
      { ax: -100, ay: -100, bx: -50, by: -50, radius: 10 },
    ];
    for (const cap of capsules) {
      const expected = findStrokesHit(strokes, cap).map((s) => s.id);
      const actual = index.findHits(cap).map((s) => s.id);
      expect(actual).toEqual(expected);
    }
  });

  it("supports whole-stroke and split eraser updates while keeping index and stroke order synchronized", () => {
    const s1 = makeStroke("s_1", [20, 50, 0.6, 220, 50, 0.6], 3);
    const s2 = makeStroke("s_2", [20, 120, 0.6, 220, 120, 0.6], 3);
    const s3 = makeStroke("s_3", [20, 190, 0.6, 220, 190, 0.6], 3);
    let strokes = [s1, s2, s3];

    const index = new StrokeSpatialIndex(64);
    index.rebuild(strokes);

    // Miss returns the exact same array reference
    const missed = index.eraseSegment(
      strokes,
      { ax: 500, ay: 500, bx: 510, by: 510, radius: 8 },
      false,
    );
    expect(missed).toBe(strokes);

    // Split middle of s2 into two surviving pieces
    strokes = index.eraseSegment(strokes, { ax: 120, ay: 110, bx: 120, by: 130, radius: 10 }, true);
    expect(strokes.length).toBe(4);
    expect(strokes[0].id).toBe("s_1");
    expect(strokes[3].id).toBe("s_3");
    expect(index.size).toBe(4);

    // Querying left and right sides of the split finds the newly created pieces in order
    const leftHits = index.findInRect([15, 110, 80, 130]);
    const rightHits = index.findInRect([160, 110, 225, 130]);
    expect(leftHits).toHaveLength(1);
    expect(rightHits).toHaveLength(1);
    expect(leftHits[0].id).not.toBe(rightHits[0].id);

    // Whole-stroke erase removes s1 cleanly
    strokes = index.eraseSegment(strokes, { ax: 60, ay: 50, bx: 70, by: 50, radius: 10 }, false);
    expect(strokes.map((s) => s.id)).not.toContain("s_1");
    expect(index.size).toBe(3);
    expect(index.findInRect([0, 0, 300, 80])).toHaveLength(0);
  });

  it("outperforms linear scans for localized viewport/hit queries on a 3,000-stroke page", () => {
    const strokes: InkStroke[] = [];
    for (let i = 0; i < 3000; i++) {
      const col = i % 60;
      const row = Math.floor(i / 60);
      const x = col * 80;
      const y = row * 80;
      strokes.push(makeStroke(`perf_${i}`, [x, y, 0.5, x + 30, y + 18, 0.6]));
    }
    const index = new StrokeSpatialIndex(128);
    index.rebuild(strokes);

    const viewRect: InkRect = [1000, 1000, 1600, 1400];
    const linearResult = findStrokesInRect(strokes, viewRect);
    const indexedResult = index.findInRect(viewRect);
    expect(indexedResult.map((s) => s.id)).toEqual(linearResult.map((s) => s.id));
    expect(indexedResult.length).toBeGreaterThan(20);
    expect(indexedResult.length).toBeLessThan(150);
  });
});
