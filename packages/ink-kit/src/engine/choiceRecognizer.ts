import type { InkStroke } from './types';

export interface StrokeBoundsRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ChoiceRecognitionResult {
  letter: string;
  confidence: number;
  runnerUp: string | null;
  margin: number;
  lowConfidence: boolean;
  candidates: string[];
  scores: Record<string, number>;
}

type Polyline = ReadonlyArray<readonly [number, number]>;
type TemplateSet = Record<string, readonly (readonly Polyline[])[]>;

const GRID_SIZE = 24;
const GRID_PAD = 2.5;
const GRID_ACTIVE = GRID_SIZE - GRID_PAD * 2;
const STAMP_RADIUS = 1.65;
const MIN_TOTAL_LENGTH = 4;

/**
 * Hand-crafted canonical stroke templates covering common printed & handwritten
 * uppercase/lowercase variants of A–F (multi-stroke, single-stroke, slanted, open).
 */
const LETTER_TEMPLATES: TemplateSet = {
  A: [
    // Classic 3-stroke A
    [
      [
        [0.5, 0.05],
        [0.12, 0.95],
      ],
      [
        [0.5, 0.05],
        [0.88, 0.95],
      ],
      [
        [0.24, 0.62],
        [0.76, 0.62],
      ],
    ],
    // Single-stroke inverted-V + crossbar
    [
      [
        [0.12, 0.95],
        [0.5, 0.06],
        [0.88, 0.95],
      ],
      [
        [0.26, 0.6],
        [0.74, 0.6],
      ],
    ],
    // Low crossbar A
    [
      [
        [0.5, 0.05],
        [0.15, 0.95],
      ],
      [
        [0.5, 0.05],
        [0.85, 0.95],
      ],
      [
        [0.2, 0.74],
        [0.8, 0.74],
      ],
    ],
    // High crossbar narrow A
    [
      [
        [0.5, 0.06],
        [0.2, 0.95],
      ],
      [
        [0.5, 0.06],
        [0.8, 0.95],
      ],
      [
        [0.29, 0.5],
        [0.71, 0.5],
      ],
    ],
    // Slightly rounded flat-top A
    [
      [
        [0.14, 0.95],
        [0.39, 0.08],
        [0.61, 0.08],
        [0.86, 0.95],
      ],
      [
        [0.24, 0.63],
        [0.76, 0.63],
      ],
    ],
    // Slanted italic A
    [
      [
        [0.6, 0.06],
        [0.1, 0.94],
      ],
      [
        [0.6, 0.06],
        [0.88, 0.94],
      ],
      [
        [0.26, 0.62],
        [0.78, 0.6],
      ],
    ],
    // Lowercase a (loop + right tail)
    [
      [
        [0.72, 0.48],
        [0.52, 0.34],
        [0.28, 0.4],
        [0.16, 0.62],
        [0.26, 0.86],
        [0.52, 0.9],
        [0.74, 0.72],
        [0.76, 0.42],
        [0.8, 0.92],
      ],
    ],
  ],
  B: [
    // Classic spine + double bump (smaller top, wider bottom)
    [
      [
        [0.16, 0.06],
        [0.16, 0.94],
      ],
      [
        [0.16, 0.06],
        [0.58, 0.06],
        [0.76, 0.16],
        [0.76, 0.32],
        [0.56, 0.45],
        [0.16, 0.46],
        [0.64, 0.46],
        [0.84, 0.6],
        [0.84, 0.8],
        [0.64, 0.94],
        [0.16, 0.94],
      ],
    ],
    // 3-stroke B (spine + top loop + bottom loop)
    [
      [
        [0.16, 0.06],
        [0.16, 0.94],
      ],
      [
        [0.16, 0.06],
        [0.6, 0.08],
        [0.78, 0.25],
        [0.58, 0.46],
        [0.16, 0.47],
      ],
      [
        [0.16, 0.47],
        [0.66, 0.49],
        [0.86, 0.7],
        [0.66, 0.93],
        [0.16, 0.94],
      ],
    ],
    // Equal-bump B
    [
      [
        [0.18, 0.06],
        [0.18, 0.94],
      ],
      [
        [0.18, 0.06],
        [0.64, 0.08],
        [0.82, 0.28],
        [0.6, 0.5],
        [0.18, 0.5],
        [0.62, 0.5],
        [0.82, 0.72],
        [0.64, 0.92],
        [0.18, 0.94],
      ],
    ],
    // Narrow tall B
    [
      [
        [0.24, 0.05],
        [0.24, 0.95],
      ],
      [
        [0.24, 0.05],
        [0.64, 0.08],
        [0.76, 0.26],
        [0.54, 0.47],
        [0.24, 0.47],
        [0.64, 0.5],
        [0.8, 0.72],
        [0.62, 0.94],
        [0.24, 0.95],
      ],
    ],
    // Single continuous B (up spine then double bump)
    [
      [
        [0.18, 0.94],
        [0.18, 0.06],
        [0.62, 0.08],
        [0.78, 0.26],
        [0.56, 0.46],
        [0.22, 0.48],
        [0.62, 0.48],
        [0.84, 0.7],
        [0.64, 0.93],
        [0.18, 0.94],
      ],
    ],
    // Slanted italic B
    [
      [
        [0.28, 0.06],
        [0.14, 0.94],
      ],
      [
        [0.28, 0.06],
        [0.68, 0.08],
        [0.82, 0.24],
        [0.58, 0.46],
        [0.2, 0.46],
        [0.64, 0.48],
        [0.82, 0.72],
        [0.58, 0.93],
        [0.14, 0.94],
      ],
    ],
    // Lowercase b
    [
      [
        [0.2, 0.05],
        [0.2, 0.94],
      ],
      [
        [0.2, 0.55],
        [0.48, 0.42],
        [0.76, 0.52],
        [0.82, 0.74],
        [0.68, 0.92],
        [0.4, 0.94],
        [0.2, 0.82],
      ],
    ],
  ],
  C: [
    // Classic rounded C
    [
      [
        [0.86, 0.22],
        [0.66, 0.06],
        [0.36, 0.08],
        [0.16, 0.28],
        [0.12, 0.5],
        [0.16, 0.72],
        [0.36, 0.92],
        [0.66, 0.94],
        [0.86, 0.78],
      ],
    ],
    // Wide semicircle C
    [
      [
        [0.84, 0.14],
        [0.56, 0.05],
        [0.24, 0.2],
        [0.1, 0.5],
        [0.24, 0.8],
        [0.56, 0.95],
        [0.84, 0.86],
      ],
    ],
    // Tall narrow C
    [
      [
        [0.78, 0.16],
        [0.52, 0.06],
        [0.28, 0.22],
        [0.22, 0.5],
        [0.28, 0.78],
        [0.52, 0.94],
        [0.78, 0.84],
      ],
    ],
    // Slightly more closed C
    [
      [
        [0.88, 0.3],
        [0.72, 0.08],
        [0.4, 0.06],
        [0.16, 0.28],
        [0.12, 0.52],
        [0.18, 0.76],
        [0.42, 0.94],
        [0.72, 0.9],
        [0.88, 0.7],
      ],
    ],
    // Slanted italic C
    [
      [
        [0.88, 0.2],
        [0.68, 0.06],
        [0.38, 0.14],
        [0.16, 0.44],
        [0.14, 0.72],
        [0.32, 0.92],
        [0.62, 0.94],
        [0.84, 0.78],
      ],
    ],
    // Squared-off C
    [
      [
        [0.84, 0.12],
        [0.26, 0.1],
        [0.16, 0.28],
        [0.16, 0.72],
        [0.26, 0.9],
        [0.84, 0.88],
      ],
    ],
  ],
  D: [
    // Classic 2-stroke D
    [
      [
        [0.16, 0.06],
        [0.16, 0.94],
      ],
      [
        [0.16, 0.06],
        [0.5, 0.08],
        [0.76, 0.24],
        [0.88, 0.5],
        [0.76, 0.76],
        [0.5, 0.92],
        [0.16, 0.94],
      ],
    ],
    // Single-stroke D
    [
      [
        [0.16, 0.94],
        [0.16, 0.06],
        [0.52, 0.08],
        [0.78, 0.26],
        [0.88, 0.5],
        [0.78, 0.74],
        [0.52, 0.92],
        [0.16, 0.94],
      ],
    ],
    // Wide round D
    [
      [
        [0.12, 0.08],
        [0.12, 0.92],
      ],
      [
        [0.12, 0.08],
        [0.56, 0.06],
        [0.88, 0.28],
        [0.92, 0.5],
        [0.88, 0.72],
        [0.56, 0.94],
        [0.12, 0.92],
      ],
    ],
    // Narrow tall D
    [
      [
        [0.22, 0.06],
        [0.22, 0.94],
      ],
      [
        [0.22, 0.06],
        [0.54, 0.1],
        [0.76, 0.3],
        [0.8, 0.5],
        [0.76, 0.7],
        [0.54, 0.9],
        [0.22, 0.94],
      ],
    ],
    // Overhang spine D (common pen style)
    [
      [
        [0.2, 0.06],
        [0.2, 0.94],
      ],
      [
        [0.1, 0.12],
        [0.5, 0.08],
        [0.78, 0.26],
        [0.88, 0.52],
        [0.76, 0.78],
        [0.48, 0.92],
        [0.1, 0.9],
      ],
    ],
    // Slanted italic D
    [
      [
        [0.26, 0.06],
        [0.14, 0.94],
      ],
      [
        [0.26, 0.06],
        [0.62, 0.08],
        [0.86, 0.28],
        [0.88, 0.54],
        [0.72, 0.8],
        [0.44, 0.92],
        [0.14, 0.94],
      ],
    ],
    // Lowercase d
    [
      [
        [0.78, 0.05],
        [0.78, 0.94],
      ],
      [
        [0.78, 0.52],
        [0.52, 0.42],
        [0.22, 0.54],
        [0.18, 0.76],
        [0.34, 0.92],
        [0.6, 0.92],
        [0.78, 0.78],
      ],
    ],
  ],
  E: [
    [
      [
        [0.2, 0.08],
        [0.2, 0.92],
      ],
      [
        [0.2, 0.08],
        [0.82, 0.08],
      ],
      [
        [0.2, 0.48],
        [0.7, 0.48],
      ],
      [
        [0.2, 0.92],
        [0.84, 0.92],
      ],
    ],
    [
      [
        [0.82, 0.08],
        [0.2, 0.08],
        [0.2, 0.92],
        [0.84, 0.92],
      ],
      [
        [0.2, 0.48],
        [0.72, 0.48],
      ],
    ],
  ],
  F: [
    [
      [
        [0.22, 0.08],
        [0.22, 0.92],
      ],
      [
        [0.22, 0.08],
        [0.82, 0.08],
      ],
      [
        [0.22, 0.48],
        [0.7, 0.48],
      ],
    ],
    [
      [
        [0.82, 0.08],
        [0.22, 0.08],
        [0.22, 0.92],
      ],
      [
        [0.22, 0.46],
        [0.68, 0.46],
      ],
    ],
  ],
};

