import {
  buildStrokeOutline,
  bboxIntersects,
  type InkOutline,
} from './geometry';
import { getInkPalette, resolveInkColor } from './palette';
import type {
  InkDocumentV1,
  InkPage,
  InkPaperTemplate,
  InkStroke,
  InkTheme,
} from './types';

export const PAPER_SPACING: Readonly<Record<InkPaperTemplate, number>> = {
  dot: 24,
  grid: 24,
  ruled: 32,
  blank: 0,
};

/** Viewport: `panX/panY` are the world coordinates shown at the top-left corner. */
export interface InkViewport {
  zoom: number;
  panX: number;
  panY: number;
  /** CSS pixel size of the drawing surface. */
  width: number;
  height: number;
  dpr: number;
}

export interface InkOverlayCursor {
  x: number;
  y: number;
  mode: 'pen' | 'highlighter' | 'eraser' | 'pan';
  /** World radius of the nib or eraser footprint. */
  radius: number;
  color: string;
  targets: readonly InkStroke[];
  ruler: { x0: number; y0: number; x1: number; y1: number } | null;
  eraserKind?: 'eraser-stroke' | 'eraser-split';
  erasing?: boolean;
}

/** Cache native paths when available, otherwise keep the polygon for replay. */
const outlineCache = new WeakMap<InkStroke, InkOutline>();
const pathCache = new WeakMap<InkStroke, Path2D | null>();

export function getStrokeOutline(stroke: InkStroke): InkOutline {
  let outline = outlineCache.get(stroke);
  if (!outline) {
    outline = buildStrokeOutline(stroke.points, stroke.width, stroke.tool);
    outlineCache.set(stroke, outline);
  }
  return outline;
}

function outlineToPath2D(outline: InkOutline): Path2D | null {
  if (outline.kind === 'empty' || typeof Path2D !== 'function') return null;
  const path = new Path2D();
  if (outline.kind === 'dot') {
    path.arc(outline.x, outline.y, outline.r, 0, Math.PI * 2);
  } else {
    const p = outline.points;
    path.moveTo(p[0], p[1]);
    for (let i = 2; i + 1 < p.length; i += 2) path.lineTo(p[i], p[i + 1]);
    path.closePath();
  }
  return path;
}

export function getStrokePath2D(stroke: InkStroke): Path2D | null {
  if (typeof Path2D !== 'function') return null;
  let cached = pathCache.get(stroke);
  if (cached === undefined) {
    cached = outlineToPath2D(getStrokeOutline(stroke));
    if (cached) outlineCache.delete(stroke);
    pathCache.set(stroke, cached);
  }
  return cached;
}

export function fillOutline(
  ctx: CanvasRenderingContext2D,
  outline: InkOutline,
): void {
  if (outline.kind === 'empty') return;
  ctx.beginPath();
  if (outline.kind === 'dot') {
    ctx.arc(outline.x, outline.y, outline.r, 0, Math.PI * 2);
  } else {
    const p = outline.points;
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.closePath();
  }
  ctx.fill();
}

export function fillStrokeShape(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
): void {
  const path = getStrokePath2D(stroke);
  if (path) ctx.fill(path);
  else fillOutline(ctx, getStrokeOutline(stroke));
}

export function strokeFillStyle(
  tool: InkStroke['tool'],
  color: InkStroke['color'],
  theme: InkTheme,
): { fill: string; alpha: number } {
  const fill = resolveInkColor(color, theme);
  // The highlight role already carries alpha; other colors used as highlighter get translucency.
  const alpha = tool === 'highlighter' && color !== 'highlight' ? 0.34 : 1;
  return { fill, alpha };
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  theme: InkTheme,
  outline?: InkOutline,
): void {
  const { fill, alpha } = strokeFillStyle(stroke.tool, stroke.color, theme);
  ctx.fillStyle = fill;
  ctx.globalAlpha = alpha;
  if (outline) fillOutline(ctx, outline);
  else fillStrokeShape(ctx, stroke);
  ctx.globalAlpha = 1;
}

export function applyWorldTransform(
  ctx: CanvasRenderingContext2D,
  view: InkViewport,
): void {
  const s = view.dpr * view.zoom;
  ctx.setTransform(s, 0, 0, s, -view.panX * s, -view.panY * s);
}

