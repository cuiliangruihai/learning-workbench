import {
  buildRulerPoints,
  clamp,
  computeStrokeBBox,
  createInkId,
  filterJitter,
  hitTestStroke,
  PressureFilter,
  quantizeCoord,
  quantizePressure,
  snapRulerEnd,
  splitStrokeByEraser,
  StrokeStabilizer,
  type EraserCapsule,
} from './geometry';
import { resolveInkColor } from './palette';
import {
  InkRenderer,
  renderInkDocumentToCanvas,
  type InkActiveStroke,
  type InkOverlayCursor,
  type InkViewport,
} from './renderer';
import {
  cloneInkDocument,
  countDocumentStrokes,
  createEmptyInkDocument,
  createInkPage,
  DEFAULT_PAGE_HEIGHT,
  DEFAULT_PAGE_LABELS,
  DEFAULT_PAGE_WIDTH,
  normalizeInkDocument,
} from './storage';
import type {
  InkBarrelAction,
  InkColorRole,
  InkDocumentV1,
  InkEngineOptions,
  InkEngineState,
  InkPage,
  InkPageRole,
  InkPaperTemplate,
  InkPenOnlyMode,
  InkStabilizerLevel,
  InkStroke,
  InkTheme,
  InkTool,
} from './types';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const MIN_PEN_WIDTH = 0.8;
const MAX_PEN_WIDTH = 16;
const HISTORY_LIMIT = 120;
const EXPAND_TRIGGER_MARGIN = 260;
const EXPAND_STEP_PX = 800;
const MAX_PAGE_HEIGHT = 12000;
const STROKE_ERASER_RADIUS = 10;
const SPLIT_ERASER_RADIUS = 9;

type PageCommand =
  | { type: 'add'; stroke: InkStroke }
  | { type: 'replace'; before: InkStroke[]; after: InkStroke[] };

interface PageHistory {
  undo: PageCommand[];
  redo: PageCommand[];
}

type GestureMode =
  | {
      kind: 'draw';
      pointerId: number;
      ruler: boolean;
      sawButtonsInMove: boolean;
    }
  | {
      kind: 'erase';
      pointerId: number;
      eraserKind: 'eraser-stroke' | 'eraser-split';
      didChange: boolean;
      beforeStrokes: InkStroke[];
      last: { x: number; y: number } | null;
      sawButtonsInMove: boolean;
    }
  | {
      kind: 'pan';
      pointerId: number;
      startCssX: number;
      startCssY: number;
      startPanX: number;
      startPanY: number;
      sawButtonsInMove: boolean;
    }
  | {
      kind: 'secondary-barrel';
      pointerId: number;
      lastCssX: number;
      lastCssY: number;
      sawButtonsInMove: boolean;
    };

interface ActiveDrawState extends InkActiveStroke {
  filter: PressureFilter;
  stabilizer: StrokeStabilizer;
  rawPoints: number[];
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lastPressure: number;
  predicted: number[];
}

interface TouchPoint {
  cssX: number;
  cssY: number;
}

