import {
  forwardRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Minimize2, Sparkles, Trash2, X } from "lucide-react";
import { MOTION_DURATIONS, prefersReducedMotion, SPRING_CURVES } from "@/design-system";
import {
  countDocumentStrokes,
  exportStrokesToOcrPng,
  extractImageBlobFromClipboardEvent,
  extractReadableTextFromClipboard,
  filterStrokesInRect,
  InkEngine,
  readImageBlob,
  TABLET_PAGE_HEIGHT,
  TABLET_PAGE_WIDTH,
  type InkBarrelAction,
  type InkColorRole,
  type InkDocumentV1,
  type InkEngineState,
  type InkPaperTemplate,
  type InkPenOnlyMode,
  type InkPortraitRotation,
  type InkSheetMode,
  type InkStabilizerLevel,
  type InkStroke,
  type InkTabletOrientation,
} from "@/practice/ink";
import {
  computePhysicalSheetLayout,
  resolveDocumentTheme,
  subscribeDocumentTheme,
  useBarrelRadialMenu,
  useTabletAreaLock,
} from "@/tablet";
import { formatPracticeError, practiceApi } from "../api";
import type { DataSourceMode } from "../types";
import { SelectionActionBar } from "@workbench/ink-kit/radial";
import {
  PenRadialPalette,
  RADIAL_OUTER_RADIUS,
  RADIAL_SECTORS,
  sectorIndexFromDelta,
  type RadialActionId,
} from "./PenRadialPalette";
import { TabletSettingsPopover } from "./TabletSettingsPopover";
import { useEdgeHoverNavigation } from "./useEdgeHoverNavigation";
import { SAVE_STATUS_LABELS, useInkDraftPersistence } from "./useInkDraftPersistence";
import { isEraser, useInkShortcuts, ZOOM_IN, ZOOM_OUT } from "./useInkShortcuts";

export interface MathInkBoardHandle {
  toggleFocusTools: () => void;
  clearAnswerSlot: () => void;
  getInkDocument: () => InkDocumentV1 | null;
  flushDraft: () => Promise<void>;
}

export interface MathInkBoardProps {
  source: DataSourceMode;
  questionId: string;
  penOnlyMode?: InkPenOnlyMode;
  barrelAction?: InkBarrelAction;
  defaultPaper?: InkPaperTemplate;
  stabilizer?: InkStabilizerLevel;
  sheetMode?: InkSheetMode;
  tabletPxPerMm?: number;
  orientation?: InkTabletOrientation;
  portraitRotation?: InkPortraitRotation;
  otdAutoLock?: boolean;
  otdOffsetY?: number;
  handedness?: "right" | "left";
  focusMode?: boolean;
  shortcutsEnabled?: boolean;
  controlsHost?: HTMLElement | null;
  topCenterSlot?: React.ReactNode;
  paperQuestion?: React.ReactNode;
  stemOnPaper?: boolean;
  onAnswerSlotChange?: (strokes: InkStroke[]) => void;
  canGoPrev?: boolean;
  canGoNext?: boolean;
  onEdgeNavigate?: (dir: -1 | 1) => void;
  leftDeskWing?: React.ReactNode;
  rightDeskWing?: React.ReactNode;
  sheetTransition?: {
    key: string;
    dir: -1 | 1;
    exitingNode: React.ReactNode | null;
    exitingCompleted: boolean;
    exitingOutcome?: "correct" | "partial" | "wrong";
  } | null;
  onStemOnPaperChange?: (enabled: boolean) => void;
  onActivePageChange?: (isFirstPage: boolean) => void;
  onToggleHandedness?: () => void;
  onToggleFocus?: () => void;
  onPenOnlyModeChange?: (mode: InkPenOnlyMode) => void;
  onDefaultPaperChange?: (paper: InkPaperTemplate) => void;
  onStabilizerChange?: (level: InkStabilizerLevel) => void;
  onSheetModeChange?: (mode: InkSheetMode) => void;
  onTabletPxPerMmChange?: (pxPerMm: number) => void;
  onOrientationChange?: (orientation: InkTabletOrientation) => void;
  onPortraitRotationChange?: (rotation: InkPortraitRotation) => void;
  onOtdAutoLockChange?: (enabled: boolean) => void;
  onOtdOffsetYChange?: (offsetY: number) => void;
  onSheetMetricsChange?: (
    metrics: {
      width: number;
      height: number;
      targetWidth: number;
      targetHeight: number;
      orientation: InkTabletOrientation;
    } | null,
  ) => void;
  onHasInkChange?: (hasInk: boolean) => void;
  onDocumentChange?: (doc: InkDocumentV1) => void;
  onInsertOcrText?: (text: string) => void;
}

interface InkPreset {
  key: "1" | "2" | "3" | "4";
  tool: "pen" | "highlighter";
  color: InkColorRole;
}

const INK_PRESETS: InkPreset[] = [
  { key: "1", tool: "pen", color: "ink" },
  { key: "2", tool: "pen", color: "blue" },
  { key: "3", tool: "pen", color: "accent" },
  { key: "4", tool: "highlighter", color: "highlight" },
];