export function visibleWorldRect(
  view: InkViewport,
): [number, number, number, number] {
  return [
    view.panX,
    view.panY,
    view.panX + view.width / view.zoom,
    view.panY + view.height / view.zoom,
  ];
}

function clearCanvas(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/** Cached single-dot offscreen tile canvases so dot paper draws in 1 fillRect instead of thousands of arcs. */
const dotTileCache = new Map<string, HTMLCanvasElement>();

function getDotTileCanvas(
  tilePx: number,
  dotRadiusPx: number,
  color: string,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = `${tilePx}|${Math.round(dotRadiusPx * 20)}|${color}`;
  const cached = dotTileCache.get(key);
  if (cached) return cached;
  const tile = document.createElement('canvas');
  tile.width = tilePx;
  tile.height = tilePx;
  const tctx = get2d(tile);
  if (!tctx) return null;
  tctx.fillStyle = color;
  tctx.beginPath();
  tctx.arc(tilePx / 2, tilePx / 2, dotRadiusPx, 0, Math.PI * 2);
  tctx.fill();
  if (dotTileCache.size >= 24) {
    const oldest = dotTileCache.keys().next().value;
    if (oldest !== undefined) dotTileCache.delete(oldest);
  }
  dotTileCache.set(key, tile);
  return tile;
}

function drawDotGridWithPattern(
  ctx: CanvasRenderingContext2D,
  view: InkViewport,
  startX: number,
  startY: number,
  right: number,
  bottom: number,
  spacing: number,
  r: number,
  color: string,
): boolean {
  if (
    typeof ctx.createPattern !== 'function' ||
    typeof DOMMatrix !== 'function'
  ) {
    return false;
  }
  const step = spacing * view.zoom;
  if (!(step >= 4 && step <= 256)) return false;
  const tilePx = Math.max(8, Math.round(step * view.dpr));
  const tile = getDotTileCanvas(tilePx, r * (tilePx / step), color);
  if (!tile) return false;
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern || typeof pattern.setTransform !== 'function') return false;

  const endX = startX + Math.floor((right - startX) / spacing) * spacing;
  const endY = startY + Math.floor((bottom - startY) / spacing) * spacing;
  if (endX < startX || endY < startY) return true;

  const firstSx = (startX - view.panX) * view.zoom;
  const firstSy = (startY - view.panY) * view.zoom;
  const lastSx = (endX - view.panX) * view.zoom;
  const lastSy = (endY - view.panY) * view.zoom;
  const scale = step / tilePx;
  const matrix = new DOMMatrix()
    .translate(firstSx - step / 2, firstSy - step / 2)
    .scale(scale, scale);
  pattern.setTransform(matrix);

  const pad = r + 1;
  const clipLeft = Math.max(0, firstSx - pad);
  const clipTop = Math.max(0, firstSy - pad);
  const clipRight = Math.min(view.width, lastSx + pad);
  const clipBottom = Math.min(view.height, lastSy + pad);
  if (clipRight > clipLeft && clipBottom > clipTop) {
    ctx.fillStyle = pattern;
    ctx.fillRect(clipLeft, clipTop, clipRight - clipLeft, clipBottom - clipTop);
  }
  return true;
}

