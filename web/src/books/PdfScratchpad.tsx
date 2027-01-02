import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  BoxSelect,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Grid3x3,
  Highlighter,
  Maximize2,
  Minimize2,
  PenTool,
  Plus,
  Redo2,
  RotateCw,
  Scissors,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  extractReadableTextFromClipboard,
  InkEngine,
  readImageBlob,
  type InkColorRole,
  type InkDocumentV1,
  type InkEngineState,
  type InkPalette,
  type InkPaperTemplate,
  type InkTheme,
} from "@workbench/ink-kit";
import { SelectionActionBar } from "@workbench/ink-kit/radial";
import { useDialogFocus } from "@/design-system";
import { useBarrelRadialMenu } from "@/tablet";
import {
  BOOK_RADIAL_OUTER_RADIUS,
  BOOK_RADIAL_SECTORS,
  BookRadialPalette,
  bookRadialSectorFromDelta,
  type BookRadialActionId,
} from "./bookRadial";
import { loadPdfScratchpad, savePdfScratchpad } from "./pdfInkStore";
import type { ScratchpadLayout } from "./scratchpadLayout";
import type { BookTabletPrefs } from "./useBookTabletPrefs";

// Exact match with .mw-books-reader --mw-bg so the PDF and scratchpad merge seamlessly.
const SCRATCH_PALETTES: Partial<Record<InkTheme, Partial<InkPalette>>> = {
  light: {
    paper: "#FAF9F5",
    desk: "#FAF9F5",
    guides: "#DDD8CC",
    paperBorder: "transparent",
    extensionCue: "transparent",
  },
  dark: {
    paper: "#191816",
    desk: "#191816",
    guides: "#35322D",
    paperBorder: "transparent",
    extensionCue: "transparent",
  },
};

const PAPER_ORDER: readonly InkPaperTemplate[] = ["dot", "grid", "ruled", "blank"];
const PAPER_LABELS: Readonly<Record<InkPaperTemplate, string>> = {
  dot: "点阵",
  grid: "方格",
  ruled: "横线",
  blank: "空白",
};

const MODIFIER_LABELS: Readonly<Record<InkEngineState["activeModifier"], string>> = {
  none: "",
  pan: "抓手平移",
  eraser: "临时橡皮",
  ruler: "直线标尺",
};

const PEN_PRESETS: Readonly<
  Record<"1" | "2" | "3" | "4", { tool: "pen" | "highlighter"; color: InkColorRole }>
> = {
  "1": { tool: "pen", color: "ink" },
  "2": { tool: "pen", color: "blue" },
  "3": { tool: "pen", color: "accent" },
  "4": { tool: "highlighter", color: "highlight" },
};

const PEN_COLORS: ReadonlyArray<{
  role: InkColorRole;
  label: string;
  light: string;
  dark: string;
}> = [
  { role: "ink", label: "墨黑", light: "#23221F", dark: "#ECEAE2" },
  { role: "blue", label: "推演蓝", light: "#1E56A0", dark: "#6AA6F8" },
  { role: "accent", label: "批注红", light: "#C44525", dark: "#F07855" },
];

const INITIAL_ENGINE_STATE: InkEngineState = {
  tool: "pen",
  color: "ink",
  penWidth: 3.0,
  paper: "dot",
  penOnlyMode: "auto",
  barrelAction: "eraser",
  stabilizer: "smooth",
  canvasLocked: true,
  singlePage: false,
  detectedStylus: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  canUndo: false,
  canRedo: false,
  activePageId: "page-1",
  pages: [{ id: "page-1", role: "scratch", label: "草稿", strokeCount: 0 }],
  totalStrokes: 0,
  totalTexts: 0,
  totalImages: 0,
  selectionCount: 0,
  selectionScreenRect: null,
  isDirty: false,
  activeModifier: "none",
};

function isEraserTool(tool: InkEngineState["tool"]): boolean {
  return tool === "eraser-stroke" || tool === "eraser-split";
}

