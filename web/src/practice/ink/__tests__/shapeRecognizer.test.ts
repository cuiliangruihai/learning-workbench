// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildShapePoints, recognizeShape, shapeCenter, updateShapeFromPointer } from "../index";

function toFlat(pts: Array<[number, number]>, p = 0.6): number[] {
  const out: number[] = [];
  for (const [x, y] of pts) out.push(x, y, p);
  return out;
}

function samplePolygon(
  corners: Array<[number, number]>,
  stepsPerEdge = 12,
  wobble = 0,
  gapRatio = 0,
): number[] {
  const pts: Array<[number, number]> = [];
  const totalEdges = corners.length;
  for (let e = 0; e < totalEdges; e++) {
    const a = corners[e];
    const b = corners[(e + 1) % totalEdges];
    const endT = e === totalEdges - 1 ? 1 - gapRatio : 1;
    const steps =
      e === totalEdges - 1 ? Math.max(2, Math.round(stepsPerEdge * endT)) : stepsPerEdge;
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * endT;
      const noise = wobble ? Math.sin(e * 5 + i * 1.7) * wobble : 0;
      pts.push([a[0] + (b[0] - a[0]) * t + noise, a[1] + (b[1] - a[1]) * t - noise * 0.6]);
    }
  }
  return toFlat(pts);
}

