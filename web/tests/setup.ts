import { afterEach, vi } from "vitest";

const hasDom = typeof window !== "undefined";
if (hasDom) {
  await import("@testing-library/jest-dom/vitest");
  const { configure } = await import("@testing-library/react");
  const isCi = Boolean(
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.CI,
  );
  // Give lazy panel imports under parallel V8 coverage runs headroom beyond the 1s default.
  configure({ asyncUtilTimeout: isCi ? 5000 : 3000 });
}

afterEach(() => {
  vi.useRealTimers();
  if (!hasDom) return;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// Polyfill ResizeObserver for jsdom tests.
if (hasDom && typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Polyfill Range geometry APIs needed by CodeMirror 6 in jsdom.
if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}

// Polyfill PointerEvent for jsdom (preserves clientX/clientY/button/pointerId).
if (typeof globalThis.PointerEvent === "undefined" && typeof MouseEvent !== "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
      this.pointerType = params.pointerType ?? "mouse";
      this.isPrimary = params.isPrimary ?? true;
    }
  }
  (globalThis as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent =
    PointerEventPolyfill as unknown as typeof PointerEvent;
}

// Polyfill Canvas 2D context for jsdom so components mounting InkEngine don't spam Not implemented errors.
if (hasDom && typeof HTMLCanvasElement !== "undefined") {
  const noop = () => {};
  const createStubContext2d = (canvas: HTMLCanvasElement) =>
    ({
      canvas,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      fillStyle: "#000",
      strokeStyle: "#000",
      font: "10px sans-serif",
      textAlign: "start",
      textBaseline: "alphabetic",
      save: noop,
      restore: noop,
      scale: noop,
      rotate: noop,
      translate: noop,
      transform: noop,
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      arcTo: noop,
      ellipse: noop,
      rect: noop,
      clip: noop,
      fill: noop,
      stroke: noop,
      setLineDash: noop,
      getLineDash: () => [],
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      measureText: (text: string) => ({ width: text.length * 8 }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
      }),
      putImageData: noop,
    }) as unknown as CanvasRenderingContext2D;

  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    contextId: string,
  ): ReturnType<HTMLCanvasElement["getContext"]> {
    if (contextId === "2d") return createStubContext2d(this);
    return null;
  } as HTMLCanvasElement["getContext"];

  HTMLCanvasElement.prototype.toDataURL = function () {
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  };
}
