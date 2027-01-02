import { clamp, createInkId, quantizeCoord, type InkRect } from './geometry';
import type { InkImageItem } from './types';

export const MAX_IMAGE_DATA_URL_LENGTH = 4_000_000;
export const DEFAULT_IMAGE_MAX_WIDTH = 560;
export const DEFAULT_IMAGE_MAX_HEIGHT = 480;
export const MIN_IMAGE_DIM = 24;
export const MAX_IMAGE_DIM = 4000;
export const MAX_IMAGE_EXPORT_DIM = 1600;

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

const IMAGE_CACHE_LIMIT = 40;
const imageCache = new Map<string, HTMLImageElement>();
const imageLoading = new Map<string, Promise<boolean>>();

/** Strictly accepts base64-encoded raster data URLs (never remote URLs or SVG scripts). */
export function isSafeImageDataUrl(src: unknown): src is string {
  return (
    typeof src === 'string' &&
    src.length > 0 &&
    src.length <= MAX_IMAGE_DATA_URL_LENGTH &&
    SAFE_IMAGE_DATA_URL_RE.test(src)
  );
}

export function computeImageBBox(
  x: number,
  y: number,
  width: number,
  height: number,
): InkRect {
  return [
    quantizeCoord(x),
    quantizeCoord(y),
    quantizeCoord(x + width),
    quantizeCoord(y + height),
  ];
}

export function createInkImageItem(
  src: string,
  x: number,
  y: number,
  naturalWidth: number,
  naturalHeight: number,
  options?: {
    id?: string;
    maxWidth?: number;
    maxHeight?: number;
    createdAt?: number;
  },
): InkImageItem | null {
  if (!isSafeImageDataUrl(src)) return null;
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return null;
  }
  const maxW = Math.max(
    MIN_IMAGE_DIM,
    options?.maxWidth ?? DEFAULT_IMAGE_MAX_WIDTH,
  );
  const maxH = Math.max(
    MIN_IMAGE_DIM,
    options?.maxHeight ?? DEFAULT_IMAGE_MAX_HEIGHT,
  );
  const fitScale = Math.min(1, maxW / naturalWidth, maxH / naturalHeight);
  const width = quantizeCoord(Math.max(MIN_IMAGE_DIM, naturalWidth * fitScale));
  const height = quantizeCoord(
    Math.max(MIN_IMAGE_DIM, naturalHeight * fitScale),
  );
  const qx = quantizeCoord(x);
  const qy = quantizeCoord(y);
  return {
    id: options?.id ?? createInkId('img'),
    src,
    x: qx,
    y: qy,
    width,
    height,
    naturalWidth: Math.round(naturalWidth),
    naturalHeight: Math.round(naturalHeight),
    bbox: computeImageBBox(qx, qy, width, height),
    createdAt: options?.createdAt ?? Date.now(),
  };
}

export function translateImageItem(
  item: InkImageItem,
  dx: number,
  dy: number,
): InkImageItem {
  const x = quantizeCoord(item.x + dx);
  const y = quantizeCoord(item.y + dy);
  return {
    ...item,
    x,
    y,
    bbox: computeImageBBox(x, y, item.width, item.height),
  };
}

export function scaleImageItem(
  item: InkImageItem,
  anchorX: number,
  anchorY: number,
  scale: number,
): InkImageItem {
  if (!Number.isFinite(scale) || scale <= 0) return item;
  const maxSide = Math.max(item.width, item.height, 1);
  const minSide = Math.max(Math.min(item.width, item.height), 1);
  const minScale = MIN_IMAGE_DIM / minSide;
  const maxScale = MAX_IMAGE_DIM / maxSide;
  const effScale = clamp(scale, Math.min(1, minScale), Math.max(1, maxScale));
  const x = quantizeCoord(anchorX + (item.x - anchorX) * effScale);
  const y = quantizeCoord(anchorY + (item.y - anchorY) * effScale);
  const width = quantizeCoord(item.width * effScale);
  const height = quantizeCoord(item.height * effScale);
  return {
    ...item,
    x,
    y,
    width,
    height,
    bbox: computeImageBBox(x, y, width, height),
  };
}

function cacheImage(src: string, img: HTMLImageElement): void {
  if (imageCache.size >= IMAGE_CACHE_LIMIT) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  imageCache.set(src, img);
}

