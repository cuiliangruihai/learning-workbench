// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { OtdStatus } from "@/tablet";
import { computeScratchpadLayout } from "../scratchpadLayout";

function makeStatus(overrides: Partial<OtdStatus> = {}): OtdStatus {
  return {
    supported: true,
    enabled: true,
    available: true,
    daemonRunning: true,
    tablet: "Huion L310",
    outputMode: "Absolute Mode",
    display: { x: 0, y: 0, width: 1470, height: 918 },
    displays: [],
    tabletArea: { width: 160, height: 100, x: 80, y: 50, rotation: 0 },
    baselineTabletArea: { width: 160, height: 100, x: 80, y: 50, rotation: 0 },
    hostDisplays: [
      {
        x: 0,
        y: 0,
        width: 1470,
        height: 918,
        mmWidth: 290.6,
        mmHeight: 181.5,
        pxPerMm: 5.059,
        isMain: true,
      },
    ],
    displayPhysical: { mmWidth: 290.6, mmHeight: 181.5, pxPerMm: 5.059 },
    currentArea: null,
    baselineArea: null,
    locked: false,
    lockedArea: null,
    error: null,
    ...overrides,
  };
}

describe("computeScratchpadLayout", () => {
  it("makes 100% of the portrait column writable at exact 10:16 Huion L310 ratio", () => {
    const layout = computeScratchpadLayout({
      workspaceWidth: 1470,
      workspaceHeight: 848,
      status: makeStatus(),
      rotation: 90,
      expanded: false,
      win: { screenX: 0, screenY: 0, innerWidth: 1470, innerHeight: 890 },
    });

    expect(layout.isPortrait).toBe(true);
    expect(layout.isNarrow).toBe(false);
    expect(layout.panelWidth).toBe(506);
    expect(layout.padWidth).toBe(506);
    expect(layout.padHeight).toBe(810);
    expect(layout.padWidth / layout.padHeight).toBeCloseTo(0.625, 2);
    expect(layout.pageWidth).toBe(1000);
    expect(layout.pageHeight).toBe(1600);
    expect(1470 - layout.panelWidth).toBe(964);
  });

  it("fills 100% of the visible column on 1285x800 and 1280x720 portrait layouts", () => {
    const macWin = computeScratchpadLayout({
      workspaceWidth: 1285,
      workspaceHeight: 758,
      status: makeStatus(),
      rotation: 90,
      expanded: false,
      win: { screenX: 0, screenY: 0, innerWidth: 1285, innerHeight: 800 },
    });
    expect(macWin.panelWidth).toBe(450);
    expect(macWin.padWidth).toBe(450);
    expect(macWin.padHeight).toBe(720);
    expect(macWin.padWidth / macWin.padHeight).toBeCloseTo(0.625, 2);

    const extWin = computeScratchpadLayout({
      workspaceWidth: 1280,
      workspaceHeight: 678,
      status: makeStatus(),
      rotation: 270,
      expanded: false,
      win: { screenX: 0, screenY: 0, innerWidth: 1280, innerHeight: 720 },
    });
    expect(extWin.panelWidth).toBe(400);
    expect(extWin.padWidth).toBe(400);
    expect(extWin.padHeight).toBe(640);
    expect(extWin.padWidth / extWin.padHeight).toBeCloseTo(0.625, 2);
  });

  it("keeps the full visible landscape column writable without dead margins", () => {
    const layout = computeScratchpadLayout({
      workspaceWidth: 1470,
      workspaceHeight: 848,
      status: makeStatus(),
      rotation: 0,
      expanded: false,
      win: { screenX: 0, screenY: 0, innerWidth: 1470, innerHeight: 890 },
    });

    expect(layout.isPortrait).toBe(false);
    expect(layout.panelWidth).toBe(794);
    expect(layout.padWidth).toBe(layout.panelWidth);
    expect(layout.padHeight).toBe(810);
    expect(layout.pageWidth).toBe(1600);
    expect(layout.pageHeight).toBe(1000);
  });

  it("expands to fill the wider column with no unwriteable bands", () => {
    const layout = computeScratchpadLayout({
      workspaceWidth: 1470,
      workspaceHeight: 848,
      status: makeStatus(),
      rotation: 90,
      expanded: true,
      win: { screenX: 0, screenY: 0, innerWidth: 1470, innerHeight: 890 },
    });

    expect(layout.panelWidth).toBe(823);
    expect(layout.padWidth).toBe(823);
    expect(layout.padHeight).toBe(810);
  });

  it("uses full-width overlay layout on narrow viewports", () => {
    const layout = computeScratchpadLayout({
      workspaceWidth: 720,
      workspaceHeight: 700,
      status: makeStatus(),
      rotation: 90,
      expanded: false,
      win: { screenX: 0, screenY: 0, innerWidth: 720, innerHeight: 740 },
    });

    expect(layout.isNarrow).toBe(true);
    expect(layout.panelWidth).toBe(720);
    expect(layout.padWidth).toBe(720);
    expect(layout.padHeight).toBe(662);
  });
});
