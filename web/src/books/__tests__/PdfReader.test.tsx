import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/mock-pdf-worker.mjs",
}));

vi.mock("pdfjs-dist", () => {
  const mockPage = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  };
  const mockDoc = {
    numPages: 3,
    getPage: vi.fn(async () => mockPage),
    getOutline: vi.fn(async () => []),
    getDestination: vi.fn(async () => null),
    getPageIndex: vi.fn(async () => 0),
  };
  return {
    GlobalWorkerOptions: { workerSrc: "" },
    getDocument: vi.fn(() => ({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(async () => {}),
    })),
  };
});

vi.mock("@workbench/ink-kit", async () => {
  const actual = await vi.importActual<typeof import("@workbench/ink-kit")>("@workbench/ink-kit");
  class MockInkEngine {
    private tool: "pen" | "highlighter" | "eraser-stroke" | "eraser-split" | "select" = "pen";
    private color: "ink" | "blue" | "accent" | "highlight" = "ink";
    private paper: "dot" | "grid" | "ruled" | "blank" = "dot";
    private penWidth = 3.0;
    private activeModifier: "none" | "pan" | "eraser" | "ruler" = "none";
    private pages = [{ id: "p1", role: "scratch" as const, label: "演草", strokeCount: 0 }];
    private activePageId = "p1";
    private readonly onStateChange?: (state: unknown) => void;
    constructor(_host: HTMLElement, opts: { onStateChange?: (state: unknown) => void } = {}) {
      this.onStateChange = opts.onStateChange;
    }
    getState() {
      return {
        tool: this.tool,
        color: this.color,
        penWidth: this.penWidth,
        paper: this.paper,
        penOnlyMode: "auto" as const,
        barrelAction: "eraser" as const,
        stabilizer: "smooth" as const,
        canvasLocked: true,
        singlePage: false,
        detectedStylus: false,
        zoom: 1,
        panX: 0,
        panY: 0,
        canUndo: false,
        canRedo: false,
        activePageId: this.activePageId,
        pages: this.pages,
        totalStrokes: 0,
        totalTexts: 0,
        totalImages: 0,
        selectionCount: 0,
        selectionScreenRect: null,
        isDirty: false,
        activeModifier: this.activeModifier,
      };
    }
    loadDocument() {}
    setTheme() {}
    setPenOnlyMode() {}
    setBarrelAction() {}
    setStabilizer() {}
    setDefaultPageDims() {}
    setTool(next: "pen" | "highlighter" | "eraser-stroke" | "eraser-split" | "select") {
      this.tool = next;
      this.onStateChange?.(this.getState());
    }
    getSelectedIds() {
      return [];
    }
    clearSelection() {}
    addText() {
      return null;
    }
    addImage() {
      return null;
    }
    scaleSelected() {
      return false;
    }
    recolorSelected() {
      return 0;
    }
    duplicateSelected() {
      return 0;
    }
    deleteSelected() {
      return 0;
    }
    setColor(next: "ink" | "blue" | "accent" | "highlight") {
      this.color = next;
      this.onStateChange?.(this.getState());
    }
    setPaper(next: "dot" | "grid" | "ruled" | "blank") {
      this.paper = next;
      this.onStateChange?.(this.getState());
    }
    setSpringEraser(active: boolean) {
      this.activeModifier = active ? "eraser" : "none";
      this.onStateChange?.(this.getState());
    }
    setSpringPan(active: boolean) {
      this.activeModifier = active ? "pan" : "none";
      this.onStateChange?.(this.getState());
    }
    setRulerMode(active: boolean) {
      this.activeModifier = active ? "ruler" : "none";
      this.onStateChange?.(this.getState());
    }
    adjustPenWidth(delta: number) {
      this.penWidth = Math.max(0.8, Math.min(16, this.penWidth + delta));
      this.onStateChange?.(this.getState());
    }
    zoomBy() {}
    resetView() {}
    addPage() {
      const id = `p${this.pages.length + 1}`;
      this.pages = [
        ...this.pages,
        { id, role: "scratch", label: `演草 ${this.pages.length + 1}`, strokeCount: 0 },
      ];
      this.activePageId = id;
      this.onStateChange?.(this.getState());
    }
    prevPage() {
      return false;
    }
    nextPage() {
      return false;
    }
    clearActivePage() {}
    undo() {
      return false;
    }
    redo() {
      return false;
    }
    destroy() {}
  }
  return {
    ...actual,
    InkEngine: MockInkEngine,
  };
});