// Paint and export can request the same image before its first decode finishes.
function loadImage(src: string): Promise<boolean> {
  const pending = imageLoading.get(src);
  if (pending) return pending;
  const img = new Image();
  const loaded = new Promise<boolean>((resolve) => {
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
  }).then((ok) => {
    if (imageLoading.get(src) !== loaded) return false;
    imageLoading.delete(src);
    if (ok) cacheImage(src, img);
    return ok;
  });
  imageLoading.set(src, loaded);
  img.src = src;
  return loaded;
}

/** Returns a decoded cached image synchronously, or triggers async decode and calls `onLoad`. */
export function getCachedImage(
  src: string,
  onLoad?: () => void,
): HTMLImageElement | null {
  const hit = imageCache.get(src);
  if (hit) return hit;
  if (typeof Image === 'undefined') return null;
  const pending = loadImage(src);
  if (onLoad)
    void pending.then((ok) => {
      if (ok) onLoad();
    });
  return null;
}

/** Ensures all page images are decoded in cache before synchronous PNG export. */
export async function ensureImagesLoaded(
  images: readonly InkImageItem[] | undefined,
): Promise<void> {
  if (!images?.length || typeof Image === 'undefined') return;
  const pending = new Set<Promise<boolean>>();
  for (const { src } of images) {
    if (!imageCache.has(src)) pending.add(loadImage(src));
  }
  if (!pending.size) return;
  await new Promise<void>((resolve) => {
    const timer = globalThis.setTimeout(resolve, 1000);
    void Promise.all(pending).then(() => {
      globalThis.clearTimeout(timer);
      resolve();
    });
  });
}

export function drawImageItem(
  ctx: CanvasRenderingContext2D,
  item: InkImageItem,
  onLoad?: () => void,
): void {
  const img = getCachedImage(item.src, onLoad);
  if (img) {
    ctx.drawImage(img, item.x, item.y, item.width, item.height);
    return;
  }
  ctx.save?.();
  ctx.strokeStyle = 'rgba(128, 128, 128, 0.32)';
  ctx.lineWidth = 1;
  ctx.strokeRect(item.x, item.y, item.width, item.height);
  ctx.restore?.();
}

/** Extracts the first image File/Blob from a ClipboardEvent, if present. */
export function extractImageBlobFromClipboardEvent(
  e: ClipboardEvent,
): Blob | null {
  const items = e.clipboardData?.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }
  const files = e.clipboardData?.files;
  if (files) {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.type.startsWith('image/')) return file;
    }
  }
  return null;
}

/** Reads an image Blob into a normalized data URL (downscaling oversized images for fast storage). */
export async function readImageBlob(
  blob: Blob,
  maxDim = MAX_IMAGE_EXPORT_DIM,
): Promise<{ src: string; width: number; height: number } | null> {
  const rawDataUrl = await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
  if (!rawDataUrl) return null;

  // Normalize non-standard image MIME types (e.g. image/bmp or image/tiff) and downscale huge images when Canvas is available.
  const decoded = await new Promise<HTMLImageElement | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout?.(timer);
      resolve(value);
    };
    const timer = globalThis.setTimeout(() => finish(null), 1500);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = rawDataUrl;
  });

  if (!decoded || decoded.naturalWidth <= 0 || decoded.naturalHeight <= 0) {
    if (!isSafeImageDataUrl(rawDataUrl)) return null;
    return { src: rawDataUrl, width: 320, height: 240 };
  }

  const natW = decoded.naturalWidth;
  const natH = decoded.naturalHeight;
  const needsScale = Math.max(natW, natH) > maxDim;
  const needsConvert = !isSafeImageDataUrl(rawDataUrl);
  if (!needsScale && !needsConvert) {
    return { src: rawDataUrl, width: natW, height: natH };
  }

  try {
    const scale = needsScale ? maxDim / Math.max(natW, natH) : 1;
    const outW = Math.max(1, Math.round(natW * scale));
    const outH = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(decoded, 0, 0, outW, outH);
      let outUrl = canvas.toDataURL('image/png');
      if (outUrl.length > MAX_IMAGE_DATA_URL_LENGTH) {
        outUrl = canvas.toDataURL('image/jpeg', 0.88);
      }
      if (isSafeImageDataUrl(outUrl)) {
        return { src: outUrl, width: outW, height: outH };
      }
    }
  } catch {
    // Fall back to raw data URL if canvas encoding is unavailable.
  }

  if (!isSafeImageDataUrl(rawDataUrl)) return null;
  return { src: rawDataUrl, width: natW, height: natH };
}

/** Drop decoded images and ignore outstanding decodes when the canvas session ends. */
export function clearImageCache(): void {
  imageCache.clear();
  imageLoading.clear();
}
