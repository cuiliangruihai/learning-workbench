import {
  bboxIntersects,
  buildRulerPoints,
  clamp,
  clampScaleToBounds,
  clampTranslationToBounds,
  computeStrokeBBox,
  cornerPoint,
  createInkId,
  filterJitter,
  hitTestResizeCorner,
  normalizeRect,
  oppositeCorner,
  pointInRect,
  PressureFilter,
  quantizeCoord,
  quantizePressure,
  snapRulerEnd,
  StrokeStabilizer,
  type InkRect,
  type ResizeCorner,
} from './geometry';
import { HistoryManager } from './historyManager';
import { createInkImageItem, translateImageItem } from './image';
import {
  CORNER_HIT_RADIUS_PX,
  MAX_SELECTION_SCALE,
  MIN_SELECTION_SCALE,
  MOVE_COMMIT_EPSILON,
  SELECTION_BOX_PAD_PX,
  SELECTION_HIT_PAD_PX,
  SelectionState,
} from './selectionState';
import { StrokeSpatialIndex } from './spatialIndex';
import { createInkTextItem, translateTextItem } from './text';
import {
  buildShapePoints,
  recognizeShape,
  shapeCenter,
  updateShapeFromPointer,
  type RecognizedShape,
} from './shapeRecognizer';
import { resolveInkColor, type InkPalette } from './palette';
import {
  InkRenderer,
  renderInkDocumentToCanvas,
  type InkActiveStroke,
  type InkOverlayCursor,
  type InkViewport,
} from './renderer';
import {
  cloneInkDocument,
  countDocumentImages,
  countDocumentStrokes,
  countDocumentTexts,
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
  InkImageItem,
  InkPage,
  InkPageRole,
  InkPaperTemplate,
  InkPenOnlyMode,
  InkStabilizerLevel,
  InkStroke,
  InkTextItem,
  InkTheme,
  InkTool,
} from './types';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const MIN_PEN_WIDTH = 0.8;
const MAX_PEN_WIDTH = 16;
const EXPAND_TRIGGER_MARGIN = 260;
const EXPAND_STEP_PX = 800;
const MAX_PAGE_HEIGHT = 12000;
const STROKE_ERASER_RADIUS = 10;
const SPLIT_ERASER_RADIUS = 9;
const SHAPE_HOLD_MS = 380;
const SHAPE_HOLD_TOLERANCE_PX = 8;

