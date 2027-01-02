import { clamp, computeStrokeBBox } from './geometry';
import { computeImageBBox } from './image';
import { normalizeInkDocument } from './storage';
import { computeTextBBox } from './text';
import type {
  InkColorRole,
  InkDocumentV1,
  InkImageItem,
  InkPage,
  InkPageRole,
  InkPaperTemplate,
  InkStroke,
  InkTextItem,
} from './types';

/** Binary Ink format header: ASCII "INKB" + version byte. */
export const INK_BINARY_MAGIC = new Uint8Array([0x49, 0x4e, 0x4b, 0x42]);
export const INK_BINARY_VERSION = 1;

const PAGE_ROLES: readonly InkPageRole[] = ['scratch', 'solution', 'review'];
const PAPERS: readonly InkPaperTemplate[] = ['dot', 'grid', 'ruled', 'blank'];
const COLORS: readonly InkColorRole[] = ['ink', 'blue', 'accent', 'highlight'];
const TOOLS: readonly InkStroke['tool'][] = ['pen', 'highlighter'];

const ID_PREFIXES = ['', 's_', 'p_', 't_', 'img_'] as const;
const COMPACT_HEX_ID_RE = /^(s|p|t|img)_([0-9a-f]{16})$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/* ------------------------------------------------------------------ */
/* Growable byte writer & bounds-checked byte reader                   */
/* ------------------------------------------------------------------ */

class ByteWriter {
  private buf: Uint8Array;
  private pos = 0;

