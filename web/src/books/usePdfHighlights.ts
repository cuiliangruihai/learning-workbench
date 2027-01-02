import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createHighlightId,
  hitTestHighlights,
  loadPdfHighlights,
  mergeHighlightRects,
  savePdfHighlights,
  sortHighlights,
  type PdfHighlight,
  type PdfHighlightColor,
  type PdfHighlightRect,
} from "./pdfHighlightStore";

export type HighlightPopover =
  | {
      kind: "create";
      page: number;
      rects: PdfHighlightRect[];
      text: string;
      anchorX: number;
      anchorY: number;
      placement: "above" | "below";
    }
  | {
      kind: "edit";
      highlightId: string;
      page: number;
      color: PdfHighlightColor;
      rects: PdfHighlightRect[];
      text: string;
      anchorX: number;
      anchorY: number;
      placement: "above" | "below";
    };

const HIGHLIGHT_COLOR_KEY = "myworld:pdf-hl-color:v1";
const MAX_HIGHLIGHT_HISTORY = 60;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function loadHighlightColor(): PdfHighlightColor {
  try {
    const val = localStorage.getItem(HIGHLIGHT_COLOR_KEY);
    if (val === "yellow" || val === "green" || val === "blue" || val === "pink") return val;
  } catch {
    // Ignore storage errors.
  }
  return "yellow";
}

export interface UsePdfHighlightsOptions {
  bookKey: string;
  annotateMode: boolean;
  stageRef: React.RefObject<HTMLDivElement | null>;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  scrollToPage: (page: number, behavior?: ScrollBehavior, offsetRatio?: number) => void;
}

