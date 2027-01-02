/**
 * Canonical tablet area, aspect-ratio matching, rotation, and display-clipping math.
 * Kept 100% consistent with `server/practice/otd.mjs`,
 * `packages/ink-kit/native/tablet-mapper-core.swift`, and
 * `apps/quick-ink/macos/TabletLockManager.swift`.
 */

export const TABLET_ASPECT_EPSILON = 0.015;
export const TABLET_MIN_ACTIVE_MM = 30;
export const TABLET_MIN_ACTIVE_FRACTION = 0.3;

export interface TabletArea {
  width: number;
  height: number;
  x: number;
  y: number;
  rotation?: number;
}

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ClippedDisplayArea {
  left: number;
  top: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

export function normalizeTabletRotation(rotation: number): number {
  if (!Number.isFinite(rotation)) return 0;
  return ((Math.round(rotation) % 360) + 360) % 360;
}

export function isValidTabletArea(area: unknown): area is TabletArea {
  if (!area || typeof area !== 'object') return false;
  const candidate = area as Partial<TabletArea>;
  return (
    typeof candidate.width === 'number' &&
    typeof candidate.height === 'number' &&
    typeof candidate.x === 'number' &&
    typeof candidate.y === 'number' &&
    Number.isFinite(candidate.width) &&
    Number.isFinite(candidate.height) &&
    Number.isFinite(candidate.x) &&
    Number.isFinite(candidate.y) &&
    candidate.width > 0 &&
    candidate.height > 0
  );
}

export function displayAreasClose(
  a: Pick<TabletArea, 'width' | 'height' | 'x' | 'y'> | null | undefined,
  b: Pick<TabletArea, 'width' | 'height' | 'x' | 'y'> | null | undefined,
  tolerance = 1,
): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance &&
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance
  );
}

export function tabletAreasClose(
  a: TabletArea | null | undefined,
  b: TabletArea | null | undefined,
  tolerance = 0.5,
): boolean {
  if (!a || !b) return false;
  const rotA = normalizeTabletRotation(a.rotation ?? 0);
  const rotB = normalizeTabletRotation(b.rotation ?? 0);
  return displayAreasClose(a, b, tolerance) && rotA === rotB;
}

/**
 * Rotates a hardware tablet area to `rotation` degrees (0 / 90 / 180 / 270),
 * swapping width and height when switching between landscape and portrait orientations.
 */
export function computeRotatedTabletArea(
  baseTabletArea: TabletArea | null | undefined,
  rotation: number,
): Required<TabletArea> | null {
  if (!isValidTabletArea(baseTabletArea)) return null;
  const baseRot = normalizeTabletRotation(baseTabletArea.rotation ?? 0);
  const baseRotated = baseRot % 180 === 90;
  const hwW = baseRotated ? baseTabletArea.height : baseTabletArea.width;
  const hwH = baseRotated ? baseTabletArea.width : baseTabletArea.height;
  const normRot = normalizeTabletRotation(rotation);
  const wantRotated = normRot % 180 === 90;
  return {
    width: Math.round((wantRotated ? hwH : hwW) * 10) / 10,
    height: Math.round((wantRotated ? hwW : hwH) * 10) / 10,
    x: Math.round(baseTabletArea.x * 10) / 10,
    y: Math.round(baseTabletArea.y * 10) / 10,
    rotation: normRot,
  };
}

/**
 * Computes an aspect-ratio-matched active tablet area so physical pen movement
 * preserves 1:1 X/Y proportions on the target display region.
 */
