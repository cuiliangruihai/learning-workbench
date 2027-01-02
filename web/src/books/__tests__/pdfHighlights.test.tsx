import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/mock-pdf-worker.mjs",
}));

vi.mock("pdfjs-dist", () => {
  const mockPage = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    getTextContent: vi.fn(async () => ({ items: [] })),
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
    TextLayer: class MockTextLayer {
      render = vi.fn(async () => {});
      cancel = vi.fn();
    },
    getDocument: vi.fn(() => ({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(async () => {}),
    })),
  };
});

import { PdfReader } from "../PdfReader";
import {
  hitTestHighlights,
  loadPdfHighlights,
  mergeHighlightRects,
  resetPdfHighlightsForTests,
  savePdfHighlights,
} from "../pdfHighlightStore";

function mockBox(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }),
  });
}

describe("pdfHighlightStore helpers", () => {
  beforeEach(() => {
    resetPdfHighlightsForTests();
  });

  it("merges adjacent same-line rects, keeps separate lines, clamps bounds, and drops specks", () => {
    const merged = mergeHighlightRects([
      { x: -0.05, y: 0.2, w: 0.25, h: 0.03 },
      { x: 0.19, y: 0.201, w: 0.15, h: 0.03 },
      { x: 0.1, y: 0.26, w: 0.4, h: 0.03 },
      { x: 0.5, y: 0.5, w: 0.0005, h: 0.02 },
    ]);
    expect(merged).toEqual([
      { x: 0, y: 0.2, w: 0.34, h: 0.031 },
      { x: 0.1, y: 0.26, w: 0.4, h: 0.03 },
    ]);
  });

  it("hit-tests highlights from top-most to bottom-most", () => {
    const hit = hitTestHighlights(
      [
        {
          id: "old",
          page: 1,
          kind: "area",
          color: "yellow",
          rects: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.4 }],
          text: "",
          createdAt: 1,
        },
        {
          id: "new",
          page: 1,
          kind: "text",
          color: "green",
          rects: [{ x: 0.2, y: 0.2, w: 0.2, h: 0.05 }],
          text: "特征值",
          createdAt: 2,
        },
      ],
      0.25,
      0.22,
    );
    expect(hit?.id).toBe("new");
    expect(hitTestHighlights([], 0.2, 0.2)).toBeNull();
  });

  it("persists, sorts, and clears highlights per book", async () => {
    await savePdfHighlights("book-a", [
      {
        id: "h2",
        page: 3,
        kind: "area",
        color: "pink",
        rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }],
        text: "",
        createdAt: 2,
      },
      {
        id: "h1",
        page: 1,
        kind: "text",
        color: "blue",
        rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.03 }],
        text: "线性无关",
        createdAt: 1,
      },
    ]);
    const loaded = await loadPdfHighlights("book-a");
    expect(loaded.map((h) => h.id)).toEqual(["h1", "h2"]);

    await savePdfHighlights("book-a", []);
    expect(await loadPdfHighlights("book-a")).toEqual([]);
  });
});

