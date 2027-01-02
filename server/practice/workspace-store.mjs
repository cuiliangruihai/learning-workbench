import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const VALID_HIGHLIGHT_COLORS = new Set(['yellow', 'green', 'blue', 'pink']);
const VALID_SESSION_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_BOOK_KEY_LEN = 512;
const MAX_HIGHLIGHTS_PER_BOOK = 5000;
const MAX_RECTS_PER_HIGHLIGHT = 200;
const MAX_TEXT_LENGTH = 2000;
const MAX_MANUAL_TODOS = 500;
const MAX_TIMELINE_NODES = 300;
const MAX_BINARY_BYTES = 8 * 1024 * 1024;
const WORKSPACE_STATE_KEY = 'default';

function fail(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function normalizeBookKey(raw) {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key || key.length > MAX_BOOK_KEY_LEN || key.includes('\0')) {
    throw fail(400, '无效的书籍标识 bookKey。');
  }
  return key;
}

function normalizeHighlight(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const page = Number(raw.page);
  if (!Number.isInteger(page) || page < 1 || page > 100000) return null;
  const color =
    typeof raw.color === 'string' && VALID_HIGHLIGHT_COLORS.has(raw.color)
      ? raw.color
      : 'yellow';
  const kind = raw.kind === 'area' ? 'area' : 'text';
  if (!Array.isArray(raw.rects)) return null;
  const rects = [];
  for (const r of raw.rects) {
    if (!r || typeof r !== 'object') continue;
    const x = Number(r.x);
    const y = Number(r.y);
    const w = Number(r.w);
    const h = Number(r.h);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const left = clamp01(x);
    const top = clamp01(y);
    const right = clamp01(x + w);
    const bottom = clamp01(y + h);
    if (right - left < 0.0005 || bottom - top < 0.0005) continue;
    rects.push({
      x: round4(left),
      y: round4(top),
      w: round4(right - left),
      h: round4(bottom - top),
    });
    if (rects.length >= MAX_RECTS_PER_HIGHLIGHT) break;
  }
  if (rects.length === 0) return null;
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 128)
      : `hl_${Date.now().toString(36)}_${index}`;
  const text =
    typeof raw.text === 'string'
      ? raw.text.trim().slice(0, MAX_TEXT_LENGTH)
      : '';
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? Math.trunc(raw.createdAt)
      : Date.now();
  return { id, page, kind, color, rects, text, createdAt };
}

function sanitizeManualTodos(raw) {
  if (!Array.isArray(raw)) throw fail(400, 'manualTodos 必须为数组。');
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 128) : '';
    const text =
      typeof item.text === 'string' ? item.text.trim().slice(0, 500) : '';
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);
    const entry = {
      id,
      text,
      done: Boolean(item.done),
    };
    if (typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)) {
      entry.createdAt = Math.trunc(item.createdAt);
    }
    out.push(entry);
    if (out.length >= MAX_MANUAL_TODOS) break;
  }
  return out;
}

function isValidTimelineRef(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false;
  if (ref.kind === 'manual')
    return typeof ref.todoId === 'string' && ref.todoId.length > 0;
  if (ref.kind === 'subject') {
    return (
      typeof ref.scopeId === 'string' &&
      ref.scopeId.length > 0 &&
      typeof ref.subject === 'string' &&
      ref.subject.length > 0
    );
  }
  if (ref.kind === 'english') return true;
  if (ref.kind === 'english-skill') {
    return typeof ref.skillKey === 'string' && ref.skillKey.length > 0;
  }
  return false;
}