export interface PdfScratchpadHandle {
  undo: () => boolean;
  redo: () => boolean;
  applyPreset: (key: "1" | "2" | "3" | "4") => boolean;
  toggleEraser: () => void;
  toggleEraserKind: () => void;
  selectTool: () => void;
  pasteText: (text: string, html?: string) => boolean;
  pasteImage: (blob: Blob) => void;
  setSpringEraser: (active: boolean) => void;
  setSpringPan: (active: boolean) => void;
  setRulerMode: (active: boolean) => void;
  adjustPenWidth: (delta: number) => void;
  prevPage: () => boolean;
  nextPage: () => boolean;
  zoomBy: (factor: number) => void;
  resetView: () => void;
  flushDraft: () => Promise<void>;
}

export interface PdfScratchpadProps {
  bookKey: string;
  theme: InkTheme;
  prefs: BookTabletPrefs;
  expanded: boolean;
  layout?: ScratchpadLayout;
  surfaceRef?: React.RefObject<HTMLDivElement | null>;
  tabletLocked?: boolean;
  tabletLockError?: string | null;
  tabletAvailable?: boolean;
  tabletName?: string | null;
  onToggleTabletLock?: () => void;
  onCycleRotation?: () => void;
  onToggleExpand: () => void;
  onClose: () => void;
  onInteract?: () => void;
}

