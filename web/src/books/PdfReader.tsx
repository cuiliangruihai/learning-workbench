import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  BoxSelect,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Eraser,
  ExternalLink,
  FolderOpen,
  Grid3x3,
  Highlighter,
  List,
  Maximize2,
  Minus,
  Moon,
  PenTool,
  Plus,
  Redo2,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  extractImageBlobFromClipboardEvent,
  type InkColorRole,
  type InkTheme,
} from "@workbench/ink-kit";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import {
  handleHorizontalRovingKeyDown,
  isInteractiveTarget,
  restoreFocus,
  useDialogFocus,
} from "@/design-system";
import { useBarrelRadialMenu, useTabletAreaLock } from "@/tablet";
import {
  BOOK_RADIAL_OUTER_RADIUS,
  BOOK_RADIAL_SECTORS,
  BookRadialPalette,
  bookRadialSectorFromDelta,
  type BookRadialActionId,
} from "./bookRadial";
import { PdfInkOverlay } from "./PdfInkOverlay";
import { PdfHighlightOverlay } from "./PdfHighlightOverlay";
import { PDF_HIGHLIGHT_COLOR_MAP, PDF_HIGHLIGHT_COLORS } from "./pdfHighlightStore";
import { getFallbackOutline } from "./bookOutlines";
import {
  FULL_HORIZONTAL_CROP,
  sampleBookHorizontalCrop,
  type PdfHorizontalCrop,
} from "./pdfAutoCrop";
import { PdfClipToCardModal, formatPdfAnchor, type PdfClipDraft } from "./PdfClipToCardModal";
import { PdfPageCanvas } from "./PdfPageCanvas";
import { PdfScratchpad, type PdfScratchpadHandle } from "./PdfScratchpad";
import { computeScratchpadLayout } from "./scratchpadLayout";
import { useBookTabletPrefs } from "./useBookTabletPrefs";
import { usePdfAnnotations } from "./usePdfAnnotations";
import { usePdfHighlights } from "./usePdfHighlights";
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type PaperMode = "original" | "dark";

const PAPER_STORAGE_KEY = "myworld:pdf-paper:v2";
const TOC_STORAGE_KEY = "myworld:pdf-toc:v1";
const AUTO_CROP_KEY = "myworld:pdf-autocrop:v1";
const ERASER_TAP_MS = 150;
const ZOOM_STEPS = [0.5, 0.65, 0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.5, 3];
const MAX_OUTLINE_ITEMS = 600;

const ANNOTATION_COLORS: ReadonlyArray<{
  role: InkColorRole;
  label: string;
  light: string;
  dark: string;
}> = [
  { role: "ink", label: "墨黑", light: "#23221F", dark: "#ECEAE2" },
  { role: "blue", label: "推演蓝", light: "#1E56A0", dark: "#6AA6F8" },
  { role: "accent", label: "批注红", light: "#C44525", dark: "#F07855" },
];

interface OutlineItem {
  id: string;
  title: string;
  page: number;
  depth: number;
}

interface RawOutlineNode {
  title: string;
  dest: string | readonly unknown[] | null;
  items?: RawOutlineNode[];
}

export interface PdfProgressSnapshot {
  page: number;
  offsetRatio: number;
  numPages: number;
}

export interface PdfReaderProps {
  bookKey?: string;
  title: string;
  url: string;
  initialPage: number;
  initialOffsetRatio?: number;
  onBack: () => void;
  onPickLocal: () => void;
  onPageChange: (page: number) => void;
  onProgressChange?: (progress: PdfProgressSnapshot) => void;
}

function loadAutoCrop(): boolean {
  try {
    return localStorage.getItem(AUTO_CROP_KEY) !== "0";
  } catch {
    return true;
  }
}

function isAppDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return root.dataset.theme === "dark" || root.classList.contains("theme-dark");
}

function loadPaperOverride(): PaperMode | null {
  try {
    const val = localStorage.getItem(PAPER_STORAGE_KEY);
    if (val === "original" || val === "dark") return val;
  } catch {
    // Ignore storage errors.
  }
  return null;
}

