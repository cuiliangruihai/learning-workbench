import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanPlainMathText,
  createEmptyInkDocument,
  exportInkDocumentToPng,
  extractReadableTextFromClipboard,
  getInkPalette,
  InkEngine,
  InkRenderer,
  latexToReadableText,
  normalizeInkDocument,
  renderInkDocumentToCanvas,
  resolveInkColor,
  wrapTextLines,
  type InkDocumentV1,
  type InkEngineState,
} from "../index";

interface FakeContextCalls {
  fills: string[];
  fillCount: number;
  transforms: number[][];
}

function installCanvasMock(): WeakMap<HTMLCanvasElement, FakeContextCalls> {
  const byCanvas = new WeakMap<HTMLCanvasElement, FakeContextCalls>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    let stats = byCanvas.get(this);
    if (!stats) {
      stats = { fills: [], fillCount: 0, transforms: [] };
      byCanvas.set(this, stats);
    }
    const ctx: Record<string, unknown> = {
      globalAlpha: 1,
      lineWidth: 1,
      strokeStyle: "#000",
      setTransform: (...args: number[]) => {
        stats!.transforms.push(args);
      },
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      fill: () => {
        stats!.fillCount++;
        const style = String(ctx.fillStyle ?? "");
        if (style) stats!.fills.push(style);
      },
      fillStyle: "#000",
    };
    return ctx as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,MOCK");
  return byCanvas;
}

function makePointer(
  type: string,
  opts: {
    clientX: number;
    clientY: number;
    pointerId?: number;
    pointerType?: string;
    pressure?: number;
    button?: number;
    buttons?: number;
    shiftKey?: boolean;
    coalesced?: Array<{ clientX: number; clientY: number; pressure?: number; timeStamp?: number }>;
    predicted?: Array<{ clientX: number; clientY: number }>;
  },
): PointerEvent {
  const ev = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX,
    clientY: opts.clientY,
    pointerId: opts.pointerId ?? 1,
    pointerType: opts.pointerType ?? "pen",
    button: opts.button ?? 0,
    buttons: opts.buttons ?? (type === "pointerup" ? 0 : 1),
    shiftKey: opts.shiftKey ?? false,
  });
  Object.defineProperty(ev, "pressure", {
    value: opts.pressure ?? (type === "pointerup" ? 0 : 0.6),
    configurable: true,
  });
  if (opts.coalesced) {
    Object.defineProperty(ev, "getCoalescedEvents", {
      value: () =>
        opts.coalesced!.map((c) =>
          makePointer("pointermove", {
            clientX: c.clientX,
            clientY: c.clientY,
            pointerId: opts.pointerId ?? 1,
            pointerType: opts.pointerType ?? "pen",
            pressure: c.pressure ?? 0.6,
          }),
        ),
    });
  } else {
    Object.defineProperty(ev, "getCoalescedEvents", { value: () => [] });
  }
  if (opts.predicted) {
    Object.defineProperty(ev, "getPredictedEvents", {
      value: () =>
        opts.predicted!.map((p) =>
          makePointer("pointermove", {
            clientX: p.clientX,
            clientY: p.clientY,
            pointerId: opts.pointerId ?? 1,
            pointerType: opts.pointerType ?? "pen",
          }),
        ),
    });
  } else {
    Object.defineProperty(ev, "getPredictedEvents", { value: () => [] });
  }
  return ev;
}

function drawPenStroke(
  target: HTMLElement,
  points: Array<[number, number, number?]>,
  extra: {
    pointerType?: string;
    pointerId?: number;
    button?: number;
    buttons?: number;
    shiftKey?: boolean;
    coalesced?: boolean;
  } = {},
): void {
  const [x0, y0, p0 = 0.6] = points[0];
  target.dispatchEvent(
    makePointer("pointerdown", {
      clientX: x0,
      clientY: y0,
      pointerType: extra.pointerType ?? "pen",
      pointerId: extra.pointerId ?? 1,
      pressure: p0,
      button: extra.button,
      buttons: extra.buttons,
      shiftKey: extra.shiftKey,
    }),
  );
  if (extra.coalesced && points.length > 2) {
    const mid = points.slice(1).map(([cx, cy, cp]) => ({
      clientX: cx,
      clientY: cy,
      pressure: cp ?? 0.6,
    }));
    const last = points[points.length - 1];
    target.dispatchEvent(
      makePointer("pointermove", {
        clientX: last[0],
        clientY: last[1],
        pointerType: extra.pointerType ?? "pen",
        pointerId: extra.pointerId ?? 1,
        pressure: last[2] ?? 0.6,
        shiftKey: extra.shiftKey,
        coalesced: mid,
        predicted: [{ clientX: last[0] + 4, clientY: last[1] + 2 }],
      }),
    );
  } else {
    for (let i = 1; i < points.length; i++) {
      const [x, y, p = 0.6] = points[i];
      target.dispatchEvent(
        makePointer("pointermove", {
          clientX: x,
          clientY: y,
          pointerType: extra.pointerType ?? "pen",
          pointerId: extra.pointerId ?? 1,
          pressure: p,
          buttons: extra.buttons,
          shiftKey: extra.shiftKey,
        }),
      );
    }
  }
  const [xl, yl] = points[points.length - 1];
  target.dispatchEvent(
    makePointer("pointerup", {
      clientX: xl,
      clientY: yl,
      pointerType: extra.pointerType ?? "pen",
      pointerId: extra.pointerId ?? 1,
      button: extra.button,
      buttons: 0,
      shiftKey: extra.shiftKey,
    }),
  );
}

