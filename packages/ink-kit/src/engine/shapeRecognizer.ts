import {
  buildRulerPoints,
  clamp,
  quantizeCoord,
  quantizePressure,
  snapRulerEnd,
} from './geometry';

export interface Point2D {
  x: number;
  y: number;
}

export type RecognizedShape =
  | { kind: 'line'; start: Point2D; end: Point2D }
  | { kind: 'arrow'; start: Point2D; end: Point2D }
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | {
      kind: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotation: number;
    }
  | { kind: 'rectangle'; corners: [Point2D, Point2D, Point2D, Point2D] }
  | { kind: 'triangle'; corners: [Point2D, Point2D, Point2D] };

const MIN_LINE_CHORD = 22;
const MIN_ARROW_SHAFT = 36;
const MIN_ARROW_BARB = 8;
const MAX_ARROW_BARB = 46;
const ARROW_HEAD_ANGLE_RAD = (28 * Math.PI) / 180;
const MIN_CLOSED_DIAG = 24;
const MIN_CLOSED_LENGTH = 50;
const RESAMPLE_COUNT = 64;
const AXIS_SNAP_RAD = (14 * Math.PI) / 180;
const CORNER_INSET_PX = 1.0;

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return dist(p, a);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function polylineLength(pts: readonly Point2D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

function polygonSignedArea(pts: readonly Point2D[]): number {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function extractPoints(raw: readonly number[]): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i + 2 < raw.length; i += 3) {
    const x = raw[i];
    const y = raw[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (pts.length === 0 || dist(pts[pts.length - 1], { x, y }) >= 1.5) {
      pts.push({ x, y });
    }
  }
  const n = Math.floor(raw.length / 3);
  if (n > 0 && pts.length > 0) {
    const last = { x: raw[(n - 1) * 3], y: raw[(n - 1) * 3 + 1] };
    if (
      Number.isFinite(last.x) &&
      Number.isFinite(last.y) &&
      dist(pts[pts.length - 1], last) >= 0.5
    ) {
      pts.push(last);
    }
  }
  return pts;
}

function resampleClosed(pts: readonly Point2D[], count: number): Point2D[] {
  const loop =
    dist(pts[0], pts[pts.length - 1]) > 0.5 ? [...pts, pts[0]] : pts.slice();
  const total = polylineLength(loop);
  if (total < 1e-6) return pts.slice();
  const step = total / count;
  const out: Point2D[] = [loop[0]];
  let accum = 0;
  let segIdx = 0;
  let prev = loop[0];
  for (let i = 1; i < count; i++) {
    const target = i * step;
    while (segIdx < loop.length - 1) {
      const next = loop[segIdx + 1];
      const segLen = dist(prev, next);
      if (accum + segLen >= target) {
        const t = segLen > 1e-9 ? (target - accum) / segLen : 0;
        const pt = {
          x: prev.x + (next.x - prev.x) * t,
          y: prev.y + (next.y - prev.y) * t,
        };
        out.push(pt);
        prev = pt;
        accum = target;
        break;
      }
      accum += segLen;
      segIdx++;
      prev = next;
    }
  }
  return out;
}

function rdpOpen(pts: readonly Point2D[], epsilon: number): Point2D[] {
  if (pts.length <= 2) return pts.slice();
  let maxD = 0;
  let maxIdx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i], first, last);
    if (d > maxD) {
      maxD = d;
      maxIdx = i;
    }
  }
  if (maxD <= epsilon) return [first, last];
  const left = rdpOpen(pts.slice(0, maxIdx + 1), epsilon);
  const right = rdpOpen(pts.slice(maxIdx), epsilon);
  return [...left.slice(0, -1), ...right];
}