const MODIFIER_LABELS: Record<InkEngineState["activeModifier"], string> = {
  none: "",
  pan: "抓手平移",
  eraser: "临时橡皮",
  ruler: "直线标尺",
};

const INITIAL_STATE: InkEngineState = {
  tool: "pen",
  color: "ink",
  penWidth: 3.0,
  paper: "dot",
  penOnlyMode: "auto",
  barrelAction: "eraser",
  stabilizer: "smooth",
  canvasLocked: true,
  singlePage: true,
  detectedStylus: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  canUndo: false,
  canRedo: false,
  activePageId: "page-1",
  pages: [{ id: "page-1", role: "scratch", label: "演草", strokeCount: 0 }],
  totalStrokes: 0,
  totalTexts: 0,
  totalImages: 0,
  selectionCount: 0,
  selectionScreenRect: null,
  isDirty: false,
  activeModifier: "none",
};

export const MathInkBoard = forwardRef<MathInkBoardHandle, MathInkBoardProps>(
  (
    {
      source,
      questionId,
      penOnlyMode = "auto",
      barrelAction = "eraser",
      defaultPaper = "dot",
      stabilizer = "smooth",
      sheetMode = "fit",
      tabletPxPerMm = 0,
      orientation = "landscape",
      portraitRotation = 90,
      otdAutoLock = false,
      otdOffsetY = 0,
      focusMode = false,
      shortcutsEnabled = false,
      controlsHost = null,
      topCenterSlot,
      paperQuestion,
      stemOnPaper = true,
      onAnswerSlotChange,
      canGoPrev = false,
      canGoNext = false,
      onEdgeNavigate,
      leftDeskWing,
      rightDeskWing,
      sheetTransition = null,
      onStemOnPaperChange,
      onActivePageChange,
      onToggleFocus,
      onSheetModeChange,
      onTabletPxPerMmChange,
      onOrientationChange,
      onPortraitRotationChange,
      onOtdAutoLockChange,
      onOtdOffsetYChange,
      onSheetMetricsChange,
      onHasInkChange,
      onDocumentChange,
      onInsertOcrText,
    },
    ref,
  ) => {
    const deskRef = useRef<HTMLDivElement | null>(null);
    const sheetRef = useRef<HTMLDivElement | null>(null);
    const sheetAnimRef = useRef<Animation | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<InkEngine | null>(null);
    const [engineInstance, setEngineInstance] = useState<InkEngine | null>(null);

    const [theme, setTheme] = useState<"light" | "dark">(() => resolveDocumentTheme());
    const [engineState, setEngineState] = useState<InkEngineState>(INITIAL_STATE);
    const [eraserKind, setEraserKind] = useState<"eraser-stroke" | "eraser-split">("eraser-stroke");
    const [deskSize, setDeskSize] = useState<{ width: number; height: number }>({
      width: 0,
      height: 0,
    });
    const [otdOpen, setOtdOpen] = useState(false);
    const [originSampleTick, setOriginSampleTick] = useState(0);
    const [localOtdAutoLock, setLocalOtdAutoLock] = useState(otdAutoLock);
    const [localOtdOffsetY, setLocalOtdOffsetY] = useState(otdOffsetY);
    const [localOrientation, setLocalOrientation] = useState<InkTabletOrientation>(orientation);
    const [localPortraitRotation, setLocalPortraitRotation] =
      useState<InkPortraitRotation>(portraitRotation);
    const [localStemOnPaper, setLocalStemOnPaper] = useState(stemOnPaper);
    const [focusToolsOpen, setFocusToolsOpen] = useState(false);
    const [ocrBusy, setOcrBusy] = useState(false);
    const [ocrResult, setOcrResult] = useState<string | null>(null);
    const [ocrError, setOcrError] = useState<string | null>(null);
    const [ocrCopied, setOcrCopied] = useState(false);
    const [otdAspectLock, setOtdAspectLock] = useState<boolean>(() => {
      try {
        const saved = window.localStorage?.getItem("pw:otd-aspect-lock");
        return saved === null ? true : saved === "1";
      } catch {
        return true;
      }
    });
    const [secondaryBarrelMode, setSecondaryBarrelMode] = useState<"radial" | "undo">(() => {
      try {
        return window.localStorage?.getItem("pw:pen-btn2-mode") === "undo" ? "undo" : "radial";
      } catch {
        return "radial";
      }
    });

    const otdOpenRef = useRef(otdOpen);
    otdOpenRef.current = otdOpen;
    const secondaryBarrelModeRef = useRef(secondaryBarrelMode);
    secondaryBarrelModeRef.current = secondaryBarrelMode;
    const onSheetMetricsChangeRef = useRef(onSheetMetricsChange);
    onSheetMetricsChangeRef.current = onSheetMetricsChange;
    const onActivePageChangeRef = useRef(onActivePageChange);
    onActivePageChangeRef.current = onActivePageChange;
    const onDocumentChangeRef = useRef(onDocumentChange);
    onDocumentChangeRef.current = onDocumentChange;
    const defaultPaperRef = useRef(defaultPaper);
    defaultPaperRef.current = defaultPaper;
    const lastPenRef = useRef<{ tool: "pen" | "highlighter"; color: InkColorRole }>({
      tool: "pen",
      color: "ink",
    });
    const lastEraserKindRef = useRef<"eraser-stroke" | "eraser-split">("eraser-stroke");

    useEffect(() => {
      setLocalStemOnPaper(stemOnPaper);
    }, [stemOnPaper]);
    useEffect(() => {
      setLocalOrientation(orientation);
    }, [orientation]);
    useEffect(() => {
      setLocalPortraitRotation(portraitRotation);
    }, [portraitRotation]);
    useEffect(() => {
      setLocalOtdAutoLock(otdAutoLock);
    }, [otdAutoLock]);
    useEffect(() => {
      setLocalOtdOffsetY(otdOffsetY);
    }, [otdOffsetY]);

    const effectiveStemOnPaper = onStemOnPaperChange ? stemOnPaper : localStemOnPaper;
    const effectiveOrientation: InkTabletOrientation = onOrientationChange
      ? orientation
      : localOrientation;
    const effectivePortraitRotation: InkPortraitRotation = onPortraitRotationChange
      ? portraitRotation
      : localPortraitRotation;
    const desiredTabletRotation: 0 | 90 | 270 =
      effectiveOrientation === "portrait" ? effectivePortraitRotation : 0;
    const effectiveOtdAutoLock = onOtdAutoLockChange ? Boolean(otdAutoLock) : localOtdAutoLock;
    const rawOffsetY = onOtdOffsetYChange ? otdOffsetY : localOtdOffsetY;
    const safeOffsetY = Math.round(
      Math.min(80, Math.max(-80, Number.isFinite(rawOffsetY) ? rawOffsetY : 0)),
    );

    const worldPageW = effectiveOrientation === "portrait" ? TABLET_PAGE_HEIGHT : TABLET_PAGE_WIDTH;
    const worldPageH = effectiveOrientation === "portrait" ? TABLET_PAGE_WIDTH : TABLET_PAGE_HEIGHT;
    const worldDimsRef = useRef({ width: worldPageW, height: worldPageH });
    worldDimsRef.current = { width: worldPageW, height: worldPageH };
    const useExternalControls = Boolean(controlsHost && !focusMode);

    const setOrientationValue = useCallback(
      (next: InkTabletOrientation) => {
        if (onOrientationChange) onOrientationChange(next);
        else setLocalOrientation(next);
      },
      [onOrientationChange],
    );
    const setPortraitRotationValue = useCallback(
      (next: InkPortraitRotation) => {
        if (onPortraitRotationChange) onPortraitRotationChange(next);
        else setLocalPortraitRotation(next);
      },
      [onPortraitRotationChange],
    );
    const setOtdAutoLockValue = useCallback(
      (next: boolean) => {
        if (onOtdAutoLockChange) onOtdAutoLockChange(next);
        else setLocalOtdAutoLock(next);
      },
      [onOtdAutoLockChange],
    );
    const setOtdOffsetYValue = useCallback(
      (next: number) => {
        const clamped = Math.round(Math.min(80, Math.max(-80, Number.isFinite(next) ? next : 0)));
        if (onOtdOffsetYChange) onOtdOffsetYChange(clamped);
        else setLocalOtdOffsetY(clamped);
      },
      [onOtdOffsetYChange],
    );

    const edgeDwell = useEdgeHoverNavigation({
      sheetRef,
      canGoPrev,
      canGoNext,
      onEdgeNavigate,
    });

    const tablet = useTabletAreaLock({
      targetRef: sheetRef,
      enabled: effectiveOtdAutoLock,
      autoLockDesired: effectiveOtdAutoLock,
      observeViewportOrigin: effectiveOtdAutoLock || otdOpen,
      rotation: desiredTabletRotation,
      lockAspectRatio: otdAspectLock,
      offsetY: safeOffsetY,
      clientIdPrefix: "ink",
      defaultErrorMessage: "无法锁定数位板区域，检查连接后重新检测。",
      onViewportOriginSampled: () => {
        if (otdOpenRef.current) setOriginSampleTick((n) => n + 1);
      },
    });
    const {
      invalidateSentArea,
      restoreFull: restoreTabletFull,
      triggerSync: triggerTabletSync,
    } = tablet;

    const layout = computePhysicalSheetLayout({
      status: tablet.status,
      orientation: effectiveOrientation,
      sheetMode,
      tabletPxPerMm,
      deskSize,
      useExternalControls,
    });
    const { sheetSize, targetW, targetH } = layout;

    useEffect(() => {
      if (!effectiveOtdAutoLock || !tablet.available) return;
      triggerTabletSync(120);
    }, [
      effectiveOtdAutoLock,
      tablet.available,
      sheetMode,
      focusMode,
      layout.effectivePxPerMm,
      effectiveOrientation,
      effectivePortraitRotation,
      otdAspectLock,
      sheetSize?.width,
      sheetSize?.height,
      safeOffsetY,
      triggerTabletSync,
    ]);

    useEffect(() => {
      if (sheetMode !== "physical") {
        onSheetMetricsChangeRef.current?.(null);
        return;
      }
      onSheetMetricsChangeRef.current?.({
        width: sheetSize?.width ?? targetW,
        height: sheetSize?.height ?? targetH,
        targetWidth: targetW,
        targetHeight: targetH,
        orientation: effectiveOrientation,
      });
    }, [sheetMode, sheetSize?.width, sheetSize?.height, targetW, targetH, effectiveOrientation]);

    useEffect(() => {
      if (!sheetTransition || !sheetRef.current || prefersReducedMotion()) return;
      const el = sheetRef.current;
      if (typeof el.animate !== "function") return;
      sheetAnimRef.current?.cancel();
      const startX = sheetTransition.dir > 0 ? 36 : -36;
      const anim = el.animate(
        [
          { transform: `translate3d(${startX}px, 0, 0) scale(0.978)`, opacity: 0.78 },
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        ],
        {
          duration: MOTION_DURATIONS.move,
          easing: SPRING_CURVES.fluid,
        },
      );
      sheetAnimRef.current = anim ?? null;
      return () => {
        if (sheetAnimRef.current === anim) {
          sheetAnimRef.current = null;
        }
      };
    }, [sheetTransition?.key]);

    const isFirstPage =
      engineState.pages.length === 0 || engineState.activePageId === engineState.pages[0]?.id;
    useEffect(() => {
      onActivePageChangeRef.current?.(isFirstPage);
    }, [isFirstPage]);

    const getAnswerSlotStrokes = useCallback((doc: InkDocumentV1) => {
      const sheetEl = sheetRef.current;
      const engine = engineRef.current;
      if (!sheetEl || !engine) return { slotEl: null as HTMLElement | null, strokes: [] };
      const slotEl = sheetEl.querySelector<HTMLElement>(".pw-sheet-answer-slot");
      if (!slotEl) return { slotEl: null as HTMLElement | null, strokes: [] };
      const sheetRect = sheetEl.getBoundingClientRect();
      const slotRect = slotEl.getBoundingClientRect();
      if (slotRect.width <= 0 || slotRect.height <= 0) {
        return { slotEl, strokes: [] };
      }
      const worldRect = engine.cssRectToWorld({
        left: slotRect.left - sheetRect.left,
        top: slotRect.top - sheetRect.top,
        right: slotRect.right - sheetRect.left,
        bottom: slotRect.bottom - sheetRect.top,
      });
      const firstPage = doc.pages[0];
      if (!firstPage || doc.activePageId !== firstPage.id) {
        return { slotEl, strokes: [] };
      }
      return { slotEl, strokes: filterStrokesInRect(firstPage.strokes, worldRect, 12) };
    }, []);

    const lastSlotSignature = useRef("");
    useEffect(() => {
      lastSlotSignature.current = "";
      sheetRef.current?.querySelector(".pw-sheet-answer-slot")?.classList.remove("has-ink");
    }, [questionId]);

    const notifyAnswerSlotChange = useEffectEvent((doc: InkDocumentV1) => {
      if (!onAnswerSlotChange || !isFirstPage || !effectiveStemOnPaper) return;
      const { slotEl, strokes } = getAnswerSlotStrokes(doc);
      slotEl?.classList.toggle("has-ink", strokes.length > 0);

      // 只在作答框内的笔迹变化时通知，框外演算不应重启识别。
      const signature = strokes.map((stroke) => `${stroke.id}:${stroke.points.length}`).join("|");
      if (signature === lastSlotSignature.current) return;
      lastSlotSignature.current = signature;
      onAnswerSlotChange(strokes);
    });

    const clearAnswerSlot = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const { strokes } = getAnswerSlotStrokes(engine.getDocument());
      if (strokes.length) engine.removeStrokesByIds(new Set(strokes.map((s) => s.id)));
    }, [getAnswerSlotStrokes]);

    const draft = useInkDraftPersistence({
      engine: engineInstance,
      source,
      questionId,
      defaultPaper,
      worldDims: { width: worldPageW, height: worldPageH },
      onHasInkChange,
    });
    const { flushDraft, handleDocumentChange: persistDocumentChange, updateHasInk } = draft;

    const applyPreset = useCallback((key: string) => {
      const engine = engineRef.current;
      const preset = INK_PRESETS.find((option) => option.key === key);
      if (!engine || !preset) return false;
      engine.setTool(preset.tool);
      engine.setColor(preset.color);
      lastPenRef.current = { tool: preset.tool, color: preset.color };
      return true;
    }, []);

    const toggleEraser = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      if (isEraser(engine.getState().tool)) {
        engine.setTool(lastPenRef.current.tool);
        engine.setColor(lastPenRef.current.color);
      } else {
        engine.setTool(lastEraserKindRef.current);
      }
    }, []);

    const toggleEraserKind = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const nextKind =
        lastEraserKindRef.current === "eraser-stroke" ? "eraser-split" : "eraser-stroke";
      lastEraserKindRef.current = nextKind;
      setEraserKind(nextKind);
      engine.setTool(nextKind);
    }, []);

    const handleAddPage = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const scratchCount = engine.getState().pages.filter((p) => p.role === "scratch").length;
      engine.addPage("scratch", `演草 ${scratchCount + 1}`);
    }, []);

    const {
      radialMenu,
      handleSecondaryBarrel,
      setHoveredIndex: setRadialHoveredIndex,
      close: closeRadialMenu,
    } = useBarrelRadialMenu({
      containerRef: sheetRef,
      outerRadius: RADIAL_OUTER_RADIUS,
      edgePadding: 10,
      fallbackSize: { width: 600, height: 400 },
      sectorFromDelta: sectorIndexFromDelta,
      onInstantDown: () => {
        if (secondaryBarrelModeRef.current !== "undo") return false;
        engineRef.current?.undo();
        return true;
      },
      onPickSector: (idx) => {
        const sector = RADIAL_SECTORS[idx];
        if (sector) executeRadialAction(sector.id);
      },
    });

    const executeRadialAction = useCallback(
      (actionId: RadialActionId) => {
        const engine = engineRef.current;
        if (!engine) return;
        switch (actionId) {
          case "preset-1":
            applyPreset("1");
            break;
          case "preset-2":
            applyPreset("2");
            break;
          case "preset-3":
            applyPreset("3");
            break;
          case "preset-4":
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
          case "redo":
            if (engine.getState().canRedo) engine.redo();
            break;
          case "undo":
            if (engine.getState().canUndo) engine.undo();
            break;
        }
        closeRadialMenu();
      },
      [applyPreset, closeRadialMenu, handleAddPage, toggleEraser],
    );

    useEffect(() => {
      closeRadialMenu();
      setOcrResult(null);
      setOcrError(null);
      setOcrCopied(false);
    }, [questionId, closeRadialMenu]);

    const handleMathOcr = useCallback(async () => {
      if (ocrBusy) return;
      const engine = engineRef.current;
      const doc = engine?.getDocument();
      const activePage = doc?.pages.find((p) => p.id === doc.activePageId) ?? doc?.pages[0] ?? null;
      const strokes = activePage?.strokes ?? [];
      if (strokes.length === 0) return;

      const exported = exportStrokesToOcrPng(strokes);
      if (!exported?.base64) {
        setOcrError("无法导出手写笔迹，重试一次。");
        return;
      }

      setOcrBusy(true);
      setOcrError(null);
      setOcrCopied(false);
      try {
        const res = await practiceApi.recognizeHandwriting(exported.base64, "math");
        const recognized = (res.latex || res.text || "").trim();
        if (!recognized) {
          setOcrError("未识别出公式或文字，写清晰些再试。");
          setOcrResult(null);
        } else {
          setOcrResult(recognized);
        }
      } catch (err) {
        setOcrError(formatPracticeError(err, "手写识别失败，检查服务后重试。"));
      } finally {
        setOcrBusy(false);
      }
    }, [ocrBusy]);

    // Mount InkEngine once; destroy on unmount after flushing pending writes.
    useEffect(() => {
      const stageEl = stageRef.current;
      if (!stageEl) return;

      const engine = new InkEngine(stageEl, {
        theme: resolveDocumentTheme(),
        defaultPaper: defaultPaperRef.current,
        penOnlyMode,
        barrelAction,
        stabilizer,
        canvasLocked: true,
        singlePage: true,
        fitToPage: sheetMode === "physical",
        fullBleed: true,
        pageWidth: worldDimsRef.current.width,
        pageHeight: worldDimsRef.current.height,
        initialPenWidth: 3.0,
        onStateChange: (nextState) => {
          setEngineState(nextState);
          if (nextState.tool === "pen" || nextState.tool === "highlighter") {
            lastPenRef.current = { tool: nextState.tool, color: nextState.color };
          } else if (nextState.tool === "eraser-stroke" || nextState.tool === "eraser-split") {
            lastEraserKindRef.current = nextState.tool;
            setEraserKind(nextState.tool);
          }
          updateHasInk(nextState.totalStrokes > 0);
        },
        onSecondaryBarrel: handleSecondaryBarrel,
        onDocumentChange: (doc) => {
          onDocumentChangeRef.current?.(doc);
          notifyAnswerSlotChange(doc);
          persistDocumentChange(doc);
        },
      });

      engineRef.current = engine;
      setEngineInstance(engine);
      setEngineState(engine.getState());

      const unsubTheme = subscribeDocumentTheme((nextTheme) => {
        setTheme(nextTheme);
        engine.setTheme(nextTheme);
      });

      return () => {
        unsubTheme();
        void flushDraft();
        engine.destroy();
        engineRef.current = null;
        setEngineInstance(null);
      };
    }, [flushDraft, handleSecondaryBarrel, persistDocumentChange, updateHasInk]);

    // Sync ergonomic preferences live without recreating the canvas engine.
    useEffect(() => {
      engineRef.current?.setPenOnlyMode(penOnlyMode);
    }, [penOnlyMode]);
    useEffect(() => {
      engineRef.current?.setBarrelAction(barrelAction);
    }, [barrelAction]);
    useEffect(() => {
      engineRef.current?.setStabilizer(stabilizer);
    }, [stabilizer]);
    useEffect(() => {
      engineRef.current?.setSheetLayout(sheetMode === "physical", true);
    }, [sheetMode]);
    useEffect(() => {
      engineRef.current?.setDefaultPageDims(worldPageW, worldPageH);
    }, [worldPageW, worldPageH]);
    useEffect(() => {
      setFocusToolsOpen(false);
    }, [focusMode]);

    // Measure available desk area when 1:1 physical sheet mode is active.
    useEffect(() => {
      const deskEl = deskRef.current;
      if (!deskEl) return;
      const updateSize = () => {
        const rect = deskEl.getBoundingClientRect();
        const padX = useExternalControls ? 0 : 16;
        const padY = useExternalControls ? 0 : 8;
        const width = Math.max(0, rect.width - padX);
        const height = Math.max(0, rect.height - padY);
        setDeskSize((prev) =>
          Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
            ? prev
            : { width, height },
        );
      };
      updateSize();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(updateSize);
      ro.observe(deskEl);
      return () => ro.disconnect();
    }, [useExternalControls]);

    const toggleOtdAspectLock = useCallback(() => {
      setOtdAspectLock((prev) => {
        const next = !prev;
        try {
          window.localStorage?.setItem("pw:otd-aspect-lock", next ? "1" : "0");
        } catch {
          // Ignore storage errors.
        }
        return next;
      });
    }, []);

    const updateSecondaryBarrelMode = useCallback((mode: "radial" | "undo") => {
      setSecondaryBarrelMode(mode);
      try {
        window.localStorage?.setItem("pw:pen-btn2-mode", mode);
      } catch {
        // Ignore storage errors.
      }
    }, []);

    const toggleOtdAutoLock = useCallback(() => {
      setOtdAutoLockValue(!effectiveOtdAutoLock);
    }, [effectiveOtdAutoLock, setOtdAutoLockValue]);

    const handleRestoreOtdFull = useCallback(() => {
      const promise = restoreTabletFull();
      setOtdAutoLockValue(false);
      void promise;
    }, [restoreTabletFull, setOtdAutoLockValue]);

    const selectTabletPlacement = useCallback(
      (nextOrientation: InkTabletOrientation, nextPortraitRotation?: InkPortraitRotation) => {
        invalidateSentArea();
        setOrientationValue(nextOrientation);
        if (nextOrientation === "portrait" && nextPortraitRotation) {
          setPortraitRotationValue(nextPortraitRotation);
        }
      },
      [invalidateSentArea, setOrientationValue, setPortraitRotationValue],
    );

    useInkShortcuts({
      enabled: shortcutsEnabled,
      questionId,
      engineRef,
      stageRef,
      applyPreset,
      toggleEraser,
      toggleEraserKind,
      toggleOtdAutoLock,
    });

    useEffect(() => {
      if (!shortcutsEnabled) return;
      const onPaste = (e: ClipboardEvent) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
        ) {
          return;
        }
        const imageBlob = extractImageBlobFromClipboardEvent(e);
        if (imageBlob) {
          e.preventDefault();
          void readImageBlob(imageBlob).then((decoded) => {
            if (decoded) {
              engineRef.current?.addImage(decoded, { selectAfter: true });
            }
          });
          return;
        }
        const text = e.clipboardData?.getData("text/plain") ?? "";
        const html = e.clipboardData?.getData("text/html") ?? "";
        if (!text && !html) return;
        const cleaned = extractReadableTextFromClipboard(text, html);
        const item = cleaned ? engineRef.current?.addText(cleaned) : null;
        if (item) e.preventDefault();
      };
      window.addEventListener("paste", onPaste);
      return () => window.removeEventListener("paste", onPaste);
    }, [shortcutsEnabled]);

    useImperativeHandle(
      ref,
      () => ({
        toggleFocusTools: () => {
          setFocusToolsOpen((v) => !v);
        },
        clearAnswerSlot,
        getInkDocument: () => {
          const doc = engineRef.current?.getDocument();
          if (!doc || countDocumentStrokes(doc) === 0) return null;
          return doc;
        },
        flushDraft,
      }),
      [clearAnswerSlot, flushDraft],
    );

    const isEraserActive = isEraser(engineState.tool);
    const modifierText = MODIFIER_LABELS[engineState.activeModifier];
    const showFullHud = !focusMode || focusToolsOpen;
    const isOtdLocked = tablet.locked;
    const otdAvailable = tablet.available;

    const topChromeContent =
      focusMode && !focusToolsOpen && topCenterSlot ? (
        <div className="pw-ink-chrome-top is-focus-mini">
          <div className="pw-focus-mini-wrap">{topCenterSlot}</div>
        </div>
      ) : showFullHud ? (
        <div className="pw-ink-chrome-top">
          <div className="pw-ink-hud-top">
            {topCenterSlot ? <div className="pw-ink-hud-center">{topCenterSlot}</div> : null}

            <div className="pw-ink-hud-pill pw-ink-status-group">
              {modifierText ? <span className="pw-ink-modifier-pill">{modifierText}</span> : null}
              {draft.saveStatus !== "saved" ? (
                <span className={`pw-ink-save-state is-${draft.saveStatus}`}>
                  {SAVE_STATUS_LABELS[draft.saveStatus]}
                </span>
              ) : null}
              {engineState.totalStrokes > 0 ? (
                <button
                  type="button"
                  data-testid="ink-math-ocr"
                  className={`pw-ink-hud-btn is-compact ${ocrResult ? "is-active" : ""}`}
                  aria-disabled={ocrBusy || undefined}
                  aria-busy={ocrBusy || undefined}
                  onClick={() => void handleMathOcr()}
                  title="手写转公式 / 识字"
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{ocrBusy ? "识别中…" : "转公式"}</span>
                </button>
              ) : null}
              <button
                type="button"
                data-testid="ink-clear-page"
                className="pw-ink-hud-btn is-icon"
                onClick={() => engineRef.current?.clearActivePage()}
                title="清空当前页（可撤销）"
                aria-label="清空当前页"
              >
                <Trash2 size={13} />
              </button>
              {tablet.status?.supported ? (
                <button
                  type="button"
                  data-testid="ink-otd-toggle"
                  aria-expanded={otdOpen}
                  className={`pw-ink-hud-btn is-compact ${
                    otdOpen || isOtdLocked ? "is-active" : ""
                  }`}
                  onClick={() => setOtdOpen((v) => !v)}
                  title="数位板设置（按 L 切换区域锁定）"
                  aria-label={isOtdLocked ? "数位板设置（已锁定区域）" : "数位板设置"}
                >
                  {isOtdLocked ? (
                    <span className="pw-otd-dot" aria-hidden="true" />
                  ) : effectiveOtdAutoLock && (!otdAvailable || tablet.syncError) ? (
                    <span className="pw-otd-dot is-warn" aria-hidden="true" />
                  ) : null}
                  <span>数位板</span>
                </button>
              ) : null}
              {onToggleFocus && focusMode ? (
                <button
                  type="button"
                  className="pw-ink-hud-btn is-compact is-active"
                  data-testid="ink-focus-toggle"
                  onClick={onToggleFocus}
                  title="退出专注模式（F）"
                  aria-label="退出专注模式"
                >
                  <Minimize2 size={13} aria-hidden="true" />
                  <span className="pw-ink-aux-label">退出专注</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null;

    const wingGap = 28;
    const wingStyleBase = sheetSize
      ? { width: `${sheetSize.width}px`, height: `${sheetSize.height}px` }
      : undefined;

    const deskElement = (
      <div
        ref={deskRef}
        className={`pw-ink-desk ${leftDeskWing || rightDeskWing ? "has-carousel-wings" : ""}`}
        data-edge-dwell={edgeDwell ?? undefined}
      >
        {leftDeskWing && sheetSize ? (
          <div
            className="pw-carousel-wing-slot is-left"
            style={{
              ...wingStyleBase,
              right: `calc(50% + ${Math.round(sheetSize.width / 2) + wingGap}px)`,
            }}
          >
            {leftDeskWing}
          </div>
        ) : null}

        {sheetTransition?.exitingNode ? (
          <div
            key={sheetTransition.key}
            className={`pw-carousel-ghost is-exit-${sheetTransition.dir > 0 ? "left" : "right"} ${
              sheetTransition.exitingCompleted ? "is-completed" : ""
            } ${sheetTransition.exitingOutcome ? `is-${sheetTransition.exitingOutcome}` : ""}`}
            style={wingStyleBase}
            aria-hidden="true"
          >
            <div className="pw-ink-sheet-question is-preview">{sheetTransition.exitingNode}</div>
          </div>
        ) : null}

        <div
          ref={sheetRef}
          className="pw-ink-sheet"
          data-testid="ink-sheet"
          data-tool={engineState.tool}
          data-color={engineState.color}
          data-stylus={engineState.detectedStylus}
          data-page={
            engineState.pages.findIndex((page) => page.id === engineState.activePageId) + 1
          }
          data-strokes={
            engineState.pages.find((page) => page.id === engineState.activePageId)?.strokeCount
          }
          data-sheet-mode={sheetMode}
          data-orientation={effectiveOrientation}
          data-physical-scale={
            sheetSize ? (sheetSize.isExactPhysical ? "1" : sheetSize.scale.toFixed(2)) : undefined
          }
          data-otd-locked={isOtdLocked ? "true" : "false"}
          data-edge-dwell={edgeDwell ?? undefined}
          style={
            sheetSize
              ? { width: `${sheetSize.width}px`, height: `${sheetSize.height}px` }
              : undefined
          }
        >
          {effectiveStemOnPaper && paperQuestion && isFirstPage ? (
            <div
              className="pw-ink-sheet-question"
              data-testid="ink-sheet-question"
              aria-hidden="true"
            >
              {paperQuestion}
            </div>
          ) : null}
          <div ref={stageRef} className="pw-ink-stage" data-testid="ink-canvas-stage" />
          {engineState.selectionScreenRect && !radialMenu ? (
            <SelectionActionBar
              rect={engineState.selectionScreenRect}
              containerWidth={sheetRef.current?.clientWidth || 600}
              containerHeight={sheetRef.current?.clientHeight || 400}
              theme={theme}
              onScale={(factor) => engineRef.current?.scaleSelected(factor)}
              onRecolor={(color) => engineRef.current?.recolorSelected(color)}
              onDuplicate={() => engineRef.current?.duplicateSelected()}
              onDelete={() => engineRef.current?.deleteSelected()}
            />
          ) : null}
          {radialMenu ? (
            <PenRadialPalette
              x={radialMenu.x}
              y={radialMenu.y}
              mode={radialMenu.mode}
              hoveredIndex={radialMenu.hoveredIndex}
              theme={theme}
              engineState={engineState}
              isEraserActive={isEraserActive}
              onHoverChange={setRadialHoveredIndex}
              onSelect={executeRadialAction}
              onClose={closeRadialMenu}
            />
          ) : null}
          {ocrResult || ocrError ? (
            <div
              className="pw-ink-ocr-bar"
              data-testid="ink-ocr-bar"
              role={ocrError ? "alert" : "status"}
            >
              {ocrError ? (
                <span className="pw-ink-ocr-err">{ocrError}</span>
              ) : (
                <>
                  <code className="pw-ink-ocr-code">{ocrResult}</code>
                  <div className="pw-ink-ocr-actions">
                    {onInsertOcrText ? (
                      <button
                        type="button"
                        className="pw-ink-hud-btn is-compact is-active"
                        onClick={() => {
                          if (ocrResult) onInsertOcrText(ocrResult);
                        }}
                      >
                        插入作答
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="pw-ink-hud-btn is-compact"
                      onClick={() => {
                        if (!ocrResult) return;
                        void navigator.clipboard?.writeText(ocrResult).catch(() => {});
                        setOcrCopied(true);
                        window.setTimeout(() => setOcrCopied(false), 1600);
                      }}
                    >
                      {ocrCopied ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                      <span>{ocrCopied ? "已复制" : "复制"}</span>
                    </button>
                  </div>
                </>
              )}
              <button
                type="button"
                className="pw-ink-hud-btn is-icon"
                aria-label="关闭识别结果"
                onClick={() => {
                  setOcrResult(null);
                  setOcrError(null);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>

        {rightDeskWing && sheetSize ? (
          <div
            className="pw-carousel-wing-slot is-right"
            style={{
              ...wingStyleBase,
              left: `calc(50% + ${Math.round(sheetSize.width / 2) + wingGap}px)`,
            }}
          >
            {rightDeskWing}
          </div>
        ) : null}

        {sheetMode === "physical" && sheetSize && !sheetSize.isExactPhysical ? (
          <span className="pw-ink-sheet-caption" role="status">
            {`窗口偏小，已缩至 ${Math.round(sheetSize.scale * 100)}%，扩大窗口或按 F 进入专注模式可恢复 1:1。`}
          </span>
        ) : null}
      </div>
    );

    const otdPopoverContent = (
      <TabletSettingsPopover
        open={otdOpen}
        onClose={() => setOtdOpen(false)}
        tablet={tablet}
        layout={layout}
        effectiveOtdAutoLock={effectiveOtdAutoLock}
        onToggleOtdAutoLock={toggleOtdAutoLock}
        onRestoreFull={handleRestoreOtdFull}
        effectiveOrientation={effectiveOrientation}
        effectivePortraitRotation={effectivePortraitRotation}
        onSelectPlacement={selectTabletPlacement}
        sheetMode={sheetMode}
        onSheetModeChange={onSheetModeChange}
        otdAspectLock={otdAspectLock}
        onToggleOtdAspectLock={toggleOtdAspectLock}
        secondaryBarrelMode={secondaryBarrelMode}
        onSecondaryBarrelModeChange={updateSecondaryBarrelMode}
        eraserKind={eraserKind}
        onToggleEraserKind={toggleEraserKind}
        zoom={engineState.zoom}
        onZoomIn={() => engineRef.current?.zoomBy(ZOOM_IN)}
        onZoomOut={() => engineRef.current?.zoomBy(ZOOM_OUT)}
        onResetView={() => engineRef.current?.resetView()}
        safeOffsetY={safeOffsetY}
        onOffsetYChange={setOtdOffsetYValue}
        onTabletPxPerMmChange={onTabletPxPerMmChange}
        remeasureKey={`${sheetSize?.width ?? 0}x${sheetSize?.height ?? 0}|${focusMode}|${safeOffsetY}|${originSampleTick}`}
      />
    );

    const externalControls =
      useExternalControls && controlsHost
        ? createPortal(
            <>
              {topChromeContent}
              {otdPopoverContent}
            </>,
            controlsHost,
          )
        : null;

    return (
      <div
        className={`pw-ink-board ${sheetMode === "physical" ? "is-physical" : "is-full-bleed"} ${
          useExternalControls ? "is-external-controls" : ""
        } ${focusMode ? "is-focus-mode" : ""}`}
        data-testid="math-ink-board"
      >
        {!useExternalControls ? topChromeContent : null}
        {deskElement}
        {!useExternalControls ? otdPopoverContent : null}
        {externalControls}
      </div>
    );
  },
);

MathInkBoard.displayName = "MathInkBoard";
