import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { discardUncommittedFile, writeRawJsonAtomic } from './atomic-json.mjs';

const VALID_TOOLS = new Set(['pen', 'highlighter']);
const VALID_COLORS = new Set(['ink', 'blue', 'accent', 'highlight']);
const VALID_PAPERS = new Set(['dot', 'grid', 'ruled', 'blank']);
const VALID_ROLES = new Set(['scratch', 'solution', 'review']);

const MAX_INK_DOCUMENT_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 32;
const MAX_TOTAL_STROKES = 20_000;
const MAX_POINTS_PER_STROKE = 60_000;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasTraversalChars(raw) {
  if (typeof raw !== 'string') return true;
  if (!raw.trim() || raw.length > 512) return true;
  const check = (value) =>
    value.includes('\0') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value === '.';
  if (check(raw)) return true;
  try {
    const decoded = decodeURIComponent(raw);
    if (check(decoded)) return true;
  } catch {
    return true;
  }
  return false;
}

function safeResolveUnder(rootDir, fileName) {
  const resolved = path.resolve(rootDir, fileName);
  const rel = path.relative(rootDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

function sanitizeLabel(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 32 && code !== 127) cleaned += raw[i];
  }
  return cleaned.trim().slice(0, 80) || fallback;
}

function sanitizeStroke(raw) {
  if (!isPlainObject(raw)) {
    throw badRequest('墨迹笔画格式无效。');
  }
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    raw.id.length > 128 ||
    hasTraversalChars(raw.id)
  ) {
    throw badRequest('墨迹笔画 ID 无效。');
  }
  if (!VALID_TOOLS.has(raw.tool)) {
    throw badRequest('墨迹工具类型无效。');
  }
  if (!VALID_COLORS.has(raw.color)) {
    throw badRequest('墨迹颜色角色无效。');
  }
  if (
    typeof raw.width !== 'number' ||
    !Number.isFinite(raw.width) ||
    raw.width <= 0 ||
    raw.width > 200
  ) {
    throw badRequest('墨迹线宽无效。');
  }
  if (
    !Array.isArray(raw.points) ||
    raw.points.length < 3 ||
    raw.points.length % 3 !== 0 ||
    raw.points.length > MAX_POINTS_PER_STROKE
  ) {
    throw badRequest('墨迹采样点数据无效。');
  }
  const pointsLen = raw.points.length;
  const points = new Array(pointsLen);
  for (let i = 0; i < pointsLen; i++) {
    const n = raw.points[i];
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      throw badRequest('墨迹采样点数据无效。');
    }
    points[i] = n;
  }
  if (
    !Array.isArray(raw.bbox) ||
    raw.bbox.length !== 4 ||
    typeof raw.bbox[0] !== 'number' ||
    !Number.isFinite(raw.bbox[0]) ||
    typeof raw.bbox[1] !== 'number' ||
    !Number.isFinite(raw.bbox[1]) ||
    typeof raw.bbox[2] !== 'number' ||
    !Number.isFinite(raw.bbox[2]) ||
    typeof raw.bbox[3] !== 'number' ||
    !Number.isFinite(raw.bbox[3])
  ) {
    throw badRequest('墨迹边界框数据无效。');
  }
  if (
    typeof raw.createdAt !== 'number' ||
    !Number.isFinite(raw.createdAt) ||
    raw.createdAt < 0
  ) {
    throw badRequest('墨迹时间戳无效。');
  }
  return {
    id: raw.id.trim(),
    tool: raw.tool,
    color: raw.color,
    width: raw.width,
    points,
    bbox: [raw.bbox[0], raw.bbox[1], raw.bbox[2], raw.bbox[3]],
    createdAt: raw.createdAt,
  };
}

const MAX_TEXTS_PER_PAGE = 200;
const MAX_TEXT_LENGTH = 4_000;

