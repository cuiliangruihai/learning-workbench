// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  computeStrokeBBox,
  createInkImageItem,
  createInkTextItem,
  decodeInkDocumentAny,
  decodeInkDocumentBase64Url,
  decodeInkDocumentBinary,
  encodeInkDocumentBase64Url,
  encodeInkDocumentBinary,
  INK_BINARY_MAGIC,
  quantizeCoord,
  quantizePressure,
  type InkDocumentV1,
  type InkStroke,
} from "../index";

function makeSyntheticMathDoc(strokeCount: number, pointsPerStroke: number): InkDocumentV1 {
  const strokes: InkStroke[] = [];
  const baseTs = 1767312000000;
  for (let s = 0; s < strokeCount; s++) {
    const pts: number[] = [];
    const baseX = (s % 16) * 90 + 24;
    const baseY = Math.floor(s / 16) * 48 + 30;
    const constantP = s % 3 === 0;
    for (let i = 0; i < pointsPerStroke; i++) {
      const x = quantizeCoord(baseX + i * 1.4 + Math.sin(i * 0.25) * 3.2);
      const y = quantizeCoord(baseY + Math.cos(i * 0.3) * 6.5);
      const p = constantP
        ? 0.55
        : quantizePressure(0.35 + 0.45 * Math.sin((i / pointsPerStroke) * Math.PI));
      pts.push(x, y, p);
    }
    const width = s % 5 === 0 ? 14 : 2.5;
    const tool: InkStroke["tool"] = s % 5 === 0 ? "highlighter" : "pen";
    const colors: InkStroke["color"][] = ["ink", "blue", "accent", "highlight"];
    const hex = s.toString(16).padStart(16, "0");
    strokes.push({
      id: `s_${hex}`,
      tool,
      color: colors[s % colors.length],
      width,
      points: pts,
      bbox: computeStrokeBBox(pts, width),
      createdAt: baseTs + s * 420,
    });
  }
  return {
    version: 1,
    activePageId: "p_0123456789abcdef",
    updatedAt: "2027-01-02T12:00:00.000Z",
    pages: [
      {
        id: "p_0123456789abcdef",
        role: "solution",
        label: "过程",
        paper: "dot",
        width: 1600,
        height: 2200,
        strokes,
      },
    ],
  };
}

