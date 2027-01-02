// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  detectHorizontalContentBounds,
  FULL_HORIZONTAL_CROP,
  mergeHorizontalCrop,
  pickCropSamplePages,
} from "../pdfAutoCrop";

function makePagePixels(
  width: number,
  height: number,
  paint: (x: number, y: number) => boolean,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const dark = paint(x, y);
      const v = dark ? 25 : 255;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return data;
}

describe("pdfAutoCrop", () => {
  it("detects symmetric blank side margins while ignoring 1px scan specks", () => {
    const w = 100;
    const h = 100;
    const pixels = makePagePixels(w, h, (x, y) => {
      if (x === 1 && y === 20) return true; // isolated dust speck
      return x >= 10 && x < 90 && y >= 15 && y < 85;
    });

    const bounds = detectHorizontalContentBounds(pixels, w, h);
    expect(bounds).toEqual({ left: 0.1, right: 0.9 });
  });

  it("returns null for completely blank pages", () => {
    const pixels = makePagePixels(60, 80, () => false);
    expect(detectHorizontalContentBounds(pixels, 60, 80)).toBeNull();
  });

  it("merges samples using monotonic union with safety padding and skips tiny crops", () => {
    const first = mergeHorizontalCrop(null, { left: 0.096, right: 0.904 });
    expect(first).toEqual({ left: 0.082, right: 0.918 });

    const widened = mergeHorizontalCrop(first, { left: 0.088, right: 0.854 });
    expect(widened).toEqual({ left: 0.074, right: 0.918 });

    const fullBleed = mergeHorizontalCrop(null, { left: 0.02, right: 0.98 });
    expect(fullBleed).toEqual(FULL_HORIZONTAL_CROP);
  });

  it("picks up to 5 deduped body pages skipping the cover", () => {
    expect(pickCropSamplePages(240, 10)).toEqual([10, 11, 60, 120, 180]);
    expect(pickCropSamplePages(2, 1)).toEqual([1, 2]);
    expect(pickCropSamplePages(1, 1)).toEqual([1]);
  });
});
