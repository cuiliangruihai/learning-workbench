// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  applyScreenOffset,
  computeNotchOffsetCandidate,
  computePhysicalSheetLayout,
  findActiveHostDisplay,
  measureElementScreenRect,
  rectsWithinTolerance,
  sampleViewportOrigin,
} from "../viewportGeometry";
import type { OtdHostDisplay, OtdStatus } from "../types";

const HOST_DISPLAYS: OtdHostDisplay[] = [
  {
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
    mmWidth: 602.1,
    mmHeight: 329.5,
    pxPerMm: 2.126,
    isMain: true,
  },
  {
    x: -1470,
    y: 0,
    width: 1470,
    height: 918,
    mmWidth: 290.6,
    mmHeight: 181.5,
    pxPerMm: 5.059,
    isMain: false,
  },
];

function makeStatus(overrides: Partial<OtdStatus> = {}): OtdStatus {
  return {
    supported: true,
    enabled: true,
    available: true,
    daemonRunning: true,
    tablet: "Huion L310",
    outputMode: "Absolute Mode",
    display: { x: 0, y: 0, width: 2750, height: 918 },
    displays: [],
    hostDisplays: HOST_DISPLAYS,
    screenOffset: { x: 1470, y: 0 },
    tabletArea: { width: 120, height: 100, x: 60, y: 50 },
    baselineTabletArea: { width: 160, height: 100, x: 80, y: 50 },
    displayPhysical: { mmWidth: 602.1, mmHeight: 329.5, pxPerMm: 2.126 },
    currentArea: null,
    baselineArea: null,
    locked: false,
    lockedArea: null,
    error: null,
    ...overrides,
  };
}

