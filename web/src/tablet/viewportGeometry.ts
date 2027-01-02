import {
  TABLET_HEIGHT_MM,
  TABLET_WIDTH_MM,
  type InkSheetMode,
  type InkTabletOrientation,
} from "@workbench/ink-kit";
import type {
  OtdDisplayPhysical,
  OtdHostDisplay,
  OtdRect,
  OtdStatus,
  ViewportOriginSample,
} from "./types";

export interface WindowGeometrySnapshot {
  screenX: number;
  screenY: number;
  innerWidth: number;
  innerHeight: number;
  outerWidth: number;
  outerHeight: number;
}

export interface PhysicalSheetSize {
  width: number;
  height: number;
  scale: number;
  isExactPhysical: boolean;
}

export interface PhysicalSheetLayout {
  tabletWidthMm: number;
  tabletHeightMm: number;
  activeHostDisplay: OtdHostDisplay | null;
  activeDisplayPhysical: OtdDisplayPhysical | null;
  isAutoPxPerMm: boolean;
  isLowDpiDisplay: boolean;
  effectivePxPerMm: number;
  targetW: number;
  targetH: number;
  sheetSize: PhysicalSheetSize | null;
}

export function findActiveHostDisplay(
  hostDisplays: readonly OtdHostDisplay[] | undefined,
  win?: Pick<WindowGeometrySnapshot, "screenX" | "screenY" | "innerWidth" | "innerHeight">,
): OtdHostDisplay | null {
  if (!hostDisplays || hostDisplays.length === 0) return null;
  const geom = win ?? window;
  const cx = geom.screenX + Math.max(0, geom.innerWidth) / 2;
  const cy = geom.screenY + Math.max(0, geom.innerHeight) / 2;
  const matched = hostDisplays.find(
    (d) => cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height,
  );
  return matched ?? hostDisplays.find((d) => d.isMain) ?? hostDisplays[0] ?? null;
}

export function resolveActiveDisplayPhysical(
  status: OtdStatus | null,
  activeHostDisplay: OtdHostDisplay | null,
): OtdDisplayPhysical | null {
  if (
    activeHostDisplay &&
    activeHostDisplay.pxPerMm !== null &&
    activeHostDisplay.mmWidth !== null &&
    activeHostDisplay.mmHeight !== null
  ) {
    return {
      mmWidth: activeHostDisplay.mmWidth,
      mmHeight: activeHostDisplay.mmHeight,
      pxPerMm: activeHostDisplay.pxPerMm,
    };
  }
  return status?.displayPhysical ?? null;
}

export function computePhysicalSheetLayout(params: {
  status: OtdStatus | null;
  orientation: InkTabletOrientation;
  sheetMode: InkSheetMode;
  tabletPxPerMm: number;
  deskSize: { width: number; height: number };
  useExternalControls: boolean;
  win?: Pick<WindowGeometrySnapshot, "screenX" | "screenY" | "innerWidth" | "innerHeight">;
}): PhysicalSheetLayout {
  const {
    status,
    orientation,
    sheetMode,
    tabletPxPerMm,
    deskSize,
    useExternalControls,
    win = window,
  } = params;

  // Aspect matching crops the active area. Physical size must not follow that crop.
  const hardwareArea = status?.baselineTabletArea ?? status?.tabletArea;
  const rawTabletW = hardwareArea?.width;
  const rawTabletH = hardwareArea?.height;
  const hasHardwareTabletDims =
    typeof rawTabletW === "number" &&
    typeof rawTabletH === "number" &&
    rawTabletW > 10 &&
    rawTabletH > 10;
  const longMm = hasHardwareTabletDims ? Math.max(rawTabletW, rawTabletH) : TABLET_WIDTH_MM;
  const shortMm = hasHardwareTabletDims ? Math.min(rawTabletW, rawTabletH) : TABLET_HEIGHT_MM;
  const tabletWidthMm = orientation === "portrait" ? shortMm : longMm;
  const tabletHeightMm = orientation === "portrait" ? longMm : shortMm;

  const activeHostDisplay = findActiveHostDisplay(status?.hostDisplays, win);
  const activeDisplayPhysical = resolveActiveDisplayPhysical(status, activeHostDisplay);
  const detectedPxPerMm = activeDisplayPhysical?.pxPerMm ?? null;
  const isAutoPxPerMm = !Number.isFinite(tabletPxPerMm) || tabletPxPerMm <= 0;
  const isLowDpiDisplay = isAutoPxPerMm && detectedPxPerMm !== null && detectedPxPerMm < 4.2;
  const effectivePxPerMm = isAutoPxPerMm
    ? Math.max(4.2, detectedPxPerMm ?? 5.06)
    : Math.min(7, Math.max(3, tabletPxPerMm));
  const targetW = Math.round(tabletWidthMm * effectivePxPerMm);
  const targetH = Math.round(tabletHeightMm * effectivePxPerMm);

  let sheetSize: PhysicalSheetSize | null = null;
  if (sheetMode === "physical" && deskSize.width > 0 && deskSize.height > 0) {
    const maxHScale = deskSize.height / targetH;
    const maxWScale = useExternalControls ? 1 : deskSize.width / targetW;
    const scale = Math.min(1, maxWScale, maxHScale);
    const width = Math.max(160, Math.round(targetW * scale));
    const height = Math.max(100, Math.round(targetH * scale));
    sheetSize = { width, height, scale, isExactPhysical: scale >= 0.995 };
  }

  return {
    tabletWidthMm,
    tabletHeightMm,
    activeHostDisplay,
    activeDisplayPhysical,
    isAutoPxPerMm,
    isLowDpiDisplay,
    effectivePxPerMm,
    targetW,
    targetH,
    sheetSize,
  };
}

