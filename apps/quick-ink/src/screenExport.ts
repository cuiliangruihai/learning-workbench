import {
  drawImageItem,
  drawStroke,
  drawTextItem,
  encodeAndReleasePng,
  ensureImagesLoaded,
  getInkPalette,
  type ExportInkPngResult,
  type InkDocumentV1,
  type InkTheme,
} from '@workbench/ink-kit';
import type { ScreenCaptureResult } from './types';

export interface ExportScreenCompositeOptions {
  theme: InkTheme;
  background?: 'paper' | 'transparent';
  capture: ScreenCaptureResult;
  opacity: number;
  image?: HTMLImageElement | null;
  maxDimension?: number;
  pageId?: string;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('截图加载失败'));
    img.src = dataUrl;
  });
}

function resolvePage(doc: InkDocumentV1, pageId?: string) {
  const requested = pageId
    ? doc.pages.find((p) => p.id === pageId)
    : doc.pages.find((p) => p.id === doc.activePageId);
  return requested ?? doc.pages[0] ?? null;
}

/**
 * Composites the captured screen underlay at its current opacity beneath the ink strokes.
 * Preserves the full captured screen frame so annotations stay aligned with screen context.
 */
export async function exportScreenCompositeToPng(
  doc: InkDocumentV1,
  options: ExportScreenCompositeOptions,
): Promise<ExportInkPngResult | null> {
  const worldWidth = Math.max(1, options.capture.width);
  const worldHeight = Math.max(1, options.capture.height);
  const alpha = Math.max(0, Math.min(1, options.opacity));
  if (alpha <= 0) return null;

  const naturalScale = Math.max(
    options.capture.pixelWidth / worldWidth,
    options.capture.pixelHeight / worldHeight,
    1,
  );
  const maxDim = Math.max(256, options.maxDimension ?? 3200);
  const scale = Math.min(
    2,
    naturalScale,
    maxDim / Math.max(worldWidth, worldHeight),
  );
  const pixelWidth = Math.max(1, Math.round(worldWidth * scale));
  const pixelHeight = Math.max(1, Math.round(worldHeight * scale));

  const img =
    options.image &&
    options.image.complete &&
    options.image.naturalWidth > 0 &&
    (options.image.currentSrc === options.capture.dataUrl ||
      options.image.src === options.capture.dataUrl)
      ? options.image
      : await loadImage(options.capture.dataUrl);

  const page = resolvePage(doc, options.pageId);
  if (page?.images?.length) await ensureImagesLoaded(page.images);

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

  const background = options.background ?? 'transparent';
  if (background === 'paper') {
    ctx.fillStyle = getInkPalette(options.theme).paper;
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  } else {
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  }

  ctx.globalAlpha = alpha;
  ctx.drawImage(img, 0, 0, pixelWidth, pixelHeight);
  ctx.globalAlpha = 1;

  if (
    page &&
    (page.strokes.length > 0 ||
      (page.texts?.length ?? 0) > 0 ||
      (page.images?.length ?? 0) > 0)
  ) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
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
  }

  return encodeAndReleasePng(canvas);
}