import { resetInkStorageForTests } from "@workbench/ink-kit";
import { PdfReader } from "../PdfReader";
import {
  loadPdfAnnotations,
  loadPdfScratchpad,
  savePdfAnnotations,
  savePdfScratchpad,
} from "../pdfInkStore";

describe("PdfReader dark mode, annotations & scratchpad", () => {
  beforeEach(() => {
    localStorage.clear();
    resetInkStorageForTests();
    document.documentElement.dataset.theme = "light";
    document.documentElement.classList.remove("theme-dark");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/api/practice/bootstrap")) {
          return Response.json({ state: { settings: {} } });
        }
        return Response.json({
          available: false,
          connected: false,
          locked: false,
          daemonRunning: false,
          display: null,
        });
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove("theme-dark");
  });

  it("follows app dark theme automatically when no manual override is saved", async () => {
    document.documentElement.dataset.theme = "dark";
    render(
      <PdfReader
        title="研掌 线性代数"
        url="/api/practice/books/file?path=math-books%2F%E7%BA%BF%E6%80%A7%E4%BB%A3%E6%95%B0.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    const reader = await screen.findByTestId("books-reader");
    expect(await screen.findByRole("button", { name: "目录" })).toBeInTheDocument();
    expect(reader).toHaveAttribute("data-paper", "dark");
    expect(screen.getByRole("button", { name: "深色" })).toHaveAttribute("aria-pressed", "true");
    // Empty outline auto-collapses so PDF and scratchpad keep full reading width.
    await waitFor(() => {
      expect(screen.queryByText("此 PDF 无内置目录")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "草稿纸" })).not.toBeInTheDocument();

    await act(async () => {
      document.documentElement.dataset.theme = "light";
      await Promise.resolve();
    });
    expect(reader).toHaveAttribute("data-paper", "original");
  });

  it("only offers dark mode toggle, clears override when matching app theme, ignores legacy sepia, and supports Cmd+Shift+D", async () => {
    document.documentElement.dataset.theme = "dark";
    localStorage.setItem("myworld:pdf-paper:v2", "sepia");
    render(
      <PdfReader
        title="研掌 线性代数"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    const reader = await screen.findByTestId("books-reader");
    await act(async () => {
      await Promise.resolve();
    });
    expect(reader).toHaveAttribute("data-paper", "dark");
    expect(screen.queryByRole("button", { name: "原色" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "护眼" })).not.toBeInTheDocument();

    const darkBtn = screen.getByRole("button", { name: "深色" });
    expect(darkBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(darkBtn);
    expect(reader).toHaveAttribute("data-paper", "original");
    expect(darkBtn).toHaveAttribute("aria-pressed", "false");
    expect(localStorage.getItem("myworld:pdf-paper:v2")).toBe("original");

    fireEvent.click(darkBtn);
    expect(reader).toHaveAttribute("data-paper", "dark");
    expect(darkBtn).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("myworld:pdf-paper:v2")).toBeNull();

    fireEvent.keyDown(window, { key: "d", metaKey: true, shiftKey: true });
    expect(reader).toHaveAttribute("data-paper", "original");
    fireEvent.keyDown(window, { key: "d", metaKey: true, shiftKey: true });
    expect(reader).toHaveAttribute("data-paper", "dark");
  });

  it("matches MathInkBoard shortcuts across annotation and dot-paper scratchpad (Option+D, 1-4, E, X, Shift, Space, L)", async () => {
    document.documentElement.dataset.theme = "dark";
    render(
      <PdfReader
        bookKey="math-books/线性代数.pdf"
        title="研掌 线性代数"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    await screen.findByTestId("books-reader");
    await act(async () => {
      await Promise.resolve();
    });
    // The topbar scratchpad button is removed in favor of Option+D.
    expect(screen.queryByRole("button", { name: "草稿纸" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "a" });
    expect(screen.getByRole("toolbar", { name: "批注工具" })).toBeInTheDocument();
    expect(document.querySelector(".mw-pdf-ink-layer.is-enabled")).not.toBeNull();

    // Hold E -> spring eraser modifier pill; X -> split eraser.
    fireEvent.keyDown(window, { key: "e" });
    expect(screen.getByText("临时橡皮")).toBeInTheDocument();
    fireEvent.keyUp(window, { key: "e" });

    fireEvent.keyDown(window, { key: "x" });
    expect(screen.getByRole("button", { name: "局部橡皮" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Hold Shift -> straight-line ruler; Hold Space -> pan.
    fireEvent.keyDown(window, { key: "Shift" });
    expect(screen.getByText("直线标尺")).toBeInTheDocument();
    fireEvent.keyUp(window, { key: "Shift" });

    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByText("抓手平移")).toBeInTheDocument();
    fireEvent.keyUp(window, { key: " ", code: "Space" });

    // L toggles tablet auto-lock (defaults to true, matching MathInkBoard).
    const lockBtn = screen.getByRole("button", { name: "锁数位板" });
    expect(lockBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "l" });
    expect(lockBtn).toHaveAttribute("aria-pressed", "false");

    // Option+D opens scratchpad (simulating macOS key='∂' with code='KeyD'), defaulting to portrait 100x160.
    fireEvent.keyDown(window, { key: "∂", code: "KeyD", altKey: true });
    const scratch = await screen.findByTestId("pdf-scratchpad");
    expect(scratch).toHaveAttribute("data-tablet-ratio", "100x160");
    // Cycling orientation switches 90° -> 270° -> 0° (landscape 160x100).
    fireEvent.click(screen.getByRole("button", { name: "切换数位板方向" }));
    expect(scratch).toHaveAttribute("data-tablet-ratio", "100x160");
    fireEvent.click(screen.getByRole("button", { name: "切换数位板方向" }));
    expect(scratch).toHaveAttribute("data-tablet-ratio", "160x100");
    expect(screen.getByRole("button", { name: "切换纸纹（当前：点阵）" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "切换纸纹（当前：点阵）" }));
    expect(screen.getByRole("button", { name: "切换纸纹（当前：方格）" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "新增草稿页" }));
    expect(scratch).toHaveTextContent("2/2");

    fireEvent.click(screen.getByRole("button", { name: "加宽草稿纸" }));
    expect(scratch.classList.contains("is-expanded")).toBe(true);

    // Pressing Option+D again toggles the scratchpad closed.
    fireEvent.keyDown(window, { key: "d", code: "KeyD", altKey: true });
    expect(screen.queryByTestId("pdf-scratchpad")).not.toBeInTheDocument();

    // Opening via legacy S shortcut and closing via button still works.
    fireEvent.keyDown(window, { key: "s" });
    expect(await screen.findByTestId("pdf-scratchpad")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭草稿纸" }));
    expect(screen.queryByTestId("pdf-scratchpad")).not.toBeInTheDocument();
  });

  it("loads fallback chapter outline for 研掌 线性代数 when PDF has no embedded outline", async () => {
    render(
      <PdfReader
        bookKey="math-books/线性代数.pdf"
        title="研掌 线性代数"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("第 1 章 矩阵")).toBeInTheDocument();
    expect(screen.getByText("第 5 章 二次型")).toBeInTheDocument();
    expect(screen.getByText("参考答案")).toBeInTheDocument();
    expect(screen.queryByText("此 PDF 无内置目录")).not.toBeInTheDocument();
  });

  it("remembers reading position and offers a one-click return pill after jumping away", async () => {
    const onProgressChange = vi.fn();
    render(
      <PdfReader
        bookKey="book-resume"
        title="测试教材"
        url="/mock.pdf"
        initialPage={3}
        initialOffsetRatio={0.4}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
        onProgressChange={onProgressChange}
      />,
    );

    await screen.findByTestId("books-reader");
    const pageInput = screen.getByLabelText("页码") as HTMLInputElement;
    expect(pageInput.value).toBe("3");

    fireEvent.change(pageInput, { target: { value: "1" } });
    fireEvent.submit(pageInput.closest("form")!);
    expect(pageInput.value).toBe("1");

    const returnPill = await screen.findByTestId("pdf-return-spot");
    expect(returnPill).toHaveTextContent("回到第 3 页");
    fireEvent.click(returnPill);
    expect(pageInput.value).toBe("3");
    expect(onProgressChange).toHaveBeenCalledWith(
      expect.objectContaining({ page: 3, offsetRatio: 0.4, numPages: 3 }),
    );
  });

  it("persists and restores per-page PDF annotations through pdfInkStore", async () => {
    await savePdfAnnotations(
      "math-books/线性代数.pdf",
      {
        11: [
          {
            id: "s1",
            tool: "pen",
            color: "accent",
            width: 2,
            points: [10, 20, 0.5, 40, 25, 0.8],
            bbox: [8, 18, 42, 27],
            createdAt: 1,
          },
        ],
      },
      { w: 595, h: 842 },
    );

    const loaded = await loadPdfAnnotations("math-books/线性代数.pdf");
    expect(loaded[11]).toHaveLength(1);
    expect(loaded[11][0].color).toBe("accent");
    expect(loaded[11][0].points).toEqual([10, 20, 0.5, 40, 25, 0.8]);
  });

  it("preserves local IndexedDB annotations and scratchpad when remote binary-v1 fails to decode", async () => {
    const stroke = {
      id: "s-keep",
      tool: "pen" as const,
      color: "blue" as const,
      width: 2.5,
      points: [12, 16, 0.6, 52, 48, 0.7],
      bbox: [10, 14, 54, 50] as [number, number, number, number],
      createdAt: 42,
    };

    // Seed local IndexedDB offline
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await savePdfAnnotations("math-books/corrupt-guard.pdf", { 4: [stroke] }, { w: 595, h: 842 });
    await savePdfScratchpad("math-books/corrupt-guard.pdf", {
      version: 1,
      activePageId: "sc-1",
      pages: [
        {
          id: "sc-1",
          role: "scratch",
          paper: "dot",
          label: "草稿",
          width: 600,
          height: 800,
          strokes: [stroke],
        },
      ],
      updatedAt: "2027-01-02T00:00:00.000Z",
    });

    // Server returns binary-v1 with undecodable/corrupt binaryData and empty JSON fallback fields
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          bookKey: "math-books/corrupt-guard.pdf",
          scope: "notes",
          encoding: "binary-v1",
          annotations: {},
          baseSize: { w: 595, h: 842 },
          binaryData: "!!!not-valid-binary-ink!!!",
          scratchpad: null,
          updatedAt: "2027-01-02T12:00:00.000Z",
          revision: 5,
        }),
      ),
    );

    const loadedNotes = await loadPdfAnnotations("math-books/corrupt-guard.pdf");
    expect(loadedNotes[4]).toHaveLength(1);
    expect(loadedNotes[4][0].id).toBe("s-keep");

    const loadedScratch = await loadPdfScratchpad("math-books/corrupt-guard.pdf");
    expect(loadedScratch?.pages[0].strokes).toHaveLength(1);
    expect(loadedScratch?.pages[0].strokes[0].id).toBe("s-keep");

    // Verify local IndexedDB was NOT wiped on a subsequent offline read
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    const offlineNotes = await loadPdfAnnotations("math-books/corrupt-guard.pdf");
    expect(offlineNotes[4]).toHaveLength(1);
    const offlineScratch = await loadPdfScratchpad("math-books/corrupt-guard.pdf");
    expect(offlineScratch?.pages[0].strokes).toHaveLength(1);
  });
});