/** Paper fill + template guides, drawn in screen space for crisp 1px guides at any zoom. */
export function drawPaper(
  ctx: CanvasRenderingContext2D,
  view: InkViewport,
  page: Pick<InkPage, 'paper' | 'width' | 'height'>,
  theme: InkTheme,
  options?: { showExtensionCue?: boolean; fullBleed?: boolean },
): void {
  const palette = getInkPalette(theme);
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

  const [wx0, wy0, wx1, wy1] = visibleWorldRect(view);
  const toSx = (wx: number) => (wx - view.panX) * view.zoom;
  const toSy = (wy: number) => (wy - view.panY) * view.zoom;

  const fullBleed = Boolean(options?.fullBleed);
  const sheetLeft = fullBleed ? 0 : toSx(0);
  const sheetTop = fullBleed ? 0 : toSy(0);
  const sheetRight = fullBleed ? view.width : toSx(page.width);
  const sheetBottom = fullBleed ? view.height : toSy(page.height);

  const coversAll =
    fullBleed ||
    (sheetLeft <= 0 &&
      sheetTop <= 0 &&
      sheetRight >= view.width &&
      sheetBottom >= view.height);

  if (coversAll) {
    ctx.fillStyle = palette.paper;
    ctx.fillRect(0, 0, view.width, view.height);
  } else {
    ctx.fillStyle = palette.desk;
    ctx.fillRect(0, 0, view.width, view.height);
    const fillX = Math.max(0, sheetLeft);
    const fillY = Math.max(0, sheetTop);
    const fillW = Math.min(view.width, sheetRight) - fillX;
    const fillH = Math.min(view.height, sheetBottom) - fillY;
    if (fillW > 0 && fillH > 0) {
      ctx.fillStyle = palette.paper;
      ctx.fillRect(fillX, fillY, fillW, fillH);
    }
  }

  const spacing = PAPER_SPACING[page.paper];
  const left = fullBleed ? wx0 : Math.max(wx0, 0);
  const top = fullBleed ? wy0 : Math.max(wy0, 0);
  const right = fullBleed ? wx1 : Math.min(wx1, page.width);
  const bottom = fullBleed ? wy1 : Math.min(wy1, page.height);

  if (spacing > 0 && right > left && bottom > top) {
    const startX = fullBleed
      ? Math.ceil(left / spacing) * spacing
      : Math.max(spacing, Math.ceil(left / spacing) * spacing);
    const startY = fullBleed
      ? Math.ceil(top / spacing) * spacing
      : Math.max(spacing, Math.ceil(top / spacing) * spacing);
    const leftPx = fullBleed ? 0 : Math.max(0, toSx(0));
    const rightPx = fullBleed
      ? view.width
      : Math.min(view.width, toSx(page.width));
    const topPx = fullBleed ? 0 : Math.max(0, toSy(0));
    const bottomPx = fullBleed
      ? view.height
      : Math.min(view.height, toSy(page.height));
    ctx.fillStyle = palette.guides;
    ctx.strokeStyle = palette.guides;
    ctx.lineWidth = 1;
    if (page.paper === 'dot') {
      const r = Math.max(0.8, Math.min(1.6, 1.1 * view.zoom));
      if (
        !drawDotGridWithPattern(
          ctx,
          view,
          startX,
          startY,
          right,
          bottom,
          spacing,
          r,
          palette.guides,
        )
      ) {
        ctx.beginPath();
        for (let wy = startY; wy <= bottom; wy += spacing) {
          const sy = toSy(wy);
          for (let wx = startX; wx <= right; wx += spacing) {
            const sx = toSx(wx);
            ctx.moveTo(sx + r, sy);
            ctx.arc(sx, sy, r, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }
    } else {
      ctx.beginPath();
      for (let wy = startY; wy <= bottom; wy += spacing) {
        const sy = Math.round(toSy(wy)) + 0.5;
        ctx.moveTo(leftPx, sy);
        ctx.lineTo(rightPx, sy);
      }
      if (page.paper === 'grid') {
        for (let wx = startX; wx <= right; wx += spacing) {
          const sx = Math.round(toSx(wx)) + 0.5;
          ctx.moveTo(sx, topPx);
          ctx.lineTo(sx, bottomPx);
        }
      }
      ctx.stroke();
    }
  }

  // Crisp subtle paper border when zoomed out or panned past sheet boundaries.
  if (!coversAll) {
    ctx.strokeStyle = palette.paperBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      Math.round(sheetLeft) + 0.5,
      Math.round(sheetTop) + 0.5,
      Math.max(0, Math.round(sheetRight - sheetLeft)),
      Math.max(0, Math.round(sheetBottom - sheetTop)),
    );
  }

  // Page-extension cue: a subtle dashed fold where the paper will grow when you write near it.
  if (
    options?.showExtensionCue !== false &&
    page.height >= wy0 &&
    page.height <= wy1
  ) {
    const sy = Math.round(sheetBottom) + 0.5;
    ctx.strokeStyle = palette.extensionCue;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(Math.max(0, sheetLeft), sy);
    ctx.lineTo(Math.min(view.width, sheetRight), sy);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/** Full redraw of committed strokes with bbox frustum culling. Returns the number drawn. */
export function drawStrokesCulled(
  ctx: CanvasRenderingContext2D,
  strokes: readonly InkStroke[],
  view: InkViewport,
  theme: InkTheme,
): number {
  const visible = visibleWorldRect(view);
  applyWorldTransform(ctx, view);
  let drawn = 0;
  for (const stroke of strokes) {
    if (!bboxIntersects(stroke.bbox, visible)) continue;
    drawStroke(ctx, stroke, theme);
    drawn++;
  }
  return drawn;
}

/* ------------------------------------------------------------------ */
/* Live 4-layer canvas stack                                           */
/* ------------------------------------------------------------------ */

function makeCanvas(name: string, zIndex: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = `lw-ink-layer lw-ink-layer--${name}`;
  canvas.dataset.inkLayer = name;
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    display: 'block',
    pointerEvents: 'none',
    zIndex: String(zIndex),
  });
  return canvas;
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

export interface InkActiveStroke {
  tool: InkStroke['tool'];
  color: InkStroke['color'];
  width: number;
  points: number[];
}

/**
 * Four stacked DPR-aware canvases:
 * L0 paper, L1 committed strokes, L2 in-progress stroke, L3 hover cursor / previews.
 */
export class InkRenderer {
  readonly root: HTMLDivElement;
  readonly bgCanvas: HTMLCanvasElement;
  readonly committedCanvas: HTMLCanvasElement;
  readonly activeCanvas: HTMLCanvasElement;
  readonly overlayCanvas: HTMLCanvasElement;
  private readonly bg: CanvasRenderingContext2D | null;
  private readonly committed: CanvasRenderingContext2D | null;
  private readonly active: CanvasRenderingContext2D | null;
  private readonly overlay: CanvasRenderingContext2D | null;
  private observer: ResizeObserver | null = null;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private cursorKey: string | null = null;
  private activeVisible = false;

  constructor(container: HTMLElement, onResize: () => void) {
    this.root = document.createElement('div');
    this.root.className = 'lw-ink-root';
    this.root.dataset.testid = 'ink-surface';
    this.root.tabIndex = -1;
    Object.assign(this.root.style, {
      position: 'relative',
      width: '100%',
      height: '100%',
      overflow: 'hidden',
      touchAction: 'none',
      userSelect: 'none',
      webkitUserSelect: 'none',
      cursor: 'none',
      outline: 'none',
    });
    this.bgCanvas = makeCanvas('bg', 0);
    this.committedCanvas = makeCanvas('committed', 2);
    this.activeCanvas = makeCanvas('active', 3);
    this.overlayCanvas = makeCanvas('overlay', 4);
    this.root.append(
      this.bgCanvas,
      this.committedCanvas,
      this.activeCanvas,
      this.overlayCanvas,
    );
    container.appendChild(this.root);
    this.bg = get2d(this.bgCanvas);
    this.committed = get2d(this.committedCanvas);
    this.active = get2d(this.activeCanvas);
    this.overlay = get2d(this.overlayCanvas);
    this.measure();
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        if (this.measure()) onResize();
      });
      this.observer.observe(this.root);
    }
  }

  get width(): number {
    return this.cssWidth;
  }

  get height(): number {
    return this.cssHeight;
  }

  get pixelRatio(): number {
    return this.dpr;
  }

  /** Re-measure the surface; returns true when the backing store size changed. */
  measure(): boolean {
    const rootRect = this.root.getBoundingClientRect();
    const parentRect = this.root.parentElement?.getBoundingClientRect();
    const rect =
      rootRect.width > 0 || rootRect.height > 0
        ? rootRect
        : (parentRect ?? rootRect);
    const width = Math.max(
      1,
      Math.round(
        rect.width ||
          this.root.clientWidth ||
          this.root.parentElement?.clientWidth ||
          1,
      ),
    );
    const height = Math.max(
      1,
      Math.round(
        rect.height ||
          this.root.clientHeight ||
          this.root.parentElement?.clientHeight ||
          1,
      ),
    );
    const dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
    if (
      width === this.cssWidth &&
      height === this.cssHeight &&
      dpr === this.dpr
    )
      return false;
    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = dpr;
    this.activeVisible = false;
    this.resetOverlay();
    for (const canvas of [
      this.bgCanvas,
      this.committedCanvas,
      this.activeCanvas,
    ]) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    return true;
  }

  viewport(zoom: number, panX: number, panY: number): InkViewport {
    return {
      zoom,
      panX,
      panY,
      width: this.cssWidth,
      height: this.cssHeight,
      dpr: this.dpr,
    };
  }

  renderBackground(
    view: InkViewport,
    page: InkPage,
    theme: InkTheme,
    options?: { showExtensionCue?: boolean; fullBleed?: boolean },
  ): void {
    if (!this.bg) return;
    clearCanvas(this.bg, this.bgCanvas);
    drawPaper(this.bg, view, page, theme, options);
  }

  renderCommitted(
    view: InkViewport,
    strokes: readonly InkStroke[],
    theme: InkTheme,
  ): number {
    if (!this.committed) return 0;
    clearCanvas(this.committed, this.committedCanvas);
    return drawStrokesCulled(this.committed, strokes, view, theme);
  }

  /** O(1) incremental append of a freshly committed stroke. */
  appendCommitted(view: InkViewport, stroke: InkStroke, theme: InkTheme): void {
    if (!this.committed) return;
    applyWorldTransform(this.committed, view);
    drawStroke(this.committed, stroke, theme);
  }

  /** In-progress stroke plus an optional predicted nib tail (discarded on the next frame). */
  renderActive(
    view: InkViewport,
    stroke: InkActiveStroke | null,
    theme: InkTheme,
    predicted: number[] = [],
  ): void {
    if (!this.active) return;
    this.clearActive();
    if (!stroke || stroke.points.length < 3) return;
    const outline = buildStrokeOutline(
      stroke.points,
      stroke.width,
      stroke.tool,
      predicted.length > 0 ? predicted : undefined,
    );
    const { fill, alpha } = strokeFillStyle(stroke.tool, stroke.color, theme);
    applyWorldTransform(this.active, view);
    this.active.fillStyle = fill;
    this.active.globalAlpha = alpha;
    fillOutline(this.active, outline);
    this.active.globalAlpha = 1;
    this.activeVisible = true;
  }

  clearActive(): void {
    if (!this.active || !this.activeVisible) return;
    clearCanvas(this.active, this.activeCanvas);
    this.activeVisible = false;
  }

  private resetOverlay(): void {
    this.cursorKey = null;
    if (this.overlayCanvas.width) this.overlayCanvas.width = 0;
  }

  renderOverlay(
    view: InkViewport,
    cursor: InkOverlayCursor | null,
    theme: InkTheme,
  ): void {
    const ctx = this.overlay;
    if (!ctx) return;
    if (!cursor) return this.resetOverlay();
    const canvas = this.overlayCanvas;
    let sx = (cursor.x - view.panX) * view.zoom;
    let sy = (cursor.y - view.panY) * view.zoom;
    const radiusPx = Math.max(1, cursor.radius * view.zoom);
    if (cursor.ruler || cursor.targets.length) {
      // Ruler lines and stroke previews share the full paper transform.
      this.cursorKey = null;
      canvas.style.transform = '';
      canvas.style.width = canvas.style.height = '100%';
      if (canvas.width !== this.bgCanvas.width)
        canvas.width = this.bgCanvas.width;
      if (canvas.height !== this.bgCanvas.height)
        canvas.height = this.bgCanvas.height;
    } else {
      // Moving a nib only changes its position. Leave room for the ring and
      // antialiasing on both sides, even at fractional device pixel ratios.
      const radius = cursor.mode === 'eraser' ? radiusPx : 4.5;
      const half = Math.ceil((radius + 2) * view.dpr);
      const center = half / view.dpr;
      canvas.style.transform = `translate3d(${sx - center}px, ${sy - center}px, 0)`;
      const key = `${theme}:${cursor.mode}:${cursor.color}:${radiusPx}:${cursor.eraserKind}:${cursor.erasing}`;
      if (this.cursorKey === key) return;
      this.cursorKey = key;
      canvas.style.width = canvas.style.height = `${2 * center}px`;
      if (canvas.width !== 2 * half) canvas.width = 2 * half;
      if (canvas.height !== 2 * half) canvas.height = 2 * half;
      sx = sy = center;
    }
    clearCanvas(ctx, canvas);
    const palette = getInkPalette(theme);

    if (cursor.targets.length > 0) {
      applyWorldTransform(ctx, view);
      ctx.fillStyle = palette.eraserPreview;
      for (const stroke of cursor.targets) fillStrokeShape(ctx, stroke);
    }

    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    if (cursor.ruler) {
      const r = cursor.ruler;
      ctx.strokeStyle = palette.blue;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(
        (r.x0 - view.panX) * view.zoom,
        (r.y0 - view.panY) * view.zoom,
      );
      ctx.lineTo(
        (r.x1 - view.panX) * view.zoom,
        (r.y1 - view.panY) * view.zoom,
      );
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    if (cursor.mode === 'eraser') {
      const isWholeStroke = cursor.eraserKind !== 'eraser-split';
      if (cursor.erasing) {
        ctx.fillStyle = palette.ink;
        ctx.globalAlpha = 0.08;
        ctx.beginPath();
        ctx.arc(sx, sy, radiusPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.setLineDash(isWholeStroke ? [3, 3] : []);
      ctx.strokeStyle = palette.paper;
      ctx.lineWidth = cursor.erasing ? 2.6 : 2;
      ctx.beginPath();
      ctx.arc(sx, sy, radiusPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = cursor.erasing ? 1.5 : 1;
      ctx.beginPath();
      ctx.arc(sx, sy, radiusPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }

    if (cursor.mode === 'pan') {
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    // Minimal clean nib dot (no crosshair arms).
    const dotR = Math.max(2, Math.min(4.5, radiusPx));
    ctx.strokeStyle = palette.paper;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = cursor.color;
    ctx.beginPath();
    ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }

  destroy(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.root.remove();
    for (const canvas of this.root.querySelectorAll('canvas')) canvas.width = 0;
  }
}

/* ------------------------------------------------------------------ */
/* Standalone vector preview                                           */
/* ------------------------------------------------------------------ */

/**
 * Render a crisp vector preview of one page (default: the active page) into `canvas`.
 * The preview is cropped to the written area, scaled to the canvas CSS width, and capped at `maxHeight`.
 */
export function renderInkDocumentToCanvas(
  canvas: HTMLCanvasElement,
  doc: InkDocumentV1,
  options: { theme: InkTheme; pageId?: string; maxHeight?: number },
): void {
  const requestedPage = options.pageId
    ? doc.pages.find((p) => p.id === options.pageId)
    : doc.pages.find((p) => p.id === doc.activePageId);
  const page =
    (!options.pageId && requestedPage && requestedPage.strokes.length === 0
      ? doc.pages.find((p) => p.strokes.length > 0)
      : undefined) ??
    requestedPage ??
    doc.pages[0] ??
    null;
  const ctx = get2d(canvas);
  if (!ctx) return;
  const pageWidth = page?.width ?? 960;
  let contentLeft = 0;
  let contentTop = 0;
  let contentBottom = 0;
  let contentRight = 0;
  for (const stroke of page?.strokes ?? []) {
    contentLeft = Math.min(contentLeft, stroke.bbox[0]);
    contentTop = Math.min(contentTop, stroke.bbox[1]);
    contentBottom = Math.max(contentBottom, stroke.bbox[3]);
    contentRight = Math.max(contentRight, stroke.bbox[2]);
  }
  const panX = contentLeft < 0 ? contentLeft - 16 : 0;
  const panY = contentTop < 0 ? contentTop - 16 : 0;
  const worldWidth = Math.max(pageWidth, contentRight + 24) - panX;
  const worldHeight =
    Math.max(
      160,
      Math.min(page?.height ?? 1400, Math.ceil((contentBottom + 32) / 8) * 8),
    ) - panY;

  const attrWidth = Number(canvas.getAttribute('width'));
  const cssWidthAvail =
    canvas.clientWidth ||
    canvas.parentElement?.clientWidth ||
    (Number.isFinite(attrWidth) && attrWidth > 0 ? attrWidth : 0) ||
    Math.min(worldWidth, 720);
  let scale = cssWidthAvail / worldWidth;
  if (options.maxHeight && worldHeight * scale > options.maxHeight) {
    scale = options.maxHeight / worldHeight;
  }
  const cssWidth = Math.max(1, Math.round(worldWidth * scale));
  const cssHeight = Math.max(1, Math.round(worldHeight * scale));
  const dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  canvas.style.aspectRatio = `${cssWidth} / ${cssHeight}`;
  if (options.maxHeight) canvas.style.maxHeight = `${options.maxHeight}px`;

  const view: InkViewport = {
    zoom: scale,
    panX,
    panY,
    width: cssWidth,
    height: cssHeight,
    dpr,
  };
  clearCanvas(ctx, canvas);
  drawPaper(
    ctx,
    view,
    {
      paper: page?.paper ?? 'blank',
      width: pageWidth,
      height: panY + worldHeight + 1,
    },
    options.theme,
  );
  if (page) drawStrokesCulled(ctx, page.strokes, view, options.theme);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