function sanitizeTextItem(raw) {
  if (!isPlainObject(raw)) {
    throw badRequest('墨迹文本项格式无效。');
  }
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    raw.id.length > 128 ||
    hasTraversalChars(raw.id)
  ) {
    throw badRequest('墨迹文本 ID 无效。');
  }
  if (
    typeof raw.text !== 'string' ||
    raw.text.length === 0 ||
    raw.text.length > MAX_TEXT_LENGTH
  ) {
    throw badRequest('墨迹文本内容无效或超出限制。');
  }
  if (
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y) ||
    typeof raw.fontSize !== 'number' ||
    !Number.isFinite(raw.fontSize) ||
    raw.fontSize < 10 ||
    raw.fontSize > 96 ||
    typeof raw.maxWidth !== 'number' ||
    !Number.isFinite(raw.maxWidth) ||
    raw.maxWidth <= 0 ||
    raw.maxWidth > 20_000
  ) {
    throw badRequest('墨迹文本尺寸或位置无效。');
  }
  if (!VALID_COLORS.has(raw.color)) {
    throw badRequest('墨迹文本颜色无效。');
  }
  if (
    !Array.isArray(raw.bbox) ||
    raw.bbox.length !== 4 ||
    !raw.bbox.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw badRequest('墨迹文本边界框无效。');
  }
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) {
    throw badRequest('墨迹文本时间戳无效。');
  }
  return {
    id: raw.id.trim(),
    text: raw.text,
    x: raw.x,
    y: raw.y,
    fontSize: raw.fontSize,
    maxWidth: raw.maxWidth,
    color: raw.color === 'highlight' ? 'ink' : raw.color,
    bbox: raw.bbox.slice(0, 4),
    createdAt: raw.createdAt,
  };
}

const MAX_IMAGES_PER_PAGE = 40;
const MAX_IMAGE_DATA_URL_LENGTH = 4_000_000;
const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

function sanitizeImageItem(raw) {
  if (!isPlainObject(raw)) {
    throw badRequest('墨迹图片项格式无效。');
  }
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    raw.id.length > 128 ||
    hasTraversalChars(raw.id)
  ) {
    throw badRequest('墨迹图片 ID 无效。');
  }
  if (
    typeof raw.src !== 'string' ||
    raw.src.length === 0 ||
    raw.src.length > MAX_IMAGE_DATA_URL_LENGTH ||
    !SAFE_IMAGE_DATA_URL_RE.test(raw.src)
  ) {
    throw badRequest('墨迹图片数据无效或超出限制。');
  }
  if (
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y) ||
    typeof raw.width !== 'number' ||
    !Number.isFinite(raw.width) ||
    raw.width <= 0 ||
    raw.width > 20_000 ||
    typeof raw.height !== 'number' ||
    !Number.isFinite(raw.height) ||
    raw.height <= 0 ||
    raw.height > 20_000 ||
    typeof raw.naturalWidth !== 'number' ||
    !Number.isFinite(raw.naturalWidth) ||
    raw.naturalWidth <= 0 ||
    typeof raw.naturalHeight !== 'number' ||
    !Number.isFinite(raw.naturalHeight) ||
    raw.naturalHeight <= 0
  ) {
    throw badRequest('墨迹图片尺寸或位置无效。');
  }
  if (
    !Array.isArray(raw.bbox) ||
    raw.bbox.length !== 4 ||
    !raw.bbox.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw badRequest('墨迹图片边界框无效。');
  }
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) {
    throw badRequest('墨迹图片时间戳无效。');
  }
  return {
    id: raw.id.trim(),
    src: raw.src,
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    naturalWidth: Math.round(raw.naturalWidth),
    naturalHeight: Math.round(raw.naturalHeight),
    bbox: raw.bbox.slice(0, 4),
    createdAt: raw.createdAt,
  };
}

