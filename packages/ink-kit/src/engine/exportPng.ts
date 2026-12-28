import { getInkPalette } from './palette';
import {
  drawPaper,
  drawStroke,
  getStrokeOutline,
  fillOutline,
} from './renderer';
import type {
  InkDocumentV1,
  InkPage,
  InkPaperTemplate,
  InkStroke,
  InkTheme,
} from './types';

export interface ExportInkPngOptions {
  theme: InkTheme;
  background?: 'paper' | 'transparent';
  paperTemplate?: InkPaperTemplate;
  padding?: number;
  scale?: number;
  maxDimension?: number;
  pageId?: string;
}

export interface ExportInkPngResult {
  dataUrl: string;
  base64: string;
  width: number;
  height: number;
}

export function computeStrokesBounds(
  strokes: readonly InkStroke[],
): [number, number, number, number] | null {
  if (strokes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    if (stroke.bbox[0] < minX) minX = stroke.bbox[0];
    if (stroke.bbox[1] < minY) minY = stroke.bbox[1];
    if (stroke.bbox[2] > maxX) maxX = stroke.bbox[2];
    if (stroke.bbox[3] > maxY) maxY = stroke.bbox[3];
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return [minX, minY, maxX, maxY];
}

function resolveTargetPage(
  doc: InkDocumentV1,
  pageId?: string,
): InkPage | null {
  const requested = pageId
    ? doc.pages.find((p) => p.id === pageId)
    : doc.pages.find((p) => p.id === doc.activePageId);
  if (requested && requested.strokes.length > 0) return requested;
  if (!pageId) {
    const nonEmpty = doc.pages.find((p) => p.strokes.length > 0);
    if (nonEmpty) return nonEmpty;
  }
  return requested ?? doc.pages[0] ?? null;
}

/**
 * Renders the strokes of a document/page tightly cropped into a crisp high-DPI PNG.
 * Returns null if there are no strokes or canvas 2D context is unavailable.
 */
export function exportInkDocumentToPng(
  doc: InkDocumentV1,
  options: ExportInkPngOptions,
): ExportInkPngResult | null {
  const page = resolveTargetPage(doc, options.pageId);
  if (!page || page.strokes.length === 0) return null;

  const bounds = computeStrokesBounds(page.strokes);
  if (!bounds) return null;

  const padding = Math.max(4, options.padding ?? 24);
  const worldLeft = bounds[0] - padding;
  const worldTop = bounds[1] - padding;
  const worldWidth = Math.max(32, bounds[2] - bounds[0] + padding * 2);
  const worldHeight = Math.max(32, bounds[3] - bounds[1] + padding * 2);

  const requestedScale = Math.max(1, Math.min(4, options.scale ?? 2));
  const maxDim = Math.max(256, options.maxDimension ?? 3200);
  const clampScale = Math.min(
    requestedScale,
    maxDim / Math.max(worldWidth, worldHeight),
  );

  const pixelWidth = Math.max(1, Math.round(worldWidth * clampScale));
  const pixelHeight = Math.max(1, Math.round(worldHeight * clampScale));

  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!ctx) return null;

  const background = options.background ?? 'paper';

  if (background === 'paper') {
    const paper = options.paperTemplate ?? page.paper;
    if (paper === 'blank') {
      ctx.fillStyle = getInkPalette(options.theme).paper;
      ctx.fillRect(0, 0, pixelWidth, pixelHeight);
    } else {
      drawPaper(
        ctx,
        {
          zoom: clampScale,
          panX: worldLeft,
          panY: worldTop,
          width: pixelWidth,
          height: pixelHeight,
          dpr: 1,
        },
        { paper, width: page.width, height: page.height },
        options.theme,
        { fullBleed: true, showExtensionCue: false },
      );
    }
  } else {
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  }

  ctx.setTransform(
    clampScale,
    0,
    0,
    clampScale,
    -worldLeft * clampScale,
    -worldTop * clampScale,
  );
  for (const stroke of page.strokes) {
    drawStroke(ctx, stroke, options.theme);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const dataUrl = canvas.toDataURL('image/png');
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return { dataUrl, base64, width: pixelWidth, height: pixelHeight };
}

/**
 * Renders strokes into a high-contrast black-on-white PNG optimized for Apple Vision OCR.
 */
export function exportStrokesToOcrPng(
  strokes: readonly InkStroke[],
  options?: { padding?: number; maxDimension?: number },
): ExportInkPngResult | null {
  const penStrokes = strokes.filter((s) => s.tool !== 'highlighter');
  const target = penStrokes.length > 0 ? penStrokes : strokes;
  const bounds = computeStrokesBounds(target);
  if (!bounds) return null;

  const padding = Math.max(20, options?.padding ?? 36);
  const worldLeft = bounds[0] - padding;
  const worldTop = bounds[1] - padding;
  const worldWidth = Math.max(120, bounds[2] - bounds[0] + padding * 2);
  const worldHeight = Math.max(64, bounds[3] - bounds[1] + padding * 2);

  const maxDim = Math.max(512, options?.maxDimension ?? 1600);
  const scale = Math.min(2.2, maxDim / Math.max(worldWidth, worldHeight));
  const pixelWidth = Math.max(1, Math.round(worldWidth * scale));
  const pixelHeight = Math.max(1, Math.round(worldHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  ctx.setTransform(scale, 0, 0, scale, -worldLeft * scale, -worldTop * scale);
  ctx.fillStyle = '#111111';
  for (const stroke of target) {
    fillOutline(ctx, getStrokeOutline(stroke));
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const dataUrl = canvas.toDataURL('image/png');
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return { dataUrl, base64, width: pixelWidth, height: pixelHeight };
}
