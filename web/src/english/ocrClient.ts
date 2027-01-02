import { serviceOrigin } from "@/contracts/serviceOrigin";
import { buildStrokeOutline, fillOutline, type InkStroke } from "@workbench/ink-kit";

export interface HandwritingOcrResponse {
  text: string;
  rawText: string;
  candidates: string[];
  confidence: number;
  latencyMs: number;
  engine: string;
}

/**
 * Renders handwritten strokes onto a crisp white background with solid black ink,
 * tightly cropped around the stroke bounding box and scaled for Apple Vision OCR.
 * This completely isolates OCR from dark/light themes and four-line English guides.
 */
export function renderStrokesToOcrPng(strokes: readonly InkStroke[]): string | null {
  if (strokes.length === 0 || typeof document === "undefined") return null;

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

  const rawW = Math.max(12, maxX - minX);
  const rawH = Math.max(12, maxY - minY);

  // Scale strokes so typical handwritten height lands near 88px with generous landscape padding.
  const targetHeight = 88;
  let scale = targetHeight / rawH;
  scale = Math.max(0.65, Math.min(2.4, scale));
  if (rawW * scale > 880) {
    scale = 880 / rawW;
  }

  const padX = 64;
  const padY = 52;
  const contentW = Math.ceil(rawW * scale);
  const contentH = Math.ceil(rawH * scale);
  const outW = Math.max(480, contentW + padX * 2);
  const outH = Math.max(180, contentH + padY * 2);

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, outW, outH);

  ctx.save();
  const offsetX = padX - minX * scale;
  const offsetY = (outH - contentH) / 2 - minY * scale;
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#111111";
  for (const stroke of strokes) {
    // Slightly reinforce thin stylus strokes so Apple Vision reads them reliably.
    const ocrWidth = Math.max(stroke.width, 4.6 / scale);
    const outline = buildStrokeOutline(stroke.points, ocrWidth, "pen");
    fillOutline(ctx, outline);
  }
  ctx.restore();

  return canvas.toDataURL("image/png");
}

export async function recognizeHandwritingPng(
  pngBase64: string,
  signal?: AbortSignal,
): Promise<HandwritingOcrResponse> {
  const response = await fetch(`${serviceOrigin}/api/english/handwriting-ocr`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pngBase64 }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.warn(`[English OCR] HTTP ${response.status}`);
    throw new Error(data.error || "无法识别笔迹，重画或切到键盘。");
  }
  return data as HandwritingOcrResponse;
}

export interface SpellingDiffToken {
  char: string;
  kind: "match" | "missing" | "extra";
}

/**
 * Computes a clean LCS character diff between a user's attempt and the expected spelling
 * so learners immediately see which letter was dropped, swapped, or added.
 */
export function diffSpelling(actualRaw: string, expectedRaw: string): SpellingDiffToken[] {
  const actual = actualRaw.trim().toLowerCase();
  const expected = expectedRaw.trim().toLowerCase();
  const n = actual.length;
  const m = expected.length;

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (actual[i] === expected[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const tokens: SpellingDiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && actual[i] === expected[j]) {
      tokens.push({ char: expected[j], kind: "match" });
      i++;
      j++;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) {
      tokens.push({ char: expected[j], kind: "missing" });
      j++;
    } else if (i < n) {
      tokens.push({ char: actual[i], kind: "extra" });
      i++;
    }
  }
  return tokens;
}

export function normalizeSpellingCompare(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