describe("PdfReader fluorescent highlights", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPdfHighlightsForTests();
    document.documentElement.dataset.theme = "light";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          available: false,
          connected: false,
          locked: false,
          daemonRunning: false,
          display: null,
        }),
      ),
    );
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.theme;
  });

  it("highlights directly by dragging on scanned pages without a toolbar button, supports recolor, double-click removal, and undo", async () => {
    const onPageChange = vi.fn();
    render(
      <PdfReader
        bookKey="book-hl-1"
        title="测试教材"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={onPageChange}
      />,
    );

    await screen.findByTestId("books-reader");
    await waitFor(() => {
      expect(document.querySelector('.mw-pdf-page-wrap[data-page="1"]')).not.toBeNull();
    });

    // No separate 荧光 toggle button on the top bar
    expect(screen.queryByRole("button", { name: "荧光" })).not.toBeInTheDocument();

    const pageWrap = document.querySelector('.mw-pdf-page-wrap[data-page="1"]') as HTMLElement;
    const stage = document.querySelector(".mw-pdf-stage") as HTMLElement;
    mockBox(pageWrap, { left: 0, top: 0, width: 600, height: 800 });
    mockBox(stage, { left: 0, top: 0, width: 600, height: 800 });

    // Direct drag on a scanned page (no .textLayer span) adds a yellow fluorescent mark immediately
    fireEvent.pointerDown(pageWrap, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 160,
    });
    fireEvent.pointerMove(pageWrap, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 300,
      clientY: 240,
    });
    expect(screen.getByTestId("pdf-highlight-preview")).toBeInTheDocument();
    fireEvent.pointerUp(pageWrap, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 300,
      clientY: 240,
    });

    await waitFor(() => {
      expect(document.querySelector('[data-highlight-color="yellow"]')).not.toBeNull();
    });

    // Open sidebar and switch to 标记 tab
    fireEvent.click(screen.getByRole("button", { name: "目录" }));
    fireEvent.click(screen.getByRole("tab", { name: /标记 1/ }));
    const list = await screen.findByTestId("pdf-highlights-list");
    expect(list).toHaveTextContent("框选标记");
    expect(list).toHaveTextContent("第 1 页");

    // Single-click existing highlight to open edit popover and recolor to pink
    fireEvent.pointerUp(pageWrap, { button: 0, clientX: 200, clientY: 200 });
    const editPopover = await screen.findByTestId("pdf-highlight-popover");
    expect(editPopover).toHaveAttribute("aria-label", "编辑标记");

    fireEvent.click(screen.getByRole("button", { name: "荧光粉" }));
    await waitFor(() => {
      expect(document.querySelector('[data-highlight-color="pink"]')).not.toBeNull();
    });

    // Clicking sidebar jump button scrolls to page and pulses highlight
    fireEvent.click(screen.getByRole("button", { name: /框选标记/ }));
    expect(onPageChange).toHaveBeenCalledWith(1);
    expect(document.querySelector(".mw-pdf-hl-group.is-pulsing")).not.toBeNull();

    // Double-click the highlight directly to cancel/remove it
    fireEvent.doubleClick(pageWrap, { clientX: 200, clientY: 200 });
    await waitFor(() => {
      expect(screen.getByText("暂无标记")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("pdf-highlight-popover")).not.toBeInTheDocument();

    // Cmd+Z restores the removed highlight
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(document.querySelector('[data-highlight-color="pink"]')).not.toBeNull();
    });
  });

  it("creates a text highlight from a non-collapsed text layer selection and removes it on double-click", async () => {
    render(
      <PdfReader
        bookKey="book-hl-text"
        title="测试教材"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    await screen.findByTestId("books-reader");
    await waitFor(() => {
      expect(document.querySelector('.mw-pdf-page-wrap[data-page="1"]')).not.toBeNull();
    });

    const pageWrap = document.querySelector('.mw-pdf-page-wrap[data-page="1"]') as HTMLElement;
    const textLayer = pageWrap.querySelector(".textLayer") as HTMLElement;
    const stage = document.querySelector(".mw-pdf-stage") as HTMLElement;
    mockBox(pageWrap, { left: 0, top: 0, width: 600, height: 800 });
    mockBox(stage, { left: 0, top: 0, width: 600, height: 800 });

    const span = document.createElement("span");
    span.textContent = "矩阵的特征值与特征向量";
    textLayer.appendChild(span);

    const range = document.createRange();
    range.selectNodeContents(span);
    Object.defineProperty(range, "getClientRects", {
      value: () => [{ left: 60, top: 100, right: 300, bottom: 124, width: 240, height: 24 }],
    });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    await act(async () => {
      fireEvent.pointerUp(span, { button: 0, clientX: 280, clientY: 112 });
      await new Promise((r) => setTimeout(r, 10));
    });

    const popover = await screen.findByTestId("pdf-highlight-popover");
    expect(popover).toHaveAttribute("aria-label", "添加标记");

    fireEvent.click(screen.getByRole("button", { name: "荧光蓝" }));
    await waitFor(() => {
      expect(document.querySelector('[data-highlight-color="blue"]')).not.toBeNull();
    });

    const saved = await loadPdfHighlights("book-hl-text");
    expect(saved).toHaveLength(1);
    expect(saved[0].kind).toBe("text");
    expect(saved[0].color).toBe("blue");
    expect(saved[0].text).toBe("矩阵的特征值与特征向量");

    fireEvent.click(screen.getByRole("button", { name: "目录" }));
    fireEvent.click(screen.getByRole("tab", { name: /标记 1/ }));
    expect(await screen.findByTestId("pdf-highlights-list")).toHaveTextContent(
      "矩阵的特征值与特征向量",
    );

    // Double-click the text highlight directly to cancel it
    fireEvent.doubleClick(span, { clientX: 140, clientY: 112 });
    await waitFor(() => {
      expect(document.querySelector('[data-highlight-color="blue"]')).toBeNull();
    });
    expect(await loadPdfHighlights("book-hl-text")).toEqual([]);
  });

  it("opens clip-to-card modal from highlight popover and submits question card to check/", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/practice/questions") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.subject).toBe("综合练习");
        expect(body.stem).toBe("矩阵的特征值与特征向量");
        expect(body.deck).toBe("测试教材");
        expect(body.explanation).toContain("第 1 页");
        return Response.json({ sourcePath: "check/测试教材.md" });
      }
      return Response.json({
        available: false,
        connected: false,
        locked: false,
        daemonRunning: false,
        display: null,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PdfReader
        bookKey="book-hl-clip"
        title="测试教材"
        url="/mock.pdf"
        initialPage={1}
        onBack={vi.fn()}
        onPickLocal={vi.fn()}
        onPageChange={vi.fn()}
      />,
    );

    await screen.findByTestId("books-reader");
    await waitFor(() => {
      expect(document.querySelector('.mw-pdf-page-wrap[data-page="1"]')).not.toBeNull();
    });

    const pageWrap = document.querySelector('.mw-pdf-page-wrap[data-page="1"]') as HTMLElement;
    const textLayer = pageWrap.querySelector(".textLayer") as HTMLElement;
    const stage = document.querySelector(".mw-pdf-stage") as HTMLElement;
    mockBox(pageWrap, { left: 0, top: 0, width: 600, height: 800 });
    mockBox(stage, { left: 0, top: 0, width: 600, height: 800 });

    const span = document.createElement("span");
    span.textContent = "矩阵的特征值与特征向量";
    textLayer.appendChild(span);

    const range = document.createRange();
    range.selectNodeContents(span);
    Object.defineProperty(range, "getClientRects", {
      value: () => [{ left: 60, top: 100, right: 300, bottom: 124, width: 240, height: 24 }],
    });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    await act(async () => {
      fireEvent.pointerUp(span, { button: 0, clientX: 280, clientY: 112 });
      await new Promise((r) => setTimeout(r, 10));
    });

    const clipBtn = await screen.findByRole("button", { name: "制卡" });
    fireEvent.click(clipBtn);

    const modal = await screen.findByTestId("pdf-clip-modal");
    expect(modal).toHaveTextContent("制卡 · 第 1 页");

    fireEvent.click(screen.getByRole("button", { name: "存入题库" }));
    await waitFor(() => {
      expect(modal).toHaveTextContent("已写入 check/测试教材.md");
    });
  });

  it("migrates local IndexedDB highlights to server once when server is fresh", async () => {
    resetPdfHighlightsForTests();
    localStorage.clear();

    // Seed local store offline first
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await savePdfHighlights("book-migrate-1", [
      {
        id: "h-local",
        page: 2,
        kind: "text",
        color: "green",
        rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.04 }],
        text: "柯西收敛准则",
        createdAt: 10,
      },
    ]);

    // Now server comes online with fresh empty state -> load triggers one-time PUT migration
    const syncFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        url.includes("/api/practice/books/highlights") &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({
          bookKey: "book-migrate-1",
          items: [],
          updatedAt: null,
          revision: 0,
        });
      }
      if (url.includes("/api/practice/books/highlights") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return Response.json({
          ok: true,
          bookKey: "book-migrate-1",
          items: body.items,
          updatedAt: "2027-01-02T12:00:00.000Z",
          revision: 1,
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", syncFetch);

    const loaded = await loadPdfHighlights("book-migrate-1");
    expect(loaded).toHaveLength(1);
    expect(loaded[0].text).toBe("柯西收敛准则");
    const putCall = syncFetch.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/api/practice/books/highlights") && init?.method === "PUT",
    );
    expect(putCall).toBeDefined();
  });
});
