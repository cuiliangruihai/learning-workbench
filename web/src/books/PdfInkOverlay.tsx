import React, { useCallback, useEffect, useRef } from "react";
import {
  buildRulerPoints,
  buildShapePoints,
  buildStrokeOutline,
  clamp,
  clampTranslationToBounds,
  computeSelectionBounds,
  computeStrokeBBox,
  createInkId,
  drawStroke,
  fillOutline,
  filterJitter,
  findStrokesHit,
  findStrokesInRect,
  getInkPalette,
  hitTestStroke,
  isPressureless,
  normalizeRect,
  pointInRect,
  PressureFilter,
  quantizeCoord,
  quantizePressure,
  recognizeShape,
  shapeCenter,
  snapRulerEnd,
  splitStrokeByEraser,
  strokeFillStyle,
  StrokeStabilizer,
  translateStroke,
  updateShapeFromPointer,
  type EraserCapsule,
  type InkBarrelAction,
  type InkColorRole,
  type InkPenOnlyMode,
  type InkRect,
  type InkStabilizerLevel,
  type InkStroke,
  type InkTheme,
  type RecognizedShape,
} from "@workbench/ink-kit";
import type { SecondaryBarrelEvent } from "@/tablet";

export type PdfInkTool = "pen" | "highlighter" | "eraser" | "select";
export type PdfEraserKind = "eraser-stroke" | "eraser-split";

const HIGHLIGHT_WORLD_WIDTH = 12.0;
const STROKE_ERASER_RADIUS = 9.0;
const SPLIT_ERASER_RADIUS = 7.5;
const SELECTION_HIT_PAD_PX = 8;
const TAP_SELECT_MAX_PX = 4;
const MOVE_COMMIT_EPSILON = 0.2;
const SHAPE_HOLD_MS = 380;
const SHAPE_HOLD_TOLERANCE_PX = 8;

export interface PdfInkOverlayProps {
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  active: boolean;
  enabled: boolean;
  tool: PdfInkTool;
  eraserKind: PdfEraserKind;
  color: InkColorRole;
  penWidth: number;
  penOnlyMode: InkPenOnlyMode;
  barrelAction: InkBarrelAction;
  stabilizer: InkStabilizerLevel;
  springEraser: boolean;
  springPan: boolean;
  rulerMode: boolean;
  theme: InkTheme;
  strokes: readonly InkStroke[];
  onCommitStroke: (pageNumber: number, stroke: InkStroke) => void;
  onReplaceStrokes: (pageNumber: number, before: InkStroke[], after: InkStroke[]) => void;
  onSecondaryBarrel?: (ev: SecondaryBarrelEvent) => void;
  onInteract?: () => void;
}

interface ActiveDraw {
  pointerId: number;
  tool: "pen" | "highlighter";
  color: InkColorRole;
  width: number;
  ruler: boolean;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lastPressure: number;
  filter: PressureFilter;
  stabilizer: StrokeStabilizer;
  points: number[];
  snappedShape: RecognizedShape | null;
  baseShape: RecognizedShape | null;
  shapeBaseDist: number;
  holdAnchorCssX: number;
  holdAnchorCssY: number;
}

interface ActiveErase {
  pointerId: number;
  eraserKind: PdfEraserKind;
  before: InkStroke[];
  current: InkStroke[];
  last: { x: number; y: number };
  didChange: boolean;
}

interface ActivePan {
  pointerId: number;
  scroller: HTMLElement;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
}

interface ActiveBarrel {
  pointerId: number;
  lastX: number;
  lastY: number;
}