interface RasterSample {
  grid: Float32Array;
  norm: number;
  sum: number;
  features: GeometricFeatures;
}

interface GeometricFeatures {
  rightGapDensity: number;
  midCenterDensity: number;
  midRightPinch: number;
  topWidth: number;
  bottomWidth: number;
  leftSpineCoverage: number;
  horizontalMidBar: number;
  bottomBarDensity: number;
  rightStemCoverage: number;
  strokeCount: number;
}

let cachedTemplates: Record<string, RasterSample[]> | null = null;

function extractStrokePolylines(strokes: readonly InkStroke[]): Polyline[] {
  const result: Polyline[] = [];
  for (const stroke of strokes) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 2 < stroke.points.length; i += 3) {
      pts.push([stroke.points[i], stroke.points[i + 1]]);
    }
    if (pts.length > 0) result.push(pts);
  }
  return result;
}

function polylineLength(poly: Polyline): number {
  let len = 0;
  for (let i = 1; i < poly.length; i++) {
    len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  }
  return len;
}

function resamplePolyline(
  poly: Polyline,
  targetCount: number,
): Array<[number, number]> {
  if (poly.length <= 1) {
    return poly.length === 1 ? [poly[0] as [number, number]] : [];
  }
  const total = polylineLength(poly);
  if (total < 1e-4) return [poly[0] as [number, number]];
  const out: Array<[number, number]> = [[poly[0][0], poly[0][1]]];
  const step = total / Math.max(1, targetCount - 1);
  let acc = 0;
  let nextDist = step;
  for (let i = 1; i < poly.length && out.length < targetCount; i++) {
    const [x0, y0] = poly[i - 1];
    const [x1, y1] = poly[i];
    const segLen = Math.hypot(x1 - x0, y1 - y0);
    if (segLen < 1e-6) continue;
    while (acc + segLen >= nextDist && out.length < targetCount) {
      const t = (nextDist - acc) / segLen;
      out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
      nextDist += step;
    }
    acc += segLen;
  }
  const last = poly[poly.length - 1];
  if (out.length < targetCount) out.push([last[0], last[1]]);
  return out;
}