function loadTocOpen(): boolean {
  try {
    const val = localStorage.getItem(TOC_STORAGE_KEY);
    if (val === "0") return false;
    if (val === "1") return true;
  } catch {
    // Ignore storage errors.
  }
  return typeof window !== "undefined" ? window.innerWidth >= 900 : true;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

async function resolveOutline(doc: PDFDocumentProxy): Promise<OutlineItem[]> {
  let raw: RawOutlineNode[] | null = null;
  try {
    raw = (await doc.getOutline()) as RawOutlineNode[] | null;
  } catch {
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const out: OutlineItem[] = [];
  let seq = 0;

  const walk = async (nodes: readonly RawOutlineNode[], depth: number): Promise<void> => {
    for (const node of nodes) {
      if (out.length >= MAX_OUTLINE_ITEMS) return;
      let page = 1;
      if (node.dest) {
        try {
          const explicit =
            typeof node.dest === "string" ? await doc.getDestination(node.dest) : node.dest;
          if (Array.isArray(explicit) && explicit[0]) {
            const idx = await doc.getPageIndex(
              explicit[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0],
            );
            if (Number.isInteger(idx) && idx >= 0) page = idx + 1;
          }
        } catch {
          page = 1;
        }
      }
      if (node.title?.trim()) {
        out.push({
          id: `toc-${seq++}`,
          title: node.title.trim(),
          page,
          depth,
        });
      }
      if (Array.isArray(node.items) && node.items.length > 0 && out.length < MAX_OUTLINE_ITEMS) {
        await walk(node.items, depth + 1);
      }
    }
  };

  await walk(raw, 0);
  return out;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  bookKey,
  title,
  url,
  initialPage,
  initialOffsetRatio = 0,
  onBack,
  onPickLocal,
  onPageChange,
  onProgressChange,
}) => {
  const effectiveBookKey = bookKey || url;
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [baseSize, setBaseSize] = useState<{ w: number; h: number }>({ w: 595, h: 842 });
  const [pageSizes, setPageSizes] = useState<Record<number, { w: number; h: number }>>({});
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [outlineLoaded, setOutlineLoaded] = useState(false);
  const [tocOpen, setTocOpen] = useState<boolean>(loadTocOpen);
  const [autoCrop, setAutoCrop] = useState<boolean>(loadAutoCrop);
  const [cropBounds, setCropBounds] = useState<PdfHorizontalCrop>(FULL_HORIZONTAL_CROP);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workspaceSize, setWorkspaceSize] = useState<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth : 1280,
    height: typeof window !== "undefined" ? window.innerHeight - 42 : 760,
  });

  const [currentPage, setCurrentPage] = useState(() => Math.max(1, initialPage));
  const [pageInput, setPageInput] = useState(() => String(Math.max(1, initialPage)));
  const [pageInputInvalid, setPageInputInvalid] = useState(false);
  const [fitWidth, setFitWidth] = useState(true);
  const [manualScale, setManualScale] = useState(1);
  const [containerWidth, setContainerWidth] = useState(900);
  const [appIsDark, setAppIsDark] = useState<boolean>(isAppDarkTheme);
  const [paperOverride, setPaperOverride] = useState<PaperMode | null>(loadPaperOverride);
  const paperMode: PaperMode = paperOverride ?? (appIsDark ? "dark" : "original");
  const [visibleSet, setVisibleSet] = useState<Set<number>>(
    () => new Set([Math.max(1, initialPage)]),
  );

  const { prefs: tabletPrefs, toggleOtdAutoLock, cycleRotation } = useBookTabletPrefs();
  const [annotateMode, setAnnotateMode] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "highlights">("toc");
  const [scratchOpen, setScratchOpen] = useState(false);
  const [scratchExpanded, setScratchExpanded] = useState(false);
  const [activeSurface, setActiveSurface] = useState<"pdf" | "scratch">("pdf");
  const [clipDraft, setClipDraft] = useState<PdfClipDraft | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scratchRef = useRef<PdfScratchpadHandle | null>(null);
  const scratchSurfaceRef = useRef<HTMLDivElement | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const tocBtnRef = useRef<HTMLButtonElement | null>(null);
  const tocPanelRef = useRef<HTMLElement | null>(null);
  const sideTabsRef = useRef<HTMLDivElement | null>(null);
  const scratchBtnRef = useRef<HTMLButtonElement | null>(null);
  const highlightPopoverRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const pageInputId = `${baseId}-page`;
  const pageTotalId = `${baseId}-total`;
  const tocTabId = `${baseId}-tab-toc`;
  const hlTabId = `${baseId}-tab-hl`;
  const sidePanelId = `${baseId}-side-panel`;
  const isNarrowReader = workspaceSize.width <= 820;

  const tocManualRef = useRef(false);
  const didInitialScrollRef = useRef(false);
  const anchoredPageRef = useRef(Math.max(1, initialPage));
  const anchoredOffsetRatioRef = useRef(clamp(initialOffsetRatio, 0, 1));
  const numPagesRef = useRef(0);
  numPagesRef.current = numPages;
  const suppressScrollTrackUntilRef = useRef(0);
  const prevScaleRef = useRef(0);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onProgressChangeRef = useRef(onProgressChange);
  onProgressChangeRef.current = onProgressChange;
  const [returnSpot, setReturnSpot] = useState<{ page: number; offsetRatio: number } | null>(() =>
    initialPage > 1 ? { page: initialPage, offsetRatio: clamp(initialOffsetRatio, 0, 1) } : null,
  );
  const pageReportTimerRef = useRef<number | null>(null);
  const scaleRef = useRef(1);
  const secondaryBarrelModeRef = useRef(tabletPrefs.secondaryBarrelMode);
  secondaryBarrelModeRef.current = tabletPrefs.secondaryBarrelMode;
  const eraserDownAtRef = useRef<number | null>(null);
  const inkTheme: InkTheme = paperMode === "dark" ? "dark" : "light";

  const reportProgress = useCallback((page: number, offsetRatio: number, totalPages?: number) => {
    const safePage = Math.max(1, Math.round(page));
    const safeOffset = clamp(offsetRatio, 0, 1);
    const total = totalPages ?? numPagesRef.current;
    onPageChangeRef.current(safePage);
    if (total > 0) {
      onProgressChangeRef.current?.({
        page: safePage,
        offsetRatio: safeOffset,
        numPages: total,
      });
    }
  }, []);

  const scrollToPage = useCallback(
    (rawPage: number, behavior: ScrollBehavior = "auto", offsetRatio = 0) => {
      const target = clamp(Math.round(rawPage), 1, Math.max(1, numPages));
      const safeOffset = clamp(offsetRatio, 0, 1);
      anchoredPageRef.current = target;
      anchoredOffsetRatioRef.current = safeOffset;
      if (behavior === "auto") suppressScrollTrackUntilRef.current = performance.now() + 180;
      const scroller = scrollerRef.current;
      const slotEl =
        scroller?.querySelector<HTMLElement>(`[data-clip-page="${target}"]`) ??
        scroller?.querySelector<HTMLElement>(`[data-page="${target}"]`);
      if (scroller && slotEl) {
        const top = Math.max(0, slotEl.offsetTop - 12 + slotEl.offsetHeight * safeOffset);
        if (typeof scroller.scrollTo === "function") scroller.scrollTo({ top, behavior });
        else scroller.scrollTop = top;
      }
      setCurrentPage(target);
      setPageInput(String(target));
      setVisibleSet((prev) => {
        const next = new Set(prev);
        for (let p = Math.max(1, target - 1); p <= Math.min(numPages || 1, target + 1); p += 1) {
          next.add(p);
        }
        return next;
      });
      reportProgress(target, safeOffset, numPages);
    },
    [numPages, reportProgress],
  );

  const hl = usePdfHighlights({
    bookKey: effectiveBookKey,
    annotateMode,
    stageRef,
    scrollerRef,
    scrollToPage,
  });

  const ink = usePdfAnnotations({
    bookKey: effectiveBookKey,
    currentPage,
    baseSize,
  });

  useDialogFocus({
    open: Boolean(hl.highlightPopover),
    containerRef: highlightPopoverRef,
    onClose: () => hl.setHighlightPopover(null),
    trapFocus: false,
    closeOnEscape: true,
    restoreOnClose: true,
  });

  useDialogFocus({
    open: Boolean(isNarrowReader && tocOpen),
    containerRef: tocPanelRef,
    fallbackFocusRef: tocBtnRef,
    onClose: () => setTocOpen(false),
    trapFocus: true,
    closeOnEscape: true,
    restoreOnClose: true,
  });

  // Push lightweight reading context beacon so external Agent MCP knows the active book/page.
  useEffect(() => {
    if (!title || numPages === 0 || typeof fetch !== "function") return;
    const timer = window.setTimeout(() => {
      void fetch(`${serviceOrigin}/api/practice/study-context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          view: "books",
          phase: "idle",
          book: {
            title,
            bookKey: effectiveBookKey,
            page: currentPage,
            totalPages: numPages,
            selectedText: hl.highlightPopover?.text?.trim().slice(0, 240) || undefined,
          },
        }),
      }).catch(() => {});
    }, 500);
    return () => window.clearTimeout(timer);
  }, [currentPage, effectiveBookKey, hl.highlightPopover?.text, numPages, title]);

  const handleBookRadialAction = useCallback(
    (actionId: BookRadialActionId) => {
      if (actionId === "eraser") {
        ink.toggleBookEraser();
        return;
      }
      if (actionId === "select") {
        ink.setInkTool("select");
        return;
      }
      if (actionId === "undo") {
        ink.undoAnnotation();
        return;
      }
      if (actionId === "redo") {
        ink.redoAnnotation();
        return;
      }
      if (actionId === "highlight") {
        ink.applyBookPreset("4");
        return;
      }
      if (actionId === "add-page") {
        setScratchOpen(true);
        setActiveSurface("scratch");
        if (outline.length === 0 && hl.highlights.length === 0) setTocOpen(false);
        return;
      }
      ink.applyBookPreset(actionId === "ink" ? "1" : actionId === "blue" ? "2" : "3");
    },
    [hl.highlights.length, ink, outline.length],
  );

  const bookBarrel = useBarrelRadialMenu({
    containerRef: stageRef,
    outerRadius: BOOK_RADIAL_OUTER_RADIUS,
    edgePadding: 10,
    fallbackSize: { width: 600, height: 400 },
    sectorFromDelta: bookRadialSectorFromDelta,
    onInstantDown: () => {
      if (secondaryBarrelModeRef.current !== "undo") return false;
      ink.undoAnnotation();
      return true;
    },
    onPickSector: (idx) => {
      const sector = BOOK_RADIAL_SECTORS[idx];
      if (sector) handleBookRadialAction(sector.id);
    },
  });

  const tabletLockTargetRef =
    annotateMode && scratchOpen ? bodyRef : scratchOpen ? scratchSurfaceRef : scrollerRef;
  const tabletLockActive = tabletPrefs.otdAutoLock && (scratchOpen || annotateMode);
  const tabletLock = useTabletAreaLock({
    targetRef: tabletLockTargetRef,
    enabled: tabletLockActive,
    autoLockDesired: tabletLockActive,
    observeViewportOrigin: tabletLockActive,
    rotation: tabletPrefs.rotation,
    lockAspectRatio: tabletPrefs.otdAspectLock,
    offsetY: tabletPrefs.otdOffsetY,
    syncKey: `${scratchOpen ? "s" : "p"}-${scratchExpanded ? 1 : 0}-${annotateMode ? 1 : 0}-${tocOpen ? 1 : 0}-${workspaceSize.width}x${workspaceSize.height}`,
    clientIdPrefix: "pdf-ink",
    defaultErrorMessage: "无法锁定数位板区域",
  });

  const scratchpadLayout = useMemo(
    () =>
      computeScratchpadLayout({
        workspaceWidth: workspaceSize.width,
        workspaceHeight: workspaceSize.height,
        status: tabletLock.status,
        rotation: tabletPrefs.rotation,
        expanded: scratchExpanded,
      }),
    [
      scratchExpanded,
      tabletLock.status,
      tabletPrefs.rotation,
      workspaceSize.height,
      workspaceSize.width,
    ],
  );

  // Load PDF document via range streaming (instant first page on 60MB+ books).
  useEffect(() => {
    let cancelled = false;
    didInitialScrollRef.current = false;
    tocManualRef.current = false;
    setLoading(true);
    setError(null);
    setDoc(null);
    setOutline([]);
    setOutlineLoaded(false);
    setCropBounds(FULL_HORIZONTAL_CROP);
    setPageSizes({});
    setNumPages(0);

    const loadingTask = getDocument({
      url,
      rangeChunkSize: 262_144,
      disableAutoFetch: true,
      disableStream: false,
    });

    loadingTask.promise
      .then(async (pdf) => {
        if (cancelled) return;
        const firstPage = await pdf.getPage(1);
        if (cancelled) return;
        const vp = firstPage.getViewport({ scale: 1 });
        setBaseSize({ w: vp.width, h: vp.height });
        setNumPages(pdf.numPages);
        const start = clamp(Math.max(1, initialPage), 1, pdf.numPages);
        setCurrentPage(start);
        setPageInput(String(start));
        setVisibleSet(new Set([Math.max(1, start - 1), start, Math.min(pdf.numPages, start + 1)]));
        setDoc(pdf);
        setLoading(false);

        const [toc, sampledCrop] = await Promise.all([
          resolveOutline(pdf),
          sampleBookHorizontalCrop(pdf, start, () => cancelled),
        ]);
        const finalToc: OutlineItem[] =
          toc.length > 0
            ? toc
            : getFallbackOutline(effectiveBookKey).map((item, idx) => ({
                id: `toc-fb-${idx}`,
                title: item.title,
                page: clamp(item.page, 1, pdf.numPages),
                depth: item.depth,
              }));
        if (!cancelled) {
          setOutline(finalToc);
          setOutlineLoaded(true);
          setCropBounds(sampledCrop);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn("[PdfReader] PDF load failed:", err);
        setError("无法加载此 PDF，可在新窗口打开或返回书架重试。");
        setLoading(false);
        setOutlineLoaded(true);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [effectiveBookKey, initialPage, url]);

  // Auto-collapse the sidebar on PDFs that have no built-in outline or highlights.
  useEffect(() => {
    if (!outlineLoaded || tocManualRef.current) return;
    if (outline.length === 0 && hl.highlights.length === 0) {
      setTocOpen(false);
    }
  }, [hl.highlights.length, outline.length, outlineLoaded]);

  // Measure workspace for tablet-matched scratchpad scaling.
  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const update = () => {
      const nextW = Math.round(el.clientWidth);
      const nextH = Math.round(el.clientHeight);
      if (nextW <= 0 || nextH <= 0) return;
      setWorkspaceSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tocOpen]);

  // Track available reading width for fit-width scaling.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth || 900);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  const activeCrop = autoCrop ? cropBounds : FULL_HORIZONTAL_CROP;
  const cropWidthFrac = Math.max(0.52, activeCrop.right - activeCrop.left);

  const effectiveScale = useMemo(() => {
    if (!fitWidth) return manualScale;
    const usable = Math.max(280, containerWidth - 20);
    return clamp(usable / (baseSize.w * cropWidthFrac), 0.45, 2.8);
  }, [baseSize.w, containerWidth, cropWidthFrac, fitWidth, manualScale]);
  scaleRef.current = effectiveScale;

  const toggleAutoCrop = useCallback(() => {
    setAutoCrop((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AUTO_CROP_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  const handleMeasure = useCallback((pageNum: number, w: number, h: number) => {
    setPageSizes((prev) => {
      const cur = prev[pageNum];
      if (cur && Math.abs(cur.w - w) < 0.5 && Math.abs(cur.h - h) < 0.5) return prev;
      return { ...prev, [pageNum]: { w, h } };
    });
  }, []);

  // Scroll straight to initial saved position once page stack mounts.
  useEffect(() => {
    if (!doc || numPages === 0 || didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    const target = clamp(Math.max(1, initialPage), 1, numPages);
    const savedOffset = clamp(initialOffsetRatio, 0, 1);
    anchoredPageRef.current = target;
    anchoredOffsetRatioRef.current = savedOffset;
    if (target > 1 || savedOffset > 0.005) {
      requestAnimationFrame(() => scrollToPage(target, "auto", savedOffset));
    }
  }, [doc, initialOffsetRatio, initialPage, numPages, scrollToPage]);

  // Keep anchored reading line in view whenever scale changes.
  useEffect(() => {
    if (!doc || numPages === 0 || !didInitialScrollRef.current) {
      prevScaleRef.current = effectiveScale;
      return;
    }
    const prev = prevScaleRef.current;
    prevScaleRef.current = effectiveScale;
    if (prev === 0 || Math.abs(prev - effectiveScale) < 0.005) return;
    const keepPage = anchoredPageRef.current;
    const keepOffset = anchoredOffsetRatioRef.current;
    suppressScrollTrackUntilRef.current = performance.now() + 260;
    const scroller = scrollerRef.current;
    const slotEl =
      scroller?.querySelector<HTMLElement>(`[data-clip-page="${keepPage}"]`) ??
      scroller?.querySelector<HTMLElement>(`[data-page="${keepPage}"]`);
    if (scroller && slotEl) {
      const top = Math.max(0, slotEl.offsetTop - 12 + slotEl.offsetHeight * keepOffset);
      if (typeof scroller.scrollTo === "function") scroller.scrollTo({ top, behavior: "auto" });
      else scroller.scrollTop = top;
    }
  }, [doc, effectiveScale, numPages]);

  // Virtualize canvas rendering around viewport.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc || numPages === 0 || typeof IntersectionObserver === "undefined") {
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        setVisibleSet((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const el = entry.target as HTMLElement;
            const p = Number(el.dataset.clipPage ?? el.dataset.page);
            if (!Number.isInteger(p) || p < 1) continue;
            if (entry.isIntersecting) {
              if (!next.has(p)) {
                next.add(p);
                changed = true;
              }
            } else if (next.has(p)) {
              next.delete(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root: scroller, rootMargin: "900px 0px" },
    );
    const nodes = scroller.querySelectorAll<HTMLElement>(".mw-pdf-page-slot");
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [doc, numPages]);

  // Track active reading page while scrolling continuously.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc || numPages === 0) return;
    let raf = 0;
    const syncCurrent = () => {
      raf = 0;
      if (performance.now() < suppressScrollTrackUntilRef.current) return;
      const anchorY = scroller.scrollTop + Math.min(200, scroller.clientHeight * 0.28);
      const nodes = scroller.querySelectorAll<HTMLElement>(".mw-pdf-page-slot");
      let chosen = 1;
      let chosenOffset = 0;
      for (const n of nodes) {
        const top = n.offsetTop;
        const height = Math.max(1, n.offsetHeight);
        const bottom = top + height;
        if (top <= anchorY && bottom >= anchorY) {
          chosen = Number(n.dataset.clipPage ?? n.dataset.page) || 1;
          chosenOffset = clamp((scroller.scrollTop - (top - 12)) / height, 0, 1);
          break;
        }
        if (top <= anchorY) {
          chosen = Number(n.dataset.clipPage ?? n.dataset.page) || chosen;
          chosenOffset = 0;
        }
      }
      anchoredPageRef.current = chosen;
      anchoredOffsetRatioRef.current = chosenOffset;
      if (pageReportTimerRef.current !== null) window.clearTimeout(pageReportTimerRef.current);
      pageReportTimerRef.current = window.setTimeout(() => {
        pageReportTimerRef.current = null;
        reportProgress(chosen, chosenOffset, numPages);
      }, 250);
      setCurrentPage((prev) => {
        if (prev === chosen) return prev;
        setPageInput(String(chosen));
        return chosen;
      });
    };
    const flushProgress = () => {
      if (pageReportTimerRef.current !== null) {
        window.clearTimeout(pageReportTimerRef.current);
        pageReportTimerRef.current = null;
      }
      reportProgress(anchoredPageRef.current, anchoredOffsetRatioRef.current, numPages);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushProgress();
    };
    const onScroll = () => {
      hl.setHighlightPopover((prev) => (prev ? null : prev));
      if (!raf) raf = requestAnimationFrame(syncCurrent);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", flushProgress);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", flushProgress);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (raf) cancelAnimationFrame(raf);
      flushProgress();
    };
  }, [doc, hl.setHighlightPopover, numPages, reportProgress]);

  const zoomStep = useCallback((dir: 1 | -1) => {
    const cur = scaleRef.current;
    setFitWidth(false);
    if (dir === 1) {
      const next = ZOOM_STEPS.find((s) => s > cur + 0.02) ?? Math.min(3, cur + 0.25);
      setManualScale(next);
    } else {
      const next =
        [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.02) ?? Math.max(0.45, cur - 0.25);
      setManualScale(next);
    }
  }, []);

  const resetFitWidth = useCallback(() => setFitWidth(true), []);

  const toggleToc = useCallback(() => {
    tocManualRef.current = true;
    setTocOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TOC_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const sync = () => setAppIsDark(isAppDarkTheme());
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => mo.disconnect();
  }, []);

  const selectPaper = useCallback(
    (next: PaperMode) => {
      const appDefault: PaperMode = appIsDark ? "dark" : "original";
      const override = next === appDefault ? null : next;
      setPaperOverride(override);
      try {
        if (override === null) localStorage.removeItem(PAPER_STORAGE_KEY);
        else localStorage.setItem(PAPER_STORAGE_KEY, override);
      } catch {
        // Ignore storage errors.
      }
    },
    [appIsDark],
  );

  const toggleDarkPaper = useCallback(() => {
    selectPaper(paperMode === "dark" ? "original" : "dark");
  }, [paperMode, selectPaper]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setFitWidth(false);
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      setManualScale(clamp(scaleRef.current * factor, 0.45, 3));
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [doc]);

  const inkActions = useMemo(
    () => ({
      inkTool: ink.inkTool,
      setInkTool: ink.setInkTool,
      setInkPenWidth: ink.setInkPenWidth,
      setSpringEraser: ink.setSpringEraser,
      setSpringPan: ink.setSpringPan,
      setRulerMode: ink.setRulerMode,
      undoAnnotation: ink.undoAnnotation,
      redoAnnotation: ink.redoAnnotation,
      applyBookPreset: ink.applyBookPreset,
      toggleBookEraser: ink.toggleBookEraser,
      toggleBookEraserKind: ink.toggleBookEraserKind,
    }),
    [
      ink.applyBookPreset,
      ink.inkTool,
      ink.redoAnnotation,
      ink.setInkPenWidth,
      ink.setInkTool,
      ink.setRulerMode,
      ink.setSpringEraser,
      ink.setSpringPan,
      ink.toggleBookEraser,
      ink.toggleBookEraserKind,
      ink.undoAnnotation,
    ],
  );
  const hlKeyActions = useMemo(
    () => ({
      highlightPopover: hl.highlightPopover,
      highlightsCount: hl.highlights.length,
      setHighlightPopover: hl.setHighlightPopover,
      hasUndoHistory: hl.hasUndoHistory,
      undoHighlight: hl.undoHighlight,
    }),
    [
      hl.hasUndoHistory,
      hl.highlightPopover,
      hl.highlights.length,
      hl.setHighlightPopover,
      hl.undoHighlight,
    ],
  );

  // Keyboard navigation, zoom, and shared tablet shortcuts.
  useEffect(() => {
    const releaseModifiers = () => {
      eraserDownAtRef.current = null;
      inkActions.setSpringEraser(false);
      inkActions.setSpringPan(false);
      inkActions.setRulerMode(false);
      scratchRef.current?.setSpringEraser(false);
      scratchRef.current?.setSpringPan(false);
      scratchRef.current?.setRulerMode(false);
    };

    const routeToScratch = () => scratchOpen && (activeSurface === "scratch" || !annotateMode);

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const inkActive = annotateMode || scratchOpen;

      if (!inInput && !e.isComposing && inkActive && e.key === "Shift" && !e.repeat) {
        if (routeToScratch()) scratchRef.current?.setRulerMode(true);
        else inkActions.setRulerMode(true);
        return;
      }
      if (
        !inInput &&
        !isInteractiveTarget(target) &&
        !e.isComposing &&
        inkActive &&
        (e.code === "Space" || e.key === " ")
      ) {
        e.preventDefault();
        if (!e.repeat) {
          if (routeToScratch()) scratchRef.current?.setSpringPan(true);
          else inkActions.setSpringPan(true);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        toggleDarkPaper();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z") {
        if (!inInput && inkActive) {
          e.preventDefault();
          if (routeToScratch()) {
            if (e.shiftKey) scratchRef.current?.redo();
            else scratchRef.current?.undo();
          } else if (annotateMode) {
            if (e.shiftKey) inkActions.redoAnnotation();
            else inkActions.undoAnnotation();
          }
          return;
        }
        if (!inInput && !e.shiftKey && hlKeyActions.hasUndoHistory()) {
          e.preventDefault();
          hlKeyActions.undoHighlight();
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        pageInputRef.current?.focus();
        pageInputRef.current?.select();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomStep(1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault();
        zoomStep(-1);
        return;
      }
      if (
        !e.isComposing &&
        e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        (e.code === "KeyD" || e.key.toLowerCase() === "d")
      ) {
        e.preventDefault();
        setScratchOpen((prev) => {
          const next = !prev;
          if (next) {
            setActiveSurface("scratch");
            if (outline.length === 0 && hlKeyActions.highlightsCount === 0) setTocOpen(false);
          }
          return next;
        });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "0") {
        e.preventDefault();
        resetFitWidth();
        return;
      }
      if (inInput || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === "escape" && hlKeyActions.highlightPopover) {
        e.preventDefault();
        hlKeyActions.setHighlightPopover(null);
        return;
      }
      if (isInteractiveTarget(target)) return;
      if (key === "arrowleft" || key === "pageup") {
        e.preventDefault();
        scrollToPage(currentPage - 1, "smooth");
      } else if (key === "arrowright" || key === "pagedown") {
        e.preventDefault();
        scrollToPage(currentPage + 1, "smooth");
      } else if (key === "a") {
        e.preventDefault();
        hlKeyActions.setHighlightPopover(null);
        setAnnotateMode((prev) => {
          const next = !prev;
          if (next) setActiveSurface("pdf");
          return next;
        });
      } else if (key === "s") {
        e.preventDefault();
        setScratchOpen((prev) => {
          const next = !prev;
          if (next) {
            setActiveSurface("scratch");
            if (outline.length === 0 && hlKeyActions.highlightsCount === 0) setTocOpen(false);
          }
          return next;
        });
      } else if (inkActive && key === "l") {
        e.preventDefault();
        toggleOtdAutoLock();
      } else if (inkActive && (key === "1" || key === "2" || key === "3" || key === "4")) {
        e.preventDefault();
        if (routeToScratch()) scratchRef.current?.applyPreset(key);
        else inkActions.applyBookPreset(key);
      } else if (inkActive && key === "e") {
        e.preventDefault();
        if (!e.repeat) {
          eraserDownAtRef.current = performance.now();
          if (routeToScratch()) scratchRef.current?.setSpringEraser(true);
          else if (inkActions.inkTool !== "eraser") inkActions.setSpringEraser(true);
        }
      } else if (inkActive && key === "v") {
        e.preventDefault();
        if (routeToScratch()) scratchRef.current?.selectTool();
        else inkActions.setInkTool("select");
      } else if (inkActive && key === "x") {
        e.preventDefault();
        if (routeToScratch()) scratchRef.current?.toggleEraserKind();
        else inkActions.toggleBookEraserKind();
      } else if (inkActive && key === "[") {
        e.preventDefault();
        if (routeToScratch()) scratchRef.current?.adjustPenWidth(-0.5);
        else inkActions.setInkPenWidth((w) => Math.max(0.8, Math.round((w - 0.5) * 10) / 10));
      } else if (inkActive && key === "]") {
        e.preventDefault();
        if (routeToScratch()) scratchRef.current?.adjustPenWidth(0.5);
        else inkActions.setInkPenWidth((w) => Math.min(8, Math.round((w + 0.5) * 10) / 10));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const inkActive = annotateMode || scratchOpen;
      if (!inkActive) return;
      if (e.code === "Space" || e.key === " ") {
        inkActions.setSpringPan(false);
        scratchRef.current?.setSpringPan(false);
      } else if (e.key === "Shift") {
        inkActions.setRulerMode(false);
        scratchRef.current?.setRulerMode(false);
      } else if (e.key.toLowerCase() === "e") {
        inkActions.setSpringEraser(false);
        scratchRef.current?.setSpringEraser(false);
        if (
          eraserDownAtRef.current !== null &&
          performance.now() - eraserDownAtRef.current < ERASER_TAP_MS
        ) {
          if (routeToScratch()) scratchRef.current?.toggleEraser();
          else inkActions.toggleBookEraser();
        }
        eraserDownAtRef.current = null;
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (!routeToScratch()) return;
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (inInput) return;
      const imageBlob = extractImageBlobFromClipboardEvent(e);
      if (imageBlob) {
        e.preventDefault();
        scratchRef.current?.pasteImage(imageBlob);
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const html = e.clipboardData?.getData("text/html") ?? "";
      if (!text && !html) return;
      if (scratchRef.current?.pasteText(text, html)) {
        e.preventDefault();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("paste", onPaste);
    window.addEventListener("blur", releaseModifiers);
    return () => {
      releaseModifiers();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", releaseModifiers);
    };
  }, [
    activeSurface,
    annotateMode,
    currentPage,
    hlKeyActions,
    inkActions,
    outline.length,
    resetFitWidth,
    scratchOpen,
    scrollToPage,
    toggleDarkPaper,
    toggleOtdAutoLock,
    zoomStep,
  ]);

  const activeOutlineId = useMemo(() => {
    let best: OutlineItem | null = null;
    for (const item of outline) {
      if (item.page <= currentPage) best = item;
      else break;
    }
    return best?.id ?? null;
  }, [currentPage, outline]);

  const pageNumbers = useMemo(() => Array.from({ length: numPages }, (_, i) => i + 1), [numPages]);

  const validatePageInput = useCallback(
    (raw: string): number | null => {
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) return null;
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isInteger(parsed) || parsed < 1) return null;
      if (numPages > 0 && parsed > numPages) return null;
      return parsed;
    },
    [numPages],
  );

  const handleSubmitPage = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = validatePageInput(pageInput);
    if (parsed !== null) {
      setPageInputInvalid(false);
      scrollToPage(parsed, "auto");
    } else {
      setPageInputInvalid(true);
      pageInputRef.current?.focus();
    }
  };

  const openClipFromPopover = () => {
    const pop = hl.highlightPopover;
    if (!pop) return;
    setClipDraft({
      bookTitle: title,
      bookKey: effectiveBookKey,
      page: pop.page,
      text: pop.text,
      rects: pop.rects,
    });
    hl.setHighlightPopover(null);
    window.getSelection?.()?.removeAllRanges();
  };

  const copyAnchorFromPopover = () => {
    const pop = hl.highlightPopover;
    if (!pop) return;
    const anchor = formatPdfAnchor(title, pop.page, pop.text);
    void navigator.clipboard?.writeText(anchor).catch(() => {});
    hl.setHighlightPopover(null);
    window.getSelection?.()?.removeAllRanges();
  };

  return (
    <section
      className="mw-books mw-books-reader"
      aria-label="PDF 阅读器"
      data-testid="books-reader"
      data-paper={paperMode}
    >
      <header className="mw-books-reader-bar">
        <div className="mw-pdf-bar-group">
          <button
            type="button"
            className="mw-books-btn"
            onClick={() => {
              reportProgress(anchoredPageRef.current, anchoredOffsetRatioRef.current, numPages);
              onBack();
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>书架</span>
          </button>
          <button
            ref={tocBtnRef}
            type="button"
            className={`mw-books-btn ${tocOpen ? "is-active" : ""}`}
            aria-pressed={tocOpen}
            onClick={toggleToc}
            title={tocOpen ? "收起目录与标记" : "展开目录与标记"}
          >
            <List size={14} aria-hidden="true" />
            <span>目录</span>
          </button>
        </div>

        <h1 className="mw-books-reader-title" title={title}>
          {title}
        </h1>

        <div className="mw-pdf-bar-group">
          <button
            type="button"
            className="mw-books-btn is-icon"
            aria-label="上一页"
            title="上一页（←）"
            disabled={currentPage <= 1 || numPages === 0}
            onClick={() => scrollToPage(currentPage - 1, "smooth")}
          >
            <ChevronLeft size={15} />
          </button>
          <form className="mw-books-page-form" noValidate onSubmit={handleSubmitPage}>
            <label htmlFor={pageInputId} className="wb-sr-only">
              页码
            </label>
            <input
              ref={pageInputRef}
              id={pageInputId}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="go"
              className="mw-books-page-input"
              aria-describedby={pageTotalId}
              aria-invalid={pageInputInvalid || undefined}
              value={pageInput}
              onChange={(e) => {
                const next = e.target.value;
                setPageInput(next);
                if (pageInputInvalid && validatePageInput(next) !== null) {
                  setPageInputInvalid(false);
                }
              }}
              onBlur={() => {
                if (!pageInput.trim()) {
                  setPageInput(String(currentPage));
                  setPageInputInvalid(false);
                  return;
                }
                const parsed = validatePageInput(pageInput);
                if (parsed !== null) {
                  setPageInputInvalid(false);
                  if (parsed !== currentPage) scrollToPage(parsed, "auto");
                } else {
                  setPageInputInvalid(true);
                }
              }}
            />
            <span id={pageTotalId} className="mw-pdf-total">
              / {numPages || "–"}
            </span>
          </form>
          <button
            type="button"
            className="mw-books-btn is-icon"
            aria-label="下一页"
            title="下一页（→）"
            disabled={numPages === 0 || currentPage >= numPages}
            onClick={() => scrollToPage(currentPage + 1, "smooth")}
          >
            <ChevronRight size={15} />
          </button>
        </div>

        <div className="mw-pdf-bar-group mw-pdf-zoom-group">
          <button
            type="button"
            className="mw-books-btn is-icon"
            aria-label="缩小"
            title="缩小（⌘−）"
            onClick={() => zoomStep(-1)}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="mw-pdf-zoom-readout"
            title="适应宽度（⌘0）"
            aria-label={`适应宽度（当前 ${Math.round(effectiveScale * 100)}%）`}
            onClick={resetFitWidth}
          >
            {Math.round(effectiveScale * 100)}%
          </button>
          <button
            type="button"
            className="mw-books-btn is-icon"
            aria-label="放大"
            title="放大（⌘+）"
            onClick={() => zoomStep(1)}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className={`mw-books-btn is-icon ${fitWidth ? "is-active" : ""}`}
            aria-label="适应宽度"
            aria-pressed={fitWidth}
            title="适应宽度（⌘0）"
            onClick={resetFitWidth}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className={`mw-books-btn is-icon ${autoCrop ? "is-active" : ""}`}
            aria-label="自动裁边"
            aria-pressed={autoCrop}
            title={autoCrop ? "关闭自动裁边" : "开启自动裁边"}
            onClick={toggleAutoCrop}
          >
            <Crop size={13} />
          </button>
          <button
            type="button"
            className={`mw-books-btn is-icon ${returnSpot?.page === currentPage ? "is-active" : ""}`}
            aria-label="记住当前位置"
            title={returnSpot ? `已记下第 ${returnSpot.page} 页（更新为当前位置）` : "记住当前位置"}
            disabled={numPages === 0}
            onClick={() => {
              const spot = {
                page: anchoredPageRef.current,
                offsetRatio: anchoredOffsetRatioRef.current,
              };
              setReturnSpot(spot);
              reportProgress(spot.page, spot.offsetRatio, numPages);
            }}
          >
            <Bookmark size={13} />
          </button>
        </div>

        <div className="mw-pdf-bar-group">
          <button
            type="button"
            className={`mw-books-btn ${annotateMode ? "is-active" : ""}`}
            aria-pressed={annotateMode}
            onClick={() => {
              hl.setHighlightPopover(null);
              setAnnotateMode((prev) => {
                const next = !prev;
                if (next) setActiveSurface("pdf");
                return next;
              });
            }}
            title="页内批注（A）"
          >
            <PenTool size={13} aria-hidden="true" />
            <span>批注</span>
          </button>
          <button
            ref={scratchBtnRef}
            type="button"
            className={`mw-books-btn ${scratchOpen ? "is-active" : ""}`}
            aria-pressed={scratchOpen}
            onClick={() => {
              setScratchOpen((prev) => {
                const next = !prev;
                if (next) {
                  setActiveSurface("scratch");
                  if (outline.length === 0 && hl.highlights.length === 0) setTocOpen(false);
                } else {
                  setActiveSurface("pdf");
                }
                return next;
              });
            }}
            title="草稿纸（⌥D / S）"
          >
            <Grid3x3 size={13} aria-hidden="true" />
            <span>草稿</span>
          </button>
          <button
            type="button"
            className={`mw-books-btn ${paperMode === "dark" ? "is-active" : ""}`}
            aria-pressed={paperMode === "dark"}
            onClick={toggleDarkPaper}
            title="深色纸面（⌘⇧D）"
          >
            <Moon size={13} aria-hidden="true" />
            <span>深色</span>
          </button>
          <button
            type="button"
            className="mw-books-btn is-icon"
            onClick={onPickLocal}
            title="打开本地 PDF"
            aria-label="打开本地 PDF"
          >
            <FolderOpen size={14} />
          </button>
          <a
            className="mw-books-btn is-icon"
            href={`${url}#page=${currentPage}`}
            target="_blank"
            rel="noreferrer"
            title="在新窗口打开 PDF"
            aria-label="在新窗口打开 PDF"
          >
            <ExternalLink size={14} />
          </a>
        </div>
      </header>

      {annotateMode ? (
        <div className="mw-pdf-ink-bar" role="toolbar" aria-label="批注工具">
          <div className="mw-pdf-bar-group">
            <button
              type="button"
              className={`mw-books-btn is-compact ${ink.inkTool === "pen" ? "is-active" : ""}`}
              aria-pressed={ink.inkTool === "pen"}
              onClick={ink.selectPenTool}
            >
              <PenTool size={13} aria-hidden="true" />
              <span>钢笔</span>
            </button>
            <button
              type="button"
              className={`mw-books-btn is-compact ${ink.inkTool === "highlighter" ? "is-active" : ""}`}
              aria-pressed={ink.inkTool === "highlighter"}
              onClick={() => ink.applyBookPreset("4")}
              title="荧光笔（4）"
            >
              <Highlighter size={13} aria-hidden="true" />
              <span>荧光笔</span>
            </button>
            <button
              type="button"
              className={`mw-books-btn is-compact ${ink.inkTool === "eraser" ? "is-active" : ""}`}
              aria-pressed={ink.inkTool === "eraser"}
              onClick={ink.toggleBookEraser}
              title={
                ink.inkEraserKind === "eraser-split"
                  ? "局部橡皮（E 启用，X 切整笔）"
                  : "整笔橡皮（E 启用，X 切局部）"
              }
            >
              {ink.inkEraserKind === "eraser-split" ? (
                <Scissors size={13} aria-hidden="true" />
              ) : (
                <Eraser size={13} aria-hidden="true" />
              )}
              <span>{ink.inkEraserKind === "eraser-split" ? "局部橡皮" : "橡皮"}</span>
            </button>
            <button
              type="button"
              className={`mw-books-btn is-compact ${ink.inkTool === "select" ? "is-active" : ""}`}
              aria-pressed={ink.inkTool === "select"}
              onClick={() => ink.setInkTool("select")}
              title="框选（V）"
            >
              <BoxSelect size={13} aria-hidden="true" />
              <span>框选</span>
            </button>
            {ink.springPan ? (
              <span className="mw-pdf-mod-pill">抓手平移</span>
            ) : ink.springEraser ? (
              <span className="mw-pdf-mod-pill">临时橡皮</span>
            ) : ink.rulerMode ? (
              <span className="mw-pdf-mod-pill">直线标尺</span>
            ) : null}
          </div>

          <span className="mw-pdf-color-group" role="group" aria-label="批注笔色">
            {ANNOTATION_COLORS.map((c, idx) => {
              const selected = ink.inkTool === "pen" && ink.inkColor === c.role;
              return (
                <button
                  key={c.role}
                  type="button"
                  className={`mw-pdf-color-dot ${selected ? "is-active" : ""}`}
                  aria-label={c.label}
                  aria-pressed={selected}
                  title={`${c.label}（${idx + 1}）`}
                  onClick={() => ink.applyBookPreset(String(idx + 1) as "1" | "2" | "3")}
                >
                  <span style={{ background: inkTheme === "dark" ? c.dark : c.light }} />
                </button>
              );
            })}
          </span>

          <div className="mw-pdf-bar-group">
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="撤销批注"
              title="撤销（⌘Z）"
              disabled={!ink.canUndoInk}
              onClick={() => ink.undoAnnotation()}
            >
              <Undo2 size={13} />
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="重做批注"
              title="重做（⌘⇧Z）"
              disabled={!ink.canRedoInk}
              onClick={() => ink.redoAnnotation()}
            >
              <Redo2 size={13} />
            </button>
            <button
              type="button"
              className="mw-books-btn is-compact"
              aria-label="清空本页批注"
              title="清空本页批注（⌘Z 可撤销）"
              disabled={(ink.annotations[currentPage]?.length ?? 0) === 0}
              onClick={ink.clearCurrentPageAnnotations}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>清空本页</span>
            </button>
            <button
              type="button"
              className={`mw-books-btn is-compact ${tabletPrefs.otdAutoLock || tabletLock.locked ? "is-active" : ""}`}
              aria-pressed={tabletPrefs.otdAutoLock}
              onClick={toggleOtdAutoLock}
              title={
                tabletLock.syncError ??
                (tabletLock.locked
                  ? "已锁定数位板区域（L 关闭）"
                  : tabletLock.available
                    ? "锁定数位板区域到当前画布（L）"
                    : tabletPrefs.otdAutoLock
                      ? "未检测到数位板，连接后自动锁定（L 关闭）"
                      : "未检测到数位板，开启后连接即自动锁定（L）")
              }
            >
              {tabletLock.locked ? (
                <span className="mw-pdf-otd-dot" aria-hidden="true" />
              ) : tabletPrefs.otdAutoLock && (!tabletLock.available || tabletLock.syncError) ? (
                <span className="mw-pdf-otd-dot is-warn" aria-hidden="true" />
              ) : null}
              <span>{tabletLock.locked ? "已锁定" : "锁数位板"}</span>
            </button>
          </div>
        </div>
      ) : null}

      <div ref={bodyRef} className={`mw-pdf-body ${annotateMode ? "is-drawing" : ""}`}>
        {tocOpen ? (
          <aside
            ref={tocPanelRef}
            className="mw-pdf-toc"
            role={isNarrowReader ? "dialog" : undefined}
            aria-modal={isNarrowReader ? true : undefined}
            tabIndex={isNarrowReader ? -1 : undefined}
            aria-label={sidebarTab === "toc" ? "目录" : "标记"}
          >
            <div
              ref={sideTabsRef}
              className="mw-pdf-side-tabs"
              role="tablist"
              aria-label="目录与标记"
              onKeyDown={(e) =>
                handleHorizontalRovingKeyDown(e, sideTabsRef.current, '[role="tab"]', (idx) => {
                  setSidebarTab(idx === 0 ? "toc" : "highlights");
                })
              }
            >
              <button
                id={tocTabId}
                type="button"
                role="tab"
                tabIndex={sidebarTab === "toc" ? 0 : -1}
                className={`mw-pdf-side-tab ${sidebarTab === "toc" ? "is-active" : ""}`}
                aria-selected={sidebarTab === "toc"}
                aria-controls={sidePanelId}
                onClick={() => setSidebarTab("toc")}
              >
                目录
              </button>
              <button
                id={hlTabId}
                type="button"
                role="tab"
                tabIndex={sidebarTab === "highlights" ? 0 : -1}
                className={`mw-pdf-side-tab ${sidebarTab === "highlights" ? "is-active" : ""}`}
                aria-selected={sidebarTab === "highlights"}
                aria-controls={sidePanelId}
                onClick={() => setSidebarTab("highlights")}
              >
                标记{hl.highlights.length > 0 ? ` ${hl.highlights.length}` : ""}
              </button>
            </div>
            <div
              id={sidePanelId}
              role="tabpanel"
              aria-labelledby={sidebarTab === "toc" ? tocTabId : hlTabId}
            >
              {sidebarTab === "toc" ? (
                outline.length === 0 ? (
                  <p className="mw-pdf-toc-empty">
                    {loading ? "正在加载目录…" : "此 PDF 暂无目录"}
                  </p>
                ) : (
                  <div className="mw-pdf-toc-list">
                    {outline.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`mw-pdf-toc-item ${item.id === activeOutlineId ? "is-active" : ""}`}
                        style={{ paddingLeft: `${12 + Math.min(item.depth, 4) * 14}px` }}
                        onClick={() => scrollToPage(item.page, "auto")}
                        title={item.title}
                      >
                        <span className="mw-pdf-toc-title">{item.title}</span>
                        <span className="mw-pdf-toc-page">{item.page}</span>
                      </button>
                    ))}
                  </div>
                )
              ) : hl.highlights.length === 0 ? (
                <p className="mw-pdf-toc-empty">暂无标记</p>
              ) : (
                <div className="mw-pdf-toc-list" data-testid="pdf-highlights-list">
                  {hl.highlights.map((item) => {
                    const spec = PDF_HIGHLIGHT_COLOR_MAP[item.color];
                    const isActive =
                      hl.highlightPopover?.kind === "edit" &&
                      hl.highlightPopover.highlightId === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`mw-pdf-hl-item ${isActive ? "is-active" : ""}`}
                      >
                        <button
                          type="button"
                          className="mw-pdf-hl-jump"
                          onClick={() => hl.jumpToHighlight(item)}
                          title={item.text || "框选标记"}
                        >
                          <span
                            className="mw-pdf-hl-dot"
                            style={{ background: spec.dot }}
                            aria-hidden="true"
                          />
                          <span className="mw-pdf-hl-snippet">{item.text || "框选标记"}</span>
                          <span className="mw-pdf-toc-page">第 {item.page} 页</span>
                        </button>
                        <button
                          type="button"
                          className="mw-pdf-hl-del"
                          aria-label="删除标记"
                          title="删除标记"
                          onClick={() => hl.handleDeleteHighlight(item.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        ) : null}

        <div ref={workspaceRef} className="mw-pdf-workspace">
          <div
            ref={stageRef}
            className="mw-pdf-stage"
            inert={Boolean(isNarrowReader && (tocOpen || scratchOpen))}
          >
            <div
              ref={scrollerRef}
              className="mw-pdf-scroller"
              onPointerDown={hl.handleScrollerPointerDown}
              onPointerMove={hl.handleScrollerPointerMove}
              onPointerUp={hl.handleScrollerPointerUp}
              onPointerCancel={hl.handleScrollerPointerCancel}
              onDoubleClick={hl.handleScrollerDoubleClick}
            >
              {loading ? (
                <p className="mw-books-empty">正在加载 PDF…</p>
              ) : error ? (
                <div className="mw-books-empty" role="alert">
                  <p>{error}</p>
                  <a
                    className="mw-books-btn"
                    href={`${url}#page=${currentPage}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    在新窗口打开 PDF
                  </a>
                </div>
              ) : doc ? (
                <div className="mw-pdf-pages">
                  {pageNumbers.map((pageNum) => {
                    const sz = pageSizes[pageNum] ?? baseSize;
                    const pageW = sz.w * effectiveScale;
                    const pageH = sz.h * effectiveScale;
                    const visibleW = Math.round(pageW * cropWidthFrac);
                    const cropOffsetPx = Math.round(pageW * activeCrop.left);
                    return (
                      <div
                        key={pageNum}
                        className="mw-pdf-page-slot"
                        data-clip-page={pageNum}
                        style={{
                          width: `${visibleW}px`,
                          height: `${Math.round(pageH)}px`,
                        }}
                      >
                        <div className="mw-pdf-page-clip">
                          <div
                            className="mw-pdf-page-wrap"
                            data-page={pageNum}
                            style={{
                              width: `${Math.round(pageW)}px`,
                              height: `${Math.round(pageH)}px`,
                              left: cropOffsetPx > 0 ? `-${cropOffsetPx}px` : undefined,
                            }}
                          >
                            <PdfPageCanvas
                              doc={doc}
                              pageNumber={pageNum}
                              width={pageW}
                              height={pageH}
                              scale={effectiveScale}
                              active={visibleSet.has(pageNum)}
                              onMeasure={handleMeasure}
                            />
                            <PdfHighlightOverlay
                              highlights={hl.highlightsByPage.get(pageNum) ?? []}
                              selectedHighlightId={
                                hl.highlightPopover?.kind === "edit"
                                  ? hl.highlightPopover.highlightId
                                  : null
                              }
                              pulsingHighlightId={hl.pulsingHighlightId}
                              previewRect={
                                hl.areaPreview?.page === pageNum ? hl.areaPreview.rect : null
                              }
                              activeColor={hl.highlightColor}
                              isDarkPaper={paperMode === "dark"}
                            />
                            <PdfInkOverlay
                              pageNumber={pageNum}
                              width={pageW}
                              height={pageH}
                              scale={effectiveScale}
                              active={visibleSet.has(pageNum)}
                              enabled={annotateMode}
                              tool={ink.inkTool}
                              eraserKind={ink.inkEraserKind}
                              color={ink.inkColor}
                              penWidth={ink.inkPenWidth}
                              penOnlyMode={tabletPrefs.penOnlyMode}
                              barrelAction={tabletPrefs.barrelAction}
                              stabilizer={tabletPrefs.stabilizer}
                              springEraser={ink.springEraser}
                              springPan={ink.springPan}
                              rulerMode={ink.rulerMode}
                              theme={inkTheme}
                              strokes={ink.annotations[pageNum] ?? []}
                              onCommitStroke={ink.handleCommitStroke}
                              onReplaceStrokes={ink.handleReplaceStrokes}
                              onSecondaryBarrel={bookBarrel.handleSecondaryBarrel}
                              onInteract={() => setActiveSurface("pdf")}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {hl.highlightPopover ? (
              <div
                ref={highlightPopoverRef}
                tabIndex={-1}
                className={`mw-pdf-hl-popover ${hl.highlightPopover.placement === "below" ? "is-below" : ""}`}
                style={{
                  left: `${Math.round(hl.highlightPopover.anchorX)}px`,
                  top: `${Math.round(hl.highlightPopover.anchorY)}px`,
                }}
                role="toolbar"
                aria-label={hl.highlightPopover.kind === "create" ? "添加标记" : "编辑标记"}
                data-testid="pdf-highlight-popover"
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
              >
                {PDF_HIGHLIGHT_COLORS.map((c) => {
                  const isSelected =
                    hl.highlightPopover?.kind === "edit" && hl.highlightPopover.color === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`mw-pdf-color-dot ${isSelected ? "is-active" : ""}`}
                      aria-label={c.label}
                      aria-pressed={hl.highlightPopover?.kind === "edit" ? isSelected : undefined}
                      title={c.label}
                      onClick={() => {
                        const pop = hl.highlightPopover;
                        if (!pop) return;
                        if (pop.kind === "create") {
                          hl.selectHighlightColor(c.id);
                          hl.addHighlight(pop.page, "text", pop.rects, c.id, pop.text);
                          hl.setHighlightPopover(null);
                          window.getSelection?.()?.removeAllRanges();
                        } else {
                          hl.handleRecolorHighlight(pop.highlightId, c.id);
                        }
                      }}
                    >
                      <span style={{ background: c.dot }} />
                    </button>
                  );
                })}
                <span className="mw-pdf-hl-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="mw-pdf-hl-pop-action"
                  aria-label="制卡"
                  title="制卡到题库"
                  onClick={openClipFromPopover}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>制卡</span>
                </button>
                <button
                  type="button"
                  className="mw-pdf-hl-pop-del"
                  aria-label="复制页码锚点"
                  title="复制页码锚点"
                  onClick={copyAnchorFromPopover}
                >
                  <Copy size={13} aria-hidden="true" />
                </button>
                {hl.highlightPopover.kind === "edit" ? (
                  <>
                    <span className="mw-pdf-hl-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="mw-pdf-hl-pop-del"
                      aria-label="删除标记"
                      title="删除标记"
                      onClick={() => {
                        if (hl.highlightPopover?.kind === "edit") {
                          hl.handleDeleteHighlight(hl.highlightPopover.highlightId);
                        }
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}

            {bookBarrel.radialMenu ? (
              <BookRadialPalette
                x={bookBarrel.radialMenu.x}
                y={bookBarrel.radialMenu.y}
                mode={bookBarrel.radialMenu.mode}
                hoveredIndex={bookBarrel.radialMenu.hoveredIndex}
                theme={inkTheme}
                activeTool={ink.inkTool}
                activeColor={ink.inkColor}
                canUndo={ink.canUndoInk}
                canRedo={ink.canRedoInk}
                allowAddPage
                addPageLabel="打开草稿纸"
                onHoverChange={bookBarrel.setHoveredIndex}
                onSelect={handleBookRadialAction}
                onClose={bookBarrel.close}
              />
            ) : null}

            {returnSpot && Math.abs(currentPage - returnSpot.page) >= 2 ? (
              <button
                type="button"
                className="mw-pdf-return-pill"
                data-testid="pdf-return-spot"
                onClick={() => scrollToPage(returnSpot.page, "auto", returnSpot.offsetRatio)}
              >
                <Bookmark size={12} aria-hidden="true" />
                <span>回到第 {returnSpot.page} 页</span>
              </button>
            ) : null}
          </div>

          {scratchOpen ? (
            <PdfScratchpad
              ref={scratchRef}
              bookKey={effectiveBookKey}
              theme={inkTheme}
              prefs={tabletPrefs}
              expanded={scratchExpanded}
              layout={scratchpadLayout}
              surfaceRef={scratchSurfaceRef}
              tabletLocked={tabletLock.locked}
              tabletLockError={tabletLock.syncError}
              tabletAvailable={tabletLock.available}
              tabletName={tabletLock.status?.tablet ?? null}
              onToggleTabletLock={toggleOtdAutoLock}
              onCycleRotation={cycleRotation}
              onToggleExpand={() => setScratchExpanded((prev) => !prev)}
              onClose={() => {
                setScratchOpen(false);
                setActiveSurface("pdf");
                window.requestAnimationFrame(() => restoreFocus(scratchBtnRef.current));
              }}
              onInteract={() => setActiveSurface("scratch")}
            />
          ) : null}
        </div>
      </div>

      <PdfClipToCardModal
        clip={clipDraft}
        scrollerRef={scrollerRef}
        onClose={() => setClipDraft(null)}
      />
    </section>
  );
};