interface ActiveMarquee {
  pointerId: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

interface ActiveMove {
  pointerId: number;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
  startBounds: InkRect;
  before: InkStroke[];
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function drawStrokeWithBlend(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  theme: InkTheme,
): void {
  const useMultiply = stroke.tool === "highlighter" && theme === "light";
  if (useMultiply) ctx.globalCompositeOperation = "multiply";
  drawStroke(ctx, stroke, theme);
  if (useMultiply) ctx.globalCompositeOperation = "source-over";
}

function applyEraserSegment(
  strokes: InkStroke[],
  capsule: EraserCapsule,
  split: boolean,
): InkStroke[] {
  let next: InkStroke[] | undefined;
  for (let i = 0; i < strokes.length; i += 1) {
    const stroke = strokes[i];
    if (split) {
      const pieces = splitStrokeByEraser(stroke, capsule);
      if (pieces !== null) {
        next ??= strokes.slice(0, i);
        for (const piece of pieces) next.push(piece);
        continue;
      }
    } else if (hitTestStroke(stroke, capsule)) {
      next ??= strokes.slice(0, i);
      continue;
    }
    next?.push(stroke);
  }
  return next ?? strokes;
}

/**
 * Per-page PDF ink overlay matching `InkEngine` ergonomics:
 * pressure & stabilizer pipeline, pen-only palm rejection, barrel eraser/pan,
 * stroke vs split eraser, Shift straight-line ruler, Space drag pan, and hover cursor previews.
 */
export const PdfInkOverlay: React.FC<PdfInkOverlayProps> = React.memo(function PdfInkOverlay({
  pageNumber,
  width,
  height,
  scale,
  active,
  enabled,
  tool,
  eraserKind,
  color,
  penWidth,
  penOnlyMode,
  barrelAction,
  stabilizer,
  springEraser,
  springPan,
  rulerMode,
  theme,
  strokes,
  onCommitStroke,
  onReplaceStrokes,
  onSecondaryBarrel,
  onInteract,
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<ActiveDraw | null>(null);
  const eraseRef = useRef<ActiveErase | null>(null);
  const panRef = useRef<ActivePan | null>(null);
  const barrelRef = useRef<ActiveBarrel | null>(null);
  const marqueeRef = useRef<ActiveMarquee | null>(null);
  const moveRef = useRef<ActiveMove | null>(null);
  const selectedIdsRef = useRef<Set<string>>(new Set());
  const selectionBoundsRef = useRef<InkRect | null>(null);
  const hoverWorldRef = useRef<{ x: number; y: number; buttons: number } | null>(null);
  const detectedStylusRef = useRef(false);
  const rafRef = useRef(0);
  const shapeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const eraserKindRef = useRef(eraserKind);
  eraserKindRef.current = eraserKind;
  const colorRef = useRef(color);
  colorRef.current = color;
  const penWidthRef = useRef(penWidth);
  penWidthRef.current = penWidth;
  const penOnlyModeRef = useRef(penOnlyMode);
  penOnlyModeRef.current = penOnlyMode;
  const barrelActionRef = useRef(barrelAction);
  barrelActionRef.current = barrelAction;
  const stabilizerRef = useRef(stabilizer);
  stabilizerRef.current = stabilizer;
  const springEraserRef = useRef(springEraser);
  springEraserRef.current = springEraser;
  const springPanRef = useRef(springPan);
  springPanRef.current = springPan;
  const rulerModeRef = useRef(rulerMode);
  rulerModeRef.current = rulerMode;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const isInkingAllowed = (pointerType: string, pressure: number): boolean => {
    const mode = penOnlyModeRef.current;
    if (pointerType === "pen") return true;
    if (mode === "pen-only") return false;
    if (mode === "all") return true;
    if (pointerType === "mouse") return true;
    return !detectedStylusRef.current && !isPressureless(pointerType, pressure);
  };

  const paintAll = useCallback(
    (overrideStrokes?: readonly InkStroke[]) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      const pxW = Math.max(1, Math.floor(width * dpr));
      const pxH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pxW, pxH);

      const s = scaleRef.current * dpr;
      ctx.setTransform(s, 0, 0, s, 0, 0);

      const curTheme = themeRef.current;
      const palette = getInkPalette(curTheme);
      const list = overrideStrokes ?? strokesRef.current;
      const activeMove = moveRef.current;
      const selectedIds = selectedIdsRef.current;
      for (const stroke of list) {
        if (activeMove && selectedIds.has(stroke.id)) continue;
        drawStrokeWithBlend(ctx, stroke, curTheme);
      }

      if (activeMove && selectedIds.size > 0) {
        ctx.save();
        ctx.translate(activeMove.dx, activeMove.dy);
        for (const stroke of list) {
          if (!selectedIds.has(stroke.id)) continue;
          drawStrokeWithBlend(ctx, stroke, curTheme);
        }
        ctx.restore();
      }

      const activeMarquee = marqueeRef.current;
      if (activeMarquee) {
        const mRect = normalizeRect(
          activeMarquee.startX,
          activeMarquee.startY,
          activeMarquee.curX,
          activeMarquee.curY,
        );
        const hits = findStrokesInRect(list, mRect);
        if (hits.length > 0) {
          ctx.save();
          ctx.fillStyle = palette.blue;
          ctx.globalAlpha = 0.24;
          for (const hit of hits) {
            fillOutline(ctx, buildStrokeOutline(hit.points, hit.width, hit.tool));
          }
          ctx.restore();
        }
        ctx.save();
        ctx.fillStyle = palette.blue;
        ctx.globalAlpha = 0.08;
        ctx.fillRect(mRect[0], mRect[1], mRect[2] - mRect[0], mRect[3] - mRect[1]);
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = palette.blue;
        ctx.lineWidth = Math.max(0.8, 1.25 / Math.max(0.25, scaleRef.current));
        ctx.setLineDash([
          4 / Math.max(0.25, scaleRef.current),
          3 / Math.max(0.25, scaleRef.current),
        ]);
        ctx.strokeRect(mRect[0], mRect[1], mRect[2] - mRect[0], mRect[3] - mRect[1]);
        ctx.restore();
      }

      const selBounds = selectionBoundsRef.current;
      if (selBounds && selectedIds.size > 0) {
        const invScale = 1 / Math.max(0.25, scaleRef.current);
        const pad = 6 * invScale;
        const bx = selBounds[0] + (activeMove?.dx ?? 0) - pad;
        const by = selBounds[1] + (activeMove?.dy ?? 0) - pad;
        const bw = selBounds[2] - selBounds[0] + pad * 2;
        const bh = selBounds[3] - selBounds[1] + pad * 2;
        ctx.save();
        ctx.fillStyle = palette.blue;
        ctx.globalAlpha = 0.05;
        ctx.fillRect(bx, by, bw, bh);
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = palette.blue;
        ctx.lineWidth = Math.max(0.9, 1.4 * invScale);
        ctx.setLineDash([5 * invScale, 4 * invScale]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }

      const activeStroke = drawRef.current;
      if (activeStroke) {
        const previewPoints = activeStroke.ruler
          ? buildRulerPoints(
              activeStroke.startX,
              activeStroke.startY,
              activeStroke.endX,
              activeStroke.endY,
              activeStroke.lastPressure,
            )
          : activeStroke.snappedShape
            ? buildShapePoints(activeStroke.snappedShape, activeStroke.lastPressure)
            : activeStroke.points;
        if (previewPoints.length >= 3) {
          const outline = buildStrokeOutline(previewPoints, activeStroke.width, activeStroke.tool);
          const { fill, alpha } = strokeFillStyle(activeStroke.tool, activeStroke.color, curTheme);
          const useMultiply = activeStroke.tool === "highlighter" && curTheme === "light";
          if (useMultiply) ctx.globalCompositeOperation = "multiply";
          ctx.fillStyle = fill;
          ctx.globalAlpha = alpha;
          fillOutline(ctx, outline);
          ctx.globalAlpha = 1;
          if (useMultiply) ctx.globalCompositeOperation = "source-over";
        }
        if (activeStroke.ruler) {
          ctx.save();
          ctx.strokeStyle = palette.guides;
          ctx.lineWidth = Math.max(0.8, 1 / Math.max(0.25, scaleRef.current));
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(activeStroke.startX, activeStroke.startY);
          ctx.lineTo(activeStroke.endX, activeStroke.endY);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Draw hover cursor preview matching InkEngine (nib dot or eraser ring + hit preview).
      const hover = hoverWorldRef.current;
      if (hover && enabled && !panRef.current) {
        const eraserActive =
          eraseRef.current !== null ||
          springEraserRef.current ||
          toolRef.current === "eraser" ||
          (barrelActionRef.current === "eraser" && (hover.buttons & 2) !== 0) ||
          (hover.buttons & 32) !== 0;

        if (eraserActive && !springPanRef.current) {
          const kind = eraseRef.current?.eraserKind ?? eraserKindRef.current;
          const radius = kind === "eraser-split" ? SPLIT_ERASER_RADIUS : STROKE_ERASER_RADIUS;
          if (kind === "eraser-stroke") {
            const hits = findStrokesHit(list, {
              ax: hover.x,
              ay: hover.y,
              bx: hover.x,
              by: hover.y,
              radius,
            });
            if (hits.length > 0) {
              ctx.save();
              ctx.fillStyle = palette.eraserPreview;
              for (const hit of hits) {
                fillOutline(ctx, buildStrokeOutline(hit.points, hit.width + 1.2, hit.tool));
              }
              ctx.restore();
            }
          }
          ctx.save();
          ctx.strokeStyle = palette.eraserPreview;
          ctx.lineWidth = Math.max(1, 1.4 / Math.max(0.25, scaleRef.current));
          if (kind === "eraser-split") ctx.setLineDash([3, 2]);
          ctx.beginPath();
          ctx.arc(hover.x, hover.y, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (!springPanRef.current && toolRef.current === "select") {
          const invScale = 1 / Math.max(0.25, scaleRef.current);
          const sel = selectionBoundsRef.current;
          const inside =
            sel !== null &&
            selectedIdsRef.current.size > 0 &&
            pointInRect(hover.x, hover.y, sel, SELECTION_HIT_PAD_PX * invScale);
          const arm = (inside || moveRef.current ? 7 : 6) * invScale;
          ctx.save();
          ctx.strokeStyle = palette.blue;
          ctx.lineWidth = Math.max(0.9, 1.3 * invScale);
          ctx.beginPath();
          ctx.moveTo(hover.x - arm, hover.y);
          ctx.lineTo(hover.x + arm, hover.y);
          ctx.moveTo(hover.x, hover.y - arm);
          ctx.lineTo(hover.x, hover.y + arm);
          ctx.stroke();
          ctx.restore();
        } else if (!springPanRef.current && !drawRef.current) {
          const isHighlight = toolRef.current === "highlighter";
          const radius = (isHighlight ? HIGHLIGHT_WORLD_WIDTH : penWidthRef.current) * 0.5;
          const { fill } = strokeFillStyle(
            isHighlight ? "highlighter" : "pen",
            isHighlight ? "highlight" : colorRef.current,
            curTheme,
          );
          ctx.save();
          ctx.fillStyle = fill;
          ctx.globalAlpha = isHighlight ? 0.5 : 0.72;
          ctx.beginPath();
          ctx.arc(hover.x, hover.y, Math.max(1.2, radius), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    },
    [enabled, height, width],
  );

  const schedulePaint = useCallback(
    (overrideStrokes?: readonly InkStroke[]) => {
      if (rafRef.current) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        paintAll(overrideStrokes);
      });
    },
    [paintAll],
  );

  useEffect(() => {
    if (!active && strokes.length === 0) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }
    if (!active) return;
    paintAll();
  }, [
    active,
    enabled,
    eraserKind,
    height,
    paintAll,
    penWidth,
    scale,
    springEraser,
    springPan,
    strokes,
    theme,
    tool,
    color,
    width,
  ]);

  useEffect(() => {
    if (!enabled || tool !== "select") {
      if (selectedIdsRef.current.size > 0 || selectionBoundsRef.current) {
        selectedIdsRef.current.clear();
        selectionBoundsRef.current = null;
      }
      marqueeRef.current = null;
      moveRef.current = null;
      schedulePaint();
    }
  }, [enabled, tool, schedulePaint]);

  useEffect(() => {
    if (selectedIdsRef.current.size === 0) return;
    const present = new Set(strokes.map((s) => s.id));
    for (const id of selectedIdsRef.current) {
      if (!present.has(id)) selectedIdsRef.current.delete(id);
    }
    selectionBoundsRef.current =
      selectedIdsRef.current.size > 0
        ? computeSelectionBounds(strokes, selectedIdsRef.current)
        : null;
  }, [strokes]);

  useEffect(() => {
    if (!enabled || !active || tool !== "select") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (selectedIdsRef.current.size === 0 || isEditableTarget(e.target)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        selectedIdsRef.current.clear();
        selectionBoundsRef.current = null;
        schedulePaint();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        const ids = new Set(selectedIdsRef.current);
        selectedIdsRef.current.clear();
        selectionBoundsRef.current = null;
        const before = strokesRef.current.slice();
        const after = before.filter((s) => !ids.has(s.id));
        if (after.length !== before.length) onReplaceStrokes(pageNumber, before, after);
        schedulePaint();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, enabled, onReplaceStrokes, pageNumber, schedulePaint, tool]);

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (shapeTimerRef.current !== null) {
        clearTimeout(shapeTimerRef.current);
        shapeTimerRef.current = null;
      }
    },
    [],
  );

  const clearShapeTimer = () => {
    if (shapeTimerRef.current !== null) {
      clearTimeout(shapeTimerRef.current);
      shapeTimerRef.current = null;
    }
  };

  const scheduleShapeHoldCheck = (pointerId: number) => {
    clearShapeTimer();
    shapeTimerRef.current = setTimeout(() => {
      shapeTimerRef.current = null;
      const draw = drawRef.current;
      if (!draw || draw.pointerId !== pointerId || draw.ruler || draw.snappedShape) return;
      const recognized = recognizeShape(draw.points);
      if (!recognized) return;
      const center = shapeCenter(recognized);
      draw.snappedShape = recognized;
      draw.baseShape = recognized;
      draw.shapeBaseDist = Math.hypot(draw.endX - center.x, draw.endY - center.y);
      paintAll();
    }, SHAPE_HOLD_MS);
  };

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const s = scaleRef.current || 1;
    return {
      x: (e.clientX - rect.left) / s,
      y: (e.clientY - rect.top) / s,
    };
  };

  const toContainerCss = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const host =
      e.currentTarget.closest(".mw-pdf-stage") ?? e.currentTarget.closest(".mw-pdf-scroller");
    const rect = host?.getBoundingClientRect() ?? e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const capture = (el: HTMLCanvasElement, pointerId: number) => {
    try {
      el.setPointerCapture?.(pointerId);
    } catch {
      // Ignore synthetic pointers not tracked by the browser pointer registry.
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!enabled) return;
    if (e.pointerType === "pen") detectedStylusRef.current = true;
    onInteract?.();

    const isSecondaryBarrel = !springPanRef.current && ((e.buttons & 4) !== 0 || e.button === 1);
    if (isSecondaryBarrel && onSecondaryBarrel) {
      e.preventDefault();
      e.stopPropagation();
      capture(e.currentTarget, e.pointerId);
      const css = toContainerCss(e);
      barrelRef.current = { pointerId: e.pointerId, lastX: css.x, lastY: css.y };
      onSecondaryBarrel({ phase: "down", cssX: css.x, cssY: css.y });
      return;
    }

    const isTailEraser = (e.buttons & 32) !== 0 || e.button === 5;
    const isPrimaryBarrel = (e.buttons & 2) !== 0 || e.button === 2;
    const wantsPan =
      springPanRef.current ||
      (isPrimaryBarrel && barrelActionRef.current === "pan") ||
      (e.pointerType === "touch" && !isInkingAllowed("touch", e.pressure));

    if (wantsPan) {
      const scroller = e.currentTarget.closest<HTMLElement>(".mw-pdf-scroller");
      if (!scroller) return;
      e.preventDefault();
      e.stopPropagation();
      capture(e.currentTarget, e.pointerId);
      panRef.current = {
        pointerId: e.pointerId,
        scroller,
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: scroller.scrollLeft,
        startScrollTop: scroller.scrollTop,
      };
      return;
    }

    const wantsErase =
      isTailEraser ||
      (isPrimaryBarrel && barrelActionRef.current === "eraser") ||
      springEraserRef.current ||
      toolRef.current === "eraser";
    const world = toWorld(e);
    hoverWorldRef.current = { x: world.x, y: world.y, buttons: e.buttons };

    if (wantsErase) {
      e.preventDefault();
      e.stopPropagation();
      capture(e.currentTarget, e.pointerId);
      const kind = eraserKindRef.current;
      const before = strokesRef.current.slice();
      const radius = kind === "eraser-split" ? SPLIT_ERASER_RADIUS : STROKE_ERASER_RADIUS;
      const next = applyEraserSegment(
        before,
        { ax: world.x, ay: world.y, bx: world.x, by: world.y, radius },
        kind === "eraser-split",
      );
      const didChange = next !== before;
      eraseRef.current = {
        pointerId: e.pointerId,
        eraserKind: kind,
        before,
        current: next,
        last: world,
        didChange,
      };
      if (didChange) paintAll(next);
      return;
    }

    if (!isInkingAllowed(e.pointerType, e.pressure)) return;
    if (e.button !== 0 && (e.buttons & 1) === 0) return;

    e.preventDefault();
    e.stopPropagation();
    capture(e.currentTarget, e.pointerId);

    if (toolRef.current === "select") {
      const invScale = 1 / Math.max(0.25, scaleRef.current);
      const sel = selectionBoundsRef.current;
      if (
        sel &&
        selectedIdsRef.current.size > 0 &&
        pointInRect(world.x, world.y, sel, SELECTION_HIT_PAD_PX * invScale)
      ) {
        moveRef.current = {
          pointerId: e.pointerId,
          startX: world.x,
          startY: world.y,
          dx: 0,
          dy: 0,
          startBounds: sel,
          before: strokesRef.current.slice(),
        };
        schedulePaint();
        return;
      }
      selectedIdsRef.current.clear();
      selectionBoundsRef.current = null;
      marqueeRef.current = {
        pointerId: e.pointerId,
        startX: world.x,
        startY: world.y,
        curX: world.x,
        curY: world.y,
      };
      schedulePaint();
      return;
    }

    const drawTool: "pen" | "highlighter" =
      toolRef.current === "highlighter" ? "highlighter" : "pen";
    const drawColor: InkColorRole = drawTool === "highlighter" ? "highlight" : colorRef.current;
    const drawWidth = drawTool === "highlighter" ? HIGHLIGHT_WORLD_WIDTH : penWidthRef.current;
    const filter = new PressureFilter(e.pointerType, e.pressure);
    const stab = new StrokeStabilizer(stabilizerRef.current);
    const pt = stab.next(world.x, world.y, e.timeStamp);
    const pressure = filter.next(pt.x, pt.y, e.pressure, e.timeStamp);

    drawRef.current = {
      pointerId: e.pointerId,
      tool: drawTool,
      color: drawColor,
      width: drawWidth,
      ruler: rulerModeRef.current,
      startX: pt.x,
      startY: pt.y,
      endX: pt.x,
      endY: pt.y,
      lastPressure: Math.max(0.4, pressure),
      filter,
      stabilizer: stab,
      points: [quantizeCoord(pt.x), quantizeCoord(pt.y), quantizePressure(pressure)],
      snappedShape: null,
      baseShape: null,
      shapeBaseDist: 0,
      holdAnchorCssX: e.clientX,
      holdAnchorCssY: e.clientY,
    };
    schedulePaint();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const barrel = barrelRef.current;
    if (barrel && barrel.pointerId === e.pointerId) {
      e.preventDefault();
      const css = toContainerCss(e);
      barrel.lastX = css.x;
      barrel.lastY = css.y;
      onSecondaryBarrel?.({ phase: "move", cssX: css.x, cssY: css.y });
      return;
    }

    const pan = panRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      e.preventDefault();
      pan.scroller.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startX);
      pan.scroller.scrollTop = pan.startScrollTop - (e.clientY - pan.startY);
      return;
    }

    const world = toWorld(e);
    hoverWorldRef.current = { x: world.x, y: world.y, buttons: e.buttons };

    const erase = eraseRef.current;
    if (erase && erase.pointerId === e.pointerId) {
      e.preventDefault();
      const radius =
        erase.eraserKind === "eraser-split" ? SPLIT_ERASER_RADIUS : STROKE_ERASER_RADIUS;
      const next = applyEraserSegment(
        erase.current,
        { ax: erase.last.x, ay: erase.last.y, bx: world.x, by: world.y, radius },
        erase.eraserKind === "eraser-split",
      );
      erase.last = world;
      if (next !== erase.current) {
        erase.current = next;
        erase.didChange = true;
      }
      schedulePaint(erase.current);
      return;
    }

    const activeMove = moveRef.current;
    if (activeMove && activeMove.pointerId === e.pointerId) {
      e.preventDefault();
      const s = scaleRef.current || 1;
      const clamped = clampTranslationToBounds(
        activeMove.startBounds,
        world.x - activeMove.startX,
        world.y - activeMove.startY,
        width / s,
        height / s,
        0,
      );
      activeMove.dx = clamped.dx;
      activeMove.dy = clamped.dy;
      schedulePaint();
      return;
    }

    const activeMarquee = marqueeRef.current;
    if (activeMarquee && activeMarquee.pointerId === e.pointerId) {
      e.preventDefault();
      activeMarquee.curX = world.x;
      activeMarquee.curY = world.y;
      schedulePaint();
      return;
    }

    const draw = drawRef.current;
    if (!draw || draw.pointerId !== e.pointerId) {
      if (enabled) schedulePaint();
      return;
    }
    e.preventDefault();

    if (draw.ruler) {
      clearShapeTimer();
      draw.snappedShape = null;
      draw.baseShape = null;
      const snapped = snapRulerEnd(draw.startX, draw.startY, world.x, world.y);
      draw.endX = snapped.x;
      draw.endY = snapped.y;
      schedulePaint();
      return;
    }

    if (draw.snappedShape && draw.baseShape) {
      draw.endX = world.x;
      draw.endY = world.y;
      draw.snappedShape = updateShapeFromPointer(draw.baseShape, draw.shapeBaseDist, world);
      schedulePaint();
      return;
    }

    const native = e.nativeEvent;
    const coalesced =
      typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
    const events = coalesced.length > 0 ? coalesced : [native];
    const rect = e.currentTarget.getBoundingClientRect();
    const s = scaleRef.current || 1;
    for (const ev of events) {
      const wx = (ev.clientX - rect.left) / s;
      const wy = (ev.clientY - rect.top) / s;
      const pt = draw.stabilizer.next(wx, wy, ev.timeStamp);
      const pressure = draw.filter.next(pt.x, pt.y, ev.pressure, ev.timeStamp);
      draw.endX = wx;
      draw.endY = wy;
      draw.lastPressure = pressure;
      draw.points.push(quantizeCoord(pt.x), quantizeCoord(pt.y), quantizePressure(pressure));
    }
    if (
      shapeTimerRef.current === null ||
      Math.hypot(e.clientX - draw.holdAnchorCssX, e.clientY - draw.holdAnchorCssY) >
        SHAPE_HOLD_TOLERANCE_PX
    ) {
      draw.holdAnchorCssX = e.clientX;
      draw.holdAnchorCssY = e.clientY;
      scheduleShapeHoldCheck(e.pointerId);
    }
    schedulePaint();
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const barrel = barrelRef.current;
    if (barrel && barrel.pointerId === e.pointerId) {
      barrelRef.current = null;
      const css = toContainerCss(e);
      onSecondaryBarrel?.({
        phase: cancelled ? "cancel" : "up",
        cssX: cancelled ? barrel.lastX : css.x,
        cssY: cancelled ? barrel.lastY : css.y,
      });
      return;
    }

    const pan = panRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      panRef.current = null;
      return;
    }

    const erase = eraseRef.current;
    if (erase && erase.pointerId === e.pointerId) {
      eraseRef.current = null;
      if (erase.didChange) {
        onReplaceStrokes(pageNumber, erase.before, erase.current);
      } else {
        schedulePaint();
      }
      return;
    }

    const activeMove = moveRef.current;
    if (activeMove && activeMove.pointerId === e.pointerId) {
      moveRef.current = null;
      const moved =
        Math.abs(activeMove.dx) >= MOVE_COMMIT_EPSILON ||
        Math.abs(activeMove.dy) >= MOVE_COMMIT_EPSILON;
      if (!cancelled && moved) {
        const after = activeMove.before.map((stroke) =>
          selectedIdsRef.current.has(stroke.id)
            ? translateStroke(stroke, activeMove.dx, activeMove.dy)
            : stroke,
        );
        selectionBoundsRef.current = computeSelectionBounds(after, selectedIdsRef.current);
        onReplaceStrokes(pageNumber, activeMove.before, after);
      }
      schedulePaint();
      return;
    }

    const activeMarquee = marqueeRef.current;
    if (activeMarquee && activeMarquee.pointerId === e.pointerId) {
      marqueeRef.current = null;
      if (!cancelled) {
        const s = Math.max(0.25, scaleRef.current);
        const dist = Math.hypot(
          activeMarquee.curX - activeMarquee.startX,
          activeMarquee.curY - activeMarquee.startY,
        );
        let hits: InkStroke[];
        if (dist < TAP_SELECT_MAX_PX / s) {
          const hit = findStrokesHit(strokesRef.current, {
            ax: activeMarquee.curX,
            ay: activeMarquee.curY,
            bx: activeMarquee.curX,
            by: activeMarquee.curY,
            radius: 6 / s,
          });
          hits = hit.length > 0 ? [hit[hit.length - 1]] : [];
        } else {
          const rect = normalizeRect(
            activeMarquee.startX,
            activeMarquee.startY,
            activeMarquee.curX,
            activeMarquee.curY,
          );
          hits = findStrokesInRect(strokesRef.current, rect);
        }
        selectedIdsRef.current = new Set(hits.map((st) => st.id));
        selectionBoundsRef.current = hits.length > 0 ? computeSelectionBounds(hits) : null;
      }
      schedulePaint();
      return;
    }

    const draw = drawRef.current;
    if (!draw || draw.pointerId !== e.pointerId) return;
    clearShapeTimer();
    drawRef.current = null;

    if (cancelled) {
      paintAll();
      return;
    }

    const usable = draw.ruler
      ? buildRulerPoints(draw.startX, draw.startY, draw.endX, draw.endY, draw.lastPressure)
      : draw.snappedShape
        ? buildShapePoints(draw.snappedShape, draw.lastPressure)
        : (() => {
            const filtered = filterJitter(draw.points, 0.35);
            return filtered.length >= 3 ? filtered : draw.points;
          })();

    if (usable.length < 3) {
      paintAll();
      return;
    }

    const stroke: InkStroke = {
      id: createInkId("pdf"),
      tool: draw.tool,
      color: draw.color,
      width: draw.width,
      points: usable,
      bbox: computeStrokeBBox(usable, draw.width),
      createdAt: Date.now(),
    };
    onCommitStroke(pageNumber, stroke);
  };

  const handlePointerLeave = () => {
    hoverWorldRef.current = null;
    if (!drawRef.current && !eraseRef.current && !marqueeRef.current && !moveRef.current) {
      schedulePaint();
    }
  };

  if (!active && strokes.length === 0) return null;

  const showEraserCursor = springEraser || tool === "eraser";
  return (
    <canvas
      ref={canvasRef}
      className={`mw-pdf-ink-layer ${enabled ? "is-enabled" : ""} ${enabled && springPan ? "is-pan" : ""} ${enabled && showEraserCursor ? "is-eraser" : ""}`}
      style={{ width: `${Math.round(width)}px`, height: `${Math.round(height)}px` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onPointerLeave={handlePointerLeave}
      onContextMenu={enabled ? (e) => e.preventDefault() : undefined}
    />
  );
});