function normalizePolylines(polylines: readonly Polyline[]): Polyline[] | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let totalLen = 0;

  for (const poly of polylines) {
    totalLen += polylineLength(poly);
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX) || totalLen < 1e-4) return null;

  const w = Math.max(1e-3, maxX - minX);
  const h = Math.max(1e-3, maxY - minY);
  // Mild aspect-preserving box: keep natural proportions while avoiding extreme thin strips
  const scale = 1 / Math.max(w, h);
  const drawW = w * scale;
  const drawH = h * scale;
  const offX = (1 - drawW) / 2;
  const offY = (1 - drawH) / 2;

  return polylines.map((poly) =>
    resamplePolyline(poly, 28).map(([x, y]) => [
      offX + (x - minX) * scale,
      offY + (y - minY) * scale,
    ]),
  );
}

function computeFeatures(normalized: readonly Polyline[]): GeometricFeatures {
  let rightGapHits = 0;
  let midCenterHits = 0;
  let bottomBarHits = 0;
  let totalPts = 0;

  let topMinX = 1;
  let topMaxX = 0;
  let botMinX = 1;
  let botMaxX = 0;
  let midMaxX = 0;
  let upperMaxX = 0;
  let lowerMaxX = 0;

  const leftBands = new Set<number>();
  const rightBands = new Set<number>();
  let horizontalMidBar = 0;

  for (const poly of normalized) {
    if (poly.length >= 2) {
      const [sx, sy] = poly[0];
      const [ex, ey] = poly[poly.length - 1];
      const dx = Math.abs(ex - sx);
      const dy = Math.abs(ey - sy);
      const avgY = (sy + ey) / 2;
      if (dx >= 0.28 && dx > dy * 2.2 && avgY >= 0.34 && avgY <= 0.78) {
        horizontalMidBar = 1;
      }
      // Also catch mid horizontal segments inside a continuous single-stroke A/B
      if (horizontalMidBar === 0 && poly.length >= 6) {
        const win = Math.max(3, Math.floor(poly.length / 4));
        for (let i = 0; i + win < poly.length; i++) {
          const [ax, ay] = poly[i];
          const [bx, by] = poly[i + win];
          const sdx = Math.abs(bx - ax);
          const sdy = Math.abs(by - ay);
          const syAvg = (ay + by) / 2;
          if (
            sdx >= 0.26 &&
            sdx > sdy * 2.5 &&
            syAvg >= 0.36 &&
            syAvg <= 0.74
          ) {
            horizontalMidBar = 1;
            break;
          }
        }
      }
    }

    for (const [x, y] of poly) {
      totalPts += 1;
      if (x >= 0.62 && y >= 0.3 && y <= 0.7) rightGapHits += 1;
      if (x >= 0.3 && x <= 0.68 && y >= 0.36 && y <= 0.62) midCenterHits += 1;
      if (y >= 0.8 && x >= 0.28 && x <= 0.78) bottomBarHits += 1;

      if (y >= 0.04 && y <= 0.32) {
        if (x < topMinX) topMinX = x;
        if (x > topMaxX) topMaxX = x;
      }
      if (y >= 0.68 && y <= 0.96) {
        if (x < botMinX) botMinX = x;
        if (x > botMaxX) botMaxX = x;
      }
      if (y >= 0.16 && y <= 0.38 && x > upperMaxX) upperMaxX = x;
      if (y >= 0.42 && y <= 0.58 && x > midMaxX) midMaxX = x;
      if (y >= 0.62 && y <= 0.84 && x > lowerMaxX) lowerMaxX = x;

      if (x >= 0.04 && x <= 0.34 && y >= 0.1 && y <= 0.9) {
        leftBands.add(Math.min(4, Math.floor(((y - 0.1) / 0.8) * 5)));
      }
      if (x >= 0.66 && x <= 0.96 && y >= 0.1 && y <= 0.9) {
        rightBands.add(Math.min(4, Math.floor(((y - 0.1) / 0.8) * 5)));
      }
    }
  }

  const denom = Math.max(1, totalPts);
  const topWidth = topMaxX > topMinX ? topMaxX - topMinX : 0;
  const bottomWidth = botMaxX > botMinX ? botMaxX - botMinX : 0;
  const flankRef = Math.max(upperMaxX, lowerMaxX);
  const midRightPinch =
    flankRef > 0 ? Math.max(-0.4, Math.min(0.4, flankRef - midMaxX)) : 0;

  return {
    rightGapDensity: rightGapHits / denom,
    midCenterDensity: midCenterHits / denom,
    midRightPinch,
    topWidth,
    bottomWidth,
    leftSpineCoverage: leftBands.size / 5,
    horizontalMidBar,
    bottomBarDensity: bottomBarHits / denom,
    rightStemCoverage: rightBands.size / 5,
    strokeCount: normalized.length,
  };
}