export function usePdfHighlights({
  bookKey,
  annotateMode,
  stageRef,
  scrollerRef,
  scrollToPage,
}: UsePdfHighlightsOptions) {
  const [highlightColor, setHighlightColor] = useState<PdfHighlightColor>(loadHighlightColor);
  const [highlights, setHighlights] = useState<PdfHighlight[]>([]);
  const [highlightPopover, setHighlightPopover] = useState<HighlightPopover | null>(null);
  const [areaPreview, setAreaPreview] = useState<{
    page: number;
    rect: PdfHighlightRect;
  } | null>(null);
  const [pulsingHighlightId, setPulsingHighlightId] = useState<string | null>(null);

  const highlightsRef = useRef<PdfHighlight[]>(highlights);
  highlightsRef.current = highlights;
  const hlUndoRef = useRef<PdfHighlight[][]>([]);
  const hlPulseTimerRef = useRef<number | null>(null);
  const hlSelectTimerRef = useRef<number | null>(null);
  const areaDragRef = useRef<{
    pointerId: number;
    pageNum: number;
    pageEl: HTMLElement;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    active: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    hlUndoRef.current = [];
    setHighlightPopover(null);
    setAreaPreview(null);
    areaDragRef.current = null;
    setHighlights([]);

    void loadPdfHighlights(bookKey).then((saved) => {
      if (!cancelled) setHighlights(saved);
    });

    return () => {
      cancelled = true;
      if (hlPulseTimerRef.current !== null) window.clearTimeout(hlPulseTimerRef.current);
      if (hlSelectTimerRef.current !== null) window.clearTimeout(hlSelectTimerRef.current);
    };
  }, [bookKey]);

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, PdfHighlight[]>();
    for (const item of highlights) {
      const list = map.get(item.page);
      if (list) list.push(item);
      else map.set(item.page, [item]);
    }
    return map;
  }, [highlights]);

  const commitHighlights = useCallback(
    (next: PdfHighlight[]) => {
      const sorted = sortHighlights(next);
      hlUndoRef.current.push(highlightsRef.current);
      if (hlUndoRef.current.length > MAX_HIGHLIGHT_HISTORY) hlUndoRef.current.shift();
      highlightsRef.current = sorted;
      setHighlights(sorted);
      void savePdfHighlights(bookKey, sorted);
    },
    [bookKey],
  );

  const undoHighlight = useCallback((): boolean => {
    const prev = hlUndoRef.current.pop();
    if (!prev) return false;
    highlightsRef.current = prev;
    setHighlights(prev);
    setHighlightPopover(null);
    void savePdfHighlights(bookKey, prev);
    return true;
  }, [bookKey]);

  const hasUndoHistory = useCallback(() => hlUndoRef.current.length > 0, []);

  const selectHighlightColor = useCallback((color: PdfHighlightColor) => {
    setHighlightColor(color);
    try {
      localStorage.setItem(HIGHLIGHT_COLOR_KEY, color);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const addHighlight = useCallback(
    (
      page: number,
      kind: PdfHighlight["kind"],
      rects: readonly PdfHighlightRect[],
      color: PdfHighlightColor,
      text = "",
    ) => {
      const merged = mergeHighlightRects(rects);
      if (merged.length === 0) return;
      const item: PdfHighlight = {
        id: createHighlightId(),
        page,
        kind,
        color,
        rects: merged,
        text: text.trim().replace(/\s+/g, " "),
        createdAt: Date.now(),
      };
      commitHighlights([...highlightsRef.current, item]);
    },
    [commitHighlights],
  );

  const handleRecolorHighlight = useCallback(
    (highlightId: string, color: PdfHighlightColor) => {
      selectHighlightColor(color);
      const next = highlightsRef.current.map((h) => (h.id === highlightId ? { ...h, color } : h));
      commitHighlights(next);
      setHighlightPopover((prev) =>
        prev && prev.kind === "edit" && prev.highlightId === highlightId
          ? { ...prev, color }
          : prev,
      );
    },
    [commitHighlights, selectHighlightColor],
  );

  const handleDeleteHighlight = useCallback(
    (highlightId: string) => {
      const next = highlightsRef.current.filter((h) => h.id !== highlightId);
      if (next.length === highlightsRef.current.length) return;
      commitHighlights(next);
      setHighlightPopover((prev) =>
        prev && prev.kind === "edit" && prev.highlightId === highlightId ? null : prev,
      );
    },
    [commitHighlights],
  );

  const computePopoverAnchor = useCallback(
    (targetLeft: number, targetRight: number, targetTop: number, targetBottom: number) => {
      const stageRect = stageRef.current?.getBoundingClientRect();
      if (!stageRect) {
        return { anchorX: 120, anchorY: 56, placement: "above" as const };
      }
      const centerX = (targetLeft + targetRight) / 2 - stageRect.left;
      const anchorX = clamp(centerX, 112, Math.max(112, stageRect.width - 112));
      const topOffset = targetTop - stageRect.top - 10;
      if (topOffset < 48) {
        return {
          anchorX,
          anchorY: clamp(
            targetBottom - stageRect.top + 10,
            12,
            Math.max(12, stageRect.height - 48),
          ),
          placement: "below" as const,
        };
      }
      return { anchorX, anchorY: topOffset, placement: "above" as const };
    },
    [stageRef],
  );

  const handleScrollerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (annotateMode || e.button !== 0 || e.pointerType === "touch") return;
      if ((e.target as HTMLElement | null)?.closest(".mw-pdf-hl-popover")) return;
      const pageEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(".mw-pdf-page-wrap");
      if (!pageEl) return;
      const pageNum = Number(pageEl.dataset.page);
      if (!pageNum) return;
      const hasText = pageEl.querySelector(".textLayer span") !== null;
      if (hasText && !e.altKey) return;
      const pageRect = pageEl.getBoundingClientRect();
      if (pageRect.width <= 0 || pageRect.height <= 0) return;
      const nx = clamp((e.clientX - pageRect.left) / pageRect.width, 0, 1);
      const ny = clamp((e.clientY - pageRect.top) / pageRect.height, 0, 1);
      areaDragRef.current = {
        pointerId: e.pointerId,
        pageNum,
        pageEl,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startX: nx,
        startY: ny,
        curX: nx,
        curY: ny,
        active: false,
      };
    },
    [annotateMode],
  );

  const handleScrollerPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = areaDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
    if (!drag.active) {
      if (dist < 6) return;
      drag.active = true;
      setHighlightPopover(null);
      window.getSelection?.()?.removeAllRanges();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore synthetic pointers in tests.
      }
    }
    e.preventDefault();
    const pageRect = drag.pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) return;
    drag.curX = clamp((e.clientX - pageRect.left) / pageRect.width, 0, 1);
    drag.curY = clamp((e.clientY - pageRect.top) / pageRect.height, 0, 1);
    setAreaPreview({
      page: drag.pageNum,
      rect: {
        x: Math.min(drag.startX, drag.curX),
        y: Math.min(drag.startY, drag.curY),
        w: Math.abs(drag.curX - drag.startX),
        h: Math.abs(drag.curY - drag.startY),
      },
    });
  }, []);

  const handleScrollerPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = areaDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    areaDragRef.current = null;
    setAreaPreview(null);
  }, []);

  const handleScrollerPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (annotateMode || e.button !== 0) return;
      const drag = areaDragRef.current;
      if (drag && drag.pointerId === e.pointerId) {
        areaDragRef.current = null;
        setAreaPreview(null);
        if (drag.active) {
          const rect = {
            x: Math.min(drag.startX, drag.curX),
            y: Math.min(drag.startY, drag.curY),
            w: Math.abs(drag.curX - drag.startX),
            h: Math.abs(drag.curY - drag.startY),
          };
          if (rect.w >= 0.008 && rect.h >= 0.008) {
            addHighlight(drag.pageNum, "area", [rect], highlightColor, "");
          }
          return;
        }
      }
      if ((e.target as HTMLElement | null)?.closest(".mw-pdf-hl-popover")) return;
      const clientX = e.clientX;
      const clientY = e.clientY;
      const targetEl = e.target as HTMLElement | null;
      if (hlSelectTimerRef.current !== null) window.clearTimeout(hlSelectTimerRef.current);
      hlSelectTimerRef.current = window.setTimeout(() => {
        hlSelectTimerRef.current = null;
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
          const text = sel.toString().trim();
          const range = sel.getRangeAt(0);
          const startEl =
            range.startContainer instanceof Element
              ? range.startContainer
              : range.startContainer.parentElement;
          const pageEl = startEl?.closest<HTMLElement>(".mw-pdf-page-wrap");
          if (text && pageEl && scrollerRef.current?.contains(pageEl)) {
            const pageNum = Number(pageEl.dataset.page);
            const pageRect = pageEl.getBoundingClientRect();
            if (pageNum > 0 && pageRect.width > 0 && pageRect.height > 0) {
              const clientRects = Array.from(range.getClientRects?.() ?? []);
              const fallback = range.getBoundingClientRect?.();
              const sourceRects = clientRects.length > 0 ? clientRects : fallback ? [fallback] : [];
              const normRects: PdfHighlightRect[] = [];
              let minL = Infinity;
              let maxR = -Infinity;
              let minT = Infinity;
              let maxB = -Infinity;
              for (const r of sourceRects) {
                if (r.width <= 0.5 || r.height <= 0.5) continue;
                const left = Math.max(r.left, pageRect.left);
                const right = Math.min(r.right, pageRect.right);
                const top = Math.max(r.top, pageRect.top);
                const bottom = Math.min(r.bottom, pageRect.bottom);
                if (right - left <= 0.5 || bottom - top <= 0.5) continue;
                normRects.push({
                  x: (left - pageRect.left) / pageRect.width,
                  y: (top - pageRect.top) / pageRect.height,
                  w: (right - left) / pageRect.width,
                  h: (bottom - top) / pageRect.height,
                });
                minL = Math.min(minL, left);
                maxR = Math.max(maxR, right);
                minT = Math.min(minT, top);
                maxB = Math.max(maxB, bottom);
              }
              const merged = mergeHighlightRects(normRects);
              if (merged.length > 0) {
                const anchor = computePopoverAnchor(minL, maxR, minT, maxB);
                setHighlightPopover({
                  kind: "create",
                  page: pageNum,
                  rects: merged,
                  text,
                  ...anchor,
                });
                return;
              }
            }
          }
        }

        const pageEl = targetEl?.closest<HTMLElement>(".mw-pdf-page-wrap");
        if (pageEl) {
          const pageNum = Number(pageEl.dataset.page);
          const pageRect = pageEl.getBoundingClientRect();
          const pageList = highlightsRef.current.filter((h) => h.page === pageNum);
          if (pageList.length > 0 && pageRect.width > 0 && pageRect.height > 0) {
            const nx = (clientX - pageRect.left) / pageRect.width;
            const ny = (clientY - pageRect.top) / pageRect.height;
            const hit = hitTestHighlights(pageList, nx, ny);
            if (hit) {
              const first = hit.rects[0];
              const last = hit.rects[hit.rects.length - 1];
              const anchor = computePopoverAnchor(
                pageRect.left + first.x * pageRect.width,
                pageRect.left + (first.x + first.w) * pageRect.width,
                pageRect.top + first.y * pageRect.height,
                pageRect.top + (last.y + last.h) * pageRect.height,
              );
              setHighlightPopover({
                kind: "edit",
                highlightId: hit.id,
                page: hit.page,
                color: hit.color,
                rects: hit.rects,
                text: hit.text,
                ...anchor,
              });
              return;
            }
          }
        }
        setHighlightPopover(null);
      }, 0);
    },
    [addHighlight, annotateMode, computePopoverAnchor, highlightColor, scrollerRef],
  );

  const handleScrollerDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (annotateMode) return;
      if ((e.target as HTMLElement | null)?.closest(".mw-pdf-hl-popover")) return;
      const pageEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(".mw-pdf-page-wrap");
      if (!pageEl) return;
      const pageNum = Number(pageEl.dataset.page);
      const pageRect = pageEl.getBoundingClientRect();
      const pageList = highlightsRef.current.filter((h) => h.page === pageNum);
      if (pageList.length === 0 || pageRect.width <= 0 || pageRect.height <= 0) return;
      const nx = (e.clientX - pageRect.left) / pageRect.width;
      const ny = (e.clientY - pageRect.top) / pageRect.height;
      const hit = hitTestHighlights(pageList, nx, ny);
      if (!hit) return;
      if (hlSelectTimerRef.current !== null) {
        window.clearTimeout(hlSelectTimerRef.current);
        hlSelectTimerRef.current = null;
      }
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges();
      setHighlightPopover(null);
      handleDeleteHighlight(hit.id);
    },
    [annotateMode, handleDeleteHighlight],
  );

  const jumpToHighlight = useCallback(
    (item: PdfHighlight) => {
      setHighlightPopover(null);
      scrollToPage(item.page, "smooth");
      setPulsingHighlightId(item.id);
      if (hlPulseTimerRef.current !== null) window.clearTimeout(hlPulseTimerRef.current);
      hlPulseTimerRef.current = window.setTimeout(() => {
        hlPulseTimerRef.current = null;
        setPulsingHighlightId((prev) => (prev === item.id ? null : prev));
      }, 1500);
    },
    [scrollToPage],
  );

  return {
    highlightColor,
    highlights,
    highlightsByPage,
    highlightPopover,
    setHighlightPopover,
    areaPreview,
    pulsingHighlightId,
    selectHighlightColor,
    addHighlight,
    handleRecolorHighlight,
    handleDeleteHighlight,
    undoHighlight,
    hasUndoHistory,
    jumpToHighlight,
    handleScrollerPointerDown,
    handleScrollerPointerMove,
    handleScrollerPointerCancel,
    handleScrollerPointerUp,
    handleScrollerDoubleClick,
  };
}
