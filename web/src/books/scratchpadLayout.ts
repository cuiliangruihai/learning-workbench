import { TABLET_HEIGHT_MM, TABLET_WIDTH_MM } from "@workbench/ink-kit";
import type { OtdStatus } from "@/tablet/types";
import {
  findActiveHostDisplay,
  resolveActiveDisplayPhysical,
  type WindowGeometrySnapshot,
} from "@/tablet/viewportGeometry";

export interface ScratchpadLayout {
  panelWidth: number;
  padWidth: number;
  padHeight: number;
  pageWidth: number;
  pageHeight: number;
  tabletWidthMm: number;
  tabletHeightMm: number;
  aspectRatio: number;
  isPortrait: boolean;
  isNarrow: boolean;
  isExactPhysical: boolean;
  scaleRatio: number;
}

const BAR_HEIGHT_PX = 38;
const NARROW_BREAKPOINT_PX = 820;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function resolveTabletDimsMm(
  status: OtdStatus | null,
  rotation: 0 | 90 | 270,
): { tabletWidthMm: number; tabletHeightMm: number; isPortrait: boolean } {
  const hardwareArea = status?.baselineTabletArea ?? status?.tabletArea;
  const rawW = hardwareArea?.width;
  const rawH = hardwareArea?.height;
  const hasHardware =
    typeof rawW === "number" && typeof rawH === "number" && rawW > 10 && rawH > 10;
  const longMm = hasHardware ? Math.max(rawW, rawH) : TABLET_WIDTH_MM;
  const shortMm = hasHardware ? Math.min(rawW, rawH) : TABLET_HEIGHT_MM;
  const isPortrait = rotation === 90 || rotation === 270;
  return {
    tabletWidthMm: isPortrait ? shortMm : longMm,
    tabletHeightMm: isPortrait ? longMm : shortMm,
    isPortrait,
  };
}

/**
 * Computes a side-by-side scratchpad column width so the entire visible area
 * below the single-row toolbar is writable with zero dead margins or corner markers.
 * In portrait mode (default 90°, e.g. Huion L310 100×160 mm), the column matches
 * `availH * 10/16` so 100% of the visible pane and 100% of the tablet map cleanly.
 */
export function computeScratchpadLayout(params: {
  workspaceWidth: number;
  workspaceHeight: number;
  status: OtdStatus | null;
  rotation: 0 | 90 | 270;
  expanded: boolean;
  barHeight?: number;
  win?: Pick<WindowGeometrySnapshot, "screenX" | "screenY" | "innerWidth" | "innerHeight">;
}): ScratchpadLayout {
  const {
    workspaceWidth,
    workspaceHeight,
    status,
    rotation,
    expanded,
    barHeight = BAR_HEIGHT_PX,
    win,
  } = params;

  const { tabletWidthMm, tabletHeightMm, isPortrait } = resolveTabletDimsMm(status, rotation);
  const aspectRatio = tabletWidthMm / tabletHeightMm;
  const pageWidth = Math.round(tabletWidthMm * 10);
  const pageHeight = Math.round(tabletHeightMm * 10);

  const safeW = Math.max(320, Math.round(workspaceWidth));
  const safeH = Math.max(260, Math.round(workspaceHeight));
  const isNarrow = safeW <= NARROW_BREAKPOINT_PX;

  const activeHost = findActiveHostDisplay(
    status?.hostDisplays,
    win ?? (typeof window !== "undefined" ? window : undefined),
  );
  const activePhysical = resolveActiveDisplayPhysical(status, activeHost);
  const effectivePxPerMm = Math.max(4.2, activePhysical?.pxPerMm ?? 5.06);
  const physicalW = Math.round(tabletWidthMm * effectivePxPerMm);
  const physicalH = Math.round(tabletHeightMm * effectivePxPerMm);

  const availH = Math.max(180, safeH - barHeight);

  let panelWidth: number;
  if (isNarrow) {
    panelWidth = safeW;
  } else if (expanded) {
    const maxExpandedW = Math.max(340, Math.round(safeW * 0.78));
    const targetPanel = isPortrait
      ? Math.max(Math.round(availH * aspectRatio), Math.round(safeW * 0.56))
      : Math.round(safeW * 0.72);
    panelWidth = clamp(targetPanel, 340, maxExpandedW);
  } else {
    const minPdfWidth = Math.min(540, Math.round(safeW * 0.44));
    const maxPanelW = Math.max(320, safeW - minPdfWidth);
    if (isPortrait) {
      const idealWidth = Math.round(availH * aspectRatio);
      panelWidth = clamp(idealWidth, 320, Math.min(maxPanelW, Math.round(safeW * 0.5)));
    } else {
      const idealPanelW = Math.min(physicalW, Math.round(safeW * 0.54));
      panelWidth = clamp(idealPanelW, 340, maxPanelW);
    }
  }

  // Fill the entire visible scratchpad pane below the bar — no unwriteable bands or corner guides.
  const padWidth = panelWidth;
  const padHeight = availH;

  const scaleRatio = Math.min(padWidth / physicalW, padHeight / physicalH);
  const isExactPhysical = scaleRatio >= 0.985;

  return {
    panelWidth,
    padWidth,
    padHeight,
    pageWidth,
    pageHeight,
    tabletWidthMm,
    tabletHeightMm,
    aspectRatio,
    isPortrait,
    isNarrow,
    isExactPhysical,
    scaleRatio,
  };
}
