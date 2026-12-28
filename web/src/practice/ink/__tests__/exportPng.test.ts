import { describe, expect, it, vi } from "vitest";
import {
  computeStrokeBBox,
  computeStrokesBounds,
  createEmptyInkDocument,
  exportInkDocumentToPng,
  exportStrokesToOcrPng,
  type InkStroke,
} from "@workbench/ink-kit";

function makeStroke(points: number[], tool: InkStroke["tool"] = "pen", width = 3): InkStroke {
  return {
    id: `s-${tool}-${points[0]}`,
    tool,
    color: tool === "highlighter" ? "highlight" : "ink",
    width,
    points,
    bbox: computeStrokeBBox(points, width),
    createdAt: 1,
  };
}

describe("ink-kit PNG export", () => {
  it("computes tight bounds and returns null for empty or non-finite strokes", () => {
    expect(computeStrokesBounds([])).toBeNull();
    const badStroke: InkStroke = {
      id: "bad",
      tool: "pen",
      color: "ink",
      width: 3,
      points: [],
      bbox: [Number.POSITIVE_INFINITY, 0, Number.NEGATIVE_INFINITY, 0],
      createdAt: 1,
    };
    expect(computeStrokesBounds([badStroke])).toBeNull();

    const a = makeStroke([10, 20, 0.5, 50, 60, 0.6], "pen", 2);
    const b = makeStroke([30, 5, 0.5, 120, 40, 0.6], "pen", 4);
    const bounds = computeStrokesBounds([a, b]);
    expect(bounds).not.toBeNull();
    expect(bounds![0]).toBeLessThanOrEqual(10);
    expect(bounds![1]).toBeLessThanOrEqual(5);
    expect(bounds![2]).toBeGreaterThanOrEqual(120);
    expect(bounds![3]).toBeGreaterThanOrEqual(60);
  });

  it("exports blank, patterned, transparent, multi-page fallback, and clamped documents", () => {
    const doc = createEmptyInkDocument("blank", { width: 800, height: 600 });
    expect(exportInkDocumentToPng(doc, { theme: "light" })).toBeNull();

    // Active page is empty, second page has strokes -> falls back to non-empty page when pageId omitted.
    const secondPage = {
      id: "p2",
      role: "solution" as const,
      label: "过程",
      paper: "grid" as const,
      width: 800,
      height: 600,
      strokes: [makeStroke([10, 10, 0.5, 2500, 120, 0.7])],
    };
    doc.pages.push(secondPage);

    const gridExport = exportInkDocumentToPng(doc, {
      theme: "dark",
      background: "paper",
      scale: 3,
      maxDimension: 1200,
    });
    expect(gridExport).not.toBeNull();
    expect(gridExport!.width).toBeLessThanOrEqual(1200);
    expect(gridExport!.base64.length).toBeGreaterThan(0);

    const blankExport = exportInkDocumentToPng(doc, {
      theme: "light",
      pageId: "p2",
      background: "paper",
      paperTemplate: "blank",
      padding: 16,
    });
    expect(blankExport).not.toBeNull();

    const transparentExport = exportInkDocumentToPng(doc, {
      theme: "light",
      pageId: "p2",
      background: "transparent",
    });
    expect(transparentExport).not.toBeNull();

    // Explicit empty pageId returns null instead of falling back to another page.
    expect(exportInkDocumentToPng(doc, { theme: "light", pageId: doc.pages[0].id })).toBeNull();

    // Unavailable 2D context returns null safely.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValueOnce(null);
    expect(exportInkDocumentToPng(doc, { theme: "light", pageId: "p2" })).toBeNull();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementationOnce(() => {
      throw new Error("no canvas");
    });
    expect(exportInkDocumentToPng(doc, { theme: "light", pageId: "p2" })).toBeNull();
  });

  it("exports OCR PNG prioritizing pen strokes over highlighter and handles context failure", () => {
    expect(exportStrokesToOcrPng([])).toBeNull();

    const hi = makeStroke([10, 10, 0.5, 400, 30, 0.5], "highlighter", 16);
    const pen = makeStroke([20, 20, 0.5, 180, 70, 0.7], "pen", 3);

    // Highlighter-only strokes still export cleanly.
    const hiOnly = exportStrokesToOcrPng([hi]);
    expect(hiOnly).not.toBeNull();

    // Mixed highlighter + pen uses pen bounds (narrower than highlighter-only).
    const mixed = exportStrokesToOcrPng([hi, pen], { padding: 24, maxDimension: 1000 });
    expect(mixed).not.toBeNull();
    expect(mixed!.width).toBeLessThan(hiOnly!.width);

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValueOnce(null);
    expect(exportStrokesToOcrPng([pen])).toBeNull();
  });
});