  constructor(initialCapacity = 512) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < needed) nextLen *= 2;
    const grown = new Uint8Array(nextLen);
    grown.set(this.buf.subarray(0, this.pos));
    this.buf = grown;
  }

  writeByte(b: number): void {
    this.ensure(1);
    this.buf[this.pos++] = b & 0xff;
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  writeVarUint(value: number): void {
    let v = Math.max(0, Math.floor(value));
    this.ensure(10);
    while (v >= 0x80) {
      this.buf[this.pos++] = (v % 128) | 0x80;
      v = Math.floor(v / 128);
    }
    this.buf[this.pos++] = v;
  }

  writeVarSint(value: number): void {
    const n = Math.trunc(value);
    const zigzag = n >= 0 ? n * 2 : -n * 2 - 1;
    this.writeVarUint(zigzag);
  }

  writeString(str: string): void {
    const encoded = textEncoder.encode(str);
    this.writeVarUint(encoded.length);
    this.writeBytes(encoded);
  }

  writeId(id: string): void {
    const match = COMPACT_HEX_ID_RE.exec(id);
    if (match) {
      const prefixTag =
        match[1] === 's' ? 1 : match[1] === 'p' ? 2 : match[1] === 't' ? 3 : 4;
      const hex = match[2];
      this.ensure(9);
      this.buf[this.pos++] = prefixTag;
      for (let i = 0; i < 16; i += 2) {
        this.buf[this.pos++] = parseInt(hex.slice(i, i + 2), 16);
      }
      return;
    }
    this.writeByte(0);
    this.writeString(id);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

class ByteReader {
  private readonly bytes: Uint8Array;
  private pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  readByte(): number {
    if (this.pos >= this.bytes.length) {
      throw new Error('Corrupt binary ink payload: unexpected end of data');
    }
    return this.bytes[this.pos++];
  }

  readBytes(length: number): Uint8Array {
    if (length < 0 || this.pos + length > this.bytes.length) {
      throw new Error('Corrupt binary ink payload: truncated byte slice');
    }
    const slice = this.bytes.subarray(this.pos, this.pos + length);
    this.pos += length;
    return slice;
  }

  readVarUint(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < 9; i++) {
      const b = this.readByte();
      result += (b & 0x7f) * multiplier;
      if ((b & 0x80) === 0) return result;
      multiplier *= 128;
    }
    throw new Error('Corrupt binary ink payload: varint overflow');
  }

  readVarSint(): number {
    const u = this.readVarUint();
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }

  readString(): string {
    const len = this.readVarUint();
    return textDecoder.decode(this.readBytes(len));
  }

  readId(): string {
    const tag = this.readByte();
    if (tag === 0) return this.readString();
    if (tag >= 1 && tag < ID_PREFIXES.length) {
      const raw = this.readBytes(8);
      let hex = '';
      for (let i = 0; i < 8; i++) {
        hex += raw[i].toString(16).padStart(2, '0');
      }
      return `${ID_PREFIXES[tag]}${hex}`;
    }
    throw new Error(`Corrupt binary ink payload: invalid id tag ${tag}`);
  }
}

/* ------------------------------------------------------------------ */
/* Quantization & BBox helpers                                         */
/* ------------------------------------------------------------------ */

function quant10(v: number): number {
  return Math.round(v * 10);
}

function quant1000(v: number): number {
  return Math.round(clamp(Number.isFinite(v) ? v : 0.5, 0, 1) * 1000);
}

function bboxesClose(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return (
    Math.abs(a[0] - b[0]) < 1e-4 &&
    Math.abs(a[1] - b[1]) < 1e-4 &&
    Math.abs(a[2] - b[2]) < 1e-4 &&
    Math.abs(a[3] - b[3]) < 1e-4
  );
}

function writeBBox(
  w: ByteWriter,
  bbox: readonly [number, number, number, number],
): void {
  w.writeVarSint(quant10(bbox[0]));
  w.writeVarSint(quant10(bbox[1]));
  w.writeVarSint(quant10(bbox[2]));
  w.writeVarSint(quant10(bbox[3]));
}

function readBBox(r: ByteReader): [number, number, number, number] {
  return [
    r.readVarSint() / 10,
    r.readVarSint() / 10,
    r.readVarSint() / 10,
    r.readVarSint() / 10,
  ];
}

function findBaseCreatedAt(doc: InkDocumentV1): number {
  for (const page of doc.pages) {
    if (page.strokes.length > 0 && Number.isFinite(page.strokes[0].createdAt)) {
      return Math.round(page.strokes[0].createdAt);
    }
    if (page.texts?.length && Number.isFinite(page.texts[0].createdAt)) {
      return Math.round(page.texts[0].createdAt);
    }
    if (page.images?.length && Number.isFinite(page.images[0].createdAt)) {
      return Math.round(page.images[0].createdAt);
    }
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Binary encode / decode                                              */
/* ------------------------------------------------------------------ */

/**
 * Encodes an `InkDocumentV1` into a compact delta-quantized binary payload.
 * Coordinates are stored as 0.1px fixed-point zigzag-varint deltas and
 * pressures as 0.001 fixed-point deltas (or a single value when constant),
 * achieving 4x–10x compression vs raw JSON while staying lossless within
 * ink-kit quantization precision.
 */
export function encodeInkDocumentBinary(doc: InkDocumentV1): Uint8Array {
  const w = new ByteWriter();
  w.writeBytes(INK_BINARY_MAGIC);
  w.writeByte(INK_BINARY_VERSION);

  w.writeId(doc.activePageId);

  const parsedUpdated = Date.parse(doc.updatedAt);
  if (
    Number.isFinite(parsedUpdated) &&
    parsedUpdated >= 0 &&
    new Date(parsedUpdated).toISOString() === doc.updatedAt
  ) {
    w.writeByte(1);
    w.writeVarUint(parsedUpdated);
  } else {
    w.writeByte(0);
    w.writeString(doc.updatedAt);
  }

  const baseCreatedAt = findBaseCreatedAt(doc);
  w.writeVarUint(Math.max(0, baseCreatedAt));
  w.writeVarUint(doc.pages.length);

  for (const page of doc.pages) {
    w.writeId(page.id);
    w.writeString(page.label);

    const roleIdx = Math.max(0, PAGE_ROLES.indexOf(page.role));
    const paperIdx = Math.max(0, PAPERS.indexOf(page.paper));
    const texts = page.texts ?? [];
    const images = page.images ?? [];
    const pageFlags =
      (roleIdx & 0x03) |
      ((paperIdx & 0x03) << 2) |
      (texts.length > 0 ? 0x10 : 0) |
      (images.length > 0 ? 0x20 : 0);
    w.writeByte(pageFlags);
    w.writeVarUint(Math.max(1, Math.round(page.width)));
    w.writeVarUint(Math.max(1, Math.round(page.height)));

    w.writeVarUint(page.strokes.length);
    for (const stroke of page.strokes) {
      encodeStroke(w, stroke, baseCreatedAt);
    }

    if (texts.length > 0) {
      w.writeVarUint(texts.length);
      for (const item of texts) {
        encodeTextItem(w, item, baseCreatedAt);
      }
    }

    if (images.length > 0) {
      w.writeVarUint(images.length);
      for (const item of images) {
        encodeImageItem(w, item, baseCreatedAt);
      }
    }
  }

  return w.finish();
}

function encodeStroke(
  w: ByteWriter,
  stroke: InkStroke,
  baseCreatedAt: number,
): void {
  const pts = stroke.points;
  const count = Math.floor(pts.length / 3);
  const widthQ = Math.max(1, quant10(stroke.width));
  const decodedWidth = widthQ / 10;

  let constPressure = true;
  const firstP = count > 0 ? quant1000(pts[2]) : 500;
  const quantizedPoints = new Array<number>(count * 3);
  for (let i = 0; i < count; i++) {
    const xi = quant10(pts[i * 3]);
    const yi = quant10(pts[i * 3 + 1]);
    const pi = quant1000(pts[i * 3 + 2]);
    if (pi !== firstP) constPressure = false;
    quantizedPoints[i * 3] = xi / 10;
    quantizedPoints[i * 3 + 1] = yi / 10;
    quantizedPoints[i * 3 + 2] = pi / 1000;
  }

  const expectedBBox = computeStrokeBBox(quantizedPoints, decodedWidth);
  const hasExplicitBBox = !bboxesClose(stroke.bbox, expectedBBox);

  const toolIdx = stroke.tool === 'highlighter' ? 1 : 0;
  const colorIdx = Math.max(0, COLORS.indexOf(stroke.color));
  const flags =
    (toolIdx & 0x01) |
    ((colorIdx & 0x03) << 1) |
    (constPressure ? 0x08 : 0) |
    (hasExplicitBBox ? 0x10 : 0);

  w.writeId(stroke.id);
  w.writeByte(flags);
  w.writeVarUint(widthQ);
  w.writeVarSint(Math.round(stroke.createdAt) - baseCreatedAt);
  w.writeVarUint(count);

  if (count > 0) {
    let prevX = quant10(pts[0]);
    let prevY = quant10(pts[1]);
    let prevP = firstP;

    if (constPressure) {
      w.writeVarUint(firstP);
      w.writeVarSint(prevX);
      w.writeVarSint(prevY);
      for (let i = 1; i < count; i++) {
        const xi = quant10(pts[i * 3]);
        const yi = quant10(pts[i * 3 + 1]);
        w.writeVarSint(xi - prevX);
        w.writeVarSint(yi - prevY);
        prevX = xi;
        prevY = yi;
      }
    } else {
      w.writeVarSint(prevX);
      w.writeVarSint(prevY);
      w.writeVarUint(prevP);
      for (let i = 1; i < count; i++) {
        const xi = quant10(pts[i * 3]);
        const yi = quant10(pts[i * 3 + 1]);
        const pi = quant1000(pts[i * 3 + 2]);
        w.writeVarSint(xi - prevX);
        w.writeVarSint(yi - prevY);
        w.writeVarSint(pi - prevP);
        prevX = xi;
        prevY = yi;
        prevP = pi;
      }
    }
  }

  if (hasExplicitBBox) {
    writeBBox(w, stroke.bbox);
  }
}

function encodeTextItem(
  w: ByteWriter,
  item: InkTextItem,
  baseCreatedAt: number,
): void {
  const x = quant10(item.x) / 10;
  const y = quant10(item.y) / 10;
  const fontSize = quant10(item.fontSize) / 10;
  const maxWidth = quant10(item.maxWidth) / 10;
  const expectedBBox = computeTextBBox(x, y, item.text, fontSize, maxWidth);
  const hasExplicitBBox = !bboxesClose(item.bbox, expectedBBox);
  const colorIdx = Math.max(0, COLORS.indexOf(item.color));
  const flags = (colorIdx & 0x03) | (hasExplicitBBox ? 0x04 : 0);

  w.writeId(item.id);
  w.writeByte(flags);
  w.writeString(item.text);
  w.writeVarSint(quant10(item.x));
  w.writeVarSint(quant10(item.y));
  w.writeVarUint(Math.max(1, quant10(item.fontSize)));
  w.writeVarUint(Math.max(1, quant10(item.maxWidth)));
  w.writeVarSint(Math.round(item.createdAt) - baseCreatedAt);
  if (hasExplicitBBox) writeBBox(w, item.bbox);
}

function encodeImageItem(
  w: ByteWriter,
  item: InkImageItem,
  baseCreatedAt: number,
): void {
  const x = quant10(item.x) / 10;
  const y = quant10(item.y) / 10;
  const width = quant10(item.width) / 10;
  const height = quant10(item.height) / 10;
  const expectedBBox = computeImageBBox(x, y, width, height);
  const hasExplicitBBox = !bboxesClose(item.bbox, expectedBBox);

  w.writeId(item.id);
  w.writeByte(hasExplicitBBox ? 1 : 0);
  w.writeString(item.src);
  w.writeVarSint(quant10(item.x));
  w.writeVarSint(quant10(item.y));
  w.writeVarUint(Math.max(1, quant10(item.width)));
  w.writeVarUint(Math.max(1, quant10(item.height)));
  w.writeVarUint(Math.max(1, Math.round(item.naturalWidth)));
  w.writeVarUint(Math.max(1, Math.round(item.naturalHeight)));
  w.writeVarSint(Math.round(item.createdAt) - baseCreatedAt);
  if (hasExplicitBBox) writeBBox(w, item.bbox);
}

/**
 * Decodes a binary payload created by `encodeInkDocumentBinary` back into an `InkDocumentV1`.
 */
export function decodeInkDocumentBinary(bytes: Uint8Array): InkDocumentV1 {
  const r = new ByteReader(bytes);
  const magic = r.readBytes(4);
  if (
    magic[0] !== INK_BINARY_MAGIC[0] ||
    magic[1] !== INK_BINARY_MAGIC[1] ||
    magic[2] !== INK_BINARY_MAGIC[2] ||
    magic[3] !== INK_BINARY_MAGIC[3]
  ) {
    throw new Error('Corrupt binary ink payload: invalid magic header');
  }

  const version = r.readByte();
  if (version !== INK_BINARY_VERSION) {
    throw new Error(`Unsupported binary ink version: ${version}`);
  }

  const activePageId = r.readId();
  const updatedTag = r.readByte();
  let updatedAt: string;
  if (updatedTag === 1) {
    updatedAt = new Date(r.readVarUint()).toISOString();
  } else if (updatedTag === 0) {
    updatedAt = r.readString();
  } else {
    throw new Error(
      `Corrupt binary ink payload: invalid updatedAt tag ${updatedTag}`,
    );
  }

  const baseCreatedAt = r.readVarUint();
  const pageCount = r.readVarUint();
  if (pageCount === 0) {
    throw new Error('Corrupt binary ink payload: document has zero pages');
  }

  const pages: InkPage[] = [];
  for (let p = 0; p < pageCount; p++) {
    const id = r.readId();
    const label = r.readString();
    const pageFlags = r.readByte();
    const roleIdx = pageFlags & 0x03;
    const paperIdx = (pageFlags >> 2) & 0x03;
    const hasTexts = (pageFlags & 0x10) !== 0;
    const hasImages = (pageFlags & 0x20) !== 0;

    const role = PAGE_ROLES[roleIdx];
    const paper = PAPERS[paperIdx];
    if (!role || !paper) {
      throw new Error('Corrupt binary ink payload: invalid page role or paper');
    }

    const width = r.readVarUint();
    const height = r.readVarUint();

    const strokeCount = r.readVarUint();
    const strokes: InkStroke[] = new Array<InkStroke>(strokeCount);
    for (let s = 0; s < strokeCount; s++) {
      strokes[s] = decodeStroke(r, baseCreatedAt);
    }

    let texts: InkTextItem[] | undefined;
    if (hasTexts) {
      const textCount = r.readVarUint();
      texts = new Array<InkTextItem>(textCount);
      for (let t = 0; t < textCount; t++) {
        texts[t] = decodeTextItem(r, baseCreatedAt);
      }
    }

    let images: InkImageItem[] | undefined;
    if (hasImages) {
      const imageCount = r.readVarUint();
      images = new Array<InkImageItem>(imageCount);
      for (let im = 0; im < imageCount; im++) {
        images[im] = decodeImageItem(r, baseCreatedAt);
      }
    }

    pages.push({
      id,
      role,
      label,
      paper,
      width,
      height,
      strokes,
      ...(texts && texts.length > 0 ? { texts } : {}),
      ...(images && images.length > 0 ? { images } : {}),
    });
  }

  return {
    version: 1,
    activePageId,
    pages,
    updatedAt,
  };
}

function decodeStroke(r: ByteReader, baseCreatedAt: number): InkStroke {
  const id = r.readId();
  const flags = r.readByte();
  const tool = TOOLS[flags & 0x01];
  const color = COLORS[(flags >> 1) & 0x03];
  const constPressure = (flags & 0x08) !== 0;
  const hasExplicitBBox = (flags & 0x10) !== 0;

  const width = r.readVarUint() / 10;
  const createdAt = baseCreatedAt + r.readVarSint();
  const count = r.readVarUint();
  const points = new Array<number>(count * 3);

  if (count > 0) {
    if (constPressure) {
      const pVal = r.readVarUint() / 1000;
      let curX = r.readVarSint();
      let curY = r.readVarSint();
      points[0] = curX / 10;
      points[1] = curY / 10;
      points[2] = pVal;
      for (let i = 1; i < count; i++) {
        curX += r.readVarSint();
        curY += r.readVarSint();
        points[i * 3] = curX / 10;
        points[i * 3 + 1] = curY / 10;
        points[i * 3 + 2] = pVal;
      }
    } else {
      let curX = r.readVarSint();
      let curY = r.readVarSint();
      let curP = r.readVarUint();
      points[0] = curX / 10;
      points[1] = curY / 10;
      points[2] = curP / 1000;
      for (let i = 1; i < count; i++) {
        curX += r.readVarSint();
        curY += r.readVarSint();
        curP += r.readVarSint();
        points[i * 3] = curX / 10;
        points[i * 3 + 1] = curY / 10;
        points[i * 3 + 2] = curP / 1000;
      }
    }
  }

  const bbox = hasExplicitBBox ? readBBox(r) : computeStrokeBBox(points, width);

  return {
    id,
    tool,
    color,
    width,
    points,
    bbox,
    createdAt,
  };
}

function decodeTextItem(r: ByteReader, baseCreatedAt: number): InkTextItem {
  const id = r.readId();
  const flags = r.readByte();
  const color = COLORS[flags & 0x03];
  const hasExplicitBBox = (flags & 0x04) !== 0;
  const text = r.readString();
  const x = r.readVarSint() / 10;
  const y = r.readVarSint() / 10;
  const fontSize = r.readVarUint() / 10;
  const maxWidth = r.readVarUint() / 10;
  const createdAt = baseCreatedAt + r.readVarSint();
  const bbox = hasExplicitBBox
    ? readBBox(r)
    : computeTextBBox(x, y, text, fontSize, maxWidth);
  return { id, text, x, y, fontSize, maxWidth, color, bbox, createdAt };
}

function decodeImageItem(r: ByteReader, baseCreatedAt: number): InkImageItem {
  const id = r.readId();
  const hasExplicitBBox = (r.readByte() & 0x01) !== 0;
  const src = r.readString();
  const x = r.readVarSint() / 10;
  const y = r.readVarSint() / 10;
  const width = r.readVarUint() / 10;
  const height = r.readVarUint() / 10;
  const naturalWidth = r.readVarUint();
  const naturalHeight = r.readVarUint();
  const createdAt = baseCreatedAt + r.readVarSint();
  const bbox = hasExplicitBBox
    ? readBBox(r)
    : computeImageBBox(x, y, width, height);
  return {
    id,
    src,
    x,
    y,
    width,
    height,
    naturalWidth,
    naturalHeight,
    bbox,
    createdAt,
  };
}

/* ------------------------------------------------------------------ */
/* Portable RFC 4648 Base64URL helpers                                 */
/* ------------------------------------------------------------------ */

const B64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) {
  B64URL_LOOKUP[B64URL_ALPHABET.charCodeAt(i)] = i;
}
// Tolerate standard RFC 4648 Base64 '+' (62) and '/' (63) in addition to base64url '-' and '_'.
B64URL_LOOKUP['+'.charCodeAt(0)] = 62;
B64URL_LOOKUP['/'.charCodeAt(0)] = 63;

export function bytesToBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  let i = 0;
  while (i + 2 < len) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63] +
      B64URL_ALPHABET[n & 63];
    i += 3;
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i];
    out += B64URL_ALPHABET[n >>> 2] + B64URL_ALPHABET[(n & 3) << 4];
  } else if (rem === 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    out +=
      B64URL_ALPHABET[n >>> 10] +
      B64URL_ALPHABET[(n >>> 4) & 63] +
      B64URL_ALPHABET[(n & 15) << 2];
  }
  return out;
}