// Keep the original array for misses and for undo. Allocate only on the first hit.
function eraseSegment(
  strokes: InkStroke[],
  capsule: EraserCapsule,
  split: boolean,
): InkStroke[] {
  let next: InkStroke[] | undefined;
  for (let i = 0; i < strokes.length; i++) {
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
 * Pure TypeScript, zero-React ink engine driving the 4-layer canvas stack.
 * Hot drawing paths avoid React callbacks, JSON serialization, and bitmap exports.
 */
export class InkEngine {
  private readonly container: HTMLElement;
  private readonly renderer: InkRenderer;
  private readonly onStateChange?: (state: InkEngineState) => void;
  private readonly onDocumentChange?: (doc: InkDocumentV1) => void;
  private readonly onSecondaryBarrel?: (event: {
    phase: 'down' | 'move' | 'up' | 'cancel';
    cssX: number;
    cssY: number;
  }) => void;

  private theme: InkTheme;
  private tool: InkTool;
  private color: InkColorRole;
  private penWidth: number;
  private defaultPaper: InkPaperTemplate;
  private penOnlyMode: InkPenOnlyMode;
  private barrelAction: InkBarrelAction;
  private readonly requireTipContactForBarrelEraser: boolean;
  private stabilizer: InkStabilizerLevel;
  private canvasLocked: boolean;
  private readonly singlePage: boolean;
  private fitToPage: boolean;
  private fullBleed: boolean;
  private defaultPageWidth: number;
  private defaultPageHeight: number;
  private detectedStylus = false;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private isDirty = false;

  private springPan = false;
  private springEraser = false;
  private rulerMode = false;
  private preferredEraserKind: 'eraser-stroke' | 'eraser-split' =
    'eraser-stroke';

  private doc: InkDocumentV1;
  private historyByPage = new Map<string, PageHistory>();

  private gesture: GestureMode | null = null;
  private pendingStylusErase: {
    pointerId: number;
    eraserKind: 'eraser-stroke' | 'eraser-split';
  } | null = null;
  private activeDraw: ActiveDrawState | null = null;
  private activeTouches = new Map<number, TouchPoint>();
  private pinchSnapshot: {
    dist: number;
    midCssX: number;
    midCssY: number;
    zoom: number;
    panX: number;
    panY: number;
  } | null = null;

  private hoverCss: { x: number; y: number } | null = null;
  private hoverButtons = 0;
  private activeRaf: number | null = null;
  private overlayRaf: number | null = null;
  private fullRaf: number | null = null;
  private destroyed = false;

  constructor(container: HTMLElement, options: InkEngineOptions = {}) {
    this.container = container;
    this.theme = options.theme ?? 'light';
    this.tool = options.initialTool ?? 'pen';
    this.color = options.initialColor ?? 'ink';
    this.penWidth = clamp(
      options.initialPenWidth ?? 2.5,
      MIN_PEN_WIDTH,
      MAX_PEN_WIDTH,
    );
    this.defaultPaper = options.defaultPaper ?? 'dot';
    this.penOnlyMode = options.penOnlyMode ?? 'auto';
    this.barrelAction = options.barrelAction ?? 'eraser';
    this.requireTipContactForBarrelEraser =
      options.requireTipContactForBarrelEraser ?? false;
    this.stabilizer = options.stabilizer ?? 'smooth';
    this.canvasLocked = options.canvasLocked ?? false;
    this.singlePage = options.singlePage ?? false;
    this.fitToPage = options.fitToPage ?? this.singlePage;
    this.fullBleed = options.fullBleed ?? false;
    this.defaultPageWidth = Math.max(
      320,
      options.pageWidth ?? DEFAULT_PAGE_WIDTH,
    );
    this.defaultPageHeight = Math.max(
      320,
      options.pageHeight ?? DEFAULT_PAGE_HEIGHT,
    );
    this.onStateChange = options.onStateChange;
    this.onDocumentChange = options.onDocumentChange;
    this.onSecondaryBarrel = options.onSecondaryBarrel;

    this.doc = createEmptyInkDocument(
      this.defaultPaper,
      this.defaultPageDims(),
    );
    this.container.style.touchAction = 'none';
    this.renderer = new InkRenderer(container, () => {
      this.renderAll();
    });

    this.bindEvents();
    this.renderAll();
  }

  /* ---------------------------------------------------------------- */
  /* Public API                                                       */
  /* ---------------------------------------------------------------- */

  getState(): InkEngineState {
    const page = this.getActivePage();
    const hist = this.getHistory(page.id);
    return {
      tool: this.tool,
      color: this.color,
      penWidth: this.penWidth,
      paper: page.paper,
      penOnlyMode: this.penOnlyMode,
      barrelAction: this.barrelAction,
      stabilizer: this.stabilizer,
      canvasLocked: this.canvasLocked,
      singlePage: this.singlePage,
      detectedStylus: this.detectedStylus,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      canUndo: hist.undo.length > 0,
      canRedo: hist.redo.length > 0,
      activePageId: page.id,
      pages: this.doc.pages.map((p) => ({
        id: p.id,
        role: p.role,
        label: p.label,
        strokeCount: p.strokes.length,
      })),
      totalStrokes: countDocumentStrokes(this.doc),
      isDirty: this.isDirty,
      activeModifier: this.computeActiveModifier(),
    };
  }

  getDocument(): InkDocumentV1 {
    return cloneInkDocument(this.doc);
  }

  loadDocument(doc: InkDocumentV1 | null): void {
    this.cancelActiveGesture();
    const normalized = doc ? normalizeInkDocument(doc) : null;
    this.doc = normalized
      ? cloneInkDocument(normalized)
      : createEmptyInkDocument(this.defaultPaper, this.defaultPageDims());
    this.historyByPage.clear();
    this.isDirty = false;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.renderAll();
    this.emitState();
  }

  setTheme(theme: InkTheme): void {
    if (this.theme === theme) return;
    this.theme = theme;
    this.renderAll();
  }

  setTool(tool: InkTool): void {
    if (tool === 'eraser-stroke' || tool === 'eraser-split') {
      this.preferredEraserKind = tool;
    }
    if (this.tool === tool) return;
    this.tool = tool;
    this.scheduleOverlayRender();
    this.emitState();
  }

  setColor(color: InkColorRole): void {
    if (this.color === color) return;
    this.color = color;
    this.scheduleOverlayRender();
    this.emitState();
  }

  setPenWidth(width: number): void {
    const next =
      Math.round(clamp(width, MIN_PEN_WIDTH, MAX_PEN_WIDTH) * 10) / 10;
    if (next === this.penWidth) return;
    this.penWidth = next;
    this.scheduleOverlayRender();
    this.emitState();
  }

  adjustPenWidth(delta: number): void {
    this.setPenWidth(this.penWidth + delta);
  }

  setPaper(paper: InkPaperTemplate): void {
    const page = this.getActivePage();
    if (page.paper === paper) return;
    page.paper = paper;
    this.defaultPaper = paper;
    this.touchDocument();
    this.renderer.renderBackground(
      this.currentViewport(),
      page,
      this.theme,
      this.backgroundOptions(),
    );
    this.emitDocumentChange();
    this.emitState();
  }

  setPenOnlyMode(mode: InkPenOnlyMode): void {
    if (this.penOnlyMode === mode) return;
    this.penOnlyMode = mode;
    this.emitState();
  }

  setBarrelAction(action: InkBarrelAction): void {
    if (this.barrelAction === action) return;
    this.barrelAction = action;
    this.emitState();
  }

  setStabilizer(level: InkStabilizerLevel): void {
    if (this.stabilizer === level) return;
    this.stabilizer = level;
    this.emitState();
  }

  setCanvasLocked(locked: boolean): void {
    if (this.canvasLocked === locked) return;
    this.canvasLocked = locked;
    this.clampPan();
    this.renderAll();
    this.emitState();
  }

  setSheetLayout(fitToPage: boolean, fullBleed: boolean): void {
    if (this.fitToPage === fitToPage && this.fullBleed === fullBleed) return;
    this.fitToPage = fitToPage;
    this.fullBleed = fullBleed;
    this.clampPan();
    this.renderAll();
    this.emitState();
  }

  setDefaultPageDims(width: number, height: number): void {
    const nextW = Math.max(320, Math.round(width));
    const nextH = Math.max(320, Math.round(height));
    const dimsChanged =
      this.defaultPageWidth !== nextW || this.defaultPageHeight !== nextH;
    this.defaultPageWidth = nextW;
    this.defaultPageHeight = nextH;
    let pageChanged = false;
    for (const page of this.doc.pages) {
      if (
        page.strokes.length === 0 &&
        (page.width !== nextW || page.height !== nextH)
      ) {
        page.width = nextW;
        page.height = nextH;
        pageChanged = true;
      }
    }
    if (!dimsChanged && !pageChanged) return;
    this.clampPan();
    this.renderAll();
  }

  setActivePage(pageId: string): void {
    if (this.doc.activePageId === pageId) return;
    if (!this.doc.pages.some((p) => p.id === pageId)) return;
    this.cancelActiveGesture();
    this.doc.activePageId = pageId;
    this.panX = 0;
    this.panY = 0;
    this.renderAll();
    this.emitState();
  }

  addPage(role: InkPageRole = 'scratch', label?: string): InkPage {
    this.cancelActiveGesture();
    const active = this.getActivePage();
    const nextLabel =
      label ?? DEFAULT_PAGE_LABELS[role] ?? `演草 ${this.doc.pages.length + 1}`;
    const page = createInkPage(
      role,
      active.paper,
      nextLabel,
      this.defaultPageDims(),
    );
    this.doc.pages.push(page);
    this.doc.activePageId = page.id;
    this.panX = 0;
    this.panY = 0;
    this.touchDocument();
    this.renderAll();
    this.emitDocumentChange();
    this.emitState();
    return { ...page, strokes: [] };
  }

  prevPage(): boolean {
    const idx = this.doc.pages.findIndex((p) => p.id === this.doc.activePageId);
    if (idx <= 0) return false;
    this.setActivePage(this.doc.pages[idx - 1].id);
    return true;
  }

  nextPage(): boolean {
    const idx = this.doc.pages.findIndex((p) => p.id === this.doc.activePageId);
    if (idx < 0 || idx >= this.doc.pages.length - 1) return false;
    this.setActivePage(this.doc.pages[idx + 1].id);
    return true;
  }

  clearActivePage(): void {
    this.cancelActiveGesture();
    const page = this.getActivePage();
    if (page.strokes.length === 0) return;
    const before = page.strokes.slice();
    page.strokes = [];
    this.pushCommand(page.id, { type: 'replace', before, after: [] });
    this.touchDocument();
    this.renderer.renderCommitted(
      this.currentViewport(),
      page.strokes,
      this.theme,
    );
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
  }

  /** Converts a CSS-pixel rect relative to the surface into world coordinates. */
  cssRectToWorld(rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }): {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } {
    const a = this.cssToWorld(rect.left, rect.top);
    const b = this.cssToWorld(rect.right, rect.bottom);
    return {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y),
    };
  }

  /** Undoably removes specific strokes from the active page by ID. */
  removeStrokesByIds(ids: ReadonlySet<string>): number {
    if (ids.size === 0) return 0;
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const before = page.strokes.slice();
    const after = before.filter((s) => !ids.has(s.id));
    const removed = before.length - after.length;
    if (removed === 0) return 0;
    page.strokes = after;
    this.pushCommand(page.id, { type: 'replace', before, after });
    this.touchDocument();
    this.renderer.renderCommitted(
      this.currentViewport(),
      page.strokes,
      this.theme,
    );
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return removed;
  }

  undo(): boolean {
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const hist = this.getHistory(page.id);
    const cmd = hist.undo.pop();
    if (!cmd) return false;
    hist.redo.push(cmd);
    if (cmd.type === 'add') {
      const idx = page.strokes.findIndex((s) => s.id === cmd.stroke.id);
      if (idx !== -1) page.strokes.splice(idx, 1);
    } else {
      page.strokes = cmd.before.slice();
    }
    this.touchDocument();
    this.renderer.renderCommitted(
      this.currentViewport(),
      page.strokes,
      this.theme,
    );
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return true;
  }

  redo(): boolean {
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const hist = this.getHistory(page.id);
    const cmd = hist.redo.pop();
    if (!cmd) return false;
    hist.undo.push(cmd);
    const view = this.currentViewport();
    if (cmd.type === 'add') {
      page.strokes.push(cmd.stroke);
      this.renderer.appendCommitted(view, cmd.stroke, this.theme);
    } else {
      page.strokes = cmd.after.slice();
      this.renderer.renderCommitted(view, page.strokes, this.theme);
    }
    this.touchDocument();
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return true;
  }

  zoomBy(factor: number, anchorCssX?: number, anchorCssY?: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const nextZoom =
      Math.round(clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM) * 1000) / 1000;
    if (nextZoom === this.zoom) return;
    const ax = anchorCssX ?? this.renderer.width / 2;
    const ay = anchorCssY ?? this.renderer.height / 2;
    const prevEff = this.effectiveZoom();
    const worldX = this.panX + ax / prevEff;
    const worldY = this.panY + ay / prevEff;
    this.zoom = nextZoom;
    const nextEff = this.effectiveZoom();
    this.panX = worldX - ax / nextEff;
    this.panY = worldY - ay / nextEff;
    this.clampPan();
    this.renderAll();
    this.emitState();
  }

  resetView(): void {
    if (this.zoom === 1 && this.panX === 0 && this.panY === 0) return;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.renderAll();
    this.emitState();
  }

  setSpringPan(active: boolean): void {
    if (this.springPan === active) return;
    this.springPan = active;
    this.scheduleOverlayRender();
    this.emitState();
  }

  setSpringEraser(active: boolean): void {
    if (this.springEraser === active) return;
    this.springEraser = active;
    this.scheduleOverlayRender();
    this.emitState();
  }

  setRulerMode(active: boolean): void {
    if (this.rulerMode === active) return;
    this.rulerMode = active;
    if (this.gesture?.kind === 'draw') {
      this.gesture.ruler = active;
    }
    this.scheduleOverlayRender();
    this.emitState();
  }

  exportPreviewDataUrl(options?: {
    pageId?: string;
    maxHeight?: number;
  }): string {
    if (typeof document === 'undefined') return '';
    const canvas = document.createElement('canvas');
    try {
      renderInkDocumentToCanvas(canvas, this.doc, {
        theme: this.theme,
        pageId: options?.pageId,
        maxHeight: options?.maxHeight,
      });
      return canvas.toDataURL('image/png');
    } catch {
      return '';
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unbindEvents();
    if (this.activeRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.activeRaf);
      this.activeRaf = null;
    }
    if (this.overlayRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.overlayRaf);
      this.overlayRaf = null;
    }
    if (this.fullRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.fullRaf);
      this.fullRaf = null;
    }
    this.renderer.destroy();
  }

  /* ---------------------------------------------------------------- */
  /* Internals                                                        */
  /* ---------------------------------------------------------------- */

  private getActivePage(): InkPage {
    return (
      this.doc.pages.find((p) => p.id === this.doc.activePageId) ??
      this.doc.pages[0]
    );
  }

  private getHistory(pageId: string): PageHistory {
    let hist = this.historyByPage.get(pageId);
    if (!hist) {
      hist = { undo: [], redo: [] };
      this.historyByPage.set(pageId, hist);
    }
    return hist;
  }

  private pushCommand(pageId: string, cmd: PageCommand): void {
    const hist = this.getHistory(pageId);
    hist.undo.push(cmd);
    if (hist.undo.length > HISTORY_LIMIT) hist.undo.shift();
    hist.redo = [];
  }

  private defaultPageDims(): { width: number; height: number } {
    return { width: this.defaultPageWidth, height: this.defaultPageHeight };
  }

  private backgroundOptions(): {
    showExtensionCue: boolean;
    fullBleed: boolean;
  } {
    return {
      showExtensionCue: !(this.singlePage && this.canvasLocked),
      fullBleed: this.fullBleed,
    };
  }

  private fitScale(): number {
    if (!this.fitToPage) return 1;
    const page = this.getActivePage();
    if (
      this.renderer.width <= 0 ||
      this.renderer.height <= 0 ||
      page.width <= 0 ||
      page.height <= 0
    ) {
      return 1;
    }
    const scale = Math.min(
      this.renderer.width / page.width,
      this.renderer.height / page.height,
    );
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  private effectiveZoom(): number {
    return this.zoom * this.fitScale();
  }

  private eraserRadius(isSplit: boolean): number {
    const base = isSplit ? SPLIT_ERASER_RADIUS : STROKE_ERASER_RADIUS;
    return base / Math.max(0.25, this.fitScale());
  }

  private currentViewport(): InkViewport {
    return this.renderer.viewport(this.effectiveZoom(), this.panX, this.panY);
  }

  private touchDocument(): void {
    this.isDirty = true;
    this.doc.updatedAt = new Date().toISOString();
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }

  private emitDocumentChange(): void {
    this.onDocumentChange?.(this.getDocument());
  }

  private computeActiveModifier(): InkEngineState['activeModifier'] {
    if (this.springPan || this.gesture?.kind === 'pan') return 'pan';
    if (
      this.springEraser ||
      this.pendingStylusErase ||
      this.gesture?.kind === 'erase'
    ) {
      if (this.springEraser || this.pendingStylusErase) return 'eraser';
      if (this.tool !== 'eraser-stroke' && this.tool !== 'eraser-split')
        return 'eraser';
    }
    if (this.rulerMode) return 'ruler';
    return 'none';
  }

  private surfaceRect(): DOMRect {
    const rect = this.renderer.root.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0
      ? rect
      : this.container.getBoundingClientRect();
  }

  private cssFromEvent(
    e: MouseEvent,
    rect = this.surfaceRect(),
  ): { x: number; y: number } {
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private cssToWorld(cssX: number, cssY: number): { x: number; y: number } {
    const eff = this.effectiveZoom();
    return { x: this.panX + cssX / eff, y: this.panY + cssY / eff };
  }

  private setDrawingAttribute(active: boolean): void {
    if (active) {
      this.container.dataset.inkDrawing = 'true';
    } else {
      delete this.container.dataset.inkDrawing;
    }
  }

  private clampWorldPoint(wx: number, wy: number): { x: number; y: number } {
    if (!this.canvasLocked) return { x: wx, y: wy };
    const page = this.getActivePage();
    if (this.singlePage) {
      const maxX = this.fitToPage
        ? page.width
        : Math.max(page.width, this.renderer.width);
      const maxY = this.fitToPage
        ? page.height
        : Math.max(page.height, this.renderer.height);
      return {
        x: clamp(wx, 2, maxX - 2),
        y: clamp(wy, 2, maxY - 2),
      };
    }
    const maxX = Math.max(page.width, this.renderer.width) - 2;
    return {
      x: clamp(wx, 2, maxX),
      y: clamp(wy, 2, MAX_PAGE_HEIGHT - 2),
    };
  }

  private clampPan(): void {
    const page = this.getActivePage();
    const eff = this.effectiveZoom();
    if (this.singlePage && this.canvasLocked) {
      if (this.zoom <= 1) {
        this.panX = 0;
        this.panY = 0;
        return;
      }
      const maxW = this.fitToPage
        ? page.width
        : Math.max(page.width, this.renderer.width);
      const maxH = this.fitToPage
        ? page.height
        : Math.max(page.height, this.renderer.height);
      const visW = this.renderer.width / eff;
      const visH = this.renderer.height / eff;
      this.panX = clamp(this.panX, 0, Math.max(0, maxW - visW));
      this.panY = clamp(this.panY, 0, Math.max(0, maxH - visH));
      return;
    }
    if (this.canvasLocked) {
      const effectiveWidth = Math.max(page.width, this.renderer.width);
      const visW = this.renderer.width / eff;
      const visH = this.renderer.height / eff;
      const maxPanX = Math.max(0, effectiveWidth - visW);
      const maxPanY = Math.max(0, page.height - visH);
      this.panX = clamp(this.panX, 0, maxPanX);
      this.panY = clamp(this.panY, 0, maxPanY);
      return;
    }
    const effectiveWidth = Math.max(page.width, this.renderer.width / eff);
    const minPanX = -effectiveWidth * 0.35;
    const maxPanX = effectiveWidth * 0.85;
    const minPanY = -120;
    const maxPanY = Math.max(0, page.height - 120);
    this.panX = clamp(this.panX, minPanX, maxPanX);
    this.panY = clamp(this.panY, minPanY, maxPanY);
  }

  private activeStrokeWidth(tool: InkStroke['tool']): number {
    return tool === 'highlighter'
      ? Math.max(14, Math.round(this.penWidth * 6 * 10) / 10)
      : this.penWidth;
  }

  private renderAll(): void {
    if (this.fullRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.fullRaf);
      this.fullRaf = null;
    }
    const page = this.getActivePage();
    const view = this.currentViewport();
    this.renderer.renderBackground(
      view,
      page,
      this.theme,
      this.backgroundOptions(),
    );
    this.renderer.renderCommitted(view, page.strokes, this.theme);
    this.renderActiveNow();
    this.renderOverlayNow();
  }

  private scheduleFullRender(): void {
    if (this.fullRaf !== null) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.fullRaf = raf(() => {
        this.fullRaf = null;
        if (!this.destroyed) this.renderAll();
      });
    } else {
      this.renderAll();
    }
  }

  private renderActiveNow(): void {
    if (!this.activeDraw) {
      this.renderer.clearActive();
      return;
    }
    const draw = this.activeDraw;
    let previewPoints = draw.rawPoints;
    let predicted = draw.predicted;
    if (this.gesture?.kind === 'draw' && this.gesture.ruler) {
      const snapped = snapRulerEnd(
        draw.startX,
        draw.startY,
        draw.endX,
        draw.endY,
      );
      previewPoints = buildRulerPoints(
        draw.startX,
        draw.startY,
        snapped.x,
        snapped.y,
        draw.lastPressure,
      );
      predicted = [];
    }
    this.renderer.renderActive(
      this.currentViewport(),
      {
        tool: draw.tool,
        color: draw.color,
        width: draw.width,
        points: previewPoints,
      },
      this.theme,
      predicted,
    );
  }

  private scheduleActiveRender(): void {
    if (this.activeRaf !== null) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.activeRaf = raf(() => {
        this.activeRaf = null;
        if (!this.destroyed) this.renderActiveNow();
      });
    } else {
      this.renderActiveNow();
    }
  }

  private renderOverlayNow(): void {
    if (!this.hoverCss) {
      this.renderer.renderOverlay(this.currentViewport(), null, this.theme);
      return;
    }
    const { x: wx, y: wy } = this.cssToWorld(this.hoverCss.x, this.hoverCss.y);
    const mod = this.computeActiveModifier();
    const hoverTailEraser = (this.hoverButtons & 32) !== 0;

    let cursorMode: InkOverlayCursor['mode'];
    let radius: number;
    let eraserKind: 'eraser-stroke' | 'eraser-split' | undefined;

    if (mod === 'pan') {
      cursorMode = 'pan';
      radius = 4;
    } else if (
      mod === 'eraser' ||
      hoverTailEraser ||
      this.tool === 'eraser-stroke' ||
      this.tool === 'eraser-split'
    ) {
      cursorMode = 'eraser';
      eraserKind =
        this.gesture?.kind === 'erase'
          ? this.gesture.eraserKind
          : this.pendingStylusErase
            ? this.pendingStylusErase.eraserKind
            : this.tool === 'eraser-stroke' || this.tool === 'eraser-split'
              ? this.tool
              : this.preferredEraserKind;
      radius = this.eraserRadius(eraserKind === 'eraser-split');
    } else if (this.tool === 'highlighter') {
      cursorMode = 'highlighter';
      radius = this.activeStrokeWidth('highlighter') / 2;
    } else {
      cursorMode = 'pen';
      radius = this.penWidth / 2;
    }

    let ruler: InkOverlayCursor['ruler'] = null;
    if (
      this.gesture?.kind === 'draw' &&
      this.gesture.ruler &&
      this.activeDraw
    ) {
      const snapped = snapRulerEnd(
        this.activeDraw.startX,
        this.activeDraw.startY,
        this.activeDraw.endX,
        this.activeDraw.endY,
      );
      ruler = {
        x0: this.activeDraw.startX,
        y0: this.activeDraw.startY,
        x1: snapped.x,
        y1: snapped.y,
      };
    }

    this.renderer.renderOverlay(
      this.currentViewport(),
      {
        x: wx,
        y: wy,
        mode: cursorMode,
        radius,
        color: resolveInkColor(this.color, this.theme),
        targets: [],
        ruler,
        eraserKind,
        erasing: this.gesture?.kind === 'erase',
      },
      this.theme,
    );
  }

  private scheduleOverlayRender(): void {
    if (this.overlayRaf !== null) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.overlayRaf = raf(() => {
        this.overlayRaf = null;
        if (!this.destroyed) this.renderOverlayNow();
      });
    } else {
      this.renderOverlayNow();
    }
  }

  /* ---------------------------------------------------------------- */
  /* Pointer & Wheel Handlers                                         */
  /* ---------------------------------------------------------------- */

  private isStylusLikeEvent(pointerType: string, pressure: number): boolean {
    if (pointerType === 'pen') return true;
    return (
      pointerType === 'mouse' &&
      Number.isFinite(pressure) &&
      pressure > 0 &&
      pressure !== 0.5 &&
      pressure !== 1
    );
  }

  private notePointerType(pointerType: string, pressure: number): void {
    if (this.isStylusLikeEvent(pointerType, pressure) && !this.detectedStylus) {
      this.detectedStylus = true;
      this.emitState();
    }
  }

  private isInkingAllowed(pointerType: string, pressure: number): boolean {
    if (this.penOnlyMode === 'pen-only')
      return this.isStylusLikeEvent(pointerType, pressure);
    if (this.penOnlyMode === 'all') return true;
    // "auto" mode: pen and mouse ink; touch pans / pinch-zooms (automatic palm rejection).
    return pointerType === 'pen' || pointerType === 'mouse';
  }

  private isPenTouching(e: PointerEvent): boolean {
    if (e.pointerType !== 'pen') return true;
    return e.pressure > 0 || (e.buttons & 1) !== 0;
  }

  private isBarrelEraseEvent(e: PointerEvent): boolean {
    return (e.buttons & 2) !== 0 || e.button === 2;
  }

  private isEraseContactActive(e: PointerEvent): boolean {
    if (this.requireTipContactForBarrelEraser && this.isBarrelEraseEvent(e)) {
      return (e.buttons & 1) !== 0;
    }
    return this.isPenTouching(e);
  }

  private resolvePointerAction(
    e: PointerEvent,
  ): 'pan' | 'eraser-stroke' | 'eraser-split' | 'draw' | 'reject' {
    if (this.springPan) return 'pan';
    // Middle mouse button always pans.
    if ((e.buttons & 4) !== 0 || e.button === 1) return 'pan';

    // Hardware tail eraser.
    if ((e.buttons & 32) !== 0 || e.button === 5) {
      return this.preferredEraserKind;
    }

    // Stylus barrel button / right click.
    if ((e.buttons & 2) !== 0 || e.button === 2) {
      if (this.barrelAction === 'pan') return 'pan';
      return this.preferredEraserKind;
    }

    if (e.pointerType === 'touch') {
      if (this.gesture?.kind === 'draw' || this.activeTouches.size >= 2)
        return 'pan';
      if (!this.isInkingAllowed('touch', e.pressure)) return 'pan';
    }

    if (!this.isInkingAllowed(e.pointerType, e.pressure)) return 'reject';

    if (this.springEraser) {
      return this.preferredEraserKind;
    }
    if (this.tool === 'eraser-stroke' || this.tool === 'eraser-split') {
      return this.tool;
    }
    return 'draw';
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.notePointerType(e.pointerType, e.pressure);
    const rect = this.surfaceRect();
    const css = this.cssFromEvent(e, rect);
    this.hoverCss = css;
    this.hoverButtons = e.buttons ?? 0;

    // Ignore touch palm contacts while an active stylus/mouse stroke is underway.
    if (
      e.pointerType === 'touch' &&
      this.gesture &&
      (this.gesture.kind === 'draw' || this.gesture.kind === 'erase')
    ) {
      return;
    }

    // Stylus preempts an accidental single-finger palm touch pan.
    if (
      e.pointerType === 'pen' &&
      this.gesture?.kind === 'pan' &&
      !this.springPan &&
      this.activeTouches.size === 1
    ) {
      this.panX = this.gesture.startPanX;
      this.panY = this.gesture.startPanY;
      this.gesture = null;
      this.activeTouches.clear();
      this.renderAll();
    }

    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, { cssX: css.x, cssY: css.y });
      if (this.activeTouches.size >= 2) {
        this.cancelActiveDrawOnly();
        const pts = Array.from(this.activeTouches.values());
        const dist = Math.max(
          1,
          Math.hypot(pts[1].cssX - pts[0].cssX, pts[1].cssY - pts[0].cssY),
        );
        this.pinchSnapshot = {
          dist,
          midCssX: (pts[0].cssX + pts[1].cssX) / 2,
          midCssY: (pts[0].cssY + pts[1].cssY) / 2,
          zoom: this.zoom,
          panX: this.panX,
          panY: this.panY,
        };
        this.gesture = {
          kind: 'pan',
          pointerId: e.pointerId,
          startCssX: css.x,
          startCssY: css.y,
          startPanX: this.panX,
          startPanY: this.panY,
          sawButtonsInMove: false,
        };
        this.emitState();
        return;
      }
    }

    if (this.gesture !== null) {
      if (e.pointerType !== 'touch') {
        // Recover from any missed Bluetooth pointerup packet instead of freezing the canvas.
        this.finishActiveGesture();
      } else {
        return;
      }
    }

    const action = this.resolvePointerAction(e);
    if (action === 'reject') return;

    e.preventDefault();
    if (
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== this.renderer.root
    ) {
      document.activeElement.blur?.();
    }

    try {
      this.container.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer ids in tests.
    }

    const prevModifier = this.computeActiveModifier();
    if (action === 'pan') {
      const fromSecondaryBarrel =
        !this.springPan && ((e.buttons & 4) !== 0 || e.button === 1);
      if (fromSecondaryBarrel && this.onSecondaryBarrel) {
        this.gesture = {
          kind: 'secondary-barrel',
          pointerId: e.pointerId,
          lastCssX: css.x,
          lastCssY: css.y,
          sawButtonsInMove: false,
        };
        this.onSecondaryBarrel({ phase: 'down', cssX: css.x, cssY: css.y });
        return;
      }
      this.gesture = {
        kind: 'pan',
        pointerId: e.pointerId,
        startCssX: css.x,
        startCssY: css.y,
        startPanX: this.panX,
        startPanY: this.panY,
        sawButtonsInMove: false,
      };
      if (this.computeActiveModifier() !== prevModifier) this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    if (action === 'eraser-stroke' || action === 'eraser-split') {
      // Never erase while a stylus is merely hovering (e.g., pressing barrel/tail button in mid-air).
      if (!this.isEraseContactActive(e)) {
        this.pendingStylusErase = {
          pointerId: e.pointerId,
          eraserKind: action,
        };
        if (this.computeActiveModifier() !== prevModifier) this.emitState();
        this.scheduleOverlayRender();
        return;
      }
      this.startErase(e, action, rect);
      if (this.computeActiveModifier() !== prevModifier) this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    // Start drawing.
    const rawWorld = this.cssToWorld(css.x, css.y);
    const { x: wx, y: wy } = this.clampWorldPoint(rawWorld.x, rawWorld.y);
    const strokeTool: InkStroke['tool'] =
      this.tool === 'highlighter' ? 'highlighter' : 'pen';
    const width = this.activeStrokeWidth(strokeTool);
    const filter = new PressureFilter(e.pointerType, e.pressure);
    const stabilizer = new StrokeStabilizer(this.stabilizer);
    const t = e.timeStamp || performance.now();
    const p = filter.next(wx, wy, e.pressure, t);
    const stabilized = stabilizer.next(wx, wy, t);
    const qx = quantizeCoord(stabilized.x);
    const qy = quantizeCoord(stabilized.y);
    const useRuler = this.rulerMode || e.shiftKey;

    this.gesture = {
      kind: 'draw',
      pointerId: e.pointerId,
      ruler: useRuler,
      sawButtonsInMove: false,
    };
    this.setDrawingAttribute(true);
    this.activeDraw = {
      tool: strokeTool,
      color: this.color,
      width,
      points: [qx, qy, p],
      rawPoints: [stabilized.x, stabilized.y, p],
      filter,
      stabilizer,
      startX: wx,
      startY: wy,
      endX: wx,
      endY: wy,
      lastPressure: p,
      predicted: [],
    };
    this.scheduleActiveRender();
    this.scheduleOverlayRender();
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.notePointerType(e.pointerType, e.pressure);
    const rect = this.surfaceRect();
    const css = this.cssFromEvent(e, rect);
    this.hoverCss = css;
    this.hoverButtons = e.buttons ?? 0;

    // Contact-gated stylus eraser: lifting the nib stops erasing immediately even if the
    // barrel/tail button remains held while hovering.
    if (
      this.gesture?.kind === 'erase' &&
      this.gesture.pointerId === e.pointerId
    ) {
      const contactLost =
        this.requireTipContactForBarrelEraser && this.isBarrelEraseEvent(e)
          ? (e.buttons & 1) === 0
          : e.pointerType === 'pen' && !this.isPenTouching(e);
      if (contactLost) {
        const eraseKind = this.gesture.eraserKind;
        const stillArmed = (e.buttons & (2 | 32)) !== 0;
        this.finishActiveGesture();
        if (stillArmed) {
          this.pendingStylusErase = {
            pointerId: e.pointerId,
            eraserKind: eraseKind,
          };
          this.emitState();
        }
        this.scheduleOverlayRender();
        return;
      }
    }

    // Track whether this browser/driver actually propagates non-zero e.buttons during moves.
    // On macOS Chrome with Huion tablets, pointermove can report buttons === 0 throughout a live
    // stroke, so only treat buttons === 0 as a dropped pointerup after we have seen buttons > 0
    // AND (for pens) pressure has also returned to 0.
    if (this.gesture && this.gesture.pointerId === e.pointerId) {
      if (typeof e.buttons === 'number' && e.buttons > 0) {
        this.gesture.sawButtonsInMove = true;
      } else if (
        e.pointerType !== 'touch' &&
        typeof e.buttons === 'number' &&
        e.buttons === 0 &&
        this.gesture.sawButtonsInMove &&
        (e.pointerType !== 'pen' || e.pressure === 0)
      ) {
        this.handlePointerUp(e);
        return;
      }
    }

    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, { cssX: css.x, cssY: css.y });
      if (this.activeTouches.size >= 2 && this.pinchSnapshot) {
        const pts = Array.from(this.activeTouches.values());
        const dist = Math.max(
          1,
          Math.hypot(pts[1].cssX - pts[0].cssX, pts[1].cssY - pts[0].cssY),
        );
        const midX = (pts[0].cssX + pts[1].cssX) / 2;
        const midY = (pts[0].cssY + pts[1].cssY) / 2;
        const snap = this.pinchSnapshot;
        const fit = this.fitScale();
        const nextZoom = clamp(
          (snap.zoom * dist) / snap.dist,
          MIN_ZOOM,
          MAX_ZOOM,
        );
        const anchorWorldX = snap.panX + snap.midCssX / (snap.zoom * fit);
        const anchorWorldY = snap.panY + snap.midCssY / (snap.zoom * fit);
        this.zoom = Math.round(nextZoom * 1000) / 1000;
        const nextEff = this.effectiveZoom();
        this.panX = anchorWorldX - midX / nextEff;
        this.panY = anchorWorldY - midY / nextEff;
        this.clampPan();
        this.scheduleFullRender();
        return;
      }
    }

    if (!this.gesture || this.gesture.pointerId !== e.pointerId) {
      // If barrel/tail eraser was armed while hovering, start erasing only once the nib touches down.
      if (
        this.pendingStylusErase &&
        (e.pointerType === 'pen' ||
          (this.requireTipContactForBarrelEraser && this.isBarrelEraseEvent(e)))
      ) {
        const stillArmed =
          (e.buttons & (2 | 32)) !== 0 ||
          this.springEraser ||
          this.tool === 'eraser-stroke' ||
          this.tool === 'eraser-split';
        if (!stillArmed) {
          this.pendingStylusErase = null;
          this.emitState();
          this.scheduleOverlayRender();
          return;
        }
        if (this.isEraseContactActive(e)) {
          this.startErase(e, this.pendingStylusErase.eraserKind, rect);
          this.emitState();
          this.scheduleOverlayRender();
          return;
        }
      }
      this.scheduleOverlayRender();
      return;
    }

    if (this.gesture.kind === 'secondary-barrel') {
      this.gesture.lastCssX = css.x;
      this.gesture.lastCssY = css.y;
      this.onSecondaryBarrel?.({ phase: 'move', cssX: css.x, cssY: css.y });
      return;
    }

    if (this.gesture.kind === 'pan') {
      const eff = this.effectiveZoom();
      this.panX =
        this.gesture.startPanX - (css.x - this.gesture.startCssX) / eff;
      this.panY =
        this.gesture.startPanY - (css.y - this.gesture.startCssY) / eff;
      this.clampPan();
      this.scheduleFullRender();
      return;
    }

    const samples =
      typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const list = samples.length > 0 ? samples : [e];

    if (this.gesture.kind === 'erase') {
      this.eraseSamples(this.gesture, list, rect);
      this.scheduleOverlayRender();
      return;
    }

    // Active draw gesture: hot path, zero state emission / zero document callbacks.
    const draw = this.activeDraw;
    if (!draw) return;
    if (e.shiftKey && !this.gesture.ruler) this.gesture.ruler = true;

    for (const sample of list) {
      if (!Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY))
        continue;
      const sc = this.cssFromEvent(sample, rect);
      const rawWorld = this.cssToWorld(sc.x, sc.y);
      const { x: wx, y: wy } = this.clampWorldPoint(rawWorld.x, rawWorld.y);
      const t = sample.timeStamp || e.timeStamp || performance.now();
      const sampleP =
        typeof sample.pressure === 'number' ? sample.pressure : e.pressure;
      const rawP = sampleP === 0 && e.pressure > 0 ? e.pressure : sampleP;
      const p = draw.filter.next(wx, wy, rawP, t);
      const nextPt = this.gesture.ruler
        ? { x: wx, y: wy }
        : draw.stabilizer.next(wx, wy, t);
      draw.rawPoints.push(nextPt.x, nextPt.y, p);
      draw.endX = wx;
      draw.endY = wy;
      draw.lastPressure = p;
    }

    const predictedEvents =
      !this.gesture.ruler && typeof e.getPredictedEvents === 'function'
        ? e.getPredictedEvents()
        : [];
    const rp = draw.rawPoints;
    const hasSharpCorner = (() => {
      if (rp.length < 9) return false;
      const i = rp.length;
      const dx1 = rp[i - 6] - rp[i - 9];
      const dy1 = rp[i - 5] - rp[i - 8];
      const dx2 = rp[i - 3] - rp[i - 6];
      const dy2 = rp[i - 2] - rp[i - 5];
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 < 0.5 || l2 < 0.5) return false;
      return (dx1 * dx2 + dy1 * dy2) / (l1 * l2) < 0.25;
    })();
    if (predictedEvents.length > 0 && !hasSharpCorner && rp.length >= 3) {
      const pred: number[] = [];
      const cap = Math.min(2, predictedEvents.length);
      const maxReach = 18 / this.effectiveZoom();
      const lastX = rp[rp.length - 3];
      const lastY = rp[rp.length - 2];
      for (let i = 0; i < cap; i++) {
        const pe = predictedEvents[i];
        const pc = this.cssFromEvent(pe, rect);
        const pw = this.cssToWorld(pc.x, pc.y);
        const dx = pw.x - lastX;
        const dy = pw.y - lastY;
        const dist = Math.hypot(dx, dy);
        if (dist > maxReach) {
          const scale = maxReach / dist;
          pred.push(lastX + dx * scale, lastY + dy * scale, draw.lastPressure);
        } else {
          pred.push(pw.x, pw.y, draw.lastPressure);
        }
      }
      draw.predicted = pred;
    } else {
      draw.predicted = [];
    }

    this.scheduleActiveRender();
    this.scheduleOverlayRender();
  };

  private finishActiveGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = null;
    this.pendingStylusErase = null;
    this.setDrawingAttribute(false);

    if (gesture.kind === 'secondary-barrel') {
      this.onSecondaryBarrel?.({
        phase: 'up',
        cssX: gesture.lastCssX,
        cssY: gesture.lastCssY,
      });
      return;
    }

    if (gesture.kind === 'pan') {
      this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    if (gesture.kind === 'erase') {
      if (gesture.didChange) {
        const page = this.getActivePage();
        this.pushCommand(page.id, {
          type: 'replace',
          before: gesture.beforeStrokes,
          after: page.strokes.slice(),
        });
        this.touchDocument();
        this.emitDocumentChange();
      }
      this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    // Commit finished draw stroke.
    const draw = this.activeDraw;
    this.activeDraw = null;
    if (this.activeRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.activeRaf);
      this.activeRaf = null;
    }
    this.renderer.clearActive();

    if (!draw || draw.rawPoints.length < 3) {
      this.emitState();
      return;
    }

    let finalPoints: number[];
    if (gesture.ruler) {
      const snapped = snapRulerEnd(
        draw.startX,
        draw.startY,
        draw.endX,
        draw.endY,
      );
      finalPoints = buildRulerPoints(
        draw.startX,
        draw.startY,
        snapped.x,
        snapped.y,
        draw.lastPressure,
      );
    } else {
      const tail = draw.stabilizer.finish(draw.endX, draw.endY);
      const len = draw.rawPoints.length;
      if (len >= 3) {
        const lx = draw.rawPoints[len - 3];
        const ly = draw.rawPoints[len - 2];
        if (Math.hypot(tail.x - lx, tail.y - ly) > 0.4) {
          draw.rawPoints.push(tail.x, tail.y, draw.lastPressure);
        }
      }
      const filtered = filterJitter(draw.rawPoints, 0.75);
      finalPoints = [];
      for (let i = 0; i + 2 < filtered.length; i += 3) {
        finalPoints.push(
          quantizeCoord(filtered[i]),
          quantizeCoord(filtered[i + 1]),
          quantizePressure(filtered[i + 2]),
        );
      }
    }

    const stroke: InkStroke = {
      id: createInkId('s'),
      tool: draw.tool,
      color: draw.color,
      width: draw.width,
      points: finalPoints,
      bbox: computeStrokeBBox(finalPoints, draw.width),
      createdAt: Date.now(),
    };

    const page = this.getActivePage();
    page.strokes.push(stroke);
    this.pushCommand(page.id, { type: 'add', stroke });

    const expanded = this.maybeExpandPageHeight(page, stroke.bbox[3]);
    const view = this.currentViewport();
    if (expanded) {
      this.renderer.renderBackground(
        view,
        page,
        this.theme,
        this.backgroundOptions(),
      );
    }
    this.renderer.appendCommitted(view, stroke, this.theme);
    this.touchDocument();
    this.emitDocumentChange();
    this.emitState();
    this.scheduleOverlayRender();
  }

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size < 2) this.pinchSnapshot = null;
    }

    if (this.pendingStylusErase?.pointerId === e.pointerId) {
      this.pendingStylusErase = null;
      this.emitState();
      this.scheduleOverlayRender();
    }

    if (!this.gesture || this.gesture.pointerId !== e.pointerId) return;

    try {
      if (this.container.hasPointerCapture?.(e.pointerId)) {
        this.container.releasePointerCapture?.(e.pointerId);
      }
    } catch {
      // Ignore synthetic events.
    }

    const prevGesture = this.gesture;
    this.finishActiveGesture();
    if (
      prevGesture.kind === 'erase' &&
      this.requireTipContactForBarrelEraser &&
      (e.buttons & 2) !== 0
    ) {
      this.pendingStylusErase = {
        pointerId: e.pointerId,
        eraserKind: prevGesture.eraserKind,
      };
      this.emitState();
      this.scheduleOverlayRender();
    }
  };

  private readonly handlePointerLeave = (): void => {
    if (this.gesture) return;
    const hadPending = this.pendingStylusErase !== null;
    this.pendingStylusErase = null;
    this.hoverCss = null;
    this.hoverButtons = 0;
    if (hadPending) this.emitState();
    this.scheduleOverlayRender();
  };

  private readonly handlePointerCancel = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size < 2) this.pinchSnapshot = null;
    }
    if (this.pendingStylusErase?.pointerId === e.pointerId) {
      this.pendingStylusErase = null;
      this.emitState();
    }
    if (!this.gesture || this.gesture.pointerId !== e.pointerId) return;
    this.cancelActiveGesture();
    this.emitState();
    this.scheduleOverlayRender();
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handlePreventDefault = (e: Event): void => {
    e.preventDefault();
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const css = this.cssFromEvent(e);
      const factor = Math.exp(-e.deltaY * 0.0025);
      this.zoomBy(factor, css.x, css.y);
      return;
    }
    if (this.singlePage && this.canvasLocked && this.zoom <= 1) {
      return;
    }
    let dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY;
    if (this.canvasLocked && this.zoom <= 1) {
      dx = 0;
    }
    const eff = this.effectiveZoom();
    this.panX += dx / eff;
    this.panY += dy / eff;
    this.clampPan();
    this.scheduleFullRender();
    this.emitState();
  };

  private startErase(
    e: PointerEvent,
    eraserKind: 'eraser-stroke' | 'eraser-split',
    rect: DOMRect,
  ): void {
    this.pendingStylusErase = null;
    this.gesture = {
      kind: 'erase',
      pointerId: e.pointerId,
      eraserKind,
      didChange: false,
      beforeStrokes: this.getActivePage().strokes,
      last: null,
      sawButtonsInMove: e.type === 'pointermove' && e.buttons > 0,
    };
    this.setDrawingAttribute(true);
    this.eraseSamples(this.gesture, [e], rect);
  }

  private eraseSamples(
    gesture: Extract<GestureMode, { kind: 'erase' }>,
    samples: readonly PointerEvent[],
    rect: DOMRect,
  ): void {
    const page = this.getActivePage();
    const split = gesture.eraserKind === 'eraser-split';
    const radius = this.eraserRadius(split);
    let strokes = page.strokes;
    for (const sample of samples) {
      if (!Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY))
        continue;
      const css = this.cssFromEvent(sample, rect);
      const world = this.cssToWorld(css.x, css.y);
      const point = this.clampWorldPoint(world.x, world.y);
      const start = gesture.last ?? point;
      const capsule = {
        ax: start.x,
        ay: start.y,
        bx: point.x,
        by: point.y,
        radius,
      };
      strokes = eraseSegment(strokes, capsule, split);
      gesture.last = point;
    }
    if (strokes !== page.strokes) {
      page.strokes = strokes;
      gesture.didChange = true;
      this.renderer.renderCommitted(
        this.currentViewport(),
        page.strokes,
        this.theme,
      );
    }
  }

  private maybeExpandPageHeight(page: InkPage, strokeMaxY: number): boolean {
    if (this.singlePage && this.canvasLocked) return false;
    if (page.height >= MAX_PAGE_HEIGHT) return false;
    if (strokeMaxY < page.height - EXPAND_TRIGGER_MARGIN) return false;
    let nextHeight = page.height;
    while (
      nextHeight < MAX_PAGE_HEIGHT &&
      strokeMaxY >= nextHeight - EXPAND_TRIGGER_MARGIN
    ) {
      nextHeight = Math.min(MAX_PAGE_HEIGHT, nextHeight + EXPAND_STEP_PX);
    }
    if (nextHeight === page.height) return false;
    page.height = nextHeight;
    return true;
  }

  private cancelActiveDrawOnly(): void {
    this.activeDraw = null;
    if (this.activeRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.activeRaf);
      this.activeRaf = null;
    }
    this.renderer.clearActive();
  }

  private cancelActiveGesture(): void {
    if (this.gesture?.kind === 'erase' && this.gesture.didChange) {
      const page = this.getActivePage();
      page.strokes = this.gesture.beforeStrokes;
      this.renderer.renderCommitted(
        this.currentViewport(),
        page.strokes,
        this.theme,
      );
    }
    this.gesture = null;
    this.pendingStylusErase = null;
    this.setDrawingAttribute(false);
    this.activeTouches.clear();
    this.pinchSnapshot = null;
    this.cancelActiveDrawOnly();
  }

  private bindEvents(): void {
    this.container.addEventListener('pointerdown', this.handlePointerDown);
    this.container.addEventListener('pointermove', this.handlePointerMove);
    this.container.addEventListener('pointerleave', this.handlePointerLeave);
    this.container.addEventListener('contextmenu', this.handleContextMenu);
    this.container.addEventListener('dragstart', this.handlePreventDefault);
    this.container.addEventListener('selectstart', this.handlePreventDefault);
    this.container.addEventListener('wheel', this.handleWheel, {
      passive: false,
    });
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerCancel);
  }

  private unbindEvents(): void {
    this.container.removeEventListener('pointerdown', this.handlePointerDown);
    this.container.removeEventListener('pointermove', this.handlePointerMove);
    this.container.removeEventListener('pointerleave', this.handlePointerLeave);
    this.container.removeEventListener('contextmenu', this.handleContextMenu);
    this.container.removeEventListener('dragstart', this.handlePreventDefault);
    this.container.removeEventListener(
      'selectstart',
      this.handlePreventDefault,
    );
    this.container.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerCancel);
  }
}