function interiorAngleDeg(prev: Point2D, curr: Point2D, next: Point2D): number {
  const ax = prev.x - curr.x;
  const ay = prev.y - curr.y;
  const bx = next.x - curr.x;
  const by = next.y - curr.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-6 || lb < 1e-6) return 180;
  const cos = clamp((ax * bx + ay * by) / (la * lb), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

function simplifyClosedLoop(
  resampled: readonly Point2D[],
  center: Point2D,
  diag: number,
  epsilon: number,
): Point2D[] {
  // Start at the sample farthest from the centroid so split index lies on a real corner.
  let farIdx = 0;
  let farDist = -1;
  for (let i = 0; i < resampled.length; i++) {
    const d = dist(resampled[i], center);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  const rotated = [...resampled.slice(farIdx), ...resampled.slice(0, farIdx)];
  let oppIdx = 1;
  let oppDist = -1;
  for (let i = 1; i < rotated.length; i++) {
    const d = dist(rotated[i], rotated[0]);
    if (d > oppDist) {
      oppDist = d;
      oppIdx = i;
    }
  }
  const arcA = rdpOpen(rotated.slice(0, oppIdx + 1), epsilon);
  const arcB = rdpOpen([...rotated.slice(oppIdx), rotated[0]], epsilon);
  let verts = [...arcA.slice(0, -1), ...arcB.slice(0, -1)];

  const minEdge = diag * 0.14;
  let changed = true;
  while (changed && verts.length > 3) {
    changed = false;
    // Merge very short edges caused by rounded corners or start/end seams.
    for (let i = 0; i < verts.length; i++) {
      const j = (i + 1) % verts.length;
      if (dist(verts[i], verts[j]) < minEdge) {
        const mid = {
          x: (verts[i].x + verts[j].x) * 0.5,
          y: (verts[i].y + verts[j].y) * 0.5,
        };
        if (j === 0) {
          verts[0] = mid;
          verts.pop();
        } else {
          verts.splice(i, 2, mid);
        }
        changed = true;
        break;
      }
    }
    if (changed) continue;
    // Drop near-collinear vertices along wavy sides.
    for (let i = 0; i < verts.length; i++) {
      const prev = verts[(i - 1 + verts.length) % verts.length];
      const curr = verts[i];
      const next = verts[(i + 1) % verts.length];
      if (interiorAngleDeg(prev, curr, next) >= 152) {
        verts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return verts;
}

function polygonFitErrors(
  samples: readonly Point2D[],
  verts: readonly Point2D[],
  diag: number,
): { rms: number; max: number } {
  let sumSq = 0;
  let maxD = 0;
  for (const s of samples) {
    let best = Infinity;
    for (let i = 0; i < verts.length; i++) {
      const d = pointToSegmentDist(s, verts[i], verts[(i + 1) % verts.length]);
      if (d < best) best = d;
    }
    sumSq += best * best;
    if (best > maxD) maxD = best;
  }
  return { rms: Math.sqrt(sumSq / samples.length) / diag, max: maxD / diag };
}

function fitEllipse(samples: readonly Point2D[]): {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotation: number;
  rms: number;
  max: number;
} {
  let mx = 0;
  let my = 0;
  for (const p of samples) {
    mx += p.x;
    my += p.y;
  }
  mx /= samples.length;
  my /= samples.length;

  let cxx = 0;
  let cxy = 0;
  let cyy = 0;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  let rotation =
    Math.abs(cxx - cyy) > 1e-4 || Math.abs(cxy) > 1e-4
      ? 0.5 * Math.atan2(2 * cxy, cxx - cyy)
      : 0;

  // Snap near-axis-aligned ellipses cleanly to 0°.
  const absMod = Math.abs(rotation % (Math.PI / 2));
  const nearAxis = Math.min(absMod, Math.PI / 2 - absMod);
  if (nearAxis < AXIS_SNAP_RAD) rotation = 0;

  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const cx = mx + midU * cos - midV * sin;
  const cy = my + midU * sin + midV * cos;
  const rx = Math.max(1, (maxU - minU) * 0.5);
  const ry = Math.max(1, (maxV - minV) * 0.5);

  let sumSq = 0;
  let maxErr = 0;
  for (const p of samples) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const u = (dx * cos + dy * sin) / rx;
    const v = (-dx * sin + dy * cos) / ry;
    const err = Math.hypot(u, v) - 1;
    sumSq += err * err;
    const a = Math.abs(err);
    if (a > maxErr) maxErr = a;
  }
  return {
    cx,
    cy,
    rx,
    ry,
    rotation,
    rms: Math.sqrt(sumSq / samples.length),
    max: maxErr,
  };
}

function angleFromAxisRad(a: Point2D, b: Point2D): number {
  const angle = Math.abs(Math.atan2(b.y - a.y, b.x - a.x)) % (Math.PI / 2);
  return Math.min(angle, Math.PI / 2 - angle);
}

function fitRectangle(
  verts: readonly Point2D[],
  samples: readonly Point2D[],
): [Point2D, Point2D, Point2D, Point2D] | null {
  for (let i = 0; i < 4; i++) {
    const ang = interiorAngleDeg(
      verts[(i + 3) % 4],
      verts[i],
      verts[(i + 1) % 4],
    );
    if (ang < 60 || ang > 120) return null;
  }

  let axisAligned = true;
  for (let i = 0; i < 4; i++) {
    if (angleFromAxisRad(verts[i], verts[(i + 1) % 4]) > AXIS_SNAP_RAD) {
      axisAligned = false;
      break;
    }
  }

  let theta = 0;
  if (!axisAligned) {
    // Orient along the longest detected edge.
    let bestLen = -1;
    for (let i = 0; i < 4; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % 4];
      const len = dist(a, b);
      if (len > bestLen) {
        bestLen = len;
        theta = Math.atan2(b.y - a.y, b.x - a.x);
      }
    }
  }

  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  let mx = 0;
  let my = 0;
  for (const p of samples) {
    mx += p.x;
    my += p.y;
  }
  mx /= samples.length;
  my /= samples.length;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  let w = maxU - minU;
  let h = maxV - minV;
  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;
  const ratio = Math.min(w, h) / Math.max(1, Math.max(w, h));
  if (ratio >= 0.85) {
    const side = (w + h) * 0.5;
    w = side;
    h = side;
  }
  const hw = w * 0.5;
  const hh = h * 0.5;
  const toWorld = (u: number, v: number): Point2D => ({
    x: mx + u * cos - v * sin,
    y: my + u * sin + v * cos,
  });
  return [
    toWorld(cu - hw, cv - hh),
    toWorld(cu + hw, cv - hh),
    toWorld(cu + hw, cv + hh),
    toWorld(cu - hw, cv + hh),
  ];
}

function tryRecognizeArrow(
  pts: readonly Point2D[],
): { kind: 'arrow'; start: Point2D; end: Point2D } | null {
  if (pts.length < 4) return null;
  const start = pts[0];

  // For single-stroke arrows (shaft -> 1 or 2 barbs), the arrowhead tip is farthest from start.
  let tipIdx = 0;
  let shaftLen = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(start, pts[i]);
    if (d > shaftLen) {
      shaftLen = d;
      tipIdx = i;
    }
  }
  if (tipIdx < 2 || tipIdx >= pts.length - 1 || shaftLen < MIN_ARROW_SHAFT) {
    return null;
  }

  const tip = pts[tipIdx];
  const shaftPts = pts.slice(0, tipIdx + 1);
  const shaftPathLen = polylineLength(shaftPts);
  if (shaftPathLen <= 0 || shaftLen / shaftPathLen < 0.92) return null;
  const maxShaftDev = Math.max(5, shaftLen * 0.06);
  for (let i = 1; i < shaftPts.length - 1; i++) {
    if (pointToSegmentDist(shaftPts[i], start, tip) > maxShaftDev) return null;
  }

  const headPts = pts.slice(tipIdx);
  const headPathLen = polylineLength(headPts);
  const maxBarbLen = Math.min(MAX_ARROW_BARB, shaftLen * 0.48);
  if (headPathLen < MIN_ARROW_BARB || headPathLen > maxBarbLen * 3.6) {
    return null;
  }

  const backX = (start.x - tip.x) / shaftLen;
  const backY = (start.y - tip.y) / shaftLen;
  // Unit perpendicular vector to the shaft.
  const perpX = -backY;
  const perpY = backX;

  let maxBarbDist = 0;
  let posSideMax = 0;
  let negSideMax = 0;
  let bestBarb: Point2D | null = null;
  for (let i = 1; i < headPts.length; i++) {
    const vx = headPts[i].x - tip.x;
    const vy = headPts[i].y - tip.y;
    const d = Math.hypot(vx, vy);
    const alongBack = vx * backX + vy * backY;
    const side = vx * perpX + vy * perpY;
    // Barbs must fold back behind the tip, never shooting past it.
    if (alongBack < -4 || d > maxBarbLen * 1.15) return null;
    if (side > posSideMax) posSideMax = side;
    if (side < -negSideMax) negSideMax = -side;
    if (d > maxBarbDist) {
      maxBarbDist = d;
      bestBarb = headPts[i];
    }
  }

  if (!bestBarb || maxBarbDist < MIN_ARROW_BARB || maxBarbDist > maxBarbLen) {
    return null;
  }

  // Dominant barb must form an acute 14°–70° angle back from the shaft.
  const bvx = (bestBarb.x - tip.x) / maxBarbDist;
  const bvy = (bestBarb.y - tip.y) / maxBarbDist;
  const cosAngle = bvx * backX + bvy * backY;
  if (cosAngle < 0.34 || cosAngle > 0.97) return null;

  // Reject tiny accidental re-traces right along the shaft.
  if (Math.max(posSideMax, negSideMax) < 4) return null;

  const snapped = snapRulerEnd(start.x, start.y, tip.x, tip.y, 7);
  return {
    kind: 'arrow',
    start: { x: start.x, y: start.y },
    end: { x: snapped.x, y: snapped.y },
  };
}

/**
 * Recognizes simple geometric shapes (line, arrow, circle, ellipse, rectangle/square, triangle)
 * from a live stroke's flat `[x, y, p, ...]` samples. Returns `null` for freehand writing.
 */
export function recognizeShape(
  rawPoints: readonly number[],
): RecognizedShape | null {
  const pts = extractPoints(rawPoints);
  if (pts.length < 2) return null;

  const totalLen = polylineLength(pts);
  if (totalLen < MIN_LINE_CHORD) return null;

  const start = pts[0];
  const end = pts[pts.length - 1];
  const chord = dist(start, end);

  // 1. Open straight line check.
  if (chord >= MIN_LINE_CHORD && chord / totalLen >= 0.94) {
    let maxDev = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = pointToSegmentDist(pts[i], start, end);
      if (d > maxDev) maxDev = d;
    }
    if (maxDev <= Math.max(4.5, chord * 0.055)) {
      const snapped = snapRulerEnd(start.x, start.y, end.x, end.y, 7);
      return {
        kind: 'line',
        start: { x: start.x, y: start.y },
        end: { x: snapped.x, y: snapped.y },
      };
    }
  }

  // 2. Single-stroke arrow check (shaft + 1 or 2 barbs at the tip).
  const arrow = tryRecognizeArrow(pts);
  if (arrow) return arrow;

  // 3. Closed contour checks (circle, ellipse, rectangle, triangle).
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const diag = Math.hypot(w, h);
  if (diag < MIN_CLOSED_DIAG || totalLen < MIN_CLOSED_LENGTH) return null;
  if (totalLen < diag * 1.4) return null;
  if (chord > Math.max(22, diag * 0.28)) return null;

  const closed = dist(start, end) <= 1.5 ? pts.slice(0, -1) : pts;
  if (closed.length < 3) return null;
  const area = Math.abs(polygonSignedArea(closed));
  if (area < w * h * 0.22) return null;

  const resampled = resampleClosed(closed, RESAMPLE_COUNT);
  const center = { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
  const ellipse = fitEllipse(resampled);

  // Try standard epsilon first, then slightly looser if a wavy side left 5-6 vertices.
  let verts = simplifyClosedLoop(
    resampled,
    center,
    diag,
    Math.max(6, diag * 0.075),
  );
  if (verts.length === 5 || verts.length === 6) {
    const relaxed = simplifyClosedLoop(
      resampled,
      center,
      diag,
      Math.max(8, diag * 0.095),
    );
    if (relaxed.length === 3 || relaxed.length === 4) verts = relaxed;
  }

  if (verts.length === 3) {
    const validAngles = [0, 1, 2].every((i) => {
      const ang = interiorAngleDeg(
        verts[(i + 2) % 3],
        verts[i],
        verts[(i + 1) % 3],
      );
      return ang >= 18 && ang <= 152;
    });
    if (validAngles) {
      const fit = polygonFitErrors(resampled, verts, diag);
      if (
        fit.rms <= 0.065 &&
        fit.max <= 0.14 &&
        (fit.rms < ellipse.rms * 0.55 || ellipse.rms > 0.15)
      ) {
        return {
          kind: 'triangle',
          corners: [verts[0], verts[1], verts[2]],
        };
      }
    }
  }

  if (verts.length === 4) {
    const fit = polygonFitErrors(resampled, verts, diag);
    if (
      fit.rms <= 0.065 &&
      fit.max <= 0.14 &&
      (ellipse.max >= 0.24 || ellipse.rms >= 0.105)
    ) {
      const rectCorners = fitRectangle(verts, resampled);
      if (rectCorners) {
        return { kind: 'rectangle', corners: rectCorners };
      }
    }
  }

  if (ellipse.rms <= 0.14 && ellipse.max <= 0.29) {
    const ratio =
      Math.min(ellipse.rx, ellipse.ry) / Math.max(ellipse.rx, ellipse.ry);
    if (ratio >= 0.78) {
      return {
        kind: 'circle',
        cx: ellipse.cx,
        cy: ellipse.cy,
        r: (ellipse.rx + ellipse.ry) * 0.5,
      };
    }
    return {
      kind: 'ellipse',
      cx: ellipse.cx,
      cy: ellipse.cy,
      rx: ellipse.rx,
      ry: ellipse.ry,
      rotation: ellipse.rotation,
    };
  }

  return null;
}

export function shapeCenter(shape: RecognizedShape): Point2D {
  switch (shape.kind) {
    case 'line':
    case 'arrow':
      return shape.start;
    case 'circle':
    case 'ellipse':
      return { x: shape.cx, y: shape.cy };
    case 'rectangle':
    case 'triangle': {
      let sx = 0;
      let sy = 0;
      for (const c of shape.corners) {
        sx += c.x;
        sy += c.y;
      }
      return { x: sx / shape.corners.length, y: sy / shape.corners.length };
    }
  }
}

/**
 * Adjusts a snapped shape as the user continues dragging after the hold snap:
 * lines follow the endpoint with angle snapping; closed shapes scale around their center.
 */
export function updateShapeFromPointer(
  base: RecognizedShape,
  baseDist: number,
  pointer: Point2D,
): RecognizedShape {
  if (base.kind === 'line' || base.kind === 'arrow') {
    const snapped = snapRulerEnd(
      base.start.x,
      base.start.y,
      pointer.x,
      pointer.y,
      7,
    );
    return {
      kind: base.kind,
      start: base.start,
      end: { x: snapped.x, y: snapped.y },
    };
  }
  const c = shapeCenter(base);
  const scale = clamp(dist(c, pointer) / Math.max(10, baseDist), 0.25, 4);
  if (base.kind === 'circle') {
    return { kind: 'circle', cx: base.cx, cy: base.cy, r: base.r * scale };
  }
  if (base.kind === 'ellipse') {
    return {
      kind: 'ellipse',
      cx: base.cx,
      cy: base.cy,
      rx: base.rx * scale,
      ry: base.ry * scale,
      rotation: base.rotation,
    };
  }
  const scaled = base.corners.map((p) => ({
    x: c.x + (p.x - c.x) * scale,
    y: c.y + (p.y - c.y) * scale,
  }));
  if (base.kind === 'triangle') {
    return {
      kind: 'triangle',
      corners: scaled as [Point2D, Point2D, Point2D],
    };
  }
  return {
    kind: 'rectangle',
    corners: scaled as [Point2D, Point2D, Point2D, Point2D],
  };
}

function appendCrispPolygonEdge(
  out: number[],
  a: Point2D,
  b: Point2D,
  p: number,
  includeStart: boolean,
): void {
  const len = dist(a, b);
  if (len < 1e-6) return;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const inset = Math.min(CORNER_INSET_PX, len * 0.15);
  const seg = buildRulerPoints(a.x, a.y, b.x, b.y, p, 4);
  const startIdx = includeStart ? 0 : 3;
  // Insert subtle corner-guard samples so Catmull-Rom keeps polygon corners sharp.
  if (includeStart) {
    out.push(quantizeCoord(a.x), quantizeCoord(a.y), p);
  }
  out.push(quantizeCoord(a.x + ux * inset), quantizeCoord(a.y + uy * inset), p);
  for (let i = startIdx + 3; i + 2 < seg.length - 3; i += 3) {
    out.push(seg[i], seg[i + 1], seg[i + 2]);
  }
  out.push(quantizeCoord(b.x - ux * inset), quantizeCoord(b.y - uy * inset), p);
  out.push(quantizeCoord(b.x), quantizeCoord(b.y), p);
}

/** Generates quantized `[x, y, p, ...]` points representing a recognized geometric shape. */
export function buildShapePoints(
  shape: RecognizedShape,
  rawPressure: number,
): number[] {
  const p = quantizePressure(clamp(rawPressure, 0.35, 0.9));
  if (shape.kind === 'line') {
    return buildRulerPoints(
      shape.start.x,
      shape.start.y,
      shape.end.x,
      shape.end.y,
      p,
      4,
    );
  }
  if (shape.kind === 'arrow') {
    const len = dist(shape.start, shape.end);
    if (len < 1e-6) {
      return buildRulerPoints(
        shape.start.x,
        shape.start.y,
        shape.end.x,
        shape.end.y,
        p,
        4,
      );
    }
    const backAngle = Math.atan2(
      shape.start.y - shape.end.y,
      shape.start.x - shape.end.x,
    );
    const headLen = clamp(len * 0.16, 12, 26);
    const leftBarb: Point2D = {
      x: shape.end.x + Math.cos(backAngle + ARROW_HEAD_ANGLE_RAD) * headLen,
      y: shape.end.y + Math.sin(backAngle + ARROW_HEAD_ANGLE_RAD) * headLen,
    };
    const rightBarb: Point2D = {
      x: shape.end.x + Math.cos(backAngle - ARROW_HEAD_ANGLE_RAD) * headLen,
      y: shape.end.y + Math.sin(backAngle - ARROW_HEAD_ANGLE_RAD) * headLen,
    };
    const out: number[] = [];
    appendCrispPolygonEdge(out, shape.start, shape.end, p, true);
    appendCrispPolygonEdge(out, shape.end, leftBarb, p, false);
    appendCrispPolygonEdge(out, leftBarb, shape.end, p, false);
    appendCrispPolygonEdge(out, shape.end, rightBarb, p, false);
    return out;
  }
  if (shape.kind === 'circle' || shape.kind === 'ellipse') {
    const rx = shape.kind === 'circle' ? shape.r : shape.rx;
    const ry = shape.kind === 'circle' ? shape.r : shape.ry;
    const rot = shape.kind === 'circle' ? 0 : shape.rotation;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const perim =
      Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const steps = clamp(Math.ceil(perim / 4), 48, 160);
    const out: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const lx = Math.cos(a) * rx;
      const ly = Math.sin(a) * ry;
      out.push(
        quantizeCoord(shape.cx + lx * cos - ly * sin),
        quantizeCoord(shape.cy + lx * sin + ly * cos),
        p,
      );
    }
    return out;
  }
  const out: number[] = [];
  const corners = shape.corners;
  for (let i = 0; i < corners.length; i++) {
    appendCrispPolygonEdge(
      out,
      corners[i],
      corners[(i + 1) % corners.length],
      p,
      i === 0,
    );
  }
  return out;
}