function sanitizeTimeline(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail(400, 'timeline 格式无效。');
  }
  const date = typeof raw.date === 'string' ? raw.date.trim().slice(0, 32) : '';
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const nodes = [];
  const seen = new Set();
  for (const item of rawNodes) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 200) : '';
    if (!id || seen.has(id) || !isValidTimelineRef(item.ref)) continue;
    if (item.parentId !== null && typeof item.parentId !== 'string') continue;
    const minute = Number(item.minuteOfDay);
    const branchOrder = Number(item.branchOrder);
    if (!Number.isFinite(minute) || !Number.isFinite(branchOrder)) continue;
    seen.add(id);
    nodes.push({
      id,
      ref: item.ref,
      parentId: item.parentId === null ? null : item.parentId.slice(0, 200),
      minuteOfDay: Math.max(0, Math.min(1439, Math.round(minute))),
      branchOrder: Math.max(0, Math.round(branchOrder)),
    });
    if (nodes.length >= MAX_TIMELINE_NODES) break;
  }
  return { version: 1, date, nodes };
}

function sanitizeSubjectChecks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail(400, 'subjectChecks 格式无效。');
  }
  const out = {};
  for (const [scopeId, list] of Object.entries(raw)) {
    if (!scopeId || scopeId.length > 128 || !Array.isArray(list)) continue;
    out[scopeId] = Array.from(
      new Set(
        list
          .filter((item) => typeof item === 'string' && item.trim())
          .map((item) => item.trim().slice(0, 128)),
      ),
    ).slice(0, 200);
  }
  return out;
}