describe("binaryCodec", () => {
  it("roundtrips multi-page documents with strokes, texts, images, negative coords, and custom IDs losslessly", () => {
    const textItem = createInkTextItem("∫ x² dx = x³/3 + C", 40.5, 60.2, {
      fontSize: 18,
      maxWidth: 420,
      color: "blue",
    })!;
    const imageItem = createInkImageItem(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      120.4,
      210.8,
      100,
      80,
    )!;

    const doc: InkDocumentV1 = {
      version: 1,
      activePageId: "custom-page-2",
      updatedAt: "2027-01-02T05:30:12.345Z",
      pages: [
        {
          id: "p_abcdef0123456789",
          role: "scratch",
          label: "演草 1",
          paper: "grid",
          width: 1600,
          height: 1400,
          strokes: [
            {
              id: "s_0011223344556677",
              tool: "pen",
              color: "ink",
              width: 2.4,
              points: [-15.3, -4.7, 0.25, 0, 12.1, 0.625, 18.9, 44.2, 0.912],
              bbox: computeStrokeBBox([-15.3, -4.7, 0.25, 0, 12.1, 0.625, 18.9, 44.2, 0.912], 2.4),
              createdAt: 1767312000100,
            },
            {
              id: "legacy-stroke-id",
              tool: "highlighter",
              color: "highlight",
              width: 16,
              points: [100.1, 200.2, 0.5, 240.3, 200.2, 0.5],
              bbox: [91.6, 191.7, 248.8, 208.7],
              createdAt: 1767312000900,
            },
          ],
          texts: [textItem],
          images: [imageItem],
        },
        {
          id: "custom-page-2",
          role: "review",
          label: "复盘",
          paper: "ruled",
          width: 1200,
          height: 1000,
          strokes: [],
        },
      ],
    };

    const bytes = encodeInkDocumentBinary(doc);
    expect(Array.from(bytes.slice(0, 4))).toEqual(Array.from(INK_BINARY_MAGIC));

    const decoded = decodeInkDocumentBinary(bytes);
    expect(decoded).toEqual(doc);

    const b64url = encodeInkDocumentBase64Url(doc);
    expect(b64url).not.toMatch(/[+/=]/);
    expect(decodeInkDocumentBase64Url(b64url)).toEqual(doc);

    // Backward-compatible decoder handles binary, base64url, JSON string, and InkDocumentV1 objects
    expect(decodeInkDocumentAny(bytes)).toEqual(doc);
    expect(decodeInkDocumentAny(b64url)).toEqual(doc);
    expect(decodeInkDocumentAny(JSON.stringify(doc))).toEqual(doc);
    expect(decodeInkDocumentAny(doc)).toEqual(doc);
    expect(decodeInkDocumentAny("not-valid-base64!!!")).toBeNull();
    expect(decodeInkDocumentAny("")).toBeNull();
  });

  it("achieves >= 4x–6x payload compression vs raw JSON on dense realistic handwriting", () => {
    const doc = makeSyntheticMathDoc(180, 45);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(doc)).length;
    const binBytes = encodeInkDocumentBinary(doc);
    const b64Url = encodeInkDocumentBase64Url(doc);

    const binaryRatio = jsonBytes / binBytes.length;
    const base64Ratio = jsonBytes / b64Url.length;

    expect(binaryRatio).toBeGreaterThanOrEqual(5.5);
    expect(base64Ratio).toBeGreaterThanOrEqual(4.0);
    expect(decodeInkDocumentBinary(binBytes)).toEqual(doc);
  });

  it("rejects corrupted binary payloads and invalid base64url strings cleanly", () => {
    expect(() => decodeInkDocumentBinary(new Uint8Array([0, 1, 2, 3]))).toThrow(/magic/i);
    expect(() => decodeInkDocumentBinary(new Uint8Array([0x49, 0x4e, 0x4b, 0x42, 99]))).toThrow(
      /version/i,
    );
    expect(() => decodeInkDocumentBinary(new Uint8Array([0x49, 0x4e]))).toThrow(/truncated/i);
    expect(() => base64UrlToBytes("a")).toThrow(/length/i);
    expect(() => base64UrlToBytes("ab$d")).toThrow(/character/i);

    for (const sample of [
      new Uint8Array([]),
      new Uint8Array([1]),
      new Uint8Array([1, 2]),
      new Uint8Array([0, 127, 255, 64, 33]),
    ]) {
      expect(base64UrlToBytes(bytesToBase64Url(sample))).toEqual(sample);
    }
  });

  it("tolerates standard Base64 payloads containing '+', '/', and '=' padding alongside base64url", () => {
    const toStandardBase64 = (bytes: Uint8Array): string => {
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    };
    const trickyBytes = new Uint8Array([0xfb, 0xff, 0xbf, 0xfe, 0x3f, 0xf8, 0xfb]);
    const standardB64 = toStandardBase64(trickyBytes);
    expect(standardB64).toContain("+");
    expect(standardB64).toContain("/");
    expect(standardB64).toContain("=");
    expect(base64UrlToBytes(standardB64)).toEqual(trickyBytes);

    // Ensure full InkDocumentV1 roundtrips when serialized via standard Base64 (with +, /, =)
    const doc = makeSyntheticMathDoc(4, 12);
    doc.pages[0].strokes[0].id = "s_fbffeffbfefefffe";
    const bin = encodeInkDocumentBinary(doc);
    const stdDocB64 = toStandardBase64(bin);
    expect(stdDocB64).toMatch(/[+/]/);
    expect(decodeInkDocumentBase64Url(stdDocB64)).toEqual(doc);
    expect(decodeInkDocumentAny(stdDocB64)).toEqual(doc);
  });
});