export const PdfScratchpad = forwardRef<PdfScratchpadHandle, PdfScratchpadProps>(
  function PdfScratchpad(
    {
      bookKey,
      theme,
      prefs,
      expanded,
      layout,
      surfaceRef,
      tabletLocked = false,
      tabletLockError = null,
      tabletAvailable = false,
      tabletName = null,
      onToggleTabletLock,
      onCycleRotation,
      onToggleExpand,
      onClose,
      onInteract,
    },
    ref,
  ) {
    const panelRef = useRef<HTMLElement | null>(null);
    const internalSurfaceRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<InkEngine | null>(null);
    const saveTimerRef = useRef<number | null>(null);
    const dirtyDocRef = useRef<InkDocumentV1 | null>(null);
    const bookKeyRef = useRef(bookKey);
    bookKeyRef.current = bookKey;
    const secondaryBarrelModeRef = useRef(prefs.secondaryBarrelMode);
    secondaryBarrelModeRef.current = prefs.secondaryBarrelMode;

    const [engineState, setEngineState] = useState<InkEngineState>(INITIAL_ENGINE_STATE);
    const lastPenRef = useRef<{ tool: "pen" | "highlighter"; color: InkColorRole }>({
      tool: "pen",
      color: "ink",
    });
    const lastEraserKindRef = useRef<"eraser-stroke" | "eraser-split">("eraser-stroke");

    const setSurfaceNode = useCallback(
      (node: HTMLDivElement | null) => {
        internalSurfaceRef.current = node;
        if (surfaceRef) surfaceRef.current = node;
      },
      [surfaceRef],
    );

    const flushDraft = useCallback(async () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pending = dirtyDocRef.current;
      if (!pending) return;
      dirtyDocRef.current = null;
      await savePdfScratchpad(bookKeyRef.current, pending);
    }, []);

    const scheduleSave = useCallback((doc: InkDocumentV1) => {
      dirtyDocRef.current = doc;
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const pending = dirtyDocRef.current;
        if (!pending) return;
        dirtyDocRef.current = null;
        void savePdfScratchpad(bookKeyRef.current, pending);
      }, 350);
    }, []);

    const applyPreset = useCallback((key: "1" | "2" | "3" | "4") => {
      const engine = engineRef.current;
      if (!engine) return false;
      const preset = PEN_PRESETS[key];
      engine.setTool(preset.tool);
      engine.setColor(preset.color);
      lastPenRef.current = preset;
      return true;
    }, []);

    const toggleEraser = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      if (isEraserTool(engine.getState().tool)) {
        engine.setTool(lastPenRef.current.tool);
        engine.setColor(lastPenRef.current.color);
      } else {
        engine.setTool(lastEraserKindRef.current);
      }
    }, []);

    const toggleEraserKind = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const next = lastEraserKindRef.current === "eraser-stroke" ? "eraser-split" : "eraser-stroke";
      lastEraserKindRef.current = next;
      engine.setTool(next);
    }, []);

    const handleAddPage = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const count = engine.getState().pages.filter((p) => p.role === "scratch").length;
      engine.addPage("scratch", `草稿 ${count + 1}`);
    }, []);

    const handleRadialAction = useCallback(
      (actionId: BookRadialActionId) => {
        const engine = engineRef.current;
        if (!engine) return;
        switch (actionId) {
          case "ink":
            applyPreset("1");
            break;
          case "blue":
            applyPreset("2");
            break;
          case "accent":
            applyPreset("3");
            break;
          case "highlight":
            applyPreset("4");
            break;
          case "eraser":
            toggleEraser();
            break;
          case "select":
            engine.setTool("select");
            break;
          case "add-page":
            handleAddPage();
            break;
          case "undo":
            if (engine.getState().canUndo) engine.undo();
            break;
          case "redo":
            if (engine.getState().canRedo) engine.redo();
            break;
        }
      },
      [applyPreset, handleAddPage, toggleEraser],
    );

    const barrel = useBarrelRadialMenu({
      containerRef: internalSurfaceRef,
      outerRadius: BOOK_RADIAL_OUTER_RADIUS,
      edgePadding: 10,
      fallbackSize: { width: 600, height: 400 },
      sectorFromDelta: bookRadialSectorFromDelta,
      onInstantDown: () => {
        if (secondaryBarrelModeRef.current !== "undo") return false;
        engineRef.current?.undo();
        return true;
      },
      onPickSector: (idx) => {
        const sector = BOOK_RADIAL_SECTORS[idx];
        if (sector) handleRadialAction(sector.id);
      },
    });
    const barrelHandlerRef = useRef(barrel.handleSecondaryBarrel);
    barrelHandlerRef.current = barrel.handleSecondaryBarrel;

    useEffect(() => {
      const host = internalSurfaceRef.current;
      if (!host) return;
      const engine = new InkEngine(host, {
        theme,
        palettes: SCRATCH_PALETTES,
        showExtensionCue: false,
        initialTool: "pen",
        initialColor: "ink",
        initialPenWidth: 3.0,
        defaultPaper: "dot",
        penOnlyMode: prefs.penOnlyMode,
        barrelAction: prefs.barrelAction,
        stabilizer: prefs.stabilizer,
        singlePage: false,
        fitToPage: true,
        fullBleed: true,
        pageWidth: layout?.pageWidth ?? 1600,
        pageHeight: layout?.pageHeight ?? 1000,
        canvasLocked: true,
        onStateChange: (next) => {
          setEngineState(next);
          if (next.tool === "pen" || next.tool === "highlighter") {
            lastPenRef.current = { tool: next.tool, color: next.color };
          } else if (next.tool === "eraser-stroke" || next.tool === "eraser-split") {
            lastEraserKindRef.current = next.tool;
          }
        },
        onDocumentChange: (doc) => scheduleSave(doc),
        onSecondaryBarrel: (ev) => barrelHandlerRef.current(ev),
      });
      engineRef.current = engine;
      setEngineState(engine.getState());

      let cancelled = false;
      void loadPdfScratchpad(bookKey).then((saved) => {
        if (!cancelled && saved) engine.loadDocument(saved);
      });

      const onPageHide = () => {
        void flushDraft();
      };
      window.addEventListener("pagehide", onPageHide);

      return () => {
        cancelled = true;
        window.removeEventListener("pagehide", onPageHide);
        void flushDraft();
        engine.destroy();
        engineRef.current = null;
      };
      // Recreate only when bookKey changes; theme & tablet prefs sync via effects below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bookKey, flushDraft, scheduleSave]);

    useEffect(() => {
      engineRef.current?.setTheme(theme);
    }, [theme]);
    useEffect(() => {
      engineRef.current?.setPenOnlyMode(prefs.penOnlyMode);
    }, [prefs.penOnlyMode]);
    useEffect(() => {
      engineRef.current?.setBarrelAction(prefs.barrelAction);
    }, [prefs.barrelAction]);
    useEffect(() => {
      engineRef.current?.setStabilizer(prefs.stabilizer);
    }, [prefs.stabilizer]);
    useEffect(() => {
      if (!layout) return;
      engineRef.current?.setDefaultPageDims(layout.pageWidth, layout.pageHeight);
    }, [layout?.pageWidth, layout?.pageHeight]);

    useImperativeHandle(
      ref,
      () => ({
        undo: () => engineRef.current?.undo() ?? false,
        redo: () => engineRef.current?.redo() ?? false,
        applyPreset,
        toggleEraser,
        toggleEraserKind,
        selectTool: () => engineRef.current?.setTool("select"),
        pasteText: (text, html) => {
          const cleaned = extractReadableTextFromClipboard(text, html);
          return cleaned ? Boolean(engineRef.current?.addText(cleaned)) : false;
        },
        pasteImage: (blob) => {
          void readImageBlob(blob).then((decoded) => {
            if (decoded) {
              engineRef.current?.addImage(decoded, { selectAfter: true });
            }
          });
        },
        setSpringEraser: (active) => engineRef.current?.setSpringEraser(active),
        setSpringPan: (active) => engineRef.current?.setSpringPan(active),
        setRulerMode: (active) => engineRef.current?.setRulerMode(active),
        adjustPenWidth: (delta) => engineRef.current?.adjustPenWidth(delta),
        prevPage: () => engineRef.current?.prevPage() ?? false,
        nextPage: () => engineRef.current?.nextPage() ?? false,
        zoomBy: (factor) => engineRef.current?.zoomBy(factor),
        resetView: () => engineRef.current?.resetView(),
        flushDraft,
      }),
      [applyPreset, flushDraft, toggleEraser, toggleEraserKind],
    );

    const activePageIdx = Math.max(
      0,
      engineState.pages.findIndex((p) => p.id === engineState.activePageId),
    );
    const totalPages = Math.max(1, engineState.pages.length);
    const isEraser = isEraserTool(engineState.tool);
    const isSplitEraser = lastEraserKindRef.current === "eraser-split";
    const activeTool: "pen" | "highlighter" | "eraser" | "select" = isEraser
      ? "eraser"
      : engineState.tool === "select"
        ? "select"
        : engineState.tool === "highlighter"
          ? "highlighter"
          : "pen";
    const modifierText = MODIFIER_LABELS[engineState.activeModifier];

    const cyclePaper = () => {
      const idx = PAPER_ORDER.indexOf(engineState.paper);
      const next = PAPER_ORDER[(idx + 1) % PAPER_ORDER.length];
      engineRef.current?.setPaper(next);
    };

    const handleClose = useCallback(() => {
      void flushDraft();
      onClose();
    }, [flushDraft, onClose]);

    useDialogFocus({
      open: Boolean(layout?.isNarrow),
      containerRef: panelRef,
      onClose: handleClose,
      trapFocus: true,
      closeOnEscape: true,
      restoreOnClose: false,
    });

    const orientationLabel =
      prefs.rotation === 90 ? "竖放 90°" : prefs.rotation === 270 ? "竖放 270°" : "横放 0°";
    const lockTooltip =
      tabletLockError ??
      (tabletLocked
        ? `${tabletName ?? "数位板"}已锁定区域（${orientationLabel}，L 关闭）`
        : tabletAvailable
          ? `锁定数位板区域（${orientationLabel}，L）`
          : prefs.otdAutoLock
            ? "未检测到数位板，连接后自动锁定（L 关闭）"
            : "未检测到数位板，开启后连接即自动锁定（L）");

    const panelStyle =
      layout && !layout.isNarrow
        ? { flexBasis: `${layout.panelWidth}px`, width: `${layout.panelWidth}px` }
        : undefined;

    return (
      <aside
        ref={panelRef}
        className={`mw-pdf-scratch ${expanded ? "is-expanded" : ""}`}
        style={panelStyle}
        role={layout?.isNarrow ? "dialog" : undefined}
        aria-modal={layout?.isNarrow ? true : undefined}
        tabIndex={layout?.isNarrow ? -1 : undefined}
        aria-label="草稿纸"
        data-testid="pdf-scratchpad"
        data-tablet-ratio={
          layout
            ? `${Math.round(layout.tabletWidthMm)}x${Math.round(layout.tabletHeightMm)}`
            : undefined
        }
        onPointerDown={() => onInteract?.()}
      >
        <header className="mw-pdf-scratch-bar">
          <div className="mw-pdf-bar-group">
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="上一页草稿"
              title="上一页草稿"
              disabled={activePageIdx <= 0}
              onClick={() => engineRef.current?.prevPage()}
            >
              <ChevronLeft size={13} />
            </button>
            <span className="mw-pdf-scratch-page">
              {activePageIdx + 1}/{totalPages}
            </span>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="下一页草稿"
              title="下一页草稿"
              disabled={activePageIdx >= totalPages - 1}
              onClick={() => engineRef.current?.nextPage()}
            >
              <ChevronRight size={13} />
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="新增草稿页"
              title="新增草稿页"
              onClick={handleAddPage}
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="mw-pdf-bar-group">
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label={`切换纸纹（当前：${PAPER_LABELS[engineState.paper]}）`}
              onClick={cyclePaper}
              title={`切换纸纹（当前：${PAPER_LABELS[engineState.paper]}）`}
            >
              <Grid3x3 size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`mw-books-btn is-icon is-compact ${activeTool === "pen" ? "is-active" : ""}`}
              aria-label="钢笔"
              title="钢笔"
              aria-pressed={activeTool === "pen"}
              onClick={() => {
                engineRef.current?.setTool("pen");
                engineRef.current?.setColor(
                  lastPenRef.current.tool === "pen" ? lastPenRef.current.color : "ink",
                );
              }}
            >
              <PenTool size={13} />
            </button>
            <button
              type="button"
              className={`mw-books-btn is-icon is-compact ${activeTool === "highlighter" ? "is-active" : ""}`}
              aria-label="荧光笔"
              aria-pressed={activeTool === "highlighter"}
              title="荧光笔（4）"
              onClick={() => applyPreset("4")}
            >
              <Highlighter size={13} />
            </button>
            <button
              type="button"
              className={`mw-books-btn is-icon is-compact ${activeTool === "eraser" ? "is-active" : ""}`}
              aria-label="橡皮"
              aria-pressed={activeTool === "eraser"}
              title={
                isSplitEraser ? "局部橡皮（E 启用，X 切整笔）" : "整笔橡皮（E 启用，X 切局部）"
              }
              onClick={toggleEraser}
            >
              {isSplitEraser ? <Scissors size={13} /> : <Eraser size={13} />}
            </button>
            <button
              type="button"
              className={`mw-books-btn is-icon is-compact ${activeTool === "select" ? "is-active" : ""}`}
              aria-label="框选"
              aria-pressed={activeTool === "select"}
              title="框选（V）"
              onClick={() => engineRef.current?.setTool("select")}
            >
              <BoxSelect size={13} />
            </button>
            <span className="mw-pdf-color-group" role="group" aria-label="草稿笔色">
              {PEN_COLORS.map((c, idx) => {
                const isSelected = activeTool === "pen" && engineState.color === c.role;
                return (
                  <button
                    key={c.role}
                    type="button"
                    className={`mw-pdf-color-dot ${isSelected ? "is-active" : ""}`}
                    aria-label={c.label}
                    aria-pressed={isSelected}
                    title={`${c.label}（${idx + 1}）`}
                    onClick={() => applyPreset(String(idx + 1) as "1" | "2" | "3")}
                  >
                    <span style={{ background: theme === "dark" ? c.dark : c.light }} />
                  </button>
                );
              })}
            </span>

            <span className="mw-pdf-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="撤销草稿"
              title="撤销（⌘Z）"
              disabled={!engineState.canUndo}
              onClick={() => engineRef.current?.undo()}
            >
              <Undo2 size={13} />
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="重做草稿"
              title="重做（⌘⇧Z）"
              disabled={!engineState.canRedo}
              onClick={() => engineRef.current?.redo()}
            >
              <Redo2 size={13} />
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="清空本页草稿"
              title="清空本页草稿"
              disabled={
                (engineState.pages[activePageIdx]?.strokeCount ?? 0) === 0 &&
                engineState.totalTexts === 0 &&
                engineState.totalImages === 0
              }
              onClick={() => engineRef.current?.clearActivePage()}
            >
              <Trash2 size={13} />
            </button>
            {onCycleRotation ? (
              <button
                type="button"
                className="mw-books-btn is-icon is-compact"
                aria-label="切换数位板方向"
                title={`切换数位板方向（当前：${orientationLabel}）`}
                onClick={onCycleRotation}
              >
                <RotateCw size={12} />
              </button>
            ) : null}
            {onToggleTabletLock ? (
              <button
                type="button"
                className="mw-books-btn is-icon is-compact mw-pdf-lock-btn"
                aria-label="锁定草稿区数位板"
                aria-pressed={prefs.otdAutoLock}
                onClick={onToggleTabletLock}
                title={lockTooltip}
              >
                <span
                  className={`mw-pdf-otd-dot ${
                    tabletLocked
                      ? ""
                      : prefs.otdAutoLock && (!tabletAvailable || tabletLockError)
                        ? "is-warn"
                        : "is-idle"
                  }`}
                  aria-hidden="true"
                />
              </button>
            ) : null}
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label={expanded ? "还原草稿纸宽度" : "加宽草稿纸"}
              aria-pressed={expanded}
              title={expanded ? "还原草稿纸宽度" : "加宽草稿纸"}
              onClick={onToggleExpand}
            >
              {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon is-compact"
              aria-label="关闭草稿纸"
              title="关闭草稿纸（⌥D）"
              onClick={handleClose}
            >
              <X size={13} />
            </button>
          </div>
        </header>

        <div className="mw-pdf-scratch-stage">
          <div ref={setSurfaceNode} className="mw-pdf-scratch-surface">
            {engineState.selectionScreenRect && !barrel.radialMenu ? (
              <SelectionActionBar
                rect={engineState.selectionScreenRect}
                containerWidth={internalSurfaceRef.current?.clientWidth || 600}
                containerHeight={internalSurfaceRef.current?.clientHeight || 400}
                theme={theme}
                onScale={(factor) => engineRef.current?.scaleSelected(factor)}
                onRecolor={(color) => engineRef.current?.recolorSelected(color)}
                onDuplicate={() => engineRef.current?.duplicateSelected()}
                onDelete={() => engineRef.current?.deleteSelected()}
              />
            ) : null}
            {barrel.radialMenu ? (
              <BookRadialPalette
                x={barrel.radialMenu.x}
                y={barrel.radialMenu.y}
                mode={barrel.radialMenu.mode}
                hoveredIndex={barrel.radialMenu.hoveredIndex}
                theme={theme}
                activeTool={activeTool}
                activeColor={engineState.color}
                canUndo={engineState.canUndo}
                canRedo={engineState.canRedo}
                allowAddPage
                onHoverChange={barrel.setHoveredIndex}
                onSelect={handleRadialAction}
                onClose={barrel.close}
              />
            ) : null}
          </div>
          {modifierText ? (
            <span className="mw-pdf-mod-pill mw-pdf-scratch-mod">{modifierText}</span>
          ) : null}
        </div>
      </aside>
    );
  },
);