type GestureMode =
  | {
      kind: 'draw';
      pointerId: number;
      ruler: boolean;
      sawButtonsInMove: boolean;
      snappedShape: RecognizedShape | null;
      baseShape: RecognizedShape | null;
      shapeBaseDist: number;
      holdAnchorCssX: number;
      holdAnchorCssY: number;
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
    }
  | {
      kind: 'select-marquee';
      pointerId: number;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      sawButtonsInMove: boolean;
    }
  | {
      kind: 'select-move';
      pointerId: number;
      startX: number;
      startY: number;
      dx: number;
      dy: number;
      movingStrokes: InkStroke[];
      movingTexts: InkTextItem[];
      movingImages: InkImageItem[];
      startBounds: InkRect;
      beforeStrokes: InkStroke[];
      beforeTexts: InkTextItem[];
      beforeImages: InkImageItem[];
      sawButtonsInMove: boolean;
    }
  | {
      kind: 'select-resize';
      pointerId: number;
      corner: ResizeCorner;
      anchorX: number;
      anchorY: number;
      startDist: number;
      scale: number;
      movingStrokes: InkStroke[];
      movingTexts: InkTextItem[];
      movingImages: InkImageItem[];
      startBounds: InkRect;
      beforeStrokes: InkStroke[];
      beforeTexts: InkTextItem[];
      beforeImages: InkImageItem[];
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
  private readonly paletteOverrides: Partial<
    Record<InkTheme, Partial<InkPalette>>
  >;
  private readonly showExtensionCue?: boolean;
  private tool: InkTool;
  private color: InkColorRole;
  private penWidth: number;
  private defaultPaper: InkPaperTemplate;
  private penOnlyMode: InkPenOnlyMode;
  private barrelAction: InkBarrelAction;
  private readonly requireTipContactForBarrelEraser: boolean;
  private readonly quickShape: boolean;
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
  private readonly history = new HistoryManager();
  private readonly selection = new SelectionState();
  private readonly strokeIndexByPage = new Map<string, StrokeSpatialIndex>();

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
  private shapeTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(container: HTMLElement, options: InkEngineOptions = {}) {
    this.container = container;
    this.theme = options.theme ?? 'light';
    this.paletteOverrides = options.palettes ?? {};
    this.showExtensionCue = options.showExtensionCue;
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
    this.quickShape = options.quickShape ?? true;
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
      canUndo: this.history.canUndo(page.id),
      canRedo: this.history.canRedo(page.id),
      activePageId: page.id,
      pages: this.doc.pages.map((p) => ({
        id: p.id,
        role: p.role,
        label: p.label,
        strokeCount: p.strokes.length,
      })),
      totalStrokes: countDocumentStrokes(this.doc),
      totalTexts: countDocumentTexts(this.doc),
      totalImages: countDocumentImages(this.doc),
      selectionCount: this.selection.count,
      selectionScreenRect: this.selection.toScreenRect(
        this.panX,
        this.panY,
        this.effectiveZoom(),
        this.gesture?.kind === 'select-move' ||
          this.gesture?.kind === 'select-resize',
      ),
      isDirty: this.isDirty,
      activeModifier: this.computeActiveModifier(),
    };
  }

  getDocument(): InkDocumentV1 {
    return cloneInkDocument(this.doc);
  }

  loadDocument(doc: InkDocumentV1 | null): void {
    this.cancelActiveGesture();
    this.selection.clear();
    const normalized = doc ? normalizeInkDocument(doc) : null;
    this.doc = normalized
      ? cloneInkDocument(normalized)
      : createEmptyInkDocument(this.defaultPaper, this.defaultPageDims());
    this.history.clear();
    this.strokeIndexByPage.clear();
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
    if (this.tool === 'select' && tool !== 'select') {
      this.cancelActiveGesture();
      this.selection.clear();
    }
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
    this.selection.clear();
    this.doc.activePageId = pageId;
    this.panX = 0;
    this.panY = 0;
    this.renderAll();
    this.emitState();
  }

  addPage(role: InkPageRole = 'scratch', label?: string): InkPage {
    this.cancelActiveGesture();
    this.selection.clear();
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
    this.selection.clear();
    const page = this.getActivePage();
    const beforeTexts = page.texts ? page.texts.slice() : [];
    const beforeImages = page.images ? page.images.slice() : [];
    if (
      page.strokes.length === 0 &&
      beforeTexts.length === 0 &&
      beforeImages.length === 0
    ) {
      return;
    }
    const before = page.strokes.slice();
    page.strokes = [];
    if (beforeTexts.length > 0) page.texts = [];
    if (beforeImages.length > 0) page.images = [];
    this.rebuildStrokeIndex(page);
    this.history.push(page.id, {
      type: 'replace',
      before,
      after: [],
      ...(beforeTexts.length > 0 ? { beforeTexts, afterTexts: [] } : {}),
      ...(beforeImages.length > 0 ? { beforeImages, afterImages: [] } : {}),
    });
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
  }

  /** Pastes wrapped semantic-colored text onto the active page at CSS coordinates (or viewport center). */
  addText(
    rawText: string,
    options?: {
      cssX?: number;
      cssY?: number;
      safeTop?: number;
      fontSize?: number;
      maxWidth?: number;
      color?: InkColorRole;
      selectAfter?: boolean;
    },
  ): InkTextItem | null {
    const page = this.getActivePage();
    const cx =
      options?.cssX !== undefined ? options.cssX : this.renderer.width * 0.5;
    const cy =
      options?.cssY !== undefined ? options.cssY : this.renderer.height * 0.5;
    const rawWorld = this.cssToWorld(cx, cy);
    const maxWidth =
      options?.maxWidth ?? Math.min(640, Math.max(220, page.width - 40));
    const color =
      options?.color ?? (this.color === 'highlight' ? 'ink' : this.color);
    const probe = createInkTextItem(rawText, rawWorld.x, rawWorld.y, {
      fontSize: options?.fontSize,
      maxWidth,
      color,
      ctx: this.renderer.getMeasureContext(),
    });
    if (!probe) return null;

    const w = probe.bbox[2] - probe.bbox[0];
    const h = probe.bbox[3] - probe.bbox[1];
    const view = this.currentViewport();
    const viewLeft = view.panX + 16;
    const viewTop = view.panY + Math.max(12, options?.safeTop ?? 12);
    const viewRight = view.panX + view.width / view.zoom - 16;
    const viewBottom = view.panY + view.height / view.zoom - 16;
    const targetX =
      options?.cssX !== undefined ? rawWorld.x : rawWorld.x - w * 0.5;
    const targetY =
      options?.cssY !== undefined ? rawWorld.y : rawWorld.y - h * 0.5;
    const clampedX = clamp(
      targetX,
      viewLeft,
      Math.max(viewLeft, viewRight - w),
    );
    const clampedY = clamp(targetY, viewTop, Math.max(viewTop, viewBottom - h));
    const item = translateTextItem(
      probe,
      clampedX - probe.x,
      clampedY - probe.y,
    );

    this.cancelActiveGesture();
    if (!page.texts) page.texts = [];
    page.texts.push(item);
    this.history.push(page.id, { type: 'add-text', text: item });
    if (options?.selectAfter ?? this.tool === 'select') {
      this.selection.selectSingleText(item);
    }
    const expanded = this.maybeExpandPageHeight(page, item.bbox[3]);
    if (expanded) {
      this.renderer.renderBackground(
        this.currentViewport(),
        page,
        this.theme,
        this.backgroundOptions(),
      );
    }
    this.renderPageCommitted(page);
    this.touchDocument();
    this.emitDocumentChange();
    this.emitState();
    this.scheduleOverlayRender();
    return item;
  }

  /** Pastes a base64 raster image onto the active page at CSS coordinates (or viewport center). */
  addImage(
    input: { src: string; width: number; height: number },
    options?: {
      cssX?: number;
      cssY?: number;
      safeTop?: number;
      maxWidth?: number;
      maxHeight?: number;
      selectAfter?: boolean;
    },
  ): InkImageItem | null {
    const page = this.getActivePage();
    const cx =
      options?.cssX !== undefined ? options.cssX : this.renderer.width * 0.5;
    const cy =
      options?.cssY !== undefined ? options.cssY : this.renderer.height * 0.5;
    const rawWorld = this.cssToWorld(cx, cy);
    const view = this.currentViewport();
    const viewW = Math.max(120, view.width / view.zoom - 32);
    const viewH = Math.max(120, view.height / view.zoom - 32);
    const maxWidth =
      options?.maxWidth ??
      Math.min(560, Math.max(200, Math.min(page.width - 40, viewW * 0.85)));
    const maxHeight =
      options?.maxHeight ??
      Math.min(480, Math.max(160, Math.min(page.height - 40, viewH * 0.78)));
    const probe = createInkImageItem(
      input.src,
      rawWorld.x,
      rawWorld.y,
      input.width,
      input.height,
      { maxWidth, maxHeight },
    );
    if (!probe) return null;

    const w = probe.width;
    const h = probe.height;
    const viewLeft = view.panX + 16;
    const viewTop = view.panY + Math.max(12, options?.safeTop ?? 12);
    const viewRight = view.panX + view.width / view.zoom - 16;
    const viewBottom = view.panY + view.height / view.zoom - 16;
    const targetX =
      options?.cssX !== undefined ? rawWorld.x : rawWorld.x - w * 0.5;
    const targetY =
      options?.cssY !== undefined ? rawWorld.y : rawWorld.y - h * 0.5;
    const clampedX = clamp(
      targetX,
      viewLeft,
      Math.max(viewLeft, viewRight - w),
    );
    const clampedY = clamp(targetY, viewTop, Math.max(viewTop, viewBottom - h));
    const item = translateImageItem(
      probe,
      clampedX - probe.x,
      clampedY - probe.y,
    );

    this.cancelActiveGesture();
    if (!page.images) page.images = [];
    page.images.push(item);
    this.history.push(page.id, { type: 'add-image', image: item });
    if (options?.selectAfter ?? this.tool === 'select') {
      this.selection.selectSingleImage(item);
    }
    const expanded = this.maybeExpandPageHeight(page, item.bbox[3]);
    if (expanded) {
      this.renderer.renderBackground(
        this.currentViewport(),
        page,
        this.theme,
        this.backgroundOptions(),
      );
    }
    this.renderPageCommitted(page);
    this.touchDocument();
    this.emitDocumentChange();
    this.emitState();
    this.scheduleOverlayRender();
    return item;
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

  /** Returns the IDs of currently selected strokes on the active page. */
  getSelectedIds(): string[] {
    return this.selection.getStrokeIds();
  }

  /** Clears the current box selection without modifying strokes or texts. */
  clearSelection(): void {
    if (
      this.gesture?.kind === 'select-marquee' ||
      this.gesture?.kind === 'select-move'
    ) {
      this.cancelActiveGesture();
    }
    if (this.selection.isEmpty && !this.selection.bounds) {
      return;
    }
    this.selection.clear();
    this.scheduleOverlayRender();
    this.emitState();
  }

  /** Undoably deletes all currently selected strokes, texts, and images and clears selection. */
  deleteSelected(): number {
    if (this.selection.isEmpty) return 0;
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const { removed, command } = this.selection.deleteSelected(page);
    if (removed === 0 || !command) return 0;
    this.rebuildStrokeIndex(page);
    this.history.push(page.id, command);
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return removed;
  }

  /** Uniformly scales selected strokes, text blocks, and images around their selection center. */
  scaleSelected(factor: number): boolean {
    if (
      !Number.isFinite(factor) ||
      factor <= 0 ||
      Math.abs(factor - 1) < 1e-4 ||
      this.selection.isEmpty
    ) {
      return false;
    }
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const { changed, command } = this.selection.scaleSelected(
      page,
      factor,
      (bounds, anchorX, anchorY, desired) =>
        this.clampSelectionScale(bounds, anchorX, anchorY, desired),
      this.renderer.getMeasureContext(),
    );
    if (!changed || !command) return false;
    this.rebuildStrokeIndex(page);
    this.history.push(page.id, command);
    const expanded = this.selection.bounds
      ? this.maybeExpandPageHeight(page, this.selection.bounds[3])
      : false;
    if (expanded) {
      this.renderer.renderBackground(
        this.currentViewport(),
        page,
        this.theme,
        this.backgroundOptions(),
      );
    }
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return true;
  }

  /** Recolors all selected strokes and text items in a single undoable step. */
  recolorSelected(color: InkColorRole): number {
    if (
      this.selection.strokeIds.size === 0 &&
      this.selection.textIds.size === 0
    ) {
      return 0;
    }
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const { changed, command } = this.selection.recolorSelected(page, color);
    if (changed === 0 || !command) return 0;
    this.rebuildStrokeIndex(page);
    this.history.push(page.id, command);
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return changed;
  }

  /** Duplicates the current selection offset slightly and selects the copies. */
  duplicateSelected(): number {
    if (this.selection.isEmpty) return 0;
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const { count, command } = this.selection.duplicateSelected(
      page,
      (bounds, dx, dy) => this.clampSelectionDelta(bounds, dx, dy),
    );
    if (count === 0 || !command) return 0;
    this.rebuildStrokeIndex(page);
    this.history.push(page.id, command);
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return count;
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
    this.rebuildStrokeIndex(page);
    this.selection.prune(page);
    this.history.push(page.id, { type: 'replace', before, after });
    this.touchDocument();
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return removed;
  }

  undo(): boolean {
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const cmd = this.history.undo(page.id);
    if (!cmd) return false;
    if (cmd.type === 'add') {
      const idx = page.strokes.findIndex((s) => s.id === cmd.stroke.id);
      if (idx !== -1) page.strokes.splice(idx, 1);
      this.strokeIndexByPage.get(page.id)?.remove(cmd.stroke.id);
    } else if (cmd.type === 'add-text') {
      if (page.texts) {
        const idx = page.texts.findIndex((t) => t.id === cmd.text.id);
        if (idx !== -1) page.texts.splice(idx, 1);
      }
    } else if (cmd.type === 'add-image') {
      if (page.images) {
        const idx = page.images.findIndex((img) => img.id === cmd.image.id);
        if (idx !== -1) page.images.splice(idx, 1);
      }
    } else {
      page.strokes = cmd.before.slice();
      if (cmd.beforeTexts) page.texts = cmd.beforeTexts.slice();
      if (cmd.beforeImages) page.images = cmd.beforeImages.slice();
      this.rebuildStrokeIndex(page);
    }
    this.touchDocument();
    this.selection.prune(page);
    this.renderPageCommitted(page);
    this.scheduleOverlayRender();
    this.emitDocumentChange();
    this.emitState();
    return true;
  }

  redo(): boolean {
    this.cancelActiveGesture();
    const page = this.getActivePage();
    const cmd = this.history.redo(page.id);
    if (!cmd) return false;
    const view = this.currentViewport();
    if (cmd.type === 'add') {
      page.strokes.push(cmd.stroke);
      this.strokeIndexByPage.get(page.id)?.insert(cmd.stroke);
      this.renderer.appendCommitted(view, cmd.stroke, this.theme);
    } else if (cmd.type === 'add-text') {
      if (!page.texts) page.texts = [];
      page.texts.push(cmd.text);
      this.renderPageCommitted(page, view);
    } else if (cmd.type === 'add-image') {
      if (!page.images) page.images = [];
      page.images.push(cmd.image);
      this.renderPageCommitted(page, view);
    } else {
      page.strokes = cmd.after.slice();
      if (cmd.afterTexts) page.texts = cmd.afterTexts.slice();
      if (cmd.afterImages) page.images = cmd.afterImages.slice();
      this.rebuildStrokeIndex(page);
      this.renderPageCommitted(page, view);
    }
    this.selection.prune(page);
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
      if (active) {
        this.clearShapeTimer();
        this.gesture.snappedShape = null;
        this.gesture.baseShape = null;
      }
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
    this.clearShapeTimer();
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

  private getStrokeIndex(page: InkPage): StrokeSpatialIndex {
    let idx = this.strokeIndexByPage.get(page.id);
    if (!idx) {
      idx = new StrokeSpatialIndex();
      idx.rebuild(page.strokes);
      this.strokeIndexByPage.set(page.id, idx);
    }
    return idx;
  }

  private rebuildStrokeIndex(page: InkPage): void {
    let idx = this.strokeIndexByPage.get(page.id);
    if (!idx) {
      idx = new StrokeSpatialIndex();
      this.strokeIndexByPage.set(page.id, idx);
    }
    idx.rebuild(page.strokes);
  }

  private defaultPageDims(): { width: number; height: number } {
    return { width: this.defaultPageWidth, height: this.defaultPageHeight };
  }

  private backgroundOptions(): {
    showExtensionCue: boolean;
    fullBleed: boolean;
    palette?: Partial<InkPalette>;
  } {
    return {
      showExtensionCue:
        this.showExtensionCue ?? !(this.singlePage && this.canvasLocked),
      fullBleed: this.fullBleed,
      palette: this.paletteOverrides[this.theme],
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
    this.renderPageCommitted(
      page,
      view,
      this.gesture?.kind === 'select-move' ||
        this.gesture?.kind === 'select-resize',
    );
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

  private renderPageCommitted(
    page: InkPage = this.getActivePage(),
    view: InkViewport = this.currentViewport(),
    hideSelection = false,
  ): void {
    this.renderer.renderCommitted(
      view,
      page.strokes,
      this.theme,
      hideSelection ? this.selection.strokeIds : undefined,
      page.texts,
      hideSelection ? this.selection.textIds : undefined,
      page.images,
      hideSelection ? this.selection.imageIds : undefined,
      () => {
        if (!this.destroyed) this.renderPageCommitted();
      },
      this.getStrokeIndex(page),
    );
  }

  private renderActiveNow(): void {
    if (this.gesture?.kind === 'select-move') {
      this.renderer.renderActiveTransformed(
        this.currentViewport(),
        this.gesture.movingStrokes,
        this.gesture.dx,
        this.gesture.dy,
        this.theme,
        this.gesture.movingTexts,
        undefined,
        1,
        this.gesture.movingImages,
      );
      return;
    }
    if (this.gesture?.kind === 'select-resize') {
      this.renderer.renderActiveTransformed(
        this.currentViewport(),
        this.gesture.movingStrokes,
        0,
        0,
        this.theme,
        this.gesture.movingTexts,
        { x: this.gesture.anchorX, y: this.gesture.anchorY },
        this.gesture.scale,
        this.gesture.movingImages,
      );
      return;
    }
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
    } else if (this.gesture?.kind === 'draw' && this.gesture.snappedShape) {
      previewPoints = buildShapePoints(
        this.gesture.snappedShape,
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

  private selectionHitPadWorld(): number {
    return SELECTION_HIT_PAD_PX / Math.max(0.25, this.effectiveZoom());
  }

  private clampSelectionDelta(
    bounds: InkRect,
    dx: number,
    dy: number,
  ): { dx: number; dy: number } {
    if (!this.canvasLocked) return { dx, dy };
    const page = this.getActivePage();
    const maxW = this.singlePage
      ? this.fitToPage
        ? page.width
        : Math.max(page.width, this.renderer.width)
      : Math.max(page.width, this.renderer.width);
    const maxH = this.singlePage
      ? this.fitToPage
        ? page.height
        : Math.max(page.height, this.renderer.height)
      : MAX_PAGE_HEIGHT;
    return clampTranslationToBounds(bounds, dx, dy, maxW, maxH, 2);
  }

  private clampSelectionScale(
    bounds: InkRect,
    anchorX: number,
    anchorY: number,
    desired: number,
  ): number {
    const bw = Math.max(1, bounds[2] - bounds[0]);
    const bh = Math.max(1, bounds[3] - bounds[1]);
    const minDimScale = 14 / Math.max(bw, bh);
    const minScale = Math.max(MIN_SELECTION_SCALE, Math.min(1, minDimScale));
    if (!this.canvasLocked) {
      return clamp(desired, minScale, MAX_SELECTION_SCALE);
    }
    const page = this.getActivePage();
    const maxW = this.singlePage
      ? this.fitToPage
        ? page.width
        : Math.max(page.width, this.renderer.width)
      : Math.max(page.width, this.renderer.width);
    const maxH = this.singlePage
      ? this.fitToPage
        ? page.height
        : Math.max(page.height, this.renderer.height)
      : MAX_PAGE_HEIGHT;
    return clampScaleToBounds(
      bounds,
      anchorX,
      anchorY,
      desired,
      minScale,
      MAX_SELECTION_SCALE,
      maxW,
      maxH,
      2,
    );
  }

  private activeSelectionRect(): InkRect | null {
    if (this.gesture?.kind === 'select-move') {
      const [x0, y0, x1, y1] = this.gesture.startBounds;
      return [
        x0 + this.gesture.dx,
        y0 + this.gesture.dy,
        x1 + this.gesture.dx,
        y1 + this.gesture.dy,
      ];
    }
    if (this.gesture?.kind === 'select-resize') {
      const {
        startBounds: b,
        anchorX: ax,
        anchorY: ay,
        scale: s,
      } = this.gesture;
      return [
        ax + (b[0] - ax) * s,
        ay + (b[1] - ay) * s,
        ax + (b[2] - ax) * s,
        ay + (b[3] - ay) * s,
      ];
    }
    return this.selection.bounds;
  }

  private renderOverlayNow(): void {
    const marqueeRect =
      this.gesture?.kind === 'select-marquee'
        ? normalizeRect(
            this.gesture.startX,
            this.gesture.startY,
            this.gesture.curX,
            this.gesture.curY,
          )
        : null;
    const selectionRect = this.activeSelectionRect();
    const activePage = this.getActivePage();
    const selectionHighlight = marqueeRect
      ? this.getStrokeIndex(activePage).findInRect(marqueeRect)
      : undefined;
    const selectionTextHighlight = marqueeRect
      ? [
          ...(activePage.texts ?? [])
            .filter((t) => bboxIntersects(t.bbox, marqueeRect))
            .map((t) => t.bbox),
          ...(activePage.images ?? [])
            .filter((img) => bboxIntersects(img.bbox, marqueeRect))
            .map((img) => img.bbox),
        ]
      : undefined;

    if (!this.hoverCss) {
      if (selectionRect || marqueeRect) {
        this.renderer.renderOverlay(
          this.currentViewport(),
          {
            x: 0,
            y: 0,
            mode: 'select',
            radius: 0,
            color: resolveInkColor(this.color, this.theme),
            targets: [],
            ruler: null,
            hideCursor: true,
            marqueeRect,
            selectionRect,
            selectionHighlight,
            selectionTextHighlight,
          },
          this.theme,
          this.paletteOverrides[this.theme],
        );
      } else {
        this.renderer.renderOverlay(this.currentViewport(), null, this.theme);
      }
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
    } else if (this.tool === 'select') {
      const eff = Math.max(0.25, this.effectiveZoom());
      const corner =
        this.gesture?.kind === 'select-resize'
          ? this.gesture.corner
          : selectionRect && this.gesture?.kind !== 'select-marquee'
            ? hitTestResizeCorner(
                wx,
                wy,
                selectionRect,
                SELECTION_BOX_PAD_PX / eff,
                CORNER_HIT_RADIUS_PX / eff,
              )
            : null;
      if (corner) {
        cursorMode =
          corner === 'nw' || corner === 'se' ? 'resize-nwse' : 'resize-nesw';
      } else {
        const insideSelection =
          selectionRect !== null &&
          pointInRect(wx, wy, selectionRect, this.selectionHitPadWorld());
        cursorMode =
          this.gesture?.kind === 'select-move' ||
          (this.gesture?.kind !== 'select-marquee' && insideSelection)
            ? 'move'
            : 'select';
      }
      radius = 6;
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
        marqueeRect,
        selectionRect,
        showHandles: this.tool === 'select' && !marqueeRect,
        selectionHighlight,
        selectionTextHighlight,
      },
      this.theme,
      this.paletteOverrides[this.theme],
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
  ): 'pan' | 'eraser-stroke' | 'eraser-split' | 'select' | 'draw' | 'reject' {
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
    if (this.tool === 'select') {
      return 'select';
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

    if (action === 'select') {
      const rawWorld = this.cssToWorld(css.x, css.y);
      const { x: wx, y: wy } = this.clampWorldPoint(rawWorld.x, rawWorld.y);
      const page = this.getActivePage();
      if (this.selection.bounds && !this.selection.isEmpty) {
        const eff = Math.max(0.25, this.effectiveZoom());
        const corner = hitTestResizeCorner(
          wx,
          wy,
          this.selection.bounds,
          SELECTION_BOX_PAD_PX / eff,
          CORNER_HIT_RADIUS_PX / eff,
        );
        if (corner) {
          const snap = this.selection.gatherMovingItems(page);
          if (snap) {
            const anchor = cornerPoint(
              this.selection.bounds,
              oppositeCorner(corner),
            );
            const startDist = Math.max(
              10,
              Math.hypot(wx - anchor.x, wy - anchor.y),
            );
            this.gesture = {
              kind: 'select-resize',
              pointerId: e.pointerId,
              corner,
              anchorX: anchor.x,
              anchorY: anchor.y,
              startDist,
              scale: 1,
              ...snap,
              startBounds: this.selection.bounds,
              sawButtonsInMove: false,
            };
            this.setDrawingAttribute(true);
            this.renderPageCommitted(page, this.currentViewport(), true);
            this.renderActiveNow();
            this.emitState();
            this.scheduleOverlayRender();
            return;
          }
        }
        if (
          pointInRect(
            wx,
            wy,
            this.selection.bounds,
            this.selectionHitPadWorld(),
          )
        ) {
          const snap = this.selection.gatherMovingItems(page);
          if (snap) {
            this.gesture = {
              kind: 'select-move',
              pointerId: e.pointerId,
              startX: wx,
              startY: wy,
              dx: 0,
              dy: 0,
              ...snap,
              startBounds: this.selection.bounds,
              sawButtonsInMove: false,
            };
            this.setDrawingAttribute(true);
            this.renderPageCommitted(page, this.currentViewport(), true);
            this.renderActiveNow();
            this.emitState();
            this.scheduleOverlayRender();
            return;
          }
        }
      }
      this.selection.clear();
      this.gesture = {
        kind: 'select-marquee',
        pointerId: e.pointerId,
        startX: wx,
        startY: wy,
        curX: wx,
        curY: wy,
        sawButtonsInMove: false,
      };
      this.setDrawingAttribute(true);
      this.emitState();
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
      snappedShape: null,
      baseShape: null,
      shapeBaseDist: 0,
      holdAnchorCssX: css.x,
      holdAnchorCssY: css.y,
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

    if (this.gesture.kind === 'select-marquee') {
      const rawWorld = this.cssToWorld(css.x, css.y);
      const { x: wx, y: wy } = this.clampWorldPoint(rawWorld.x, rawWorld.y);
      this.gesture.curX = wx;
      this.gesture.curY = wy;
      this.scheduleOverlayRender();
      return;
    }

    if (this.gesture.kind === 'select-move') {
      const rawWorld = this.cssToWorld(css.x, css.y);
      const clamped = this.clampSelectionDelta(
        this.gesture.startBounds,
        rawWorld.x - this.gesture.startX,
        rawWorld.y - this.gesture.startY,
      );
      this.gesture.dx = clamped.dx;
      this.gesture.dy = clamped.dy;
      this.scheduleActiveRender();
      this.scheduleOverlayRender();
      return;
    }

    if (this.gesture.kind === 'select-resize') {
      const rawWorld = this.cssToWorld(css.x, css.y);
      const dist = Math.hypot(
        rawWorld.x - this.gesture.anchorX,
        rawWorld.y - this.gesture.anchorY,
      );
      const desired = dist / this.gesture.startDist;
      this.gesture.scale = this.clampSelectionScale(
        this.gesture.startBounds,
        this.gesture.anchorX,
        this.gesture.anchorY,
        desired,
      );
      this.scheduleActiveRender();
      this.scheduleOverlayRender();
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
    if (e.shiftKey && !this.gesture.ruler) {
      this.gesture.ruler = true;
      this.clearShapeTimer();
      this.gesture.snappedShape = null;
      this.gesture.baseShape = null;
    }

    if (this.gesture.snappedShape && this.gesture.baseShape) {
      const rawWorld = this.cssToWorld(css.x, css.y);
      const { x: wx, y: wy } = this.clampWorldPoint(rawWorld.x, rawWorld.y);
      draw.endX = wx;
      draw.endY = wy;
      draw.predicted = [];
      this.gesture.snappedShape = updateShapeFromPointer(
        this.gesture.baseShape,
        this.gesture.shapeBaseDist,
        { x: wx, y: wy },
      );
      this.scheduleActiveRender();
      this.scheduleOverlayRender();
      return;
    }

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

    if (this.quickShape && !this.gesture.ruler) {
      const movedFromAnchor = Math.hypot(
        css.x - this.gesture.holdAnchorCssX,
        css.y - this.gesture.holdAnchorCssY,
      );
      if (
        this.shapeTimer === null ||
        movedFromAnchor > SHAPE_HOLD_TOLERANCE_PX
      ) {
        this.gesture.holdAnchorCssX = css.x;
        this.gesture.holdAnchorCssY = css.y;
        this.scheduleShapeHoldCheck(e.pointerId);
      }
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
    this.clearShapeTimer();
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

    if (gesture.kind === 'select-marquee') {
      const page = this.getActivePage();
      this.selection.selectByTapOrMarquee(
        page,
        gesture.startX,
        gesture.startY,
        gesture.curX,
        gesture.curY,
        this.effectiveZoom(),
        this.getStrokeIndex(page),
      );
      this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    if (gesture.kind === 'select-move') {
      if (this.activeRaf !== null) {
        globalThis.cancelAnimationFrame?.(this.activeRaf);
        this.activeRaf = null;
      }
      this.renderer.clearActive();
      const page = this.getActivePage();
      const moved =
        Math.abs(gesture.dx) >= MOVE_COMMIT_EPSILON ||
        Math.abs(gesture.dy) >= MOVE_COMMIT_EPSILON;
      if (moved) {
        const command = this.selection.applyMove(
          page,
          gesture.dx,
          gesture.dy,
          gesture.beforeStrokes,
          gesture.beforeTexts,
          gesture.beforeImages,
        );
        this.rebuildStrokeIndex(page);
        this.history.push(page.id, command);
        const expanded = this.selection.bounds
          ? this.maybeExpandPageHeight(page, this.selection.bounds[3])
          : false;
        const view = this.currentViewport();
        if (expanded) {
          this.renderer.renderBackground(
            view,
            page,
            this.theme,
            this.backgroundOptions(),
          );
        }
        this.renderPageCommitted(page, view);
        this.touchDocument();
        this.emitDocumentChange();
      } else {
        this.renderPageCommitted(page);
      }
      this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    if (gesture.kind === 'select-resize') {
      if (this.activeRaf !== null) {
        globalThis.cancelAnimationFrame?.(this.activeRaf);
        this.activeRaf = null;
      }
      this.renderer.clearActive();
      const page = this.getActivePage();
      if (Math.abs(gesture.scale - 1) >= 0.005) {
        const command = this.selection.applyResize(
          page,
          gesture.anchorX,
          gesture.anchorY,
          gesture.scale,
          gesture.beforeStrokes,
          gesture.beforeTexts,
          gesture.beforeImages,
          this.renderer.getMeasureContext(),
        );
        this.rebuildStrokeIndex(page);
        this.history.push(page.id, command);
        const expanded = this.selection.bounds
          ? this.maybeExpandPageHeight(page, this.selection.bounds[3])
          : false;
        const view = this.currentViewport();
        if (expanded) {
          this.renderer.renderBackground(
            view,
            page,
            this.theme,
            this.backgroundOptions(),
          );
        }
        this.renderPageCommitted(page, view);
        this.touchDocument();
        this.emitDocumentChange();
      } else {
        this.renderPageCommitted(page);
      }
      this.emitState();
      this.scheduleOverlayRender();
      return;
    }

    if (gesture.kind === 'erase') {
      if (gesture.didChange) {
        const page = this.getActivePage();
        this.history.push(page.id, {
          type: 'replace',
          before: gesture.beforeStrokes,
          after: page.strokes.slice(),
        });
        this.selection.prune(page);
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
    } else if (gesture.snappedShape) {
      finalPoints = buildShapePoints(gesture.snappedShape, draw.lastPressure);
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
    this.strokeIndexByPage.get(page.id)?.insert(stroke);
    this.history.push(page.id, { type: 'add', stroke });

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
    const index = this.getStrokeIndex(page);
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
      strokes = index.eraseSegment(strokes, capsule, split);
      gesture.last = point;
    }
    if (strokes !== page.strokes) {
      page.strokes = strokes;
      gesture.didChange = true;
      this.renderPageCommitted(page);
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

  private clearShapeTimer(): void {
    if (this.shapeTimer !== null) {
      globalThis.clearTimeout(this.shapeTimer);
      this.shapeTimer = null;
    }
  }

  private scheduleShapeHoldCheck(pointerId: number): void {
    this.clearShapeTimer();
    this.shapeTimer = globalThis.setTimeout(() => {
      this.shapeTimer = null;
      if (this.destroyed) return;
      const g = this.gesture;
      const draw = this.activeDraw;
      if (
        !g ||
        g.kind !== 'draw' ||
        g.pointerId !== pointerId ||
        g.ruler ||
        g.snappedShape ||
        !draw
      ) {
        return;
      }
      const recognized = recognizeShape(draw.rawPoints);
      if (!recognized) return;
      const center = shapeCenter(recognized);
      g.snappedShape = recognized;
      g.baseShape = recognized;
      g.shapeBaseDist = Math.hypot(draw.endX - center.x, draw.endY - center.y);
      draw.predicted = [];
      this.renderActiveNow();
    }, SHAPE_HOLD_MS);
  }

  private cancelActiveDrawOnly(): void {
    this.clearShapeTimer();
    this.activeDraw = null;
    if (this.activeRaf !== null) {
      globalThis.cancelAnimationFrame?.(this.activeRaf);
      this.activeRaf = null;
    }
    this.renderer.clearActive();
  }

  private cancelActiveGesture(): void {
    const prevKind = this.gesture?.kind;
    if (this.gesture?.kind === 'erase' && this.gesture.didChange) {
      const page = this.getActivePage();
      page.strokes = this.gesture.beforeStrokes;
      this.rebuildStrokeIndex(page);
      this.renderPageCommitted(page);
    }
    this.gesture = null;
    this.pendingStylusErase = null;
    this.setDrawingAttribute(false);
    this.activeTouches.clear();
    this.pinchSnapshot = null;
    this.cancelActiveDrawOnly();
    if (prevKind === 'select-move' || prevKind === 'select-resize') {
      this.renderPageCommitted();
    }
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
