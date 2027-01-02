import { useCallback, useEffect, useRef, useState } from "react";
import type { InkColorRole, InkStroke } from "@workbench/ink-kit";
import type { PdfEraserKind, PdfInkTool } from "./PdfInkOverlay";
import { loadPdfAnnotations, savePdfAnnotations, type PdfAnnotationsMap } from "./pdfInkStore";

const MAX_PDF_HISTORY = 120;

type PdfInkCmd =
  | { type: "add"; page: number; stroke: InkStroke }
  | { type: "replace"; page: number; before: InkStroke[]; after: InkStroke[] };

export interface UsePdfAnnotationsOptions {
  bookKey: string;
  currentPage: number;
  baseSize: { w: number; h: number };
}

export function usePdfAnnotations({ bookKey, currentPage, baseSize }: UsePdfAnnotationsOptions) {
  const [inkTool, setInkTool] = useState<PdfInkTool>("pen");
  const [inkColor, setInkColor] = useState<InkColorRole>("accent");
  const [inkEraserKind, setInkEraserKind] = useState<PdfEraserKind>("eraser-stroke");
  const [inkPenWidth, setInkPenWidth] = useState(2.2);
  const [springEraser, setSpringEraser] = useState(false);
  const [springPan, setSpringPan] = useState(false);
  const [rulerMode, setRulerMode] = useState(false);
  const [annotations, setAnnotations] = useState<PdfAnnotationsMap>({});
  const [canUndoInk, setCanUndoInk] = useState(false);
  const [canRedoInk, setCanRedoInk] = useState(false);

  const baseSizeRef = useRef(baseSize);
  baseSizeRef.current = baseSize;
  const annotationsRef = useRef<PdfAnnotationsMap>(annotations);
  annotationsRef.current = annotations;
  const undoStackRef = useRef<PdfInkCmd[]>([]);
  const redoStackRef = useRef<PdfInkCmd[]>([]);
  const inkSaveTimerRef = useRef<number | null>(null);
  const inkDirtyRef = useRef(false);
  const lastPenRef = useRef<{ tool: "pen" | "highlighter"; color: InkColorRole }>({
    tool: "pen",
    color: "accent",
  });

  const flushAnnotations = useCallback(
    async (keepalive = false) => {
      if (inkSaveTimerRef.current !== null) {
        window.clearTimeout(inkSaveTimerRef.current);
        inkSaveTimerRef.current = null;
      }
      if (!inkDirtyRef.current) return;
      inkDirtyRef.current = false;
      await savePdfAnnotations(bookKey, annotationsRef.current, baseSizeRef.current, {
        keepalive,
      });
    },
    [bookKey],
  );

  const scheduleAnnotationsSave = useCallback(() => {
    inkDirtyRef.current = true;
    if (inkSaveTimerRef.current !== null) window.clearTimeout(inkSaveTimerRef.current);
    inkSaveTimerRef.current = window.setTimeout(() => {
      inkSaveTimerRef.current = null;
      if (!inkDirtyRef.current) return;
      inkDirtyRef.current = false;
      void savePdfAnnotations(bookKey, annotationsRef.current, baseSizeRef.current);
    }, 350);
  }, [bookKey]);

  useEffect(() => {
    let cancelled = false;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setCanUndoInk(false);
    setCanRedoInk(false);
    inkDirtyRef.current = false;
    setAnnotations({});

    void loadPdfAnnotations(bookKey).then((saved) => {
      if (!cancelled) setAnnotations(saved);
    });

    const onPageHide = () => {
      void flushAnnotations(true);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      void flushAnnotations(false);
    };
  }, [bookKey, flushAnnotations]);

  const syncHistoryFlags = useCallback(() => {
    setCanUndoInk(undoStackRef.current.length > 0);
    setCanRedoInk(redoStackRef.current.length > 0);
  }, []);

  const handleCommitStroke = useCallback(
    (pageNum: number, stroke: InkStroke) => {
      setAnnotations((prev) => {
        const list = prev[pageNum] ?? [];
        return { ...prev, [pageNum]: [...list, stroke] };
      });
      undoStackRef.current.push({ type: "add", page: pageNum, stroke });
      if (undoStackRef.current.length > MAX_PDF_HISTORY) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryFlags();
      scheduleAnnotationsSave();
    },
    [scheduleAnnotationsSave, syncHistoryFlags],
  );

  const handleReplaceStrokes = useCallback(
    (pageNum: number, before: InkStroke[], after: InkStroke[]) => {
      setAnnotations((prev) => {
        if (after.length === 0) {
          const next = { ...prev };
          delete next[pageNum];
          return next;
        }
        return { ...prev, [pageNum]: after };
      });
      undoStackRef.current.push({ type: "replace", page: pageNum, before, after });
      if (undoStackRef.current.length > MAX_PDF_HISTORY) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryFlags();
      scheduleAnnotationsSave();
    },
    [scheduleAnnotationsSave, syncHistoryFlags],
  );

  const undoAnnotation = useCallback((): boolean => {
    const cmd = undoStackRef.current.pop();
    if (!cmd) return false;
    redoStackRef.current.push(cmd);
    setAnnotations((prev) => {
      const list = prev[cmd.page] ?? [];
      if (cmd.type === "add") {
        const nextList = list.filter((s) => s.id !== cmd.stroke.id);
        if (nextList.length === 0) {
          const next = { ...prev };
          delete next[cmd.page];
          return next;
        }
        return { ...prev, [cmd.page]: nextList };
      }
      if (cmd.before.length === 0) {
        const next = { ...prev };
        delete next[cmd.page];
        return next;
      }
      return { ...prev, [cmd.page]: cmd.before };
    });
    syncHistoryFlags();
    scheduleAnnotationsSave();
    return true;
  }, [scheduleAnnotationsSave, syncHistoryFlags]);

  const redoAnnotation = useCallback((): boolean => {
    const cmd = redoStackRef.current.pop();
    if (!cmd) return false;
    undoStackRef.current.push(cmd);
    setAnnotations((prev) => {
      if (cmd.type === "add") {
        const list = prev[cmd.page] ?? [];
        return { ...prev, [cmd.page]: [...list, cmd.stroke] };
      }
      if (cmd.after.length === 0) {
        const next = { ...prev };
        delete next[cmd.page];
        return next;
      }
      return { ...prev, [cmd.page]: cmd.after };
    });
    syncHistoryFlags();
    scheduleAnnotationsSave();
    return true;
  }, [scheduleAnnotationsSave, syncHistoryFlags]);

  const clearCurrentPageAnnotations = useCallback(() => {
    const current = annotationsRef.current[currentPage];
    if (!current || current.length === 0) return;
    handleReplaceStrokes(currentPage, current.slice(), []);
  }, [currentPage, handleReplaceStrokes]);

  const applyBookPreset = useCallback((key: "1" | "2" | "3" | "4") => {
    if (key === "4") {
      setInkTool("highlighter");
      setInkColor("highlight");
      lastPenRef.current = { tool: "highlighter", color: "highlight" };
      return;
    }
    const color: InkColorRole = key === "1" ? "ink" : key === "2" ? "blue" : "accent";
    setInkTool("pen");
    setInkColor(color);
    lastPenRef.current = { tool: "pen", color };
  }, []);

  const selectPenTool = useCallback(() => {
    setInkTool("pen");
    const color = lastPenRef.current.tool === "pen" ? lastPenRef.current.color : "ink";
    setInkColor(color);
    lastPenRef.current = { tool: "pen", color };
  }, []);

  const toggleBookEraser = useCallback(() => {
    setInkTool((prev) => {
      if (prev === "eraser") {
        setInkColor(lastPenRef.current.color);
        return lastPenRef.current.tool;
      }
      return "eraser";
    });
  }, []);

  const toggleBookEraserKind = useCallback(() => {
    setInkEraserKind((prev) => (prev === "eraser-stroke" ? "eraser-split" : "eraser-stroke"));
    setInkTool("eraser");
  }, []);

  return {
    inkTool,
    setInkTool,
    inkColor,
    inkEraserKind,
    inkPenWidth,
    setInkPenWidth,
    springEraser,
    setSpringEraser,
    springPan,
    setSpringPan,
    rulerMode,
    setRulerMode,
    annotations,
    canUndoInk,
    canRedoInk,
    handleCommitStroke,
    handleReplaceStrokes,
    undoAnnotation,
    redoAnnotation,
    clearCurrentPageAnnotations,
    applyBookPreset,
    selectPenTool,
    toggleBookEraser,
    toggleBookEraserKind,
  };
}