function rasterize(normalized: readonly Polyline[]): RasterSample {
  const grid = new Float32Array(GRID_SIZE * GRID_SIZE);
  const r2 = STAMP_RADIUS * STAMP_RADIUS;

  const stamp = (gx: number, gy: number) => {
    const x0 = Math.max(0, Math.floor(gx - STAMP_RADIUS));
    const x1 = Math.min(GRID_SIZE - 1, Math.ceil(gx + STAMP_RADIUS));
    const y0 = Math.max(0, Math.floor(gy - STAMP_RADIUS));
    const y1 = Math.min(GRID_SIZE - 1, Math.ceil(gy + STAMP_RADIUS));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d2 = (x - gx) * (x - gx) + (y - gy) * (y - gy);
        if (d2 <= r2) {
          const val = Math.exp(-d2 / (r2 * 0.52));
          const idx = y * GRID_SIZE + x;
          if (val > grid[idx]) grid[idx] = val;
        }
      }
    }
  };

  for (const poly of normalized) {
    if (poly.length === 1) {
      stamp(
        GRID_PAD + poly[0][0] * GRID_ACTIVE,
        GRID_PAD + poly[0][1] * GRID_ACTIVE,
      );
      continue;
    }
    for (let i = 1; i < poly.length; i++) {
      const [x0, y0] = poly[i - 1];
      const [x1, y1] = poly[i];
      const gx0 = GRID_PAD + x0 * GRID_ACTIVE;
      const gy0 = GRID_PAD + y0 * GRID_ACTIVE;
      const gx1 = GRID_PAD + x1 * GRID_ACTIVE;
      const gy1 = GRID_PAD + y1 * GRID_ACTIVE;
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(gx1 - gx0, gy1 - gy0) * 2),
      );
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        stamp(gx0 + (gx1 - gx0) * t, gy0 + (gy1 - gy0) * t);
      }
    }
  }

  let normSq = 0;
  let sum = 0;
  for (let i = 0; i < grid.length; i++) {
    normSq += grid[i] * grid[i];
    sum += grid[i];
  }

  return {
    grid,
    norm: Math.sqrt(normSq) || 1,
    sum: sum || 1,
    features: computeFeatures(normalized),
  };
}