/**
 * Samples the browser viewport's exact screen origin from a trusted pointer event,
 * discarding implausible synthetic or out-of-window values.
 */
export function sampleViewportOrigin(
  event: Pick<PointerEvent, "isTrusted" | "screenX" | "screenY" | "clientX" | "clientY">,
  win: WindowGeometrySnapshot = window,
): ViewportOriginSample | null {
  if (!event.isTrusted || (event.screenX === 0 && event.screenY === 0)) return null;
  // macOS WKWebView reports inverted/stale window.screenY and zero outerWidth/outerHeight.
  if (win.outerWidth === 0 && win.outerHeight === 0) return null;
  const ox = event.screenX - event.clientX;
  const oy = event.screenY - event.clientY;
  const maxOX = win.screenX + Math.max(40, win.outerWidth - win.innerWidth + 24);
  const maxOY = win.screenY + Math.max(220, win.outerHeight - win.innerHeight + 24);
  if (ox < win.screenX - 8 || ox > maxOX || oy < win.screenY - 8 || oy > maxOY) {
    return null;
  }
  return {
    x: ox,
    y: oy,
    screenX: win.screenX,
    screenY: win.screenY,
  };
}

export function measureElementScreenRect(
  el: HTMLElement | null,
  viewportOrigin: ViewportOriginSample | null,
  offsetY = 0,
  win: WindowGeometrySnapshot = window,
  isFullscreen = Boolean(typeof document !== "undefined" && document.fullscreenElement),
): OtdRect | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  // Without a calibrated origin, macOS WKWebView's zero outer size means window.screenY is bogus.
  if (!viewportOrigin && win.outerWidth === 0 && win.outerHeight === 0) return null;

  const originX = viewportOrigin
    ? viewportOrigin.x + (win.screenX - viewportOrigin.screenX)
    : win.screenX + Math.max(0, (win.outerWidth - win.innerWidth) / 2);
  const originY = viewportOrigin
    ? viewportOrigin.y + (win.screenY - viewportOrigin.screenY)
    : win.screenY + (isFullscreen ? 0 : Math.max(0, win.outerHeight - win.innerHeight));

  const left = originX + rect.left;
  const top = originY + rect.top + offsetY;
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    centerX: Math.round(left + rect.width / 2),
    centerY: Math.round(top + rect.height / 2),
  };
}

export function applyScreenOffset(
  rect: OtdRect | null,
  screenOffset?: { x: number; y: number } | null,
): OtdRect | null {
  if (!rect) return null;
  const dx = screenOffset?.x ?? 0;
  const dy = screenOffset?.y ?? 0;
  return {
    left: rect.left + dx,
    top: rect.top + dy,
    width: rect.width,
    height: rect.height,
    centerX: rect.centerX + dx,
    centerY: rect.centerY + dy,
  };
}

export function rectsWithinTolerance(a: OtdRect | null, b: OtdRect | null, tolerance = 1): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a.left - b.left) <= tolerance &&
    Math.abs(a.top - b.top) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

export function computeNotchOffsetCandidate(
  activeDisplayHeight: number | null,
  screenHeight: number,
): number | null {
  if (activeDisplayHeight === null || screenHeight === activeDisplayHeight) return null;
  const candidate = -Math.abs(screenHeight - activeDisplayHeight);
  return Math.abs(candidate) <= 60 ? candidate : null;
}
