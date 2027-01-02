import { drawImageItem } from './image';
import { getInkPalette } from './palette';
import { drawPaper, drawStroke, fillStrokeShape } from './renderer';
import { drawTextItem } from './text';
import type {
  InkDocumentV1,
  InkImageItem,
  InkPage,
  InkPaperTemplate,
  InkStroke,
  InkTextItem,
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

/** Release temporary export surfaces immediately, even if WebKit rejects the readback. */
export function encodeAndReleasePng(
  canvas: HTMLCanvasElement,
): ExportInkPngResult {
  try {
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    return { dataUrl, base64, width: canvas.width, height: canvas.height };
  } finally {
    canvas.width = 0;
  }
}

export function computeStrokesBounds(
  strokes: readonly InkStroke[],
  texts?: readonly InkTextItem[],
  images?: readonly InkImageItem[],
): [number, number, number, number] | null {
  if (
    strokes.length === 0 &&
    (!texts || texts.length === 0) &&
    (!images || images.length === 0)
  ) {
    return null;
  }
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
  for (const item of texts ?? []) {
    if (item.bbox[0] < minX) minX = item.bbox[0];
    if (item.bbox[1] < minY) minY = item.bbox[1];
    if (item.bbox[2] > maxX) maxX = item.bbox[2];
    if (item.bbox[3] > maxY) maxY = item.bbox[3];
  }
  for (const item of images ?? []) {
    if (item.bbox[0] < minX) minX = item.bbox[0];
    if (item.bbox[1] < minY) minY = item.bbox[1];
    if (item.bbox[2] > maxX) maxX = item.bbox[2];
    if (item.bbox[3] > maxY) maxY = item.bbox[3];
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return [minX, minY, maxX, maxY];
}

function pageHasContent(page: InkPage): boolean {
  return (
    page.strokes.length > 0 ||
    (page.texts?.length ?? 0) > 0 ||
    (page.images?.length ?? 0) > 0
  );
}

function resolveTargetPage(
  doc: InkDocumentV1,
  pageId?: string,
): InkPage | null {
  const requested = pageId
    ? doc.pages.find((p) => p.id === pageId)
    : doc.pages.find((p) => p.id === doc.activePageId);
  if (requested && pageHasContent(requested)) return requested;
  if (!pageId) {
    const nonEmpty = doc.pages.find(pageHasContent);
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
  if (!page || !pageHasContent(page)) return null;

  const bounds = computeStrokesBounds(page.strokes, page.texts, page.images);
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
  for (const item of page.images ?? []) {
    drawImageItem(ctx, item);
  }
  for (const item of page.texts ?? []) {
    drawTextItem(ctx, item, options.theme);
  }
  for (const stroke of page.strokes) {
    drawStroke(ctx, stroke, options.theme);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  return encodeAndReleasePng(canvas);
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
    fillStrokeShape(ctx, stroke);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  return encodeAndReleasePng(canvas);
}