function sanitizePage(raw, strokeBudget) {
  if (!isPlainObject(raw)) {
    throw badRequest('墨迹页面格式无效。');
  }
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    raw.id.length > 128 ||
    hasTraversalChars(raw.id)
  ) {
    throw badRequest('墨迹页面 ID 无效。');
  }
  if (!VALID_ROLES.has(raw.role)) {
    throw badRequest('墨迹页面类型无效。');
  }
  if (typeof raw.label !== 'string') {
    throw badRequest('墨迹页面名称无效。');
  }
  if (!VALID_PAPERS.has(raw.paper)) {
    throw badRequest('墨迹纸张模板无效。');
  }
  if (
    typeof raw.width !== 'number' ||
    !Number.isFinite(raw.width) ||
    raw.width <= 0 ||
    raw.width > 20_000 ||
    typeof raw.height !== 'number' ||
    !Number.isFinite(raw.height) ||
    raw.height <= 0 ||
    raw.height > 50_000
  ) {
    throw badRequest('墨迹页面尺寸无效。');
  }
  if (!Array.isArray(raw.strokes)) {
    throw badRequest('墨迹笔画列表须为数组。');
  }
  if (strokeBudget.remaining - raw.strokes.length < 0) {
    throw badRequest('墨迹笔画总数超出上限。');
  }
  strokeBudget.remaining -= raw.strokes.length;

  let texts;
  if (raw.texts !== undefined) {
    if (!Array.isArray(raw.texts) || raw.texts.length > MAX_TEXTS_PER_PAGE) {
      throw badRequest('墨迹文本列表无效或超出上限。');
    }
    if (raw.texts.length > 0) {
      texts = raw.texts.map(sanitizeTextItem);
    }
  }

  let images;
  if (raw.images !== undefined) {
    if (!Array.isArray(raw.images) || raw.images.length > MAX_IMAGES_PER_PAGE) {
      throw badRequest('墨迹图片列表无效或超出上限。');
    }
    if (raw.images.length > 0) {
      images = raw.images.map(sanitizeImageItem);
    }
  }

  return {
    id: raw.id.trim(),
    role: raw.role,
    label: sanitizeLabel(raw.label, '演草'),
    paper: raw.paper,
    width: raw.width,
    height: raw.height,
    strokes: raw.strokes.map(sanitizeStroke),
    ...(texts ? { texts } : {}),
    ...(images ? { images } : {}),
  };
}

function sanitizeInkDocument(doc) {
  if (!isPlainObject(doc)) {
    throw badRequest('墨迹文档须为 JSON 对象。');
  }
  if (doc.version !== 1) {
    throw badRequest('墨迹文档版本须为 1。');
  }
  if (!Array.isArray(doc.pages) || doc.pages.length > MAX_PAGES) {
    throw badRequest('墨迹页面数组无效或数量超出限制。');
  }
  if (
    doc.updatedAt !== undefined &&
    (typeof doc.updatedAt !== 'string' || doc.updatedAt.length > 64)
  ) {
    throw badRequest('墨迹文档更新时间格式无效。');
  }
  if (doc.pages.length > 0 && typeof doc.activePageId !== 'string') {
    throw badRequest('墨迹文档缺少当前页面 ID。');
  }
  if (
    doc.pages.length === 0 &&
    doc.activePageId !== undefined &&
    typeof doc.activePageId !== 'string'
  ) {
    throw badRequest('墨迹文档当前页面 ID 无效。');
  }

  const strokeBudget = { remaining: MAX_TOTAL_STROKES };
  const pages = doc.pages.map((page) => sanitizePage(page, strokeBudget));

  let activePageId = '';
  if (pages.length > 0) {
    const requested = doc.activePageId.trim();
    activePageId = pages.some((p) => p.id === requested)
      ? requested
      : pages[0].id;
  }

  return {
    version: 1,
    activePageId,
    pages,
    updatedAt:
      doc.updatedAt && doc.updatedAt.trim()
        ? doc.updatedAt.trim()
        : new Date().toISOString(),
  };
}

function serializeInkDocument(doc) {
  const cleanDoc = sanitizeInkDocument(doc);
  const json = JSON.stringify(cleanDoc);
  if (Buffer.byteLength(json, 'utf8') > MAX_INK_DOCUMENT_BYTES) {
    throw badRequest('墨迹文档体积超出限制。');
  }
  return { cleanDoc, json };
}

