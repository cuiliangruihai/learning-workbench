// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  computeStrokeBBox,
  filterStrokesInRect,
  recognizeChoiceLetter,
  type InkStroke,
} from "../index";

function makeStroke(id: string, pts: Array<[number, number]>, jitter = 0): InkStroke {
  const flat: number[] = [];
  pts.forEach(([x, y], idx) => {
    const jx = jitter ? Math.sin(idx * 2.1) * jitter : 0;
    const jy = jitter ? Math.cos(idx * 1.7) * jitter : 0;
    flat.push(x + jx, y + jy, 0.65);
  });
  return {
    id,
    tool: "pen",
    color: "ink",
    width: 3,
    points: flat,
    bbox: computeStrokeBBox(flat, 3),
    createdAt: 1700000000000,
  };
}

function densify(pts: Array<[number, number]>, steps = 8): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

describe("choiceRecognizer", () => {
  it("recognizes multi-stroke, single-stroke, slanted, and lowercase A", () => {
    const classicA = [
      makeStroke(
        "a1",
        densify([
          [120, 40],
          [100, 90],
        ]),
      ),
      makeStroke(
        "a2",
        densify([
          [120, 40],
          [140, 90],
        ]),
      ),
      makeStroke(
        "a3",
        densify([
          [108, 70],
          [132, 70],
        ]),
      ),
    ];
    const res1 = recognizeChoiceLetter(classicA);
    expect(res1?.letter).toBe("A");
    expect(res1?.lowConfidence).toBe(false);

    const singleA = [
      makeStroke(
        "as1",
        densify([
          [100, 92],
          [120, 42],
          [142, 92],
        ]),
        0.9,
      ),
      makeStroke(
        "as2",
        densify([
          [106, 72],
          [136, 70],
        ]),
        0.7,
      ),
    ];
    expect(recognizeChoiceLetter(singleA)?.letter).toBe("A");

    const slantedA = [
      makeStroke(
        "ai1",
        densify([
          [126, 40],
          [98, 90],
        ]),
      ),
      makeStroke(
        "ai2",
        densify([
          [126, 40],
          [142, 90],
        ]),
      ),
      makeStroke(
        "ai3",
        densify([
          [108, 70],
          [136, 68],
        ]),
      ),
    ];
    expect(recognizeChoiceLetter(slantedA)?.letter).toBe("A");

    const lowerA = [
      makeStroke("al1", [
        [136, 62],
        [124, 54],
        [108, 58],
        [102, 72],
        [108, 86],
        [124, 88],
        [136, 78],
        [137, 58],
        [139, 90],
      ]),
    ];
    expect(recognizeChoiceLetter(lowerA)?.letter).toBe("A");
  });

  it("recognizes multi-stroke, continuous, and lowercase B distinctly from D", () => {
    const classicB = [
      makeStroke(
        "b1",
        densify([
          [100, 40],
          [100, 90],
        ]),
      ),
      makeStroke(
        "b2",
        densify([
          [100, 40],
          [124, 42],
          [132, 52],
          [122, 62],
          [100, 63],
        ]),
      ),
      makeStroke(
        "b3",
        densify([
          [100, 63],
          [128, 65],
          [136, 77],
          [126, 90],
          [100, 90],
        ]),
      ),
    ];
    const resB = recognizeChoiceLetter(classicB);
    expect(resB?.letter).toBe("B");
    expect(resB?.lowConfidence).toBe(false);

    const continuousB = [
      makeStroke(
        "bc1",
        densify([
          [100, 90],
          [100, 40],
          [126, 42],
          [132, 52],
          [118, 63],
          [102, 64],
          [128, 66],
          [136, 78],
          [124, 90],
          [100, 90],
        ]),
        0.7,
      ),
    ];
    expect(recognizeChoiceLetter(continuousB)?.letter).toBe("B");

    const lowerB = [
      makeStroke(
        "bl1",
        densify([
          [100, 40],
          [100, 90],
        ]),
      ),
      makeStroke(
        "bl2",
        densify([
          [100, 68],
          [116, 60],
          [132, 66],
          [134, 80],
          [124, 90],
          [108, 90],
          [100, 82],
        ]),
      ),
    ];
    expect(recognizeChoiceLetter(lowerB)?.letter).toBe("B");
  });

  it("recognizes C drawn either top-to-bottom or bottom-to-top", () => {
    const arcPts: Array<[number, number]> = [
      [136, 48],
      [124, 40],
      [108, 42],
      [98, 54],
      [96, 66],
      [100, 78],
      [112, 88],
      [126, 90],
      [136, 82],
    ];
    const resTop = recognizeChoiceLetter([makeStroke("c1", arcPts, 0.8)]);
    expect(resTop?.letter).toBe("C");
    expect(resTop?.lowConfidence).toBe(false);

    const resBot = recognizeChoiceLetter([makeStroke("c2", [...arcPts].reverse(), 0.8)]);
    expect(resBot?.letter).toBe("C");
  });

  it("recognizes D (2-stroke, single-stroke, overhang, lowercase d)", () => {
    const classicD = [
      makeStroke(
        "d1",
        densify([
          [100, 40],
          [100, 90],
        ]),
      ),
      makeStroke(
        "d2",
        densify([
          [100, 40],
          [120, 42],
          [134, 52],
          [140, 65],
          [134, 78],
          [120, 88],
          [100, 90],
        ]),
      ),
    ];
    const resD = recognizeChoiceLetter(classicD);
    expect(resD?.letter).toBe("D");
    expect(resD?.lowConfidence).toBe(false);

    const singleD = [
      makeStroke(
        "ds1",
        densify([
          [100, 90],
          [100, 40],
          [122, 42],
          [138, 56],
          [140, 66],
          [134, 80],
          [120, 89],
          [100, 90],
        ]),
        0.7,
      ),
    ];
    expect(recognizeChoiceLetter(singleD)?.letter).toBe("D");

    const overhangD = [
      makeStroke(
        "do1",
        densify([
          [104, 40],
          [104, 90],
        ]),
      ),
      makeStroke(
        "do2",
        densify([
          [96, 44],
          [120, 42],
          [136, 54],
          [140, 66],
          [134, 80],
          [118, 90],
          [96, 88],
        ]),
      ),
    ];
    expect(recognizeChoiceLetter(overhangD)?.letter).toBe("D");
  });

  it("ignores empty or tiny speck input and respects allowed option keys", () => {
    expect(recognizeChoiceLetter([])).toBeNull();
    expect(
      recognizeChoiceLetter([
        makeStroke("dot", [
          [100, 100],
          [101, 101],
        ]),
      ]),
    ).toBeNull();

    const classicD = [
      makeStroke(
        "d1",
        densify([
          [100, 40],
          [100, 90],
        ]),
      ),
      makeStroke(
        "d2",
        densify([
          [100, 40],
          [124, 44],
          [138, 65],
          [124, 88],
          [100, 90],
        ]),
      ),
    ];
    expect(recognizeChoiceLetter(classicD, ["A", "B", "C"])?.letter).not.toBe("D");
  });

  it("filters strokes strictly inside the padded answer box rect", () => {
    const insideStroke = makeStroke(
      "in",
      densify([
        [100, 60],
        [120, 80],
      ]),
    );
    const slightlyOutside = makeStroke(
      "edge",
      densify([
        [88, 65],
        [110, 65],
      ]),
    );
    const scratchBelow = makeStroke(
      "out",
      densify([
        [100, 260],
        [220, 290],
      ]),
    );
    const filtered = filterStrokesInRect(
      [insideStroke, slightlyOutside, scratchBelow],
      { left: 94, top: 52, right: 146, bottom: 96 },
      12,
    );
    expect(filtered.map((s) => s.id)).toEqual(["in", "edge"]);
  });
});