function getTemplateCache(): Record<string, RasterSample[]> {
  if (cachedTemplates) return cachedTemplates;
  cachedTemplates = {};
  for (const [letter, variants] of Object.entries(LETTER_TEMPLATES)) {
    cachedTemplates[letter] = variants
      .map((polys) => normalizePolylines(polys))
      .filter((p): p is Polyline[] => p !== null)
      .map((p) => rasterize(p));
  }
  return cachedTemplates;
}

function compareSamples(user: RasterSample, tpl: RasterSample): number {
  let dot = 0;
  let overlap = 0;
  for (let i = 0; i < user.grid.length; i++) {
    const u = user.grid[i];
    const t = tpl.grid[i];
    if (u > 0 && t > 0) {
      dot += u * t;
      overlap += u < t ? u : t;
    }
  }
  const cosine = dot / (user.norm * tpl.norm);
  const softDice = (2 * overlap) / (user.sum + tpl.sum);
  return 0.72 * cosine + 0.28 * softDice;
}

function geometricBonus(letter: string, f: GeometricFeatures): number {
  let bonus = 0;
  const openRight = f.rightGapDensity < 0.04;
  const closedRight = f.rightGapDensity >= 0.07;
  const narrowTop = f.bottomWidth > 0.35 && f.topWidth < f.bottomWidth * 0.72;
  const wideTop = f.topWidth > 0.35 && f.topWidth >= f.bottomWidth * 0.7;

  if (letter === 'A') {
    if (narrowTop) bonus += 0.08;
    if (f.horizontalMidBar > 0 || f.midCenterDensity >= 0.08) bonus += 0.06;
    if (f.bottomBarDensity > 0.14) bonus -= 0.08;
    if (f.leftSpineCoverage >= 0.95 && f.topWidth > 0.45) bonus -= 0.05;
  } else if (letter === 'B') {
    if (f.leftSpineCoverage >= 0.8) bonus += 0.05;
    if (f.midRightPinch >= 0.05) bonus += 0.09;
    if (f.midCenterDensity >= 0.08) bonus += 0.05;
    if (f.horizontalMidBar > 0 && f.bottomBarDensity > 0.06) bonus += 0.05;
    if (openRight && f.midCenterDensity < 0.05) bonus -= 0.09;
    if (narrowTop && f.bottomBarDensity < 0.04) bonus -= 0.07;
  } else if (letter === 'C') {
    if (openRight) bonus += 0.12;
    if (closedRight) bonus -= 0.14;
    if (f.midCenterDensity < 0.04) bonus += 0.04;
    if (f.horizontalMidBar > 0) bonus -= 0.08;
    if (f.rightStemCoverage >= 0.8) bonus -= 0.1;
  } else if (letter === 'D') {
    if (f.leftSpineCoverage >= 0.8) bonus += 0.05;
    if (closedRight) bonus += 0.06;
    if (f.midRightPinch <= 0.025) bonus += 0.06;
    if (f.midRightPinch >= 0.09) bonus -= 0.07;
    if (f.midCenterDensity < 0.06) bonus += 0.05;
    if (f.midCenterDensity >= 0.12 && f.horizontalMidBar > 0) bonus -= 0.07;
    if (openRight && f.rightStemCoverage < 0.4) bonus -= 0.1;
  } else if (letter === 'E') {
    if (
      f.leftSpineCoverage >= 0.8 &&
      f.horizontalMidBar > 0 &&
      f.bottomBarDensity >= 0.12
    ) {
      bonus += 0.1;
    }
    if (f.rightStemCoverage >= 0.8) bonus -= 0.08;
  } else if (letter === 'F') {
    if (f.leftSpineCoverage >= 0.8 && wideTop && f.bottomBarDensity < 0.06) {
      bonus += 0.1;
    }
    if (f.bottomBarDensity >= 0.12) bonus -= 0.1;
  }

  return bonus;
}