export function validateAndSanitizeInkDocument(doc) {
  return serializeInkDocument(doc).cleanDoc;
}

export function countInkDocumentStrokes(doc) {
  if (!doc || !Array.isArray(doc.pages)) return 0;
  let total = 0;
  for (const page of doc.pages) {
    if (Array.isArray(page?.strokes)) {
      total += page.strokes.length;
    }
  }
  return total;
}

function readStoredInkDocument(filePath, label) {
  let rawBuf;
  try {
    rawBuf = fs.readFileSync(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    console.error(`[ink-store] failed to read ${label}:`, error);
    return null;
  }
  try {
    if (rawBuf.byteLength > MAX_INK_DOCUMENT_BYTES) {
      throw badRequest('墨迹文档体积超出限制。');
    }
    const parsed = JSON.parse(rawBuf.toString('utf8'));
    return sanitizeInkDocument(parsed);
  } catch (error) {
    console.error(`[ink-store] failed to read ${label}:`, error);
    return null;
  }
}

export class PracticeInkStore {
  constructor(statePath, options = {}) {
    this.statePath = statePath;
    this.inkDir =
      options.inkDir || path.join(path.dirname(statePath), 'practice-ink');
    this.draftsDir = path.join(this.inkDir, 'drafts');
    this.snapshotsDir = path.join(this.inkDir, 'snapshots');
    this.ensuredDirs = new Set();
  }

  resolveDraftPath(questionId) {
    if (hasTraversalChars(questionId)) {
      throw badRequest('题目 ID 非法。');
    }
    const hash = crypto
      .createHash('sha256')
      .update(questionId.trim())
      .digest('hex');
    const resolved = safeResolveUnder(this.draftsDir, `${hash}.json`);
    if (!resolved) {
      throw badRequest('草稿路径无效。');
    }
    return resolved;
  }

  resolveSnapshotPath(snapshotId) {
    if (
      typeof snapshotId !== 'string' ||
      !/^[A-Za-z0-9_-]{4,128}$/.test(snapshotId)
    ) {
      throw badRequest('快照 ID 非法。');
    }
    const resolved = safeResolveUnder(this.snapshotsDir, `${snapshotId}.json`);
    if (!resolved) {
      throw badRequest('快照路径无效。');
    }
    return resolved;
  }

  getDraft(questionId) {
    return readStoredInkDocument(this.resolveDraftPath(questionId), 'draft');
  }

  saveDraft(questionId, doc) {
    const filePath = this.resolveDraftPath(questionId);
    if (doc === null) {
      fs.rmSync(filePath, { force: true });
      return { ok: true, updatedAt: new Date().toISOString() };
    }
    const { cleanDoc, json } = serializeInkDocument(doc);
    writeRawJsonAtomic(filePath, json, this.ensuredDirs);
    return { ok: true, updatedAt: cleanDoc.updatedAt };
  }

  saveSnapshot(doc, { skipEmpty = false } = {}) {
    const { cleanDoc, json } = serializeInkDocument(doc);
    if (skipEmpty && countInkDocumentStrokes(cleanDoc) === 0) return undefined;
    let snapshotId = '';
    let filePath = '';
    for (let i = 0; i < 4; i++) {
      snapshotId = `snap_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
      filePath = this.resolveSnapshotPath(snapshotId);
      if (!fs.existsSync(filePath)) break;
    }
    writeRawJsonAtomic(filePath, json, this.ensuredDirs);
    return snapshotId;
  }

  getSnapshot(snapshotId) {
    return readStoredInkDocument(
      this.resolveSnapshotPath(snapshotId),
      'snapshot',
    );
  }

  discardSnapshot(snapshotId) {
    discardUncommittedFile(this.resolveSnapshotPath(snapshotId));
  }

  resetAll() {
    this.ensuredDirs.clear();
    fs.rmSync(this.inkDir, { recursive: true, force: true });
  }
}