describe("viewportGeometry", () => {
  it("picks the host display containing the browser window center, falling back to main", () => {
    const builtIn = findActiveHostDisplay(HOST_DISPLAYS, {
      screenX: -1470,
      screenY: 0,
      innerWidth: 1400,
      innerHeight: 850,
    });
    expect(builtIn?.pxPerMm).toBeCloseTo(5.059, 3);

    const fallback = findActiveHostDisplay(HOST_DISPLAYS, {
      screenX: 5000,
      screenY: 5000,
      innerWidth: 800,
      innerHeight: 600,
    });
    expect(fallback?.isMain).toBe(true);
    expect(findActiveHostDisplay([])).toBeNull();
  });

  it("uses baselineTabletArea and active host display density for 1:1 physical layout", () => {
    const layout = computePhysicalSheetLayout({
      status: makeStatus(),
      orientation: "portrait",
      sheetMode: "physical",
      tabletPxPerMm: 0,
      deskSize: { width: 1200, height: 900 },
      useExternalControls: true,
      win: { screenX: -1470, screenY: 0, innerWidth: 1400, innerHeight: 850 },
    });

    expect(layout.tabletWidthMm).toBe(100);
    expect(layout.tabletHeightMm).toBe(160);
    expect(layout.effectivePxPerMm).toBeCloseTo(5.059, 3);
    expect(layout.isLowDpiDisplay).toBe(false);
    expect(layout.targetW).toBe(506);
    expect(layout.targetH).toBe(809);
    expect(layout.sheetSize).toEqual({
      width: 506,
      height: 809,
      scale: 1,
      isExactPhysical: true,
    });
  });

  it("clamps low-DPI automatic density to 4.2 px/mm and scales down on small desks", () => {
    const layout = computePhysicalSheetLayout({
      status: makeStatus(),
      orientation: "landscape",
      sheetMode: "physical",
      tabletPxPerMm: 0,
      deskSize: { width: 500, height: 300 },
      useExternalControls: false,
      win: { screenX: 10, screenY: 10, innerWidth: 1000, innerHeight: 600 },
    });

    expect(layout.isLowDpiDisplay).toBe(true);
    expect(layout.effectivePxPerMm).toBe(4.2);
    expect(layout.targetW).toBe(672);
    expect(layout.targetH).toBe(420);
    expect(layout.sheetSize?.isExactPhysical).toBe(false);
    expect(layout.sheetSize?.width).toBe(480);
    expect(layout.sheetSize?.height).toBe(300);
  });

  it("validates trusted viewport origin samples and rejects synthetic or out-of-range coordinates", () => {
    const win = {
      screenX: 100,
      screenY: 40,
      innerWidth: 1200,
      innerHeight: 760,
      outerWidth: 1200,
      outerHeight: 850,
    };

    expect(
      sampleViewportOrigin(
        { isTrusted: false, screenX: 300, screenY: 200, clientX: 200, clientY: 70 },
        win,
      ),
    ).toBeNull();
    expect(
      sampleViewportOrigin(
        { isTrusted: true, screenX: 0, screenY: 0, clientX: 0, clientY: 0 },
        win,
      ),
    ).toBeNull();
    expect(
      sampleViewportOrigin(
        { isTrusted: true, screenX: 300, screenY: 200, clientX: 200, clientY: 70 },
        win,
      ),
    ).toEqual({ x: 100, y: 130, screenX: 100, screenY: 40 });
    expect(
      sampleViewportOrigin(
        { isTrusted: true, screenX: 900, screenY: 200, clientX: 10, clientY: 70 },
        win,
      ),
    ).toBeNull();
  });

  it("measures screen rects with sampled origin, window drift, fullscreen fallback, and offset", () => {
    const fakeEl = {
      getBoundingClientRect: () => ({ left: 50, top: 60, width: 400, height: 200 }),
    } as HTMLElement;

    const sampled = measureElementScreenRect(
      fakeEl,
      { x: 100, y: 130, screenX: 100, screenY: 40 },
      -10,
      {
        screenX: 120,
        screenY: 50,
        innerWidth: 1200,
        innerHeight: 760,
        outerWidth: 1200,
        outerHeight: 850,
      },
      false,
    );
    expect(sampled).toEqual({
      left: 170,
      top: 190,
      width: 400,
      height: 200,
      centerX: 370,
      centerY: 290,
    });

    const fullscreenFallback = measureElementScreenRect(
      fakeEl,
      null,
      0,
      {
        screenX: 0,
        screenY: 0,
        innerWidth: 1440,
        innerHeight: 900,
        outerWidth: 1440,
        outerHeight: 980,
      },
      true,
    );
    expect(fullscreenFallback?.top).toBe(60);

    const shifted = applyScreenOffset(sampled, { x: 1470, y: 0 });
    expect(shifted?.centerX).toBe(1840);
    expect(applyScreenOffset(null, { x: 10, y: 10 })).toBeNull();

    expect(rectsWithinTolerance(sampled, { ...sampled!, left: sampled!.left + 1 }, 1)).toBe(true);
    expect(rectsWithinTolerance(sampled, { ...sampled!, left: sampled!.left + 2 }, 1)).toBe(false);
    expect(computeNotchOffsetCandidate(918, 956)).toBe(-38);
    expect(computeNotchOffsetCandidate(918, 918)).toBeNull();
    expect(computeNotchOffsetCandidate(918, 1200)).toBeNull();
  });

  it("ignores macOS WKWebView bogus screenY when outer dimensions are zero", () => {
    const fakeEl = {
      getBoundingClientRect: () => ({ left: 314, top: 84, width: 966, height: 636 }),
    } as unknown as HTMLElement;
    const wkWin = {
      screenX: 0,
      screenY: 720,
      innerWidth: 1280,
      innerHeight: 720,
      outerWidth: 0,
      outerHeight: 0,
    };

    expect(
      sampleViewportOrigin(
        { isTrusted: true, screenX: 314, screenY: 804, clientX: 314, clientY: 84 },
        wkWin,
      ),
    ).toBeNull();
    expect(measureElementScreenRect(fakeEl, null, 0, wkWin, false)).toBeNull();

    // Once Tauri provides native innerPosition() geometry, measurement is exact.
    const nativeWin = {
      screenX: 0,
      screenY: 0,
      innerWidth: 1280,
      innerHeight: 720,
      outerWidth: 1280,
      outerHeight: 720,
    };
    expect(measureElementScreenRect(fakeEl, null, 0, nativeWin, true)).toEqual({
      left: 314,
      top: 84,
      width: 966,
      height: 636,
      centerX: 797,
      centerY: 402,
    });
  });
});