describe("InkEngine", () => {
  let container: HTMLDivElement;
  let canvasStats: WeakMap<HTMLCanvasElement, FakeContextCalls>;
  let rafQueue: FrameRequestCallback[];

  beforeEach(() => {
    canvasStats = installCanvasMock();
    rafQueue = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("devicePixelRatio", 2);

    container = document.createElement("div");
    container.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    container.setPointerCapture = vi.fn();
    container.releasePointerCapture = vi.fn();
    container.hasPointerCapture = vi.fn().mockReturnValue(true);
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it("mounts 4 DPR-aware canvas layers with 1:1 world aspect ratio", () => {
    const engine = new InkEngine(container, { theme: "light" });
    const layers = container.querySelectorAll("canvas");
    expect(layers).toHaveLength(4);
    for (const c of [...layers].slice(0, 3)) {
      expect(c.width).toBe(1600);
      expect(c.height).toBe(1200);
    }
    expect(layers[3].width * layers[3].height).toBe(0);
    const surface = container.querySelector('[data-testid="ink-surface"]') as HTMLElement;
    expect(surface.style.touchAction).toBe("none");
    expect(surface.style.cursor).toBe("none");

    // Verify 1:1 uniform scaling transform in committed/background layers.
    const committed = layers[1] as HTMLCanvasElement;
    drawPenStroke(container, [
      [10, 10],
      [80, 10],
    ]);
    const stats = canvasStats.get(committed)!;
    const worldTx = stats.transforms.find((m) => m[0] === 2 && m[3] === 2);
    expect(worldTx).toBeDefined();
    engine.destroy();
    for (const c of layers) expect(c.width * c.height).toBe(0);
  });

  it("moves a small cached nib and only allocates a full overlay for previews", () => {
    const renderer = new InkRenderer(container, () => {});
    const overlay = renderer.overlayCanvas;
    const view = renderer.viewport(2, 10, 20);
    const nib = {
      mode: "pen" as const,
      radius: 1,
      x: 50,
      y: 80,
      color: "#123456",
      targets: [],
      ruler: null,
    };
    const stats = canvasStats.get(overlay)!;
    renderer.renderOverlay(view, nib, "light");
    expect(overlay.width).toBeGreaterThan(0);
    expect(overlay.width).toBeLessThanOrEqual(32);
    expect(overlay.height).toBe(overlay.width);
    const offset = overlay.width / (2 * view.dpr);
    expect(overlay.style.transform).toContain(`${80 - offset}px, ${120 - offset}px`);
    renderer.renderOverlay(view, { ...nib, x: 55 }, "light");
    expect(overlay.style.transform).toContain(`${90 - offset}px, ${120 - offset}px`);
    expect(stats.fillCount).toBe(1);
    renderer.renderOverlay(view, nib, "dark");
    renderer.renderOverlay(view, { ...nib, color: "#abcdef" }, "dark");
    expect(stats.fillCount).toBe(3);

    const ruler = { x0: 20, y0: 20, x1: nib.x, y1: nib.y };
    renderer.renderOverlay(view, { ...nib, ruler }, "dark");
    expect([overlay.width, overlay.height]).toEqual([1600, 1200]);
    expect(overlay.style.transform).toBe("");
    renderer.renderOverlay(view, { ...nib, mode: "eraser", radius: 20 }, "dark");
    expect(overlay.width).toBeGreaterThanOrEqual(2 * 20 * view.zoom * view.dpr);
    expect(overlay.width).toBeLessThan(1600);
    renderer.renderOverlay(view, null, "light");
    expect(overlay.width * overlay.height).toBe(0);
    renderer.destroy();
  });

  it("avoids callback spam during pointermove and commits strokes with coalesced samples", () => {
    const onStateChange = vi.fn<(s: InkEngineState) => void>();
    const onDocumentChange = vi.fn<(d: InkDocumentV1) => void>();
    const engine = new InkEngine(container, { onStateChange, onDocumentChange });

    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 20, clientY: 20, pointerType: "pen", pressure: 0.4 }),
    );
    // Stylus auto-detection triggers one state update on pointerdown.
    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(onDocumentChange).toHaveBeenCalledTimes(0);

    // 10 high-frequency pointermove events should NEVER invoke onDocumentChange or onStateChange.
    for (let i = 1; i <= 10; i++) {
      container.dispatchEvent(
        makePointer("pointermove", {
          clientX: 20 + i * 8,
          clientY: 25 + i,
          pointerType: "pen",
          coalesced: [
            { clientX: 20 + i * 8 - 4, clientY: 25 + i, pressure: 0.6 },
            { clientX: 20 + i * 8, clientY: 25 + i, pressure: 0.7 },
          ],
          predicted: [{ clientX: 24 + i * 8, clientY: 26 + i }],
        }),
      );
    }
    expect(onDocumentChange).toHaveBeenCalledTimes(0);
    expect(onStateChange).toHaveBeenCalledTimes(1);

    // Flush rAF once and verify L2 active layer drew.
    while (rafQueue.length > 0) rafQueue.shift()!(16);
    const activeCanvas = container.querySelectorAll("canvas")[2];
    expect(canvasStats.get(activeCanvas)!.fillCount).toBeGreaterThan(0);

    container.dispatchEvent(
      makePointer("pointerup", { clientX: 100, clientY: 35, pointerType: "pen" }),
    );
    expect(onDocumentChange).toHaveBeenCalledTimes(1);
    expect(container.setPointerCapture).toHaveBeenCalledWith(1);
    const state = engine.getState();
    expect(state.detectedStylus).toBe(true);
    expect(state.totalStrokes).toBe(1);
    expect(state.canUndo).toBe(true);

    // Coalesced samples preserved in committed stroke points.
    const doc = engine.getDocument();
    expect(doc.pages[0].strokes[0].points.length).toBeGreaterThanOrEqual(6);
    engine.destroy();
  });

  it("enforces palm rejection across auto, pen-only, and all modes", () => {
    const engine = new InkEngine(container, { penOnlyMode: "auto" });

    // In "auto" mode, single-finger touch pans instead of drawing.
    drawPenStroke(
      container,
      [
        [100, 100],
        [140, 120],
      ],
      { pointerType: "touch", pointerId: 10 },
    );
    expect(engine.getState().totalStrokes).toBe(0);
    expect(engine.getState().panX).toBeLessThan(0);

    engine.resetView();

    // Mouse inks in "auto" mode.
    drawPenStroke(
      container,
      [
        [20, 20],
        [60, 20],
      ],
      { pointerType: "mouse", pointerId: 1 },
    );
    expect(engine.getState().totalStrokes).toBe(1);

    // Switch to "pen-only": pressureless mouse (0.5) & touch are rejected, only pen inks.
    engine.setPenOnlyMode("pen-only");
    drawPenStroke(
      container,
      [
        [20, 50, 0.5],
        [60, 50, 0.5],
      ],
      { pointerType: "mouse", pointerId: 1 },
    );
    expect(engine.getState().totalStrokes).toBe(1);

    // macOS Bluetooth stylus fallback (pointerType="mouse" with live variable pressure) still inks.
    drawPenStroke(
      container,
      [
        [20, 65, 0.62],
        [60, 65, 0.64],
      ],
      { pointerType: "mouse", pointerId: 3 },
    );
    expect(engine.getState().totalStrokes).toBe(2);

    drawPenStroke(
      container,
      [
        [20, 80],
        [60, 80],
      ],
      { pointerType: "pen", pointerId: 2 },
    );
    expect(engine.getState().totalStrokes).toBe(3);

    // Palm preemption: accidental touch pan is cancelled when pen touches down.
    engine.setPenOnlyMode("auto");
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 200,
        clientY: 200,
        pointerType: "touch",
        pointerId: 11,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 240,
        clientY: 200,
        pointerType: "touch",
        pointerId: 11,
      }),
    );
    drawPenStroke(
      container,
      [
        [30, 120],
        [90, 120],
      ],
      { pointerType: "pen", pointerId: 3 },
    );
    expect(engine.getState().totalStrokes).toBe(4);
    expect(engine.getState().panX).toBe(0);

    // "all" mode permits finger inking.
    engine.setPenOnlyMode("all");
    drawPenStroke(
      container,
      [
        [20, 160],
        [80, 160],
      ],
      { pointerType: "touch", pointerId: 12 },
    );
    expect(engine.getState().totalStrokes).toBe(5);
    engine.destroy();
  });

  it("supports hardware tail eraser (buttons=32), barrel action (buttons=2), and contextmenu suppression", () => {
    const engine = new InkEngine(container, { barrelAction: "eraser" });

    drawPenStroke(container, [
      [50, 50],
      [150, 50],
    ]);
    drawPenStroke(container, [
      [50, 120],
      [150, 120],
    ]);
    expect(engine.getState().totalStrokes).toBe(2);

    // Suppresses right-click context menu from stylus barrel button.
    const ctxEv = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    container.dispatchEvent(ctxEv);
    expect(ctxEv.defaultPrevented).toBe(true);

    // Tail eraser (buttons & 32) erases stroke 1 without changing UI tool.
    drawPenStroke(
      container,
      [
        [100, 45],
        [100, 55],
      ],
      { buttons: 32, button: 5 },
    );
    expect(engine.getState().totalStrokes).toBe(1);
    expect(engine.getState().tool).toBe("pen");

    // Barrel button (buttons & 2) with barrelAction="eraser" erases stroke 2.
    drawPenStroke(
      container,
      [
        [100, 115],
        [100, 125],
      ],
      { buttons: 2, button: 2 },
    );
    expect(engine.getState().totalStrokes).toBe(0);

    // Barrel button with barrelAction="pan" pans instead of erasing.
    engine.undo();
    expect(engine.getState().totalStrokes).toBe(1);
    engine.setBarrelAction("pan");
    drawPenStroke(
      container,
      [
        [100, 120],
        [150, 120],
      ],
      { buttons: 2, button: 2 },
    );
    expect(engine.getState().totalStrokes).toBe(1);
    expect(engine.getState().panX).toBeLessThan(0);
    engine.destroy();
  });

  it.each(["eraser-stroke", "eraser-split"] as const)(
    "applies every coalesced %s sample with one measurement and one redraw",
    (tool) => {
      const engine = new InkEngine(container);
      for (const y of [50, 120]) {
        drawPenStroke(
          container,
          [
            [60, y],
            [160, y],
          ],
          { shiftKey: true },
        );
      }
      const before = engine.getDocument().pages[0].strokes;
      engine.setTool(tool);
      const redraw = vi.spyOn(InkRenderer.prototype, "renderCommitted");
      const measure = vi.spyOn(container, "getBoundingClientRect");
      drawPenStroke(
        container,
        [
          [10, 10],
          [100, 50],
          [100, 120],
          [10, 160],
        ],
        { coalesced: true },
      );
      expect(engine.getState().totalStrokes).toBe(tool === "eraser-stroke" ? 0 : 4);
      expect(redraw).toHaveBeenCalledTimes(1);
      // jsdom falls back to the container rect on pointerdown and pointermove.
      expect(measure).toHaveBeenCalledTimes(2);
      expect(engine.undo()).toBe(true);
      expect(engine.getDocument().pages[0].strokes).toEqual(before);
      engine.destroy();
    },
  );

  it("skips redraws on eraser misses and restores the original strokes on cancel", () => {
    const engine = new InkEngine(container);
    drawPenStroke(container, [
      [40, 50],
      [140, 50],
    ]);
    const before = engine.getDocument();
    engine.setTool("eraser-stroke");
    const redraw = vi.spyOn(InkRenderer.prototype, "renderCommitted");
    const send = (type: string, clientY: number) =>
      container.dispatchEvent(makePointer(type, { clientX: 80, clientY }));

    send("pointerdown", 10);
    send("pointermove", 20);
    expect(redraw).not.toHaveBeenCalled();
    send("pointermove", 70);
    expect(engine.getState().totalStrokes).toBe(0);
    send("pointercancel", 70);
    expect(engine.getDocument()).toEqual(before);
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalStrokes).toBe(0);
    engine.destroy();
  });

  it("supports Shift ruler, vector-split eraser, and full per-page Undo/Redo", () => {
    const engine = new InkEngine(container);

    // Straight-line ruler with Shift snap.
    drawPenStroke(
      container,
      [
        [20, 100],
        [180, 104],
      ],
      { shiftKey: true },
    );
    expect(engine.getState().totalStrokes).toBe(1);
    const rulerStroke = engine.getDocument().pages[0].strokes[0];
    // Nearly horizontal snapped exactly to y = 100.
    expect(rulerStroke.points[1]).toBe(100);
    expect(rulerStroke.points[rulerStroke.points.length - 2]).toBe(100);

    // Precision vector split eraser cuts the ruler stroke in two.
    engine.setTool("eraser-split");
    drawPenStroke(container, [
      [100, 90],
      [100, 110],
    ]);
    expect(engine.getState().totalStrokes).toBe(2);

    // Undo restores the unsplit single stroke.
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalStrokes).toBe(1);
    expect(engine.getDocument().pages[0].strokes[0].id).toBe(rulerStroke.id);

    // Redo re-applies the split.
    expect(engine.redo()).toBe(true);
    expect(engine.getState().totalStrokes).toBe(2);

    // Clear active page is also undoable.
    engine.clearActivePage();
    expect(engine.getState().totalStrokes).toBe(0);
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalStrokes).toBe(2);
    engine.destroy();
  });

  it("auto-expands vertical paper height and isolates multi-page undo stacks", () => {
    const engine = new InkEngine(container);
    expect(engine.getDocument().pages[0].height).toBe(1400);

    // Pan down near bottom (y=1200 in world) and draw.
    engine.zoomBy(1);
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 800, bubbles: true, cancelable: true }),
    );
    const panY = engine.getState().panY;
    expect(panY).toBeGreaterThan(700);

    drawPenStroke(container, [
      [40, 1200 - panY],
      [120, 1210 - panY],
    ]);
    expect(engine.getDocument().pages[0].height).toBe(2200);

    // Add a second page ("过程"): independent strokes and undo history.
    const page1Id = engine.getState().activePageId;
    const page2 = engine.addPage("solution", "过程");
    expect(engine.getState().activePageId).toBe(page2.id);
    expect(engine.getState().canUndo).toBe(false);

    drawPenStroke(container, [
      [20, 20],
      [80, 40],
    ]);
    expect(engine.getState().pages.map((p) => p.strokeCount)).toEqual([1, 1]);

    engine.setActivePage(page1Id);
    expect(engine.getState().canUndo).toBe(true);
    engine.undo();
    expect(engine.getState().pages.map((p) => p.strokeCount)).toEqual([0, 1]);
    engine.destroy();
  });

  it("handles wheel zoom, spring modifiers, theme colors, and vector preview export", () => {
    const engine = new InkEngine(container, { theme: "light" });
    engine.setColor("accent");
    drawPenStroke(container, [
      [100, 100],
      [200, 150],
    ]);

    // Ctrl+wheel cursor-anchored zoom clamped within [0.5, 3.0].
    container.dispatchEvent(
      new WheelEvent("wheel", {
        clientX: 400,
        clientY: 300,
        deltaY: -400,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(engine.getState().zoom).toBeGreaterThan(1);
    expect(engine.getState().zoom).toBeLessThanOrEqual(3);

    engine.zoomBy(10);
    expect(engine.getState().zoom).toBe(3);
    engine.zoomBy(0.05);
    expect(engine.getState().zoom).toBe(0.5);
    engine.resetView();
    expect(engine.getState().zoom).toBe(1);

    // Spring modifiers update activeModifier state.
    engine.setSpringPan(true);
    expect(engine.getState().activeModifier).toBe("pan");
    engine.setSpringPan(false);
    engine.setSpringEraser(true);
    expect(engine.getState().activeModifier).toBe("eraser");
    engine.setSpringEraser(false);
    engine.setRulerMode(true);
    expect(engine.getState().activeModifier).toBe("ruler");
    engine.setRulerMode(false);

    // Theme switch re-renders committed strokes using dark palette hex without altering doc data.
    const committed = container.querySelectorAll("canvas")[1] as HTMLCanvasElement;
    engine.setTheme("dark");
    const darkPalette = getInkPalette("dark");
    expect(canvasStats.get(committed)!.fills).toContain(darkPalette.accent);
    expect(resolveInkColor("accent", "light")).toBe("#C44525");
    expect(resolveInkColor("accent", "dark")).toBe("#F07855");

    // Standalone vector preview + engine preview export.
    const previewUrl = engine.exportPreviewDataUrl({ maxHeight: 300 });
    expect(previewUrl).toBe("data:image/png;base64,MOCK");

    const previewCanvas = document.createElement("canvas");
    const doc = engine.getDocument();
    renderInkDocumentToCanvas(previewCanvas, doc, { theme: "dark", maxHeight: 240 });
    expect(canvasStats.get(previewCanvas)!.fills).toContain(darkPalette.accent);

    // Load empty document resets dirty & strokes.
    engine.loadDocument(createEmptyInkDocument("blank"));
    expect(engine.getState().totalStrokes).toBe(0);
    expect(engine.getState().paper).toBe("blank");
    engine.destroy();
    // Double destroy is safe.
    engine.destroy();
  });

  it("handles two-finger pinch-zoom, pointercancel, hover eraser preview, highlighter, and paper templates", () => {
    const engine = new InkEngine(container, { theme: "light" });

    // Pen width & highlighter rendering.
    engine.setPenWidth(3.2);
    engine.adjustPenWidth(0.8);
    expect(engine.getState().penWidth).toBe(4);
    engine.setTool("highlighter");
    engine.setColor("highlight");
    drawPenStroke(container, [
      [30, 60],
      [160, 60],
    ]);
    expect(engine.getDocument().pages[0].strokes[0].tool).toBe("highlighter");
    expect(engine.getDocument().pages[0].strokes[0].width).toBeGreaterThanOrEqual(14);

    // Cycle all paper templates and verify state updates.
    for (const paper of ["grid", "ruled", "blank", "dot"] as const) {
      engine.setPaper(paper);
      expect(engine.getState().paper).toBe(paper);
    }

    // Stroke eraser hover does NOT flash red or erase while hovering.
    engine.setTool("eraser-stroke");
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 80,
        clientY: 60,
        pointerType: "pen",
        buttons: 0,
        pressure: 0,
      }),
    );
    while (rafQueue.length > 0) rafQueue.shift()!(16);
    const overlayCanvas = container.querySelectorAll("canvas")[3] as HTMLCanvasElement;
    expect(canvasStats.get(overlayCanvas)!.fills).not.toContain(
      getInkPalette("light").eraserPreview,
    );
    expect(engine.getState().totalStrokes).toBe(1);

    // Hover leave clears overlay safely.
    container.dispatchEvent(new MouseEvent("pointerleave", { bubbles: false }));
    while (rafQueue.length > 0) rafQueue.shift()!(16);

    // pointercancel cancels active stroke without committing.
    engine.setTool("pen");
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 40, clientY: 200, pointerType: "pen", pointerId: 5 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 90, clientY: 200, pointerType: "pen", pointerId: 5 }),
    );
    container.dispatchEvent(
      makePointer("pointercancel", { clientX: 90, clientY: 200, pointerType: "pen", pointerId: 5 }),
    );
    expect(engine.getState().totalStrokes).toBe(1);

    // Active pen stroke ignores simultaneous palm touch contact.
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 40, clientY: 220, pointerType: "pen", pointerId: 6 }),
    );
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 300,
        clientY: 300,
        pointerType: "touch",
        pointerId: 99,
      }),
    );
    container.dispatchEvent(
      makePointer("pointerup", { clientX: 120, clientY: 220, pointerType: "pen", pointerId: 6 }),
    );
    expect(engine.getState().totalStrokes).toBe(2);

    // Two-finger touch pinch-zoom updates zoom smoothly.
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 200,
        clientY: 200,
        pointerType: "touch",
        pointerId: 20,
      }),
    );
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 300,
        clientY: 200,
        pointerType: "touch",
        pointerId: 21,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 400,
        clientY: 200,
        pointerType: "touch",
        pointerId: 21,
      }),
    );
    expect(engine.getState().zoom).toBeGreaterThan(1);
    container.dispatchEvent(
      makePointer("pointerup", { clientX: 200, clientY: 200, pointerType: "touch", pointerId: 20 }),
    );
    container.dispatchEvent(
      makePointer("pointerup", { clientX: 400, clientY: 200, pointerType: "touch", pointerId: 21 }),
    );

    // Shift+wheel pans horizontally.
    const beforePanX = engine.getState().panX;
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 100, shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(engine.getState().panX).toBeGreaterThan(beforePanX);
    engine.destroy();
  });

  it("supports stabilizer levels, dropped Bluetooth pointerup recovery, and clamped prediction", () => {
    const engine = new InkEngine(container, { stabilizer: "smooth" });
    expect(engine.getState().stabilizer).toBe("smooth");
    engine.setStabilizer("light");
    expect(engine.getState().stabilizer).toBe("light");
    engine.setStabilizer("off");
    expect(engine.getState().stabilizer).toBe("off");

    // Simulate Bluetooth missed pointerup: pointermove with buttons === 1 first,
    // then hover pointermove with buttons === 0 and pressure === 0 commits stroke cleanly.
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 30, clientY: 30, pointerType: "pen", pointerId: 30 }),
    );
    expect(container.dataset.inkDrawing).toBe("true");
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 70,
        clientY: 30,
        pointerType: "pen",
        pointerId: 30,
        buttons: 1,
        predicted: [{ clientX: 400, clientY: 400 }],
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 90,
        clientY: 30,
        pointerType: "pen",
        pointerId: 30,
        buttons: 0,
        pressure: 0,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(1);
    expect(container.dataset.inkDrawing).toBeUndefined();
    engine.destroy();
  });

  it("keeps drawing on macOS Huion pointermove with buttons=0 and recovers from dropped pointerup", () => {
    const engine = new InkEngine(container, { stabilizer: "off" });

    // macOS Chrome + Huion often emits buttons === 0 on pointermove while drawing.
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 40,
        clientY: 40,
        pointerType: "pen",
        pointerId: 41,
        buttons: 1,
        pressure: 0.5,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 100,
        clientY: 40,
        pointerType: "pen",
        pointerId: 41,
        buttons: 0,
        pressure: 0.65,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 160,
        clientY: 60,
        pointerType: "pen",
        pointerId: 41,
        buttons: 0,
        pressure: 0.7,
      }),
    );
    container.dispatchEvent(
      makePointer("pointerup", {
        clientX: 160,
        clientY: 60,
        pointerType: "pen",
        pointerId: 41,
        buttons: 0,
        pressure: 0,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(1);
    const firstStroke = engine.getDocument().pages[0].strokes[0];
    expect(firstStroke.points.length).toBeGreaterThanOrEqual(9);

    // Missed pointerup completely: next pointerdown commits stale stroke instead of freezing.
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 20, clientY: 120, pointerType: "pen", pointerId: 42 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 80, clientY: 120, pointerType: "pen", pointerId: 42 }),
    );
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 20, clientY: 160, pointerType: "pen", pointerId: 43 }),
    );
    expect(engine.getState().totalStrokes).toBe(2);
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 90, clientY: 160, pointerType: "pen", pointerId: 43 }),
    );
    // Lifting pointer outside container still commits via window listener.
    window.dispatchEvent(
      makePointer("pointerup", { clientX: 90, clientY: 160, pointerType: "pen", pointerId: 43 }),
    );
    expect(engine.getState().totalStrokes).toBe(3);
    expect(container.dataset.inkDrawing).toBeUndefined();
    engine.destroy();
  });

  it("clamps pan, ignores horizontal wheel drift at 100%, and bounds strokes when canvasLocked", () => {
    const engine = new InkEngine(container, { canvasLocked: true });
    expect(engine.getState().canvasLocked).toBe(true);

    // Stray horizontal wheel pan is ignored at 100% zoom.
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaX: 200, deltaY: -150, bubbles: true, cancelable: true }),
    );
    expect(engine.getState().panX).toBe(0);
    expect(engine.getState().panY).toBe(0);

    // Touch pan cannot drift into negative void when locked.
    drawPenStroke(
      container,
      [
        [100, 100],
        [300, 300],
      ],
      { pointerType: "touch", pointerId: 77 },
    );
    expect(engine.getState().panX).toBe(0);
    expect(engine.getState().panY).toBe(0);

    // Stroke dragged beyond left/top paper boundary clamps cleanly inside sheet.
    drawPenStroke(container, [
      [-50, -40],
      [120, 80],
    ]);
    const clamped = engine.getDocument().pages[0].strokes[0];
    expect(clamped.points[0]).toBeGreaterThanOrEqual(2);
    expect(clamped.points[1]).toBeGreaterThanOrEqual(2);

    // Unlocking re-enables free pan.
    engine.setCanvasLocked(false);
    expect(engine.getState().canvasLocked).toBe(false);
    drawPenStroke(
      container,
      [
        [100, 100],
        [200, 100],
      ],
      { pointerType: "touch", pointerId: 78 },
    );
    expect(engine.getState().panX).toBeLessThan(0);
    engine.destroy();
  });

  it("supports fixed 16:10 single-page mode with fitScale mapping, no scroll, no expansion, and page flipping", () => {
    const engine = new InkEngine(container, {
      singlePage: true,
      fitToPage: true,
      canvasLocked: true,
      pageWidth: 1600,
      pageHeight: 1000,
    });
    expect(engine.getState().singlePage).toBe(true);
    expect(engine.getDocument().pages[0].width).toBe(1600);
    expect(engine.getDocument().pages[0].height).toBe(1000);

    // Container is 800x600 -> fitScale = min(800/1600, 600/1000) = 0.5.
    // Stroke from CSS (100, 100) to (700, 480) maps to world (200, 200) to (1400, 960).
    drawPenStroke(container, [
      [100, 100],
      [700, 480],
    ]);
    const stroke = engine.getDocument().pages[0].strokes[0];
    expect(stroke.points[0]).toBeCloseTo(200, 0);
    expect(stroke.points[1]).toBeCloseTo(200, 0);
    expect(stroke.points[stroke.points.length - 3]).toBeCloseTo(1400, 0);
    expect(stroke.points[stroke.points.length - 2]).toBeCloseTo(960, 0);

    // Drawing near bottom (y=960) MUST NOT auto-expand page height in fixed single-page mode.
    expect(engine.getDocument().pages[0].height).toBe(1000);

    // Plain wheel scroll at 100% zoom MUST NOT pan the fixed sheet.
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaX: 120, deltaY: 300, bubbles: true, cancelable: true }),
    );
    expect(engine.getState().panX).toBe(0);
    expect(engine.getState().panY).toBe(0);

    // Page flipping helpers work cleanly across multiple fixed 16:10 pages.
    expect(engine.prevPage()).toBe(false);
    const p1 = engine.getState().activePageId;
    const p2 = engine.addPage("solution", "过程");
    expect(p2.width).toBe(1600);
    expect(p2.height).toBe(1000);
    expect(engine.getState().activePageId).toBe(p2.id);
    expect(engine.nextPage()).toBe(false);
    expect(engine.prevPage()).toBe(true);
    expect(engine.getState().activePageId).toBe(p1);
    expect(engine.nextPage()).toBe(true);
    expect(engine.getState().activePageId).toBe(p2.id);

    // Switch live to full-bleed edge-to-edge single-page mode (1:1 CSS pixels, no scroll).
    engine.setSheetLayout(false, true);
    drawPenStroke(container, [
      [100, 100],
      [700, 500],
    ]);
    const fullBleedStroke = engine.getDocument().pages[1].strokes[0];
    expect(fullBleedStroke.points[0]).toBeCloseTo(100, 0);
    expect(fullBleedStroke.points[1]).toBeCloseTo(100, 0);
    expect(fullBleedStroke.points[fullBleedStroke.points.length - 3]).toBeCloseTo(700, 0);
    expect(fullBleedStroke.points[fullBleedStroke.points.length - 2]).toBeCloseTo(500, 0);
    expect(engine.getDocument().pages[1].height).toBe(1000);
    engine.destroy();
  });

  it("blocks stylus hover-erasing until nib touches down and preserves preferred eraser kind", () => {
    const engine = new InkEngine(container, { barrelAction: "eraser", stabilizer: "off" });

    drawPenStroke(container, [
      [50, 60],
      [170, 60],
    ]);
    drawPenStroke(container, [
      [50, 140],
      [170, 140],
    ]);
    expect(engine.getState().totalStrokes).toBe(2);

    // 1. Pressing barrel button while hovering (pressure === 0, buttons === 2) must NOT erase.
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 100,
        clientY: 60,
        pointerType: "pen",
        pointerId: 50,
        button: 2,
        buttons: 2,
        pressure: 0,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 120,
        clientY: 60,
        pointerType: "pen",
        pointerId: 50,
        buttons: 2,
        pressure: 0,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(2);
    expect(engine.getState().activeModifier).toBe("eraser");

    // 2. Tail eraser hovering (buttons === 32, pressure === 0) must NOT erase either.
    container.dispatchEvent(
      makePointer("pointerup", {
        clientX: 120,
        clientY: 60,
        pointerType: "pen",
        pointerId: 50,
        button: 2,
        buttons: 0,
        pressure: 0,
      }),
    );
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 100,
        clientY: 60,
        pointerType: "pen",
        pointerId: 51,
        button: 5,
        buttons: 32,
        pressure: 0,
      }),
    );
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 120,
        clientY: 60,
        pointerType: "pen",
        pointerId: 51,
        buttons: 32,
        pressure: 0,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(2);

    // 3. Touching down while tail/barrel is armed erases stroke 1, then lifting stops erasing
    // even while button remains held so hovering across stroke 2 leaves it intact.
    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 120,
        clientY: 60,
        pointerType: "pen",
        pointerId: 51,
        buttons: 32,
        pressure: 0.45,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(1);

    container.dispatchEvent(
      makePointer("pointermove", {
        clientX: 120,
        clientY: 140,
        pointerType: "pen",
        pointerId: 51,
        buttons: 32,
        pressure: 0,
      }),
    );
    expect(engine.getState().totalStrokes).toBe(1);
    container.dispatchEvent(
      makePointer("pointerup", {
        clientX: 120,
        clientY: 140,
        pointerType: "pen",
        pointerId: 51,
        button: 5,
        buttons: 0,
        pressure: 0,
      }),
    );

    // 4. Choosing eraser-split, switching back to pen, and holding barrel button preserves split mode.
    engine.setTool("eraser-split");
    engine.setTool("pen");
    drawPenStroke(
      container,
      [
        [110, 125, 0.5],
        [110, 155, 0.5],
      ],
      { button: 2, buttons: 2 },
    );
    // Remaining horizontal stroke at y=140 was split into two pieces rather than deleted whole.
    expect(engine.getState().totalStrokes).toBe(2);
    engine.destroy();
  });

  it("caches Path2D outlines, tiles dot paper via CanvasPattern, and coalesces rapid wheel renders", () => {
    const pathOps = { constructed: 0 };
    class MockPath2D {
      constructor() {
        pathOps.constructed++;
      }
      arc() {}
      moveTo() {}
      lineTo() {}
      closePath() {}
    }
    class MockDOMMatrix {
      translate() {
        return this;
      }
      scale() {
        return this;
      }
    }
    vi.stubGlobal("Path2D", MockPath2D);
    vi.stubGlobal("DOMMatrix", MockDOMMatrix);

    const patternCalls = { created: 0, transformed: 0 };
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    const prevGetContextImpl = getContextSpy.getMockImplementation();
    getContextSpy.mockImplementation(function (this: HTMLCanvasElement, type: string) {
      const base = prevGetContextImpl?.call(this, type as "2d") as unknown as Record<
        string,
        unknown
      >;
      base.createPattern = () => {
        patternCalls.created++;
        return {
          setTransform: () => {
            patternCalls.transformed++;
          },
        };
      };
      return base as unknown as CanvasRenderingContext2D;
    });

    const engine = new InkEngine(container, { theme: "light", defaultPaper: "dot" });
    expect(patternCalls.created).toBeGreaterThan(0);
    expect(patternCalls.transformed).toBeGreaterThan(0);

    drawPenStroke(container, [
      [20, 20],
      [120, 40],
      [220, 60],
    ]);
    const constructedAfterFirst = pathOps.constructed;
    expect(constructedAfterFirst).toBe(1);

    // Theme switch redraws committed strokes reusing the cached Path2D without rebuilding it.
    engine.setTheme("dark");
    expect(pathOps.constructed).toBe(constructedAfterFirst);

    // Multiple wheel pan events before the next animation frame coalesce into one full redraw.
    const renderBg = vi.spyOn(InkRenderer.prototype, "renderBackground");
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true }),
    );
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    container.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 80, bubbles: true, cancelable: true }),
    );
    expect(renderBg).toHaveBeenCalledTimes(0);
    while (rafQueue.length > 0) rafQueue.shift()!(16);
    expect(renderBg).toHaveBeenCalledTimes(1);

    engine.destroy();
  });

  it("box-selects, moves selected strokes with undo/redo, handles tap/cancel, and keeps barrel eraser working", () => {
    const engine = new InkEngine(container, { stabilizer: "off", canvasLocked: true });

    // Draw stroke 1 (diagonal from 40,40 to 140,140) and stroke 2 (horizontal near 240,60..320,60)
    drawPenStroke(container, [
      [40, 40],
      [90, 90],
      [140, 140],
    ]);
    drawPenStroke(container, [
      [240, 60],
      [320, 60],
    ]);
    const initialDoc = engine.getDocument();
    const s1 = initialDoc.pages[0].strokes[0];
    const s2 = initialDoc.pages[0].strokes[1];
    expect(initialDoc.pages[0].strokes).toHaveLength(2);

    engine.setTool("select");

    // Marquee in empty bottom-left corner of s1's bbox must NOT select s1
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 40, clientY: 115, pointerId: 2 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 65, clientY: 140, pointerId: 2 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 65, clientY: 140, pointerId: 2 }));
    expect(engine.getState().selectionCount).toBe(0);

    // Marquee across middle of s1 selects only s1
    container.dispatchEvent(makePointer("pointerdown", { clientX: 70, clientY: 70, pointerId: 3 }));
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 110, clientY: 110, pointerId: 3 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 110, clientY: 110, pointerId: 3 }));
    expect(engine.getSelectedIds()).toEqual([s1.id]);
    expect(engine.getState().selectionCount).toBe(1);

    // Drag inside s1's selection box moves s1 by (+50, +30) while leaving s2 untouched
    container.dispatchEvent(makePointer("pointerdown", { clientX: 90, clientY: 90, pointerId: 4 }));
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 140, clientY: 120, pointerId: 4 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 140, clientY: 120, pointerId: 4 }));

    const movedDoc = engine.getDocument();
    expect(movedDoc.pages[0].strokes[0].points[0]).toBeCloseTo(s1.points[0] + 50, 1);
    expect(movedDoc.pages[0].strokes[0].points[1]).toBeCloseTo(s1.points[1] + 30, 1);
    expect(movedDoc.pages[0].strokes[1]).toEqual(s2);

    // Undo restores exact original coordinates and keeps s1 selected; redo re-applies move
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].strokes[0].points).toEqual(s1.points);
    expect(engine.getSelectedIds()).toEqual([s1.id]);
    expect(engine.redo()).toBe(true);
    expect(engine.getDocument().pages[0].strokes[0].points[0]).toBeCloseTo(s1.points[0] + 50, 1);

    // Cancelled move does not alter strokes
    const beforeCancel = engine.getDocument().pages[0].strokes[0].points;
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 140, clientY: 120, pointerId: 5 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 180, clientY: 170, pointerId: 5 }),
    );
    window.dispatchEvent(
      makePointer("pointercancel", { clientX: 180, clientY: 170, pointerId: 5 }),
    );
    expect(engine.getDocument().pages[0].strokes[0].points).toEqual(beforeCancel);

    // Dragging outside clears selection and a single tap on s2 selects s2
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 280, clientY: 60, pointerId: 6 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 280, clientY: 60, pointerId: 6 }));
    expect(engine.getSelectedIds()).toEqual([s2.id]);

    // deleteSelected removes s2 undoably
    expect(engine.deleteSelected()).toBe(1);
    expect(engine.getState().selectionCount).toBe(0);
    expect(engine.getDocument().pages[0].strokes.map((s) => s.id)).toEqual([s1.id]);
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].strokes).toHaveLength(2);

    // Lower barrel eraser still erases s2 while in select tool
    container.dispatchEvent(
      makePointer("pointerdown", {
        clientX: 280,
        clientY: 60,
        button: 2,
        buttons: 2,
        pressure: 0.5,
        pointerId: 7,
      }),
    );
    window.dispatchEvent(
      makePointer("pointerup", {
        clientX: 280,
        clientY: 60,
        button: 2,
        buttons: 0,
        pressure: 0,
        pointerId: 7,
      }),
    );
    expect(engine.getDocument().pages[0].strokes.map((s) => s.id)).toEqual([s1.id]);

    // Switching tool away from select clears selection
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 140, clientY: 120, pointerId: 8 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 140, clientY: 120, pointerId: 8 }));
    expect(engine.getState().selectionCount).toBe(1);
    engine.setTool("pen");
    expect(engine.getState().selectionCount).toBe(0);

    engine.destroy();
  });

  it("snaps a held circle stroke into a crisp circle, allows resizing after snap, and respects quickShape=false", () => {
    vi.useFakeTimers();
    try {
      const engine = new InkEngine(container, { stabilizer: "off" });

      const steps = 40;
      const cx = 180;
      const cy = 150;
      const r = 55;
      const pt = (i: number) => {
        const a = (i / steps) * Math.PI * 2;
        return { clientX: cx + Math.cos(a) * r, clientY: cy + Math.sin(a) * r };
      };
      const first = pt(0);
      container.dispatchEvent(makePointer("pointerdown", { ...first, pointerId: 21 }));
      for (let i = 1; i <= steps; i++) {
        container.dispatchEvent(makePointer("pointermove", { ...pt(i), pointerId: 21 }));
      }
      // Small Bluetooth micro-jitter within 8px tolerance must NOT cancel hold snap
      const last = pt(steps);
      vi.advanceTimersByTime(200);
      container.dispatchEvent(
        makePointer("pointermove", {
          clientX: last.clientX + 2,
          clientY: last.clientY - 1,
          pointerId: 21,
        }),
      );
      vi.advanceTimersByTime(220);

      // Drag outward after snap to scale up the circle before lifting
      container.dispatchEvent(
        makePointer("pointermove", { clientX: cx + r * 1.4, clientY: cy, pointerId: 21 }),
      );
      window.dispatchEvent(
        makePointer("pointerup", { clientX: cx + r * 1.4, clientY: cy, pointerId: 21 }),
      );

      const snapped = engine.getDocument().pages[0].strokes[0];
      expect(snapped.points.length).toBeGreaterThanOrEqual(48 * 3);
      // Closed circle endpoints coincide and scaled radius is ~77px (> initial 55px)
      expect(snapped.points[0]).toBeCloseTo(snapped.points[snapped.points.length - 3], 1);
      expect(snapped.points[1]).toBeCloseTo(snapped.points[snapped.points.length - 2], 1);
      expect(snapped.bbox[2] - snapped.bbox[0]).toBeGreaterThan(135);
      engine.destroy();

      // Releasing before hold threshold keeps the raw freehand stroke
      const quickReleaseEngine = new InkEngine(container, { stabilizer: "off" });
      quickReleaseEngine.clearActivePage();
      container.dispatchEvent(makePointer("pointerdown", { ...first, pointerId: 22 }));
      for (let i = 1; i <= steps; i++) {
        container.dispatchEvent(makePointer("pointermove", { ...pt(i), pointerId: 22 }));
      }
      vi.advanceTimersByTime(150);
      window.dispatchEvent(makePointer("pointerup", { ...last, pointerId: 22 }));
      const rawStroke = quickReleaseEngine.getDocument().pages[0].strokes[0];
      expect(rawStroke.points.length).toBe((steps + 1) * 3);
      quickReleaseEngine.destroy();

      // quickShape: false prevents snapping even when held past 380ms
      const disabledEngine = new InkEngine(container, { stabilizer: "off", quickShape: false });
      container.dispatchEvent(makePointer("pointerdown", { ...first, pointerId: 23 }));
      for (let i = 1; i <= steps; i++) {
        container.dispatchEvent(makePointer("pointermove", { ...pt(i), pointerId: 23 }));
      }
      vi.advanceTimersByTime(600);
      window.dispatchEvent(makePointer("pointerup", { ...last, pointerId: 23 }));
      const disabledStroke = disabledEngine.getDocument().pages[0].strokes[0];
      expect(disabledStroke.points.length).toBe((steps + 1) * 3);
      disabledEngine.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("pastes wrapped semantic text, exports text-only PNG, moves with box-select, and undoes/redoes cleanly", () => {
    const engine = new InkEngine(container, { stabilizer: "off", canvasLocked: true });
    expect(engine.addText("   \n  ")).toBeNull();

    // Wraps mixed CJK and English lines cleanly without breaking words unexpectedly.
    const wrapped = wrapTextLines("你好世界 Hello world test line", 18, 120);
    expect(wrapped.length).toBeGreaterThan(1);

    // Highlighter color falls back to readable ink role.
    engine.setTool("highlighter");
    engine.setColor("highlight");
    const added = engine.addText("拉格朗日中值定理\n第二行", { cssX: 80, cssY: 60 });
    expect(added).not.toBeNull();
    expect(added!.color).toBe("ink");
    expect(engine.getState().totalTexts).toBe(1);
    expect(engine.getState().totalStrokes).toBe(0);

    // Exporting a text-only document succeeds (not treated as empty).
    const doc = engine.getDocument();
    expect(exportInkDocumentToPng(doc, { theme: "light" })).not.toBeNull();
    const normalized = normalizeInkDocument(doc);
    expect(normalized?.pages[0].texts).toHaveLength(1);

    // Select & drag-move the text box together with a stroke.
    engine.setTool("pen");
    engine.setColor("blue");
    drawPenStroke(container, [
      [80, 60],
      [150, 60],
    ]);
    engine.setTool("select");
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 40, clientY: 30, pointerId: 31 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 300, clientY: 160, pointerId: 31 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 300, clientY: 160, pointerId: 31 }));
    expect(engine.getState().selectionCount).toBe(2);

    const beforeText = engine.getDocument().pages[0].texts![0];
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 120, clientY: 70, pointerId: 32 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 180, clientY: 120, pointerId: 32 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 180, clientY: 120, pointerId: 32 }));

    const movedText = engine.getDocument().pages[0].texts![0];
    expect(movedText.x).toBeCloseTo(beforeText.x + 60, 1);
    expect(movedText.y).toBeCloseTo(beforeText.y + 50, 1);

    // Undo restores move; deleteSelected removes both; undo restores both; clear clears both.
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].texts![0].x).toBeCloseTo(beforeText.x, 1);
    expect(engine.deleteSelected()).toBe(2);
    expect(engine.getState().totalTexts).toBe(0);
    expect(engine.getState().totalStrokes).toBe(0);
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalTexts).toBe(1);
    expect(engine.getState().totalStrokes).toBe(1);
    engine.clearActivePage();
    expect(engine.getState().totalTexts).toBe(0);
    expect(engine.getState().totalStrokes).toBe(0);

    // safeTop keeps pasted text below floating chrome bars.
    const safeItem = engine.addText("顶部保护测试", { cssX: 80, cssY: 4, safeTop: 72 });
    expect(safeItem!.y).toBeGreaterThanOrEqual(72);

    engine.destroy();
  });

  it("resizes selected strokes and text via corner drag and scale/recolor/duplicate actions", () => {
    const engine = new InkEngine(container, { stabilizer: "off", canvasLocked: true });
    drawPenStroke(container, [
      [100, 100],
      [180, 100],
    ]);
    const text = engine.addText("公式", { cssX: 100, cssY: 120 })!;
    expect(text).toBeTruthy();
    const initialStrokeWidth = engine.getDocument().pages[0].strokes[0].width;
    const initialFontSize = text.fontSize;

    engine.setTool("select");
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: 60, clientY: 60, pointerId: 41 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: 240, clientY: 200, pointerId: 41 }),
    );
    window.dispatchEvent(makePointer("pointerup", { clientX: 240, clientY: 200, pointerId: 41 }));
    expect(engine.getState().selectionCount).toBe(2);
    expect(engine.getState().selectionScreenRect).not.toBeNull();

    // Drag bottom-right corner knob outward to enlarge both stroke and text proportionally
    const sel = engine.getState().selectionScreenRect!;
    const seX = sel.x + sel.width + 6;
    const seY = sel.y + sel.height + 6;
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: seX, clientY: seY, pointerId: 42 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: seX + 80, clientY: seY + 60, pointerId: 42 }),
    );
    window.dispatchEvent(
      makePointer("pointerup", { clientX: seX + 80, clientY: seY + 60, pointerId: 42 }),
    );

    const enlarged = engine.getDocument().pages[0];
    expect(enlarged.strokes[0].width).toBeGreaterThan(initialStrokeWidth);
    expect(enlarged.texts![0].fontSize).toBeGreaterThan(initialFontSize);

    // Undo restores exact original sizes
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].strokes[0].width).toBe(initialStrokeWidth);
    expect(engine.getDocument().pages[0].texts![0].fontSize).toBe(initialFontSize);

    // scaleSelected, recolorSelected, and duplicateSelected all work as undoable commands
    expect(engine.scaleSelected(1.25)).toBe(true);
    expect(engine.getDocument().pages[0].texts![0].fontSize).toBeGreaterThan(initialFontSize);
    expect(engine.recolorSelected("accent")).toBe(2);
    expect(engine.getDocument().pages[0].strokes[0].color).toBe("accent");
    expect(engine.getDocument().pages[0].texts![0].color).toBe("accent");
    expect(engine.duplicateSelected()).toBe(2);
    expect(engine.getDocument().pages[0].strokes).toHaveLength(2);
    expect(engine.getDocument().pages[0].texts).toHaveLength(2);
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].strokes).toHaveLength(1);
    expect(engine.getDocument().pages[0].texts).toHaveLength(1);

    engine.destroy();
  });

  it("cleans duplicated KaTeX HTML and plain-text copy artifacts into crisp readable lines", () => {
    expect(latexToReadableText("|2A^{\\mathsf{T}}B| = 2^3|A^{\\mathsf{T}}||B| = 8 \\times 2")).toBe(
      "|2AᵀB| = 2³|Aᵀ||B| = 8 × 2",
    );

    const katexHtml = `
      <p>设 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>A</mi></mrow><annotation encoding="application/x-tex">A</annotation></semantics></math></span><span class="katex-html">A</span></span> 是 3 阶方阵且 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mo>|</mo><mi>A</mi><mo>|</mo><mo>=</mo><mn>5</mn></mrow><annotation encoding="application/x-tex">|A|=5</annotation></semantics></math></span><span class="katex-html">|A|=5</span></span>，对 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>A</mi></mrow><annotation encoding="application/x-tex">A</annotation></semantics></math></span><span class="katex-html">A</span></span> 依次做三步操作：</p>
      <ol>
        <li>交换第 1、2 行；</li>
        <li>把第 1 行的 3 倍加到第 3 行；</li>
        <li>把第 2 行乘以 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mo>−</mo><mn>2</mn></mrow><annotation encoding="application/x-tex">-2</annotation></semantics></math></span><span class="katex-html">−2</span></span>。</li>
      </ol>
      <p>得到矩阵 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>B</mi></mrow><annotation encoding="application/x-tex">B</annotation></semantics></math></span><span class="katex-html">B</span></span>，求 <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mo>|</mo><mi>B</mi><mo>|</mo></mrow><annotation encoding="application/x-tex">|B|</annotation></semantics></math></span><span class="katex-html">|B|</span></span>。</p>
    `;
    const fromHtml = extractReadableTextFromClipboard("noisy", katexHtml);
    expect(fromHtml).toBe(
      [
        "设 A 是 3 阶方阵且 |A|=5，对 A 依次做三步操作：",
        "1. 交换第 1、2 行；",
        "2. 把第 1 行的 3 倍加到第 3 行；",
        "3. 把第 2 行乘以 -2。",
        "得到矩阵 B，求 |B|。",
      ].join("\n"),
    );

    const katexPlain = [
      "设",
      "𝐴",
      "A是 3 阶方阵且",
      "|",
      "𝐴",
      "|",
      "=",
      "5",
      "|A|=5。对",
      "𝐴",
      "A依次做三步操作：",
      "交换第 1、2 行；",
      "把第 1 行的 3 倍加到第 3 行；",
      "把第 2 行乘以",
      "−",
      "2",
      "−2。",
      "得到矩阵",
      "𝐵",
      "B，求",
      "|",
      "𝐵",
      "|",
      "|B|。",
    ].join("\n");
    expect(cleanPlainMathText(katexPlain)).toBe(
      [
        "设 A是 3 阶方阵且 |A|=5。对 A依次做三步操作：",
        "交换第 1、2 行；",
        "把第 1 行的 3 倍加到第 3 行；",
        "把第 2 行乘以 −2。",
        "得到矩阵 B，求 |B|。",
      ].join("\n"),
    );

    // Ordinary multi-line text stays intact.
    expect(cleanPlainMathText("line 1\nline 2\nline 3")).toBe("line 1\nline 2\nline 3");
  });

  it("pastes raster images, rejects unsafe data URLs, normalizes, scales, moves, duplicates, deletes, and undoes", () => {
    const engine = new InkEngine(container, { stabilizer: "off", canvasLocked: true });
    const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

    expect(
      engine.addImage({
        src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        width: 100,
        height: 100,
      }),
    ).toBeNull();
    expect(engine.getState().totalImages).toBe(0);

    const added = engine.addImage(
      { src: pngDataUrl, width: 1200, height: 600 },
      { cssX: 80, cssY: 60, selectAfter: true },
    );
    expect(added).not.toBeNull();
    expect(added!.width).toBeLessThanOrEqual(560);
    expect(added!.width / added!.height).toBeCloseTo(2, 1);
    expect(engine.getState().totalImages).toBe(1);
    expect(engine.getState().selectionCount).toBe(1);

    const normalized = normalizeInkDocument(engine.getDocument());
    expect(normalized?.pages[0].images).toHaveLength(1);
    expect(normalized?.pages[0].images![0].src).toBe(pngDataUrl);

    const initialWidth = added!.width;
    expect(engine.scaleSelected(1.2)).toBe(true);
    expect(engine.getDocument().pages[0].images![0].width).toBeGreaterThan(initialWidth);
    expect(engine.undo()).toBe(true);
    expect(engine.getDocument().pages[0].images![0].width).toBe(initialWidth);

    // Move selected image in select mode using screen coordinates
    engine.setTool("select");
    const box = engine.getDocument().pages[0].images![0];
    const sel = engine.getState().selectionScreenRect!;
    const startX = sel.x + sel.width * 0.5;
    const startY = sel.y + sel.height * 0.5;
    container.dispatchEvent(
      makePointer("pointerdown", { clientX: startX, clientY: startY, pointerId: 51 }),
    );
    container.dispatchEvent(
      makePointer("pointermove", { clientX: startX + 30, clientY: startY + 20, pointerId: 51 }),
    );
    window.dispatchEvent(
      makePointer("pointerup", { clientX: startX + 30, clientY: startY + 20, pointerId: 51 }),
    );
    expect(engine.getDocument().pages[0].images![0].x).toBeGreaterThan(box.x);

    // Duplicate & delete & undo
    expect(engine.duplicateSelected()).toBe(1);
    expect(engine.getState().totalImages).toBe(2);
    expect(engine.deleteSelected()).toBe(1);
    expect(engine.getState().totalImages).toBe(1);
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalImages).toBe(2);

    // Clear removes images and undo restores
    engine.clearActivePage();
    expect(engine.getState().totalImages).toBe(0);
    expect(engine.undo()).toBe(true);
    expect(engine.getState().totalImages).toBe(2);

    engine.destroy();
  });

  it("requests desynchronized 2D context for active stroke layer and falls back gracefully", () => {
    const calls: Array<{ layer: string | undefined; opts: unknown }> = [];
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    const prev = getContextSpy.getMockImplementation();
    getContextSpy.mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      opts?: CanvasRenderingContext2DSettings,
    ) {
      calls.push({ layer: this.dataset.inkLayer, opts });
      if (opts && (opts as { desynchronized?: boolean }).desynchronized) {
        // Simulate older WebKit / jsdom rejecting desynchronized options
        return null;
      }
      return prev ? prev.call(this, type as "2d") : null;
    } as typeof HTMLCanvasElement.prototype.getContext);

    const renderer = new InkRenderer(container, () => {});
    expect(
      calls.some(
        (c) =>
          c.layer === "active" && (c.opts as { desynchronized?: boolean })?.desynchronized === true,
      ),
    ).toBe(true);
    // Fell back to standard 2D context cleanly
    expect(calls.filter((c) => c.layer === "active").length).toBe(2);
    expect(renderer.isDesynchronized).toBe(false);
    renderer.destroy();
  });
});
