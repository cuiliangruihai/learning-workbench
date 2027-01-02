import type { PDFDocumentProxy } from "pdfjs-dist";

export interface PdfHorizontalCrop {
  /** Normalized left edge of content [0, 1]. */
  left: number;
  /** Normalized right edge of content [0, 1]. */
  right: number;
}

export const FULL_HORIZONTAL_CROP: PdfHorizontalCrop = { left: 0, right: 1 };

const SAMPLE_WIDTH_PX = 240;
const WHITE_LUM_THRESHOLD = 235;
const MAX_CROP_PER_SIDE = 0.24;
const MIN_TOTAL_CROP = 0.04;
const DEFAULT_SAFETY_PAD = 0.014;
const MAX_SAMPLE_PAGES = 5;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Finds the tight normalized [left, right] content bounds from RGBA image data,
 * ignoring isolated 1-pixel scan speckles via a minimal column ink threshold.
 */
export function detectHorizontalContentBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): PdfHorizontalCrop | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  const colDark = new Uint16Array(width);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      if (data[idx + 3] <= 200) continue;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < WHITE_LUM_THRESHOLD) colDark[x] += 1;
    }
  }
  const minColPixels = Math.max(2, Math.round(height * 0.006));
  let left = 0;
  while (left < width && colDark[left] < minColPixels) left += 1;
  if (left >= width) return null;
  let right = width - 1;
  while (right >= left && colDark[right] < minColPixels) right -= 1;
  return {
    left: left / width,
    right: (right + 1) / width,
  };
}

/**
 * Merges a new page sample into the book's crop bounds using monotonic union
 * so margins shrink cleanly without clipping wider pages or jumping while scrolling.
 */
export function mergeHorizontalCrop(
  current: PdfHorizontalCrop | null,
  sample: PdfHorizontalCrop,
  pad = DEFAULT_SAFETY_PAD,
): PdfHorizontalCrop {
  const sLeft = clamp(sample.left - pad, 0, MAX_CROP_PER_SIDE);
  const sRight = clamp(sample.right + pad, 1 - MAX_CROP_PER_SIDE, 1);
  const left = current ? Math.min(current.left, sLeft) : sLeft;
  const right = current ? Math.max(current.right, sRight) : sRight;
  if (left + (1 - right) < MIN_TOTAL_CROP) return FULL_HORIZONTAL_CROP;
  return {
    left: Math.round(left * 1000) / 1000,
    right: Math.round(right * 1000) / 1000,
  };
}

export function pickCropSamplePages(numPages: number, startPage: number): number[] {
  if (numPages <= 0) return [];
  if (numPages === 1) return [1];
  const minBodyPage = numPages > 2 ? 2 : 1;
  const raw = [
    startPage,
    startPage + 1,
    Math.floor(numPages * 0.25),
    Math.floor(numPages * 0.5),
    Math.floor(numPages * 0.75),
  ];
  const picked: number[] = [];
  for (const p of raw) {
    const clamped = clamp(p, minBodyPage, numPages);
    if (!picked.includes(clamped)) picked.push(clamped);
    if (picked.length >= MAX_SAMPLE_PAGES) break;
  }
  return picked;
}

/**
 * Samples a few representative pages at low resolution (~240px wide) to detect
 * shared blank side margins without blocking the main high-DPI render pipeline.
 */
export async function sampleBookHorizontalCrop(
  doc: PDFDocumentProxy,
  startPage: number,
  isCancelled: () => boolean,
): Promise<PdfHorizontalCrop> {
  if (typeof document === "undefined") return FULL_HORIZONTAL_CROP;
  const pages = pickCropSamplePages(doc.numPages, startPage);
  if (pages.length === 0) return FULL_HORIZONTAL_CROP;

  const canvas = document.createElement("canvas");
  let merged: PdfHorizontalCrop | null = null;

  try {
    for (const pageNum of pages) {
      if (isCancelled()) return FULL_HORIZONTAL_CROP;
      try {
        const page = await doc.getPage(pageNum);
        if (isCancelled()) return FULL_HORIZONTAL_CROP;
        const base = page.getViewport({ scale: 1 });
        if (base.width <= 0 || base.height <= 0) continue;
        const scale = SAMPLE_WIDTH_PX / base.width;
        const vp = page.getViewport({ scale });
        const w = Math.max(1, Math.round(vp.width));
        const h = Math.max(1, Math.round(vp.height));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return FULL_HORIZONTAL_CROP;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
        await task.promise;
        if (isCancelled()) return FULL_HORIZONTAL_CROP;
        const imageData = ctx.getImageData(0, 0, w, h);
        const bounds = detectHorizontalContentBounds(imageData.data, w, h);
        if (bounds) {
          merged = mergeHorizontalCrop(merged, bounds);
        }
      } catch {
        // Ignore individual page errors and continue sampling.
      }
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  return merged ?? FULL_HORIZONTAL_CROP;
}