/** Filters strokes whose centroid lies inside the padded rect (or >=55% points inside). */
export function filterStrokesInRect(
  strokes: readonly InkStroke[],
  rect: StrokeBoundsRect,
  pad = 12,
): InkStroke[] {
  const left = Math.min(rect.left, rect.right) - pad;
  const right = Math.max(rect.left, rect.right) + pad;
  const top = Math.min(rect.top, rect.bottom) - pad;
  const bottom = Math.max(rect.top, rect.bottom) + pad;

  const matched: InkStroke[] = [];
  for (const stroke of strokes) {
    const n = Math.floor(stroke.points.length / 3);
    if (n === 0) continue;
    let sumX = 0;
    let sumY = 0;
    let insideCount = 0;
    for (let i = 0; i < n; i++) {
      const x = stroke.points[i * 3];
      const y = stroke.points[i * 3 + 1];
      sumX += x;
      sumY += y;
      if (x >= left && x <= right && y >= top && y <= bottom) {
        insideCount += 1;
      }
    }
    const cx = sumX / n;
    const cy = sumY / n;
    const centroidInside =
      cx >= left && cx <= right && cy >= top && cy <= bottom;
    if (centroidInside || insideCount / n >= 0.55) {
      matched.push(stroke);
    }
  }
  return matched;
}

