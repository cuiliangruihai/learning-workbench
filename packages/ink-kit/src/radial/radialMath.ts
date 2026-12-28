/**
 * Pure polar-coordinate geometry for N-sector radial menus (N >= 2).
 * Sector 0 sits at the top (-90 deg in screen coordinates) and proceeds clockwise.
 */

export function sectorAngleDeg(index: number, count: number): number {
  if (count <= 0) return -90;
  return -90 + (360 / count) * index;
}

export function sectorIndexFromDelta(
  dx: number,
  dy: number,
  sectorCount: number,
  deadzoneRadius = 24,
): number | null {
  if (sectorCount <= 0) return null;
  if (Math.hypot(dx, dy) < deadzoneRadius) return null;
  const step = 360 / sectorCount;
  // Angle in degrees where 0 = top (-90 deg in screen coords), clockwise 0..360.
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
  return Math.floor(((deg + step / 2) % 360) / step) % sectorCount;
}

export function buildTopWedgePath(
  cx: number,
  cy: number,
  rIn: number,
  rOut: number,
  sectorCount: number,
  gapDeg = 4,
): string {
  const halfSpanDeg = Math.max(4, 180 / Math.max(2, sectorCount) - gapDeg / 2);
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const a0 = toRad(-90 - halfSpanDeg);
  const a1 = toRad(-90 + halfSpanDeg);
  const x0Out = cx + rOut * Math.cos(a0);
  const y0Out = cy + rOut * Math.sin(a0);
  const x1Out = cx + rOut * Math.cos(a1);
  const y1Out = cy + rOut * Math.sin(a1);
  const x1In = cx + rIn * Math.cos(a1);
  const y1In = cy + rIn * Math.sin(a1);
  const x0In = cx + rIn * Math.cos(a0);
  const y0In = cy + rIn * Math.sin(a0);
  const largeArc = halfSpanDeg * 2 > 180 ? 1 : 0;
  return [
    `M ${x0Out.toFixed(2)} ${y0Out.toFixed(2)}`,
    `A ${rOut} ${rOut} 0 ${largeArc} 1 ${x1Out.toFixed(2)} ${y1Out.toFixed(2)}`,
    `L ${x1In.toFixed(2)} ${y1In.toFixed(2)}`,
    `A ${rIn} ${rIn} 0 ${largeArc} 0 ${x0In.toFixed(2)} ${y0In.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/** Computes shortest-arc continuous rotation so the wedge never spins backwards across 0/360. */
export function nextContinuousAngle(
  prevDeg: number,
  targetDeg: number,
): number {
  const delta = ((((targetDeg - prevDeg) % 360) + 540) % 360) - 180;
  return prevDeg + delta;
}