describe("shapeRecognizer", () => {
  it("recognizes straight lines with subtle axis snapping", () => {
    const horiz: Array<[number, number]> = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      horiz.push([40 + t * 180, 100 + Math.sin(t * Math.PI) * 2.5 + t * 6]);
    }
    const line = recognizeShape(toFlat(horiz));
    expect(line?.kind).toBe("line");
    if (line?.kind === "line") {
      // Near-horizontal end snaps to exact start.y
      expect(line.end.y).toBeCloseTo(line.start.y, 4);
      const pts = buildShapePoints(line, 0.7);
      expect(pts.length).toBeGreaterThanOrEqual(6);
      expect(pts[1]).toBeCloseTo(pts[pts.length - 2], 1);
    }
  });

  it("recognizes wobbly circles and ellipses with a small closing gap", () => {
    const circlePts: Array<[number, number]> = [];
    for (let i = 0; i <= 44; i++) {
      const a = (i / 48) * Math.PI * 2; // leaves a small gap
      const r = 60 + Math.sin(a * 5) * 3;
      circlePts.push([150 + Math.cos(a) * r, 150 + Math.sin(a) * (r * 0.94)]);
    }
    const circle = recognizeShape(toFlat(circlePts));
    expect(circle?.kind).toBe("circle");
    if (circle?.kind === "circle") {
      expect(circle.cx).toBeCloseTo(150, -1);
      expect(circle.cy).toBeCloseTo(150, -1);
      expect(circle.r).toBeGreaterThan(52);
      expect(circle.r).toBeLessThan(66);
      const sampled = buildShapePoints(circle, 0.6);
      expect(sampled.length).toBeGreaterThanOrEqual(48 * 3);
      expect(sampled[0]).toBeCloseTo(sampled[sampled.length - 3], 1);
      expect(sampled[1]).toBeCloseTo(sampled[sampled.length - 2], 1);
    }

    const ellipsePts: Array<[number, number]> = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      ellipsePts.push([200 + Math.cos(a) * 100, 140 + Math.sin(a) * 45]);
    }
    const ellipse = recognizeShape(toFlat(ellipsePts));
    expect(ellipse?.kind).toBe("ellipse");
    if (ellipse?.kind === "ellipse") {
      expect(ellipse.rx).toBeGreaterThan(ellipse.ry * 1.6);
    }
  });

  it("recognizes rectangles, snaps near-squares, and handles rotated rectangles", () => {
    const nearSquare = samplePolygon(
      [
        [40, 40],
        [146, 40],
        [146, 140],
        [40, 140],
      ],
      14,
      1.8,
      0.06,
    );
    const rect = recognizeShape(nearSquare);
    expect(rect?.kind).toBe("rectangle");
    if (rect?.kind === "rectangle") {
      const w = Math.hypot(
        rect.corners[1].x - rect.corners[0].x,
        rect.corners[1].y - rect.corners[0].y,
      );
      const h = Math.hypot(
        rect.corners[2].x - rect.corners[1].x,
        rect.corners[2].y - rect.corners[1].y,
      );
      expect(Math.abs(w - h)).toBeLessThan(1);
      const pts = buildShapePoints(rect, 0.5);
      expect(pts[0]).toBeCloseTo(pts[pts.length - 3], 1);
      expect(pts[1]).toBeCloseTo(pts[pts.length - 2], 1);
    }

    const angle = (28 * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rot = (x: number, y: number): [number, number] => [
      200 + x * cos - y * sin,
      200 + x * sin + y * cos,
    ];
    const rotated = samplePolygon(
      [rot(-80, -45), rot(80, -45), rot(80, 45), rot(-80, 45)],
      14,
      1.2,
    );
    const rShape = recognizeShape(rotated);
    expect(rShape?.kind).toBe("rectangle");
  });

  it("recognizes triangles including wobbly right and equilateral triangles", () => {
    const tri = recognizeShape(
      samplePolygon(
        [
          [120, 40],
          [200, 175],
          [40, 175],
        ],
        14,
        1.5,
        0.04,
      ),
    );
    expect(tri?.kind).toBe("triangle");

    const rightTri = recognizeShape(
      samplePolygon(
        [
          [50, 50],
          [50, 180],
          [190, 180],
        ],
        14,
        1.2,
      ),
    );
    expect(rightTri?.kind).toBe("triangle");
  });

  it("rejects freehand writing, waves, figure-8 loops, and tiny dots", () => {
    expect(recognizeShape([10, 10, 0.6, 14, 12, 0.6])).toBeNull();

    const wave: Array<[number, number]> = [];
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      wave.push([20 + t * 180, 100 + Math.sin(t * Math.PI * 3) * 35]);
    }
    expect(recognizeShape(toFlat(wave))).toBeNull();

    const fig8: Array<[number, number]> = [];
    for (let i = 0; i <= 48; i++) {
      const t = (i / 48) * Math.PI * 2;
      fig8.push([120 + Math.sin(t) * 60, 120 + Math.sin(t * 2) * 45]);
    }
    expect(recognizeShape(toFlat(fig8))).toBeNull();
  });

  it("resizes snapped shapes smoothly from pointer drags", () => {
    const line = updateShapeFromPointer(
      { kind: "line", start: { x: 0, y: 0 }, end: { x: 100, y: 0 } },
      100,
      { x: 150, y: 4 },
    );
    expect(line).toEqual({ kind: "line", start: { x: 0, y: 0 }, end: { x: 150, y: 0 } });

    const circle = { kind: "circle" as const, cx: 100, cy: 100, r: 50 };
    expect(shapeCenter(circle)).toEqual({ x: 100, y: 100 });
    const scaled = updateShapeFromPointer(circle, 50, { x: 200, y: 100 });
    expect(scaled).toEqual({ kind: "circle", cx: 100, cy: 100, r: 100 });
  });

  it("recognizes one-barb and two-barb single-stroke arrows without misclassifying 7, V, or checkmarks", () => {
    // Horizontal shaft + single barb folded back ~30°
    const oneBarb: Array<[number, number]> = [];
    for (let i = 0; i <= 16; i++) {
      oneBarb.push([40 + i * 10, 100]);
    }
    for (let i = 1; i <= 5; i++) {
      oneBarb.push([200 - i * 4, 100 - i * 2.5]);
    }
    const a1 = recognizeShape(toFlat(oneBarb));
    expect(a1?.kind).toBe("arrow");
    if (a1?.kind === "arrow") {
      expect(a1.end.y).toBeCloseTo(a1.start.y, 4);
      expect(shapeCenter(a1)).toEqual(a1.start);
      const stretched = updateShapeFromPointer(a1, 160, { x: 260, y: 102 });
      expect(stretched).toEqual({
        kind: "arrow",
        start: { x: 40, y: 100 },
        end: { x: 260, y: 100 },
      });
      const pts = buildShapePoints(a1, 0.7);
      expect(pts.length).toBeGreaterThan(24);
    }

    // Shaft -> left barb -> tip -> right barb in one stroke
    const twoBarb: Array<[number, number]> = [
      [40, 120],
      [80, 120],
      [120, 120],
      [160, 120],
      [180, 120],
      [164, 108],
      [158, 104],
      [180, 120],
      [164, 132],
      [158, 136],
    ];
    expect(recognizeShape(toFlat(twoBarb))?.kind).toBe("arrow");

    // Digit 7 (short top bar, long diagonal stem) must NOT become an arrow
    const digit7: Array<[number, number]> = [
      [60, 60],
      [80, 60],
      [100, 60],
      [90, 90],
      [80, 120],
      [70, 150],
    ];
    expect(recognizeShape(toFlat(digit7))).toBeNull();

    // Checkmark (short downstroke, long upstroke) must NOT become an arrow
    const check: Array<[number, number]> = [
      [60, 110],
      [75, 128],
      [90, 145],
      [115, 110],
      [140, 75],
      [165, 40],
    ];
    expect(recognizeShape(toFlat(check))).toBeNull();

    // V shape (two equal legs) must NOT become an arrow
    const vShape: Array<[number, number]> = [
      [60, 60],
      [75, 90],
      [90, 120],
      [105, 90],
      [120, 60],
    ];
    expect(recognizeShape(toFlat(vShape))).toBeNull();
  });
});