export function base64UrlToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/=+$/, '');
  const len = clean.length;
  const rem = len % 4;
  if (rem === 1) {
    throw new Error('Invalid base64url length');
  }
  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let i = 0;

  const decodeChar = (idx: number): number => {
    const code = clean.charCodeAt(idx);
    const val = code < 128 ? B64URL_LOOKUP[code] : -1;
    if (val < 0) throw new Error(`Invalid base64url character at index ${idx}`);
    return val;
  };

  while (i + 3 < len) {
    const n =
      (decodeChar(i) << 18) |
      (decodeChar(i + 1) << 12) |
      (decodeChar(i + 2) << 6) |
      decodeChar(i + 3);
    out[outPos++] = (n >>> 16) & 0xff;
    out[outPos++] = (n >>> 8) & 0xff;
    out[outPos++] = n & 0xff;
    i += 4;
  }

  if (rem === 2) {
    const n = (decodeChar(i) << 6) | decodeChar(i + 1);
    out[outPos++] = (n >>> 4) & 0xff;
  } else if (rem === 3) {
    const n =
      (decodeChar(i) << 12) | (decodeChar(i + 1) << 6) | decodeChar(i + 2);
    out[outPos++] = (n >>> 10) & 0xff;
    out[outPos++] = (n >>> 2) & 0xff;
  }

  return out;
}

export function encodeInkDocumentBase64Url(doc: InkDocumentV1): string {
  return bytesToBase64Url(encodeInkDocumentBinary(doc));
}

export function decodeInkDocumentBase64Url(encoded: string): InkDocumentV1 {
  return decodeInkDocumentBinary(base64UrlToBytes(encoded));
}

/**
 * Backward-compatible decoder accepting raw `InkDocumentV1` objects,
 * `Uint8Array` binary payloads, base64url-encoded binary strings, or JSON strings.
 */
export function decodeInkDocumentAny(input: unknown): InkDocumentV1 | null {
  if (input instanceof Uint8Array) {
    try {
      return decodeInkDocumentBinary(input);
    } catch {
      return null;
    }
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
      try {
        return normalizeInkDocument(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
    try {
      return decodeInkDocumentBase64Url(trimmed);
    } catch {
      return null;
    }
  }
  return normalizeInkDocument(input);
}
