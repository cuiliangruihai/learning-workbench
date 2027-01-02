import type { InkStabilizerLevel, InkStroke } from './types';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

export const PRESSURE_DEADZONE = 0.02;
export const PRESSURE_GAMMA = 0.75;
export const PRESSURE_EMA_ALPHA = 0.35;
/** Radius floor as a fraction of the nominal radius, so feather-light subscripts never vanish. */
export const MIN_RADIUS_RATIO = 0.34;
/** Strokes shorter than this (world px) render as a crisp filled dot. */
export const DOT_LENGTH_THRESHOLD = 1.5;
export const RULER_SNAP_DEGREES = 7;

/** A capsule-shaped eraser footprint: a segment swept by a circle of `radius`. */
export interface EraserCapsule {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  radius: number;
}

export type InkOutline =
  | { kind: 'empty' }
  | { kind: 'dot'; x: number; y: number; r: number }
  | { kind: 'polygon'; points: number[] };

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function quantizeCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

export function quantizePressure(value: number): number {
  return (
    Math.round(clamp(Number.isFinite(value) ? value : 0.5, 0, 1) * 1000) / 1000
  );
}

let idCounter = 0;

export function createInkId(prefix = 's'): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `${prefix}_${cryptoApi.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/* ------------------------------------------------------------------ */
/* Pressure shaping                                                    */
/* ------------------------------------------------------------------ */

/**
 * Mouse and most touch screens report a constant 0.5 (button held) or 0 instead of real pressure.
 * Pens always carry real pressure (a 0 sample is just a feather-light contact).
 */
export function isPressureless(pointerType: string, pressure: number): boolean {
  if (pointerType === 'pen') return false;
  return !Number.isFinite(pressure) || pressure === 0.5 || pressure === 0;
}

/** Deadzone + gamma curve: boosts light pressure so delicate strokes stay visible. */
export function shapePressure(raw: number): number {
  if (!Number.isFinite(raw)) return 0.5;
  const c = clamp(raw, 0, 1);
  if (c <= PRESSURE_DEADZONE) return 0;
  return Math.pow(
    (c - PRESSURE_DEADZONE) / (1 - PRESSURE_DEADZONE),
    PRESSURE_GAMMA,
  );
}

/** Exponential moving average step. */
export function smoothPressure(previous: number | null, next: number): number {
  if (previous === null) return next;
  return previous + PRESSURE_EMA_ALPHA * (next - previous);
}

/** Simulated pressure for pressureless devices: faster motion draws a subtly thinner line. */
export function velocityPressure(speedPxPerMs: number): number {
  const speed = Number.isFinite(speedPxPerMs) ? Math.max(0, speedPxPerMs) : 0;
  return clamp(0.82 - 0.16 * speed, 0.4, 0.82);
}

/** Stateful per-stroke pressure pipeline (shaping or velocity fallback, then EMA). */
export class PressureFilter {
  private readonly pointerType: string;
  private hasRealPressure: boolean;
  private ema: number | null = null;
  private last: { x: number; y: number; t: number } | null = null;

  constructor(pointerType: string, firstRawPressure: number) {
    this.pointerType = pointerType;
    this.hasRealPressure =
      pointerType === 'pen'
        ? Number.isFinite(firstRawPressure) &&
          firstRawPressure > PRESSURE_DEADZONE
        : !isPressureless(pointerType, firstRawPressure);
  }

  get usesVelocity(): boolean {
    return !this.hasRealPressure;
  }

  next(x: number, y: number, rawPressure: number, timeMs: number): number {
    if (!this.hasRealPressure) {
      const isLive =
        this.pointerType === 'pen'
          ? Number.isFinite(rawPressure) && rawPressure > PRESSURE_DEADZONE
          : Number.isFinite(rawPressure) &&
            rawPressure > PRESSURE_DEADZONE &&
            rawPressure !== 0.5 &&
            rawPressure !== 1;
      if (isLive) this.hasRealPressure = true;
    }

    let target: number;
    if (!this.hasRealPressure) {
      let speed = 0;
      if (this.last) {
        const dt = Math.max(1, timeMs - this.last.t);
        speed = Math.hypot(x - this.last.x, y - this.last.y) / dt;
      }
      target = velocityPressure(speed);
    } else {
      target = shapePressure(rawPressure);
    }
    this.last = { x, y, t: timeMs };
    this.ema = smoothPressure(this.ema, target);
    return quantizePressure(this.ema);
  }
}

/**
 * Velocity-adaptive 2D EMA stabilizer (One-Euro inspired) for small-area Bluetooth tablets
 * such as the Huion L310 (160x100mm, >133 PPS). Slow strokes smooth jitter while fast strokes stay crisp.
 */
export class StrokeStabilizer {
  private readonly level: InkStabilizerLevel;
  private initialized = false;
  private lastX = 0;
  private lastY = 0;
  private lastRawX = 0;
  private lastRawY = 0;
  private lastTime = 0;

  constructor(level: InkStabilizerLevel = 'smooth') {
    this.level = level;
  }

  next(rawX: number, rawY: number, timeMs: number): { x: number; y: number } {
    if (!this.initialized || this.level === 'off') {
      this.initialized = true;
      this.lastX = rawX;
      this.lastY = rawY;
      this.lastRawX = rawX;
      this.lastRawY = rawY;
      this.lastTime = timeMs;
      return { x: rawX, y: rawY };
    }

    const dt = Math.max(1, timeMs - this.lastTime);
    const speed = Math.hypot(rawX - this.lastRawX, rawY - this.lastRawY) / dt;
    const slowAlpha = this.level === 'light' ? 0.58 : 0.42;
    const fastAlpha = 0.94;
    const fastSpeed = this.level === 'light' ? 1.2 : 1.0;
    const t = clamp(speed / fastSpeed, 0, 1);
    const alpha = slowAlpha + (fastAlpha - slowAlpha) * t;

    const x = this.lastX + alpha * (rawX - this.lastX);
    const y = this.lastY + alpha * (rawY - this.lastY);
    this.lastX = x;
    this.lastY = y;
    this.lastRawX = rawX;
    this.lastRawY = rawY;
    this.lastTime = timeMs;
    return { x, y };
  }

  finish(rawX: number, rawY: number): { x: number; y: number } {
    this.lastX = rawX;
    this.lastY = rawY;
    this.lastRawX = rawX;
    this.lastRawY = rawY;
    return { x: rawX, y: rawY };
  }
}

/** Radius at shaped pressure `p` for a stroke of nominal diameter `width`. */
export function radiusFor(
  p: number,
  width: number,
  tool: InkStroke['tool'],
): number {
  if (tool === 'highlighter') return width / 2;
  return (
    (width / 2) * (MIN_RADIUS_RATIO + (1 - MIN_RADIUS_RATIO) * clamp(p, 0, 1))
  );
}

/* ------------------------------------------------------------------ */
/* Filtering & smoothing                                               */
/* ------------------------------------------------------------------ */

/** Drop samples closer than `minDistance` to the previously kept sample (keeps the final sample). */
export function filterJitter(points: number[], minDistance: number): number[] {
  const n = Math.floor(points.length / 3);
  if (n <= 2) return points.slice(0, n * 3);
  const out: number[] = [points[0], points[1], points[2]];
  const minSq = minDistance * minDistance;
  for (let i = 1; i < n - 1; i++) {
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const lx = out[out.length - 3];
    const ly = out[out.length - 2];
    if ((x - lx) * (x - lx) + (y - ly) * (y - ly) >= minSq)
      out.push(x, y, points[i * 3 + 2]);
  }
  const last = (n - 1) * 3;
  out.push(points[last], points[last + 1], points[last + 2]);
  return out;
}

export function strokeLength(points: readonly number[]): number {
  let len = 0;
  for (let i = 3; i + 2 < points.length; i += 3) {
    const dx = points[i] - points[i - 3];
    const dy = points[i + 1] - points[i - 2];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}

/** Uniform Catmull-Rom subdivision through the samples (pressure interpolated linearly). */
export function smoothStrokePoints(
  points: readonly number[],
  maxStep = 2.5,
): number[] {
  const n = Math.floor(points.length / 3);
  if (n < 3) return points.slice(0, n * 3);
  const out: number[] = [];
  const lastIdx = n - 1;
  const invMaxStep = 1 / maxStep;
  for (let i = 0; i < lastIdx; i++) {
    const i0 = (i > 0 ? i - 1 : 0) * 3;
    const i1 = i * 3;
    const i2 = (i + 1) * 3;
    const i3 = (i + 2 < n ? i + 2 : lastIdx) * 3;
    const x0 = points[i0];
    const y0 = points[i0 + 1];
    const x1 = points[i1];
    const y1 = points[i1 + 1];
    const x2 = points[i2];
    const y2 = points[i2 + 1];
    const x3 = points[i3];
    const y3 = points[i3 + 1];
    const p1 = points[i1 + 2];
    const dp = points[i2 + 2] - p1;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    const rawSteps = Math.ceil(len * invMaxStep);
    const steps = rawSteps < 1 ? 1 : rawSteps > 12 ? 12 : rawSteps;
    const ax = 2 * x1;
    const bx = -x0 + x2;
    const cx = 2 * x0 - 5 * x1 + 4 * x2 - x3;
    const dx3 = -x0 + 3 * x1 - 3 * x2 + x3;
    const ay = 2 * y1;
    const by = -y0 + y2;
    const cy = 2 * y0 - 5 * y1 + 4 * y2 - y3;
    const dy3 = -y0 + 3 * y1 - 3 * y2 + y3;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push(
        0.5 * (ax + bx * t + cx * t2 + dx3 * t3),
        0.5 * (ay + by * t + cy * t2 + dy3 * t3),
        p1 + dp * t,
      );
    }
  }
  const last = lastIdx * 3;
  out.push(points[last], points[last + 1], points[last + 2]);
  return out;
}

/* ------------------------------------------------------------------ */
/* Variable-width ribbon                                               */
/* ------------------------------------------------------------------ */

function capSegments(r: number): number {
  return clamp(Math.ceil(r * 1.5), 4, 16);
}

/**
 * Build a filled outline: left/right offset curves along the normals plus round caps.
 * Short taps (< 1.5px of travel) become a crisp dot.
 */
export function buildStrokeOutline(
  points: readonly number[],
  width: number,
  tool: InkStroke['tool'] = 'pen',
  predicted?: readonly number[],
): InkOutline {
  const baseN = Math.floor(points.length / 3);
  const extraN = predicted ? Math.floor(predicted.length / 3) : 0;
  const n = baseN + extraN;
  if (n === 0 || !(width > 0)) return { kind: 'empty' };

  const getX = (idx: number): number =>
    idx < baseN ? points[idx * 3] : predicted![(idx - baseN) * 3];
  const getY = (idx: number): number =>
    idx < baseN ? points[idx * 3 + 1] : predicted![(idx - baseN) * 3 + 1];
  const getP = (idx: number): number =>
    idx < baseN ? points[idx * 3 + 2] : predicted![(idx - baseN) * 3 + 2];

  let maxP = getP(0);
  let totalLen = 0;
  let prevX = getX(0);
  let prevY = getY(0);
  for (let i = 1; i < n; i++) {
    const p = getP(i);
    if (p > maxP) maxP = p;
    const x = getX(i);
    const y = getY(i);
    if (totalLen < DOT_LENGTH_THRESHOLD) {
      const dx = x - prevX;
      const dy = y - prevY;
      totalLen += Math.sqrt(dx * dx + dy * dy);
    }
    prevX = x;
    prevY = y;
  }
  if (n === 1 || totalLen < DOT_LENGTH_THRESHOLD) {
    return {
      kind: 'dot',
      x: getX(0),
      y: getY(0),
      r: Math.max(0.6, radiusFor(maxP, width, tool)),
    };
  }

  // Subdivide (when n >= 3) and deduplicate coincident samples in a single pass.
  const pts: number[] = [getX(0), getY(0), getP(0)];
  let lx = pts[0];
  let ly = pts[1];
  const pushDedup = (x: number, y: number, p: number) => {
    if (Math.abs(x - lx) > 0.01 || Math.abs(y - ly) > 0.01) {
      pts.push(x, y, p);
      lx = x;
      ly = y;
    }
  };

  if (n < 3) {
    for (let i = 1; i < n; i++) pushDedup(getX(i), getY(i), getP(i));
  } else {
    const lastIdx = n - 1;
    const invMaxStep = 1 / 2.5;
    for (let i = 0; i < lastIdx; i++) {
      const i0 = i > 0 ? i - 1 : 0;
      const i2 = i + 1;
      const i3 = i + 2 < n ? i + 2 : lastIdx;
      const x0 = getX(i0);
      const y0 = getY(i0);
      const x1 = getX(i);
      const y1 = getY(i);
      const x2 = getX(i2);
      const y2 = getY(i2);
      const x3 = getX(i3);
      const y3 = getY(i3);
      const p1 = getP(i);
      const dp = getP(i2) - p1;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const segLen = Math.sqrt(dx * dx + dy * dy);
      const rawSteps = Math.ceil(segLen * invMaxStep);
      const steps = rawSteps < 1 ? 1 : rawSteps > 12 ? 12 : rawSteps;
      const ax = 2 * x1;
      const bx = -x0 + x2;
      const cx = 2 * x0 - 5 * x1 + 4 * x2 - x3;
      const dx3 = -x0 + 3 * x1 - 3 * x2 + x3;
      const ay = 2 * y1;
      const by = -y0 + y2;
      const cy = 2 * y0 - 5 * y1 + 4 * y2 - y3;
      const dy3 = -y0 + 3 * y1 - 3 * y2 + y3;
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        pushDedup(
          0.5 * (ax + bx * t + cx * t2 + dx3 * t3),
          0.5 * (ay + by * t + cy * t2 + dy3 * t3),
          p1 + dp * t,
        );
      }
    }
    pushDedup(getX(lastIdx), getY(lastIdx), getP(lastIdx));
  }

  const m = pts.length / 3;
  if (m < 2) {
    return {
      kind: 'dot',
      x: pts[0],
      y: pts[1],
      r: Math.max(0.6, radiusFor(maxP, width, tool)),
    };
  }

  const halfW = width * 0.5;
  const isHighlighter = tool === 'highlighter';
  const radiusSpan = 1 - MIN_RADIUS_RATIO;
  const endR = isHighlighter
    ? halfW
    : halfW *
      (MIN_RADIUS_RATIO + radiusSpan * clamp(pts[(m - 1) * 3 + 2], 0, 1));
  const startR = isHighlighter
    ? halfW
    : halfW * (MIN_RADIUS_RATIO + radiusSpan * clamp(pts[2], 0, 1));
  const endSegs = capSegments(endR);
  const startSegs = capSegments(startR);

  // Pre-allocate exact polygon size: left(2m) + endCap(2*(endSegs-1)) + right(2m) + startCap(2*(startSegs-1)).
  const polyLen = (m * 2 + endSegs - 1 + startSegs - 1) * 2;
  const polygon = new Array<number>(polyLen);
  const rightStart = (m + endSegs - 1) * 2;

  let firstNx = 0;
  let firstNy = -1;
  let lastNx = 0;
  let lastNy = -1;
  for (let i = 0; i < m; i++) {
    const a = (i > 0 ? i - 1 : 0) * 3;
    const b = (i + 1 < m ? i + 1 : m - 1) * 3;
    const tx = pts[b] - pts[a];
    const ty = pts[b + 1] - pts[a + 1];
    const tl = Math.sqrt(tx * tx + ty * ty);
    let nx = lastNx;
    let ny = lastNy;
    if (tl > 1e-9) {
      const inv = 1 / tl;
      nx = -ty * inv;
      ny = tx * inv;
    }
    if (i === 0) {
      firstNx = nx;
      firstNy = ny;
    }
    lastNx = nx;
    lastNy = ny;
    const pIdx = i * 3;
    const p = pts[pIdx + 2];
    const r = isHighlighter
      ? halfW
      : halfW * (MIN_RADIUS_RATIO + radiusSpan * (p < 0 ? 0 : p > 1 ? 1 : p));
    const x = pts[pIdx];
    const y = pts[pIdx + 1];
    const dx = nx * r;
    const dy = ny * r;
    polygon[i * 2] = x + dx;
    polygon[i * 2 + 1] = y + dy;
    const ri = rightStart + (m - 1 - i) * 2;
    polygon[ri] = x - dx;
    polygon[ri + 1] = y - dy;
  }

  // End cap: sweep from the left normal, through the forward tangent, to the right side.
  const ex = pts[(m - 1) * 3];
  const ey = pts[(m - 1) * 3 + 1];
  const endAngle = Math.atan2(lastNy, lastNx);
  let cursor = m * 2;
  for (let k = 1; k < endSegs; k++) {
    const a = endAngle - (Math.PI * k) / endSegs;
    polygon[cursor++] = ex + Math.cos(a) * endR;
    polygon[cursor++] = ey + Math.sin(a) * endR;
  }

  // Start cap: sweep from the right side, through the backward tangent, back to the left.
  const sx = pts[0];
  const sy = pts[1];
  const startAngle = Math.atan2(firstNy, firstNx);
  cursor = rightStart + m * 2;
  for (let k = 1; k < startSegs; k++) {
    const a = startAngle + Math.PI - (Math.PI * k) / startSegs;
    polygon[cursor++] = sx + Math.cos(a) * startR;
    polygon[cursor++] = sy + Math.sin(a) * startR;
  }

  return { kind: 'polygon', points: polygon };
}

/* ------------------------------------------------------------------ */
/* Ruler                                                               */
/* ------------------------------------------------------------------ */

/** Snap the segment end to the nearest 0/45/90° direction when within the threshold. */
export function snapRulerEnd(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thresholdDeg = RULER_SNAP_DEGREES,
): { x: number; y: number; snapped: boolean; angleDeg: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: x1, y: y1, snapped: false, angleDeg: 0 };
  const angle = Math.atan2(dy, dx);
  const step = Math.PI / 4;
  const nearest = Math.round(angle / step) * step;
  const diff = Math.abs(angle - nearest);
  if (diff <= (thresholdDeg * Math.PI) / 180) {
    const cx = Math.cos(nearest);
    const cy = Math.sin(nearest);
    const proj = dx * cx + dy * cy;
    // Snap exactly onto the axis (avoid 1e-17 drift from cos/sin).
    const sx = Math.abs(cx) < 1e-9 ? 0 : cx;
    const sy = Math.abs(cy) < 1e-9 ? 0 : cy;
    return {
      x: x0 + sx * proj,
      y: y0 + sy * proj,
      snapped: true,
      angleDeg: Math.round((nearest * 180) / Math.PI),
    };
  }
  return { x: x1, y: y1, snapped: false, angleDeg: (angle * 180) / Math.PI };
}

/** Evenly sampled straight segment with constant pressure (quantized). */
export function buildRulerPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pressure: number,
  spacing = 4,
): number[] {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(len / spacing));
  const p = quantizePressure(pressure);
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push(
      quantizeCoord(x0 + (x1 - x0) * t),
      quantizeCoord(y0 + (y1 - y0) * t),
      p,
    );
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Bounding boxes & hit testing                                        */
/* ------------------------------------------------------------------ */

export function computeStrokeBBox(
  points: number[],
  width: number,
): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i];
    const y = points[i + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (minX === Infinity) return [0, 0, 0, 0];
  const pad = width / 2 + 0.5;
  return [
    Math.floor((minX - pad) * 10) / 10,
    Math.floor((minY - pad) * 10) / 10,
    Math.ceil((maxX + pad) * 10) / 10,
    Math.ceil((maxY + pad) * 10) / 10,
  ];
}

export function bboxIntersects(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function distanceSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
  t = clamp(t, 0, 1);
  const cx = ax + dx * t - px;
  const cy = ay + dy * t - py;
  return cx * cx + cy * cy;
}

function cross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Squared distance between two 2D segments (0 when they cross). */
export function distanceSqSegmentToSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return 0;
  }
  return Math.min(
    distanceSqPointToSegment(ax, ay, cx, cy, dx, dy),
    distanceSqPointToSegment(bx, by, cx, cy, dx, dy),
    distanceSqPointToSegment(cx, cy, ax, ay, bx, by),
    distanceSqPointToSegment(dx, dy, ax, ay, bx, by),
  );
}

function capsuleBBox(c: EraserCapsule): [number, number, number, number] {
  return [
    Math.min(c.ax, c.bx) - c.radius,
    Math.min(c.ay, c.by) - c.radius,
    Math.max(c.ax, c.bx) + c.radius,
    Math.max(c.ay, c.by) + c.radius,
  ];
}

/** O(k) hit test: bbox reject, then segment-to-capsule distance against the local stroke radius. */
export function hitTestStroke(
  stroke: InkStroke,
  eraser: EraserCapsule,
): boolean {
  if (!bboxIntersects(stroke.bbox, capsuleBBox(eraser))) return false;
  const pts = stroke.points;
  const n = Math.floor(pts.length / 3);
  if (n === 0) return false;
  if (n === 1) {
    const reach = eraser.radius + radiusFor(pts[2], stroke.width, stroke.tool);
    return (
      distanceSqPointToSegment(
        pts[0],
        pts[1],
        eraser.ax,
        eraser.ay,
        eraser.bx,
        eraser.by,
      ) <=
      reach * reach
    );
  }
  for (let i = 1; i < n; i++) {
    const r = Math.max(
      radiusFor(pts[i * 3 - 1], stroke.width, stroke.tool),
      radiusFor(pts[i * 3 + 2], stroke.width, stroke.tool),
    );
    const reach = eraser.radius + r;
    const d = distanceSqSegmentToSegment(
      pts[i * 3 - 3],
      pts[i * 3 - 2],
      pts[i * 3],
      pts[i * 3 + 1],
      eraser.ax,
      eraser.ay,
      eraser.bx,
      eraser.by,
    );
    if (d <= reach * reach) return true;
  }
  return false;
}

export function findStrokesHit(
  strokes: readonly InkStroke[],
  eraser: EraserCapsule,
): InkStroke[] {
  const hits: InkStroke[] = [];
  for (const stroke of strokes)
    if (hitTestStroke(stroke, eraser)) hits.push(stroke);
  return hits;
}

/** Insert interpolated samples so no segment is longer than `maxStep`. */
export function densifyPoints(points: number[], maxStep: number): number[] {
  const n = Math.floor(points.length / 3);
  if (n < 2) return points.slice(0, n * 3);
  const out: number[] = [points[0], points[1], points[2]];
  for (let i = 1; i < n; i++) {
    const x0 = points[i * 3 - 3];
    const y0 = points[i * 3 - 2];
    const p0 = points[i * 3 - 1];
    const x1 = points[i * 3];
    const y1 = points[i * 3 + 1];
    const p1 = points[i * 3 + 2];
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(x1 - x0, y1 - y0) / maxStep),
    );
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p0 + (p1 - p0) * t);
    }
  }
  return out;
}

/**
 * Precision vector split: remove the part of the stroke under the eraser and return the surviving
 * pieces as new strokes (fresh ids, recomputed bboxes). Tiny crumbs are discarded.
 * Returns `null` when the eraser does not remove any part of the stroke.
 */
export function splitStrokeByEraser(
  stroke: InkStroke,
  eraser: EraserCapsule,
  makeId: () => string = () => createInkId('s'),
): InkStroke[] | null {
  if (!hitTestStroke(stroke, eraser)) return null;
  const step = Math.max(0.75, Math.min(eraser.radius * 0.5, 3));
  const dense = densifyPoints(stroke.points, step);
  const n = dense.length / 3;
  const erased: boolean[] = new Array<boolean>(n);
  let anyErased = false;
  for (let i = 0; i < n; i++) {
    const reach =
      eraser.radius +
      radiusFor(dense[i * 3 + 2], stroke.width, stroke.tool) * 0.5;
    const d = distanceSqPointToSegment(
      dense[i * 3],
      dense[i * 3 + 1],
      eraser.ax,
      eraser.ay,
      eraser.bx,
      eraser.by,
    );
    erased[i] = d <= reach * reach;
    if (erased[i]) anyErased = true;
  }
  if (!anyErased) return null;

  const minCrumb = Math.max(2, stroke.width);
  const pieces: InkStroke[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length >= 6 && strokeLength(run) >= minCrumb) {
      const q: number[] = [];
      for (let i = 0; i < run.length; i += 3) {
        const x = quantizeCoord(run[i]);
        const y = quantizeCoord(run[i + 1]);
        if (q.length >= 3 && q[q.length - 3] === x && q[q.length - 2] === y)
          continue;
        q.push(x, y, quantizePressure(run[i + 2]));
      }
      if (q.length >= 6) {
        pieces.push({
          id: makeId(),
          tool: stroke.tool,
          color: stroke.color,
          width: stroke.width,
          points: q,
          bbox: computeStrokeBBox(q, stroke.width),
          createdAt: stroke.createdAt,
        });
      }
    }
    run = [];
  };
  for (let i = 0; i < n; i++) {
    if (erased[i]) flush();
    else run.push(dense[i * 3], dense[i * 3 + 1], dense[i * 3 + 2]);
  }
  flush();
  return pieces;
}

/* ------------------------------------------------------------------ */
/* Box selection & stroke translation                                  */
/* ------------------------------------------------------------------ */

/** Axis-aligned rectangle in world coordinates: `[minX, minY, maxX, maxY]`. */
export type InkRect = [number, number, number, number];

export function normalizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): InkRect {
  return [
    Math.min(x0, x1),
    Math.min(y0, y1),
    Math.max(x0, x1),
    Math.max(y0, y1),
  ];
}

export function pointInRect(
  x: number,
  y: number,
  rect: readonly [number, number, number, number],
  pad = 0,
): boolean {
  return (
    x >= rect[0] - pad &&
    x <= rect[2] + pad &&
    y >= rect[1] - pad &&
    y <= rect[3] + pad
  );
}

/** Liang-Barsky parametric segment-vs-AABB intersection check. */
export function segmentIntersectsRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rect: readonly [number, number, number, number],
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const edges: readonly [number, number][] = [
    [-dx, ax - rect[0]],
    [dx, rect[2] - ax],
    [-dy, ay - rect[1]],
    [dy, rect[3] - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return t0 <= t1;
}

export function strokeIntersectsRect(
  stroke: InkStroke,
  rect: readonly [number, number, number, number],
): boolean {
  if (!bboxIntersects(stroke.bbox, rect)) return false;
  const pts = stroke.points;
  const n = Math.floor(pts.length / 3);
  if (n === 0) return false;
  if (n === 1) {
    const r = radiusFor(pts[2], stroke.width, stroke.tool);
    return pointInRect(pts[0], pts[1], rect, r);
  }
  for (let i = 1; i < n; i++) {
    const r = Math.max(
      radiusFor(pts[i * 3 - 1], stroke.width, stroke.tool),
      radiusFor(pts[i * 3 + 2], stroke.width, stroke.tool),
    );
    const expanded: InkRect = [
      rect[0] - r,
      rect[1] - r,
      rect[2] + r,
      rect[3] + r,
    ];
    if (
      segmentIntersectsRect(
        pts[i * 3 - 3],
        pts[i * 3 - 2],
        pts[i * 3],
        pts[i * 3 + 1],
        expanded,
      )
    ) {
      return true;
    }
  }
  return false;
}

export function findStrokesInRect(
  strokes: readonly InkStroke[],
  rect: readonly [number, number, number, number],
): InkStroke[] {
  const hits: InkStroke[] = [];
  for (const stroke of strokes) {
    if (strokeIntersectsRect(stroke, rect)) hits.push(stroke);
  }
  return hits;
}

export function computeSelectionBounds(
  strokes: readonly InkStroke[],
  ids?: ReadonlySet<string>,
): InkRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    if (ids && !ids.has(stroke.id)) continue;
    if (stroke.bbox[0] < minX) minX = stroke.bbox[0];
    if (stroke.bbox[1] < minY) minY = stroke.bbox[1];
    if (stroke.bbox[2] > maxX) maxX = stroke.bbox[2];
    if (stroke.bbox[3] > maxY) maxY = stroke.bbox[3];
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return [minX, minY, maxX, maxY];
}

/** Immutable translation of a stroke with 0.1px coordinate quantization and updated bbox. */
export function translateStroke(
  stroke: InkStroke,
  dx: number,
  dy: number,
): InkStroke {
  if (dx === 0 && dy === 0) return stroke;
  const src = stroke.points;
  const next = new Array<number>(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    next[i] = quantizeCoord(src[i] + dx);
    next[i + 1] = quantizeCoord(src[i + 1] + dy);
    next[i + 2] = src[i + 2];
  }
  return {
    id: stroke.id,
    tool: stroke.tool,
    color: stroke.color,
    width: stroke.width,
    points: next,
    bbox: computeStrokeBBox(next, stroke.width),
    createdAt: stroke.createdAt,
  };
}

export function clampTranslationToBounds(
  bounds: readonly [number, number, number, number],
  dx: number,
  dy: number,
  maxWidth: number,
  maxHeight: number,
  margin = 2,
): { dx: number; dy: number } {
  const minDx = margin - bounds[0];
  const maxDx = maxWidth - margin - bounds[2];
  const minDy = margin - bounds[1];
  const maxDy = maxHeight - margin - bounds[3];
  return {
    dx: minDx > maxDx ? 0 : clamp(dx, minDx, maxDx),
    dy: minDy > maxDy ? 0 : clamp(dy, minDy, maxDy),
  };
}

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

const RESIZE_CORNERS: readonly ResizeCorner[] = ['nw', 'ne', 'sw', 'se'];

export function cornerPoint(
  rect: readonly [number, number, number, number],
  corner: ResizeCorner,
): { x: number; y: number } {
  return {
    x: corner === 'nw' || corner === 'sw' ? rect[0] : rect[2],
    y: corner === 'nw' || corner === 'ne' ? rect[1] : rect[3],
  };
}

export function oppositeCorner(corner: ResizeCorner): ResizeCorner {
  switch (corner) {
    case 'nw':
      return 'se';
    case 'ne':
      return 'sw';
    case 'sw':
      return 'ne';
    case 'se':
      return 'nw';
  }
}

/** Hit-tests the four outer corner knobs of a selection rect (with screen-to-world padding). */
export function hitTestResizeCorner(
  wx: number,
  wy: number,
  rect: readonly [number, number, number, number],
  padWorld: number,
  hitRadiusWorld: number,
): ResizeCorner | null {
  const padded: InkRect = [
    rect[0] - padWorld,
    rect[1] - padWorld,
    rect[2] + padWorld,
    rect[3] + padWorld,
  ];
  let best: ResizeCorner | null = null;
  let bestDistSq = hitRadiusWorld * hitRadiusWorld;
  for (const corner of RESIZE_CORNERS) {
    const pt = cornerPoint(padded, corner);
    const dx = wx - pt.x;
    const dy = wy - pt.y;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      best = corner;
    }
  }
  return best;
}

/** Immutable uniform scaling of a stroke around `(anchorX, anchorY)`, scaling nib width proportionally. */
export function scaleStroke(
  stroke: InkStroke,
  anchorX: number,
  anchorY: number,
  scale: number,
): InkStroke {
  if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) < 1e-4) {
    return stroke;
  }
  const src = stroke.points;
  const next = new Array<number>(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    next[i] = quantizeCoord(anchorX + (src[i] - anchorX) * scale);
    next[i + 1] = quantizeCoord(anchorY + (src[i + 1] - anchorY) * scale);
    next[i + 2] = src[i + 2];
  }
  const width = Math.round(clamp(stroke.width * scale, 0.6, 40) * 10) / 10;
  return {
    id: stroke.id,
    tool: stroke.tool,
    color: stroke.color,
    width,
    points: next,
    bbox: computeStrokeBBox(next, width),
    createdAt: stroke.createdAt,
  };
}

/** Clamps a uniform scale around `(anchorX, anchorY)` so the scaled rect remains within bounds. */
export function clampScaleToBounds(
  rect: readonly [number, number, number, number],
  anchorX: number,
  anchorY: number,
  desiredScale: number,
  minScale: number,
  maxScale: number,
  maxWidth: number,
  maxHeight: number,
  margin = 2,
): number {
  let hi = maxScale;
  for (const x of [rect[0], rect[2]]) {
    const dx = x - anchorX;
    if (dx > 1e-4) hi = Math.min(hi, (maxWidth - margin - anchorX) / dx);
    else if (dx < -1e-4) hi = Math.min(hi, (margin - anchorX) / dx);
  }
  for (const y of [rect[1], rect[3]]) {
    const dy = y - anchorY;
    if (dy > 1e-4) hi = Math.min(hi, (maxHeight - margin - anchorY) / dy);
    else if (dy < -1e-4) hi = Math.min(hi, (margin - anchorY) / dy);
  }
  if (!Number.isFinite(hi) || hi < minScale) return minScale;
  return clamp(desiredScale, minScale, hi);
}