export function computeAspectMatchedTabletArea(
  baseTabletArea: TabletArea | null | undefined,
  rotation: number | undefined,
  displayArea: { width: number; height: number } | null | undefined,
): Required<TabletArea> | null {
  const rotated = computeRotatedTabletArea(baseTabletArea, rotation ?? 0);
  if (!rotated) return null;
  if (
    !displayArea ||
    !Number.isFinite(displayArea.width) ||
    !Number.isFinite(displayArea.height) ||
    displayArea.width <= 0 ||
    displayArea.height <= 0
  ) {
    return rotated;
  }
  const targetRatio = displayArea.width / displayArea.height;
  const tabletRatio = rotated.width / rotated.height;
  if (
    Math.abs(targetRatio - tabletRatio) / tabletRatio <
    TABLET_ASPECT_EPSILON
  ) {
    return rotated;
  }
  let width = rotated.width;
  let height = rotated.height;
  if (targetRatio > tabletRatio) {
    height = Math.max(
      TABLET_MIN_ACTIVE_MM,
      Math.round((width / targetRatio) * 10) / 10,
    );
  } else {
    width = Math.max(
      TABLET_MIN_ACTIVE_MM,
      Math.round(height * targetRatio * 10) / 10,
    );
  }
  return {
    width,
    height,
    x: rotated.x,
    y: rotated.y,
    rotation: rotated.rotation,
  };
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Maps normalized raw HID tablet coordinates `(u, v) ∈ [0, 1]^2` into display-space
 * normalized coordinates `(rx, ry) ∈ [0, 1]^2` matching `tablet-mapper-core.swift`.
 */
export function mapNormalizedTabletPoint(
  u: number,
  v: number,
  spanX: number,
  spanY: number,
  rotation: number,
  aspectMatch?: {
    displayWidth: number;
    displayHeight: number;
    lockAspectRatio: boolean;
  },
): { x: number; y: number } {
  const cu = clamp01(u);
  const cv = clamp01(v);
  const normRot = normalizeTabletRotation(rotation);
  const nativePortrait = spanX > 0 && spanY > 0 && spanX < spanY;

  let rx: number;
  let ry: number;
  if (nativePortrait) {
    if (normRot === 90) {
      rx = cu;
      ry = cv;
    } else if (normRot === 270) {
      rx = 1 - cu;
      ry = 1 - cv;
    } else {
      rx = cv;
      ry = 1 - cu;
    }
  } else {
    if (normRot === 90) {
      rx = 1 - cv;
      ry = cu;
    } else if (normRot === 270) {
      rx = cv;
      ry = 1 - cu;
    } else {
      rx = cu;
      ry = cv;
    }
  }

  if (
    aspectMatch?.lockAspectRatio &&
    aspectMatch.displayWidth > 0 &&
    aspectMatch.displayHeight > 0
  ) {
    const longSide = Math.max(spanX, spanY);
    const shortSide = Math.min(spanX, spanY);
    if (longSide > 0 && shortSide > 0) {
      const isPortrait = normRot === 90 || normRot === 270;
      const tabletRatio = isPortrait
        ? shortSide / longSide
        : longSide / shortSide;
      const targetRatio = aspectMatch.displayWidth / aspectMatch.displayHeight;
      if (
        Math.abs(targetRatio - tabletRatio) / tabletRatio >=
        TABLET_ASPECT_EPSILON
      ) {
        if (targetRatio > tabletRatio) {
          const activeFracY = Math.max(
            TABLET_MIN_ACTIVE_FRACTION,
            tabletRatio / targetRatio,
          );
          ry = clamp01((ry - 0.5) / activeFracY + 0.5);
        } else {
          const activeFracX = Math.max(
            TABLET_MIN_ACTIVE_FRACTION,
            targetRatio / tabletRatio,
          );
          rx = clamp01((rx - 0.5) / activeFracX + 0.5);
        }
      }
    }
  }

  return { x: rx, y: ry };
}

export function clipDisplayAreaToBounds(
  rect: DisplayRect | null | undefined,
  bounds: DisplayBounds | null | undefined,
  minWidth = 100,
  minHeight = 60,
): ClippedDisplayArea | null {
  if (!rect || typeof rect !== 'object') return null;
  const { left, top, width, height } = rect;
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }

  const hasValidBounds = Boolean(
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0,
  );

  let rLeft = left;
  let rTop = top;
  let rRight = left + width;
  let rBottom = top + height;

  if (hasValidBounds && bounds) {
    rLeft = Math.max(bounds.x, rLeft);
    rTop = Math.max(bounds.y, rTop);
    rRight = Math.min(bounds.x + bounds.width, rRight);
    rBottom = Math.min(bounds.y + bounds.height, rBottom);
  }

  const roundedLeft = Math.round(rLeft);
  const roundedTop = Math.round(rTop);
  const roundedRight = Math.round(rRight);
  const roundedBottom = Math.round(rBottom);

  const clampedLeft =
    hasValidBounds && bounds ? Math.max(bounds.x, roundedLeft) : roundedLeft;
  const clampedTop =
    hasValidBounds && bounds ? Math.max(bounds.y, roundedTop) : roundedTop;
  const clampedRight =
    hasValidBounds && bounds
      ? Math.min(bounds.x + bounds.width, roundedRight)
      : roundedRight;
  const clampedBottom =
    hasValidBounds && bounds
      ? Math.min(bounds.y + bounds.height, roundedBottom)
      : roundedBottom;

  const outWidth = Math.round(clampedRight - clampedLeft);
  const outHeight = Math.round(clampedBottom - clampedTop);

  if (outWidth < minWidth || outHeight < minHeight) return null;

  return {
    left: clampedLeft,
    top: clampedTop,
    width: outWidth,
    height: outHeight,
    x: Math.round(clampedLeft + outWidth / 2),
    y: Math.round(clampedTop + outHeight / 2),
  };
}