function defaultWorkspaceState() {
  return {
    version: 1,
    manualTodos: [],
    timeline: { version: 1, date: '', nodes: [] },
    subjectChecks: {},
    englishCheckedDate: null,
  };
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export class WorkspaceStore {
  #db;
  #ownsDb;
  #closed = false;

  constructor({ db = null, dbPath = ':memory:' } = {}) {
    if (db) {
      this.#db = db;
      this.#ownsDb = false;
    } else {
      if (dbPath !== ':memory:') {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      }
      this.#db = new DatabaseSync(dbPath);
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
      `);
      this.#ownsDb = true;
    }
    this.#initSchema();
  }

  #initSchema() {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS pdf_highlights (
        book_key TEXT PRIMARY KEY,
        items_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pdf_annotations (
        book_key TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'notes',
        encoding TEXT NOT NULL DEFAULT 'json',
        payload_json TEXT,
        binary_blob BLOB,
        base_width INTEGER NOT NULL DEFAULT 595,
        base_height INTEGER NOT NULL DEFAULT 842,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_key, scope)
      );

      CREATE TABLE IF NOT EXISTS workspace_state (
        key TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tool_sessions (
        session_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ts_kind_updated
        ON tool_sessions(kind, updated_at DESC);
    `);
  }

  // ---- PDF Highlights ----

  getBookHighlights(rawBookKey) {
    const bookKey = normalizeBookKey(rawBookKey);
    const row = this.#db
      .prepare(
        'SELECT items_json, revision, updated_at FROM pdf_highlights WHERE book_key = ?',
      )
      .get(bookKey);
    if (!row) {
      return { bookKey, items: [], updatedAt: null, revision: 0 };
    }
    return {
      bookKey,
      items: safeJsonParse(row.items_json, []),
      updatedAt: row.updated_at,
      revision: Number(row.revision || 0),
    };
  }

  saveBookHighlights(rawBookKey, body = {}) {
    const bookKey = normalizeBookKey(rawBookKey || body?.bookKey);
    if (!Array.isArray(body?.items)) {
      throw fail(400, 'items 必须为高亮数组。');
    }
    const items = [];
    for (let i = 0; i < body.items.length; i++) {
      const normalized = normalizeHighlight(body.items[i], i);
      if (normalized) items.push(normalized);
      if (items.length >= MAX_HIGHLIGHTS_PER_BOOK) break;
    }
    const updatedAt =
      typeof body.updatedAt === 'string' &&
      !Number.isNaN(Date.parse(body.updatedAt))
        ? body.updatedAt
        : new Date().toISOString();

    const prev = this.#db
      .prepare('SELECT revision FROM pdf_highlights WHERE book_key = ?')
      .get(bookKey);
    const revision = Number(prev?.revision || 0) + 1;
    this.#db
      .prepare(
        `INSERT INTO pdf_highlights (book_key, items_json, revision, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(book_key) DO UPDATE SET
           items_json = excluded.items_json,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(bookKey, JSON.stringify(items), revision, updatedAt);

    return { ok: true, bookKey, items, updatedAt, revision };
  }

  // ---- PDF Annotations (JSON or compact binary-v1) ----

  getBookAnnotations(rawBookKey, rawScope = 'notes') {
    const bookKey = normalizeBookKey(rawBookKey);
    const scope = rawScope === 'scratchpad' ? 'scratchpad' : 'notes';
    const row = this.#db
      .prepare(
        `SELECT encoding, payload_json, binary_blob, base_width, base_height,
                revision, updated_at
         FROM pdf_annotations
         WHERE book_key = ? AND scope = ?`,
      )
      .get(bookKey, scope);
    if (!row) {
      return {
        bookKey,
        scope,
        encoding: 'json',
        annotations: {},
        baseSize: { w: 595, h: 842 },
        binaryData: null,
        scratchpad: null,
        updatedAt: null,
        revision: 0,
      };
    }
    const baseSize = {
      w: Number(row.base_width || 595),
      h: Number(row.base_height || 842),
    };
    if (row.encoding === 'binary-v1') {
      const binaryData = row.binary_blob
        ? Buffer.from(row.binary_blob).toString('base64url')
        : null;
      return {
        bookKey,
        scope,
        encoding: 'binary-v1',
        annotations: {},
        baseSize,
        binaryData,
        scratchpad: null,
        updatedAt: row.updated_at,
        revision: Number(row.revision || 0),
      };
    }
    const parsed = safeJsonParse(row.payload_json, {});
    return {
      bookKey,
      scope,
      encoding: 'json',
      annotations:
        scope === 'notes' && parsed && typeof parsed.annotations === 'object'
          ? parsed.annotations
          : {},
      baseSize,
      binaryData: null,
      scratchpad: scope === 'scratchpad' ? (parsed?.scratchpad ?? null) : null,
      updatedAt: row.updated_at,
      revision: Number(row.revision || 0),
    };
  }

  saveBookAnnotations(rawBookKey, body = {}, rawScope = null) {
    const bookKey = normalizeBookKey(rawBookKey || body?.bookKey);
    const scope =
      (rawScope || body?.scope) === 'scratchpad' ? 'scratchpad' : 'notes';
    const encoding = body?.encoding === 'binary-v1' ? 'binary-v1' : 'json';
    const baseW = Math.max(
      100,
      Math.min(10000, Math.round(Number(body?.baseSize?.w) || 595)),
    );
    const baseH = Math.max(
      100,
      Math.min(10000, Math.round(Number(body?.baseSize?.h) || 842)),
    );
    const updatedAt = new Date().toISOString();

    let payloadJson = null;
    let binaryBlob = null;

    if (encoding === 'binary-v1') {
      if (typeof body?.binaryData !== 'string' || !body.binaryData.trim()) {
        throw fail(400, 'binary-v1 模式需要提供 binaryData。');
      }
      // Accept both standard base64 and base64url cleanly.
      const normalizedB64 = body.binaryData
        .trim()
        .replace(/-/g, '+')
        .replace(/_/g, '/');
      const buf = Buffer.from(normalizedB64, 'base64');
      if (buf.length > MAX_BINARY_BYTES) {
        throw fail(413, '批注二进制数据超过上限。');
      }
      binaryBlob = buf;
    } else if (scope === 'scratchpad') {
      const scratchpad = body?.scratchpad ?? null;
      if (
        scratchpad !== null &&
        (typeof scratchpad !== 'object' || Array.isArray(scratchpad))
      ) {
        throw fail(400, 'scratchpad 必须为对象或 null。');
      }
      payloadJson = JSON.stringify({ scratchpad });
    } else {
      const annotations = body?.annotations ?? {};
      if (
        !annotations ||
        typeof annotations !== 'object' ||
        Array.isArray(annotations)
      ) {
        throw fail(400, 'annotations 必须为按页码映射的对象。');
      }
      const cleaned = {};
      for (const [pageKey, strokes] of Object.entries(annotations)) {
        const pageNum = Number.parseInt(pageKey, 10);
        if (!Number.isInteger(pageNum) || pageNum < 1) continue;
        if (!Array.isArray(strokes) || strokes.length === 0) continue;
        cleaned[pageNum] = strokes;
      }
      payloadJson = JSON.stringify({ annotations: cleaned });
    }

    const prev = this.#db
      .prepare(
        'SELECT revision FROM pdf_annotations WHERE book_key = ? AND scope = ?',
      )
      .get(bookKey, scope);
    const revision = Number(prev?.revision || 0) + 1;

    this.#db
      .prepare(
        `INSERT INTO pdf_annotations (
           book_key, scope, encoding, payload_json, binary_blob,
           base_width, base_height, revision, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_key, scope) DO UPDATE SET
           encoding = excluded.encoding,
           payload_json = excluded.payload_json,
           binary_blob = excluded.binary_blob,
           base_width = excluded.base_width,
           base_height = excluded.base_height,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(
        bookKey,
        scope,
        encoding,
        payloadJson,
        binaryBlob,
        baseW,
        baseH,
        revision,
        updatedAt,
      );

    return { ok: true, bookKey, scope, encoding, updatedAt, revision };
  }

  // ---- Workspace State (Todos & Timeline) ----

  getWorkspaceState() {
    const row = this.#db
      .prepare(
        'SELECT state_json, revision, updated_at FROM workspace_state WHERE key = ?',
      )
      .get(WORKSPACE_STATE_KEY);
    if (!row) {
      return {
        ...defaultWorkspaceState(),
        updatedAt: null,
        revision: 0,
      };
    }
    const parsed = safeJsonParse(row.state_json, defaultWorkspaceState());
    return {
      version: 1,
      manualTodos: Array.isArray(parsed.manualTodos) ? parsed.manualTodos : [],
      timeline:
        parsed.timeline && typeof parsed.timeline === 'object'
          ? parsed.timeline
          : { version: 1, date: '', nodes: [] },
      subjectChecks:
        parsed.subjectChecks && typeof parsed.subjectChecks === 'object'
          ? parsed.subjectChecks
          : {},
      englishCheckedDate:
        typeof parsed.englishCheckedDate === 'string'
          ? parsed.englishCheckedDate
          : null,
      updatedAt: row.updated_at,
      revision: Number(row.revision || 0),
    };
  }

  saveWorkspaceState(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw fail(400, '工作台状态载荷无效。');
    }
    const current = this.getWorkspaceState();
    if (
      patch.expectedRevision !== undefined &&
      Number(patch.expectedRevision) !== current.revision
    ) {
      throw fail(409, '工作台状态已在其他设备更新，请刷新后重试。', {
        current,
      });
    }

    const next = {
      version: 1,
      manualTodos:
        patch.manualTodos !== undefined
          ? sanitizeManualTodos(patch.manualTodos)
          : current.manualTodos,
      timeline:
        patch.timeline !== undefined
          ? sanitizeTimeline(patch.timeline)
          : current.timeline,
      subjectChecks:
        patch.subjectChecks !== undefined
          ? sanitizeSubjectChecks(patch.subjectChecks)
          : current.subjectChecks,
      englishCheckedDate:
        patch.englishCheckedDate !== undefined
          ? typeof patch.englishCheckedDate === 'string'
            ? patch.englishCheckedDate.trim().slice(0, 32) || null
            : null
          : current.englishCheckedDate,
    };

    const revision = current.revision + 1;
    const updatedAt = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO workspace_state (key, state_json, revision, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           state_json = excluded.state_json,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(WORKSPACE_STATE_KEY, JSON.stringify(next), revision, updatedAt);

    return { ok: true, ...next, updatedAt, revision };
  }

  // ---- Dockable Tool Sessions (Markdown Editor & Ink Scratchpad) ----

  getToolSession(rawSessionId) {
    const sessionId =
      typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
    if (!VALID_SESSION_ID_RE.test(sessionId)) {
      throw fail(400, '无效的 sessionId。');
    }
    const row = this.#db
      .prepare(
        `SELECT session_id, kind, title, payload_json, revision, created_at, updated_at
         FROM tool_sessions
         WHERE session_id = ?`,
      )
      .get(sessionId);
    if (!row) return null;
    return {
      sessionId: row.session_id,
      kind: row.kind,
      title: row.title,
      payload: safeJsonParse(row.payload_json, {}),
      revision: Number(row.revision || 1),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listToolSessions({ kind = '' } = {}) {
    const trimmedKind = typeof kind === 'string' ? kind.trim() : '';
    const rows = trimmedKind
      ? this.#db
          .prepare(
            `SELECT session_id, kind, title, revision, created_at, updated_at
             FROM tool_sessions
             WHERE kind = ?
             ORDER BY updated_at DESC
             LIMIT 100`,
          )
          .all(trimmedKind)
      : this.#db
          .prepare(
            `SELECT session_id, kind, title, revision, created_at, updated_at
             FROM tool_sessions
             ORDER BY updated_at DESC
             LIMIT 100`,
          )
          .all();
    return rows.map((row) => ({
      sessionId: row.session_id,
      kind: row.kind,
      title: row.title,
      revision: Number(row.revision || 1),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  saveToolSession(body = {}, querySessionId = null) {
    const sessionId = String(querySessionId || body?.sessionId || '').trim();
    if (!VALID_SESSION_ID_RE.test(sessionId)) {
      throw fail(400, '无效的 sessionId。');
    }
    const kind =
      typeof body?.kind === 'string' && body.kind.trim()
        ? body.kind.trim().slice(0, 32)
        : 'markdown';
    const title =
      typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if (
      !body ||
      typeof body.payload !== 'object' ||
      body.payload === null ||
      Array.isArray(body.payload)
    ) {
      throw fail(400, '会话 payload 必须为对象。');
    }

    const existing = this.getToolSession(sessionId);
    if (
      body.expectedRevision !== undefined &&
      existing &&
      Number(body.expectedRevision) !== existing.revision
    ) {
      throw fail(409, '会话已在其他窗口更新，请同步最新版本后重试。', {
        session: existing,
      });
    }

    const nowIso = new Date().toISOString();
    const createdAt = existing?.createdAt || nowIso;
    const revision = (existing?.revision || 0) + 1;

    this.#db
      .prepare(
        `INSERT INTO tool_sessions (
           session_id, kind, title, payload_json, revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           kind = excluded.kind,
           title = excluded.title,
           payload_json = excluded.payload_json,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(
        sessionId,
        kind,
        title,
        JSON.stringify(body.payload),
        revision,
        createdAt,
        nowIso,
      );

    return {
      ok: true,
      session: {
        sessionId,
        kind,
        title,
        payload: body.payload,
        revision,
        createdAt,
        updatedAt: nowIso,
      },
    };
  }

  deleteToolSession(rawSessionId) {
    const sessionId =
      typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
    if (!VALID_SESSION_ID_RE.test(sessionId)) {
      throw fail(400, '无效的 sessionId。');
    }
    const info = this.#db
      .prepare('DELETE FROM tool_sessions WHERE session_id = ?')
      .run(sessionId);
    return { ok: true, sessionId, deleted: info.changes > 0 };
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#ownsDb) {
      try {
        this.#db.close();
      } catch {
        // Ignore already-closed database errors.
      }
    }
  }
}