/**
 * Recognizes a single handwritten choice letter (e.g. A/B/C/D) fully offline
 * using soft raster template matching combined with discriminative geometric cues.
 */
export function recognizeChoiceLetter(
  strokes: readonly InkStroke[],
  allowedOptions: readonly string[] = ['A', 'B', 'C', 'D'],
): ChoiceRecognitionResult | null {
  const validOptions = allowedOptions
    .map((k) => k.trim().toUpperCase())
    .filter((k) => k in LETTER_TEMPLATES);
  if (validOptions.length === 0 || strokes.length === 0) return null;

  const rawPolys = extractStrokePolylines(strokes);
  const totalLen = rawPolys.reduce(
    (acc, poly) => acc + polylineLength(poly),
    0,
  );
  if (totalLen < MIN_TOTAL_LENGTH) return null;

  // Drop tiny accidental specks when substantial strokes exist
  const substantialPolys =
    rawPolys.length > 1
      ? rawPolys.filter((p) => polylineLength(p) >= 2.5)
      : rawPolys;
  const activePolys = substantialPolys.length > 0 ? substantialPolys : rawPolys;

  const normalized = normalizePolylines(activePolys);
  if (!normalized) return null;

  const userSample = rasterize(normalized);
  const cache = getTemplateCache();

  const scores: Record<string, number> = {};
  const ranked: Array<{ letter: string; score: number }> = [];

  for (const letter of validOptions) {
    const templates = cache[letter];
    if (!templates?.length) continue;
    const tplScores = templates
      .map((tpl) => compareSamples(userSample, tpl))
      .sort((a, b) => b - a);
    const best = tplScores[0];
    const second = tplScores[1] ?? best;
    const baseScore = 0.85 * best + 0.15 * second;
    const totalScore = Math.max(
      0,
      Math.min(1, baseScore + geometricBonus(letter, userSample.features)),
    );
    scores[letter] = Math.round(totalScore * 1000) / 1000;
    ranked.push({ letter, score: totalScore });
  }

  if (ranked.length === 0) return null;
  ranked.sort((a, b) => b.score - a.score);

  const top1 = ranked[0];
  const top2 = ranked[1];
  const margin = top2 ? top1.score - top2.score : top1.score;
  const lowConfidence =
    top1.score < 0.48 || (margin < 0.025 && top1.score < 0.72);

  return {
    letter: top1.letter,
    confidence: Math.round(top1.score * 1000) / 1000,
    runnerUp: top2?.letter ?? null,
    margin: Math.round(margin * 1000) / 1000,
    lowConfidence,
    candidates: ranked.slice(0, 3).map((r) => r.letter),
    scores,
  };
}
