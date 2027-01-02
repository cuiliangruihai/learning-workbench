import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  computeQuestionFingerprint,
  normalizeFingerprintText,
  stemSimilarity,
} from './adapters/types.mjs';
import { isFsrsDue } from './fsrs.mjs';

const REPO_ROOT = path.resolve(
  fileURLToPath(new URL('../../', import.meta.url)),
);
const DEFAULT_DB_PATH = path.join(REPO_ROOT, 'work', 'workbench.sqlite');
const DEFAULT_MOCK_STATE_PATH = path.join(
  REPO_ROOT,
  'work',
  'practice-mock-state.json',
);

const CJK_RE = /([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF])/g;

function isInsideTmpdir(targetPath) {
  if (!targetPath) return false;
  try {
    const tmp = fs.realpathSync(os.tmpdir());
    const resolved = path.resolve(targetPath);
    const rel = path.relative(tmp, resolved);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    const tmp = path.resolve(os.tmpdir());
    const rel = path.relative(tmp, path.resolve(targetPath));
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  }
}

export function resolveWorkbenchDbPath(options = {}) {
  if (options.dbPath) return options.dbPath;
  if (process.env.WORKBENCH_DB_PATH) return process.env.WORKBENCH_DB_PATH;
  if (options.statePath) {
    return `${options.statePath.replace(/\.json$/i, '')}.sqlite`;
  }
  if (
    options.mockStatePath &&
    path.resolve(options.mockStatePath) !==
      path.resolve(DEFAULT_MOCK_STATE_PATH)
  ) {
    return path.join(path.dirname(options.mockStatePath), 'workbench.sqlite');
  }
  if (options.vaultDir && isInsideTmpdir(options.vaultDir)) {
    return path.join(options.vaultDir, '.myworld', 'workbench.sqlite');
  }
  return DEFAULT_DB_PATH;
}

export function tokenizeForFts(text = '') {
  return String(text || '')
    .normalize('NFKC')
    .replace(CJK_RE, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildFtsMatchQuery(rawQuery = '') {
  const cleaned = String(rawQuery || '')
    .normalize('NFKC')
    .replace(/["'()*^:[\]{}|~\\<>]/g, ' ')
    .trim();
  if (!cleaned) return '';

  const parts = cleaned.split(/\s+/).filter(Boolean);
  const clauses = [];
  for (const part of parts) {
    if (CJK_RE.test(part)) {
      CJK_RE.lastIndex = 0;
      const tokens = tokenizeForFts(part).split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        clauses.push(`"${tokens[0]}"`);
      } else if (tokens.length > 1) {
        clauses.push(`"${tokens.join(' ')}"`);
      }
    } else {
      const safe = part.replace(/[^\p{L}\p{N}_-]+/gu, '');
      if (safe) clauses.push(`"${safe}"*`);
    }
  }
  return clauses.join(' AND ');
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export class WorkbenchEventStore {
  #db;
  #closed = false;

  constructor(dbPath = DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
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
    this.#initSchema();
  }

  get db() {
    return this.#db;
  }

  #initSchema() {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS learning_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        question_id TEXT,
        occurred_at TEXT NOT NULL,
        mode TEXT,
        outcome TEXT,
        fsrs_rating INTEGER,
        used_hint INTEGER,
        duration_ms INTEGER,
        mistake_reasons_json TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_le_source_q
        ON learning_events(source, question_id, occurred_at);
      CREATE INDEX IF NOT EXISTS idx_le_source_type
        ON learning_events(source, event_type, occurred_at);

      CREATE TABLE IF NOT EXISTS question_index (
        source TEXT NOT NULL,
        question_id TEXT NOT NULL,
        source_path TEXT NOT NULL,
        subject TEXT NOT NULL,
        deck TEXT NOT NULL,
        kind TEXT NOT NULL,
        stem TEXT NOT NULL,
        correct_answer TEXT NOT NULL,
        knowledge_links_json TEXT NOT NULL,
        content_fingerprint TEXT NOT NULL,
        stem_norm TEXT NOT NULL,
        answer_norm TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (source, question_id)
      );
      CREATE INDEX IF NOT EXISTS idx_qi_source_fp
        ON question_index(source, content_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_qi_source_subject
        ON question_index(source, subject);

      CREATE VIRTUAL TABLE IF NOT EXISTS question_fts USING fts5(
        source UNINDEXED,
        question_id UNINDEXED,
        subject,
        deck,
        stem,
        answer,
        knowledge_links,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS question_aliases (
        source TEXT NOT NULL,
        old_id TEXT NOT NULL,
        canonical_id TEXT NOT NULL,
        content_fingerprint TEXT NOT NULL,
        source_path TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (source, old_id)
      );
      CREATE INDEX IF NOT EXISTS idx_qa_source_fp
        ON question_aliases(source, content_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_qa_source_canonical
        ON question_aliases(source, canonical_id);
    `);
  }

  #runInTx(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error if transaction already closed.
      }
      throw error;
    }
  }

  appendEvent({
    eventId,
    source = 'vault',
    eventType,
    questionId = null,
    occurredAt = new Date().toISOString(),
    mode = null,
    outcome = null,
    fsrsRating = null,
    usedHint = null,
    durationMs = null,
    mistakeReasons = null,
    payload = {},
  }) {
    const id = eventId || `ev_${crypto.randomBytes(8).toString('hex')}`;
    const stmt = this.#db.prepare(`
      INSERT OR IGNORE INTO learning_events (
        event_id, source, event_type, question_id, occurred_at,
        mode, outcome, fsrs_rating, used_hint, duration_ms,
        mistake_reasons_json, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      id,
      source,
      eventType,
      questionId,
      occurredAt,
      mode,
      outcome,
      Number.isInteger(fsrsRating) ? fsrsRating : null,
      typeof usedHint === 'boolean' ? (usedHint ? 1 : 0) : null,
      Number.isFinite(durationMs) ? Math.round(durationMs) : null,
      Array.isArray(mistakeReasons) && mistakeReasons.length
        ? JSON.stringify(mistakeReasons)
        : null,
      JSON.stringify(payload ?? {}),
    );
    return { eventId: id, inserted: info.changes > 0 };
  }

  recordAttemptEvent(source, questionId, attempt, extra = {}) {
    const fsrsRating =
      extra.fsrsRating ??
      attempt.fsrsRating ??
      (attempt.mode === 'fsrs'
        ? attempt.outcome === 'correct'
          ? 3
          : attempt.outcome === 'partial'
            ? 2
            : 1
        : null);
    return this.appendEvent({
      eventId: `attempt:${source}:${questionId}:${attempt.id}`,
      source,
      eventType: 'attempt',
      questionId,
      occurredAt: attempt.timestamp || new Date().toISOString(),
      mode: attempt.mode || null,
      outcome: attempt.outcome || null,
      fsrsRating,
      usedHint: attempt.usedHint ?? null,
      durationMs: attempt.durationMs ?? null,
      mistakeReasons: attempt.mistakeReasons ?? null,
      payload: {
        attempt,
        fsrs: extra.fsrs ?? null,
      },
    });
  }

  recordAttemptEditEvent(
    source,
    questionId,
    attemptId,
    patch,
    occurredAt = new Date().toISOString(),
  ) {
    return this.appendEvent({
      eventId: `attempt_edit:${source}:${questionId}:${attemptId}:${crypto.randomBytes(6).toString('hex')}`,
      source,
      eventType: 'attempt_edit',
      questionId,
      occurredAt,
      outcome: patch.outcome ?? null,
      mistakeReasons: patch.mistakeReasons ?? null,
      payload: {
        attemptId,
        patch,
      },
    });
  }

  recordSessionEvent(source, session) {
    return this.appendEvent({
      eventId: `session:${source}:${session.id}`,
      source,
      eventType: 'session',
      questionId: null,
      occurredAt: session.timestamp || new Date().toISOString(),
      mode: session.mode || null,
      durationMs: session.durationMs ?? null,
      payload: { session },
    });
  }

  recordStateChangeEvent(
    source,
    eventType,
    questionId,
    payload = {},
    occurredAt = new Date().toISOString(),
  ) {
    return this.appendEvent({
      eventId: `${eventType}:${source}:${questionId || 'global'}:${crypto.randomBytes(6).toString('hex')}`,
      source,
      eventType,
      questionId,
      occurredAt,
      payload,
    });
  }

  syncFromJsonState(source, state) {
    if (!state || typeof state !== 'object') return { inserted: 0 };
    let inserted = 0;
    this.#runInTx(() => {
      const progress = state.progress || {};
      for (const [questionId, entry] of Object.entries(progress)) {
        if (!Array.isArray(entry?.attempts)) continue;
        for (const attempt of entry.attempts) {
          if (!attempt?.id) continue;
          const res = this.recordAttemptEvent(source, questionId, attempt);
          if (res.inserted) inserted++;
        }
      }
      if (Array.isArray(state.sessions)) {
        for (const session of state.sessions) {
          if (!session?.id) continue;
          const res = this.recordSessionEvent(source, session);
          if (res.inserted) inserted++;
        }
      }
    });
    return { inserted };
  }

  getAttempts(source, questionId = null) {
    const attemptRows = questionId
      ? this.#db
          .prepare(
            `SELECT seq, question_id, occurred_at, mode, outcome, fsrs_rating,
                    used_hint, duration_ms, mistake_reasons_json, payload_json
             FROM learning_events
             WHERE source = ? AND event_type = 'attempt' AND question_id = ?
             ORDER BY occurred_at ASC, seq ASC`,
          )
          .all(source, questionId)
      : this.#db
          .prepare(
            `SELECT seq, question_id, occurred_at, mode, outcome, fsrs_rating,
                    used_hint, duration_ms, mistake_reasons_json, payload_json
             FROM learning_events
             WHERE source = ? AND event_type = 'attempt'
             ORDER BY occurred_at ASC, seq ASC`,
          )
          .all(source);

    const editRows = questionId
      ? this.#db
          .prepare(
            `SELECT question_id, payload_json
             FROM learning_events
             WHERE source = ? AND event_type = 'attempt_edit' AND question_id = ?
             ORDER BY seq ASC`,
          )
          .all(source, questionId)
      : this.#db
          .prepare(
            `SELECT question_id, payload_json
             FROM learning_events
             WHERE source = ? AND event_type = 'attempt_edit'
             ORDER BY seq ASC`,
          )
          .all(source);

    const editsByKey = new Map();
    for (const row of editRows) {
      const data = safeJsonParse(row.payload_json, null);
      if (!data?.attemptId || !data.patch) continue;
      const key = `${row.question_id}::${data.attemptId}`;
      const list = editsByKey.get(key) ?? [];
      list.push(data.patch);
      editsByKey.set(key, list);
    }

    return attemptRows.map((row) => {
      const payload = safeJsonParse(row.payload_json, {});
      const base = payload.attempt ? { ...payload.attempt } : {};
      const attempt = {
        ...base,
        id: base.id || `ev_${row.seq}`,
        questionId: row.question_id,
        timestamp: base.timestamp || row.occurred_at,
        mode: base.mode ?? row.mode ?? 'drill',
        outcome: base.outcome ?? row.outcome ?? 'wrong',
        fsrsRating: row.fsrs_rating ?? base.fsrsRating ?? undefined,
        usedHint:
          base.usedHint ??
          (row.used_hint === null ? undefined : row.used_hint === 1),
        durationMs: base.durationMs ?? row.duration_ms ?? undefined,
        mistakeReasons:
          base.mistakeReasons ??
          safeJsonParse(row.mistake_reasons_json, undefined),
      };
      const edits = editsByKey.get(`${row.question_id}::${attempt.id}`);
      if (edits) {
        for (const patch of edits) {
          if (patch.outcome !== undefined) attempt.outcome = patch.outcome;
          if (patch.mistakeReasons !== undefined) {
            attempt.mistakeReasons = patch.mistakeReasons.length
              ? patch.mistakeReasons
              : undefined;
          }
          if (patch.note !== undefined) {
            attempt.note =
              typeof patch.note === 'string' && patch.note.trim()
                ? patch.note.trim()
                : undefined;
          }
        }
      }
      return attempt;
    });
  }

  getSessions(source, { limit = 0, offset = 0 } = {}) {
    const rows =
      limit > 0
        ? this.#db
            .prepare(
              `SELECT occurred_at, payload_json
               FROM learning_events
               WHERE source = ? AND event_type = 'session'
               ORDER BY occurred_at DESC, seq DESC
               LIMIT ? OFFSET ?`,
            )
            .all(source, limit, offset)
        : this.#db
            .prepare(
              `SELECT occurred_at, payload_json
               FROM learning_events
               WHERE source = ? AND event_type = 'session'
               ORDER BY occurred_at DESC, seq DESC`,
            )
            .all(source);
    return rows.map((row) => {
      const payload = safeJsonParse(row.payload_json, {});
      return payload.session || { timestamp: row.occurred_at };
    });
  }

  getEvents(
    source,
    { eventType = null, questionId = null, limit = 500, offset = 0 } = {},
  ) {
    const clauses = ['source = ?'];
    const params = [source];
    if (eventType) {
      clauses.push('event_type = ?');
      params.push(eventType);
    }
    if (questionId) {
      clauses.push('question_id = ?');
      params.push(questionId);
    }
    params.push(limit, offset);
    const rows = this.#db
      .prepare(
        `SELECT seq, event_id, source, event_type, question_id, occurred_at,
                mode, outcome, fsrs_rating, used_hint, duration_ms,
                mistake_reasons_json, payload_json
         FROM learning_events
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params);
    return rows.map((row) => ({
      seq: row.seq,
      eventId: row.event_id,
      source: row.source,
      eventType: row.event_type,
      questionId: row.question_id,
      occurredAt: row.occurred_at,
      mode: row.mode,
      outcome: row.outcome,
      fsrsRating: row.fsrs_rating,
      usedHint: row.used_hint === null ? null : row.used_hint === 1,
      durationMs: row.duration_ms,
      mistakeReasons: safeJsonParse(row.mistake_reasons_json, null),
      payload: safeJsonParse(row.payload_json, {}),
    }));
  }

  countEvents(source, eventType = null) {
    if (eventType) {
      const row = this.#db
        .prepare(
          'SELECT COUNT(*) AS count FROM learning_events WHERE source = ? AND event_type = ?',
        )
        .get(source, eventType);
      return Number(row?.count || 0);
    }
    const row = this.#db
      .prepare('SELECT COUNT(*) AS count FROM learning_events WHERE source = ?')
      .get(source);
    return Number(row?.count || 0);
  }

  clearSource(source) {
    this.#runInTx(() => {
      this.#db
        .prepare('DELETE FROM learning_events WHERE source = ?')
        .run(source);
      this.#db
        .prepare('DELETE FROM question_index WHERE source = ?')
        .run(source);
      this.#db.prepare('DELETE FROM question_fts WHERE source = ?').run(source);
      this.#db
        .prepare('DELETE FROM question_aliases WHERE source = ?')
        .run(source);
    });
  }

  resolveCanonicalId(source, questionId) {
    if (!questionId) return questionId;
    const row = this.#db
      .prepare(
        'SELECT canonical_id FROM question_aliases WHERE source = ? AND old_id = ?',
      )
      .get(source, questionId);
    return row ? row.canonical_id : questionId;
  }

  getAliases(source) {
    return this.#db
      .prepare(
        `SELECT old_id AS oldId, canonical_id AS canonicalId,
                content_fingerprint AS contentFingerprint,
                source_path AS sourcePath, updated_at AS updatedAt
         FROM question_aliases
         WHERE source = ?
         ORDER BY updated_at DESC, old_id ASC`,
      )
      .all(source);
  }

  syncQuestionCatalog(source, questions, progressMap = null) {
    const nowIso = new Date().toISOString();
    const list = Array.isArray(questions) ? questions : [];
    const prepared = list.map((q) => {
      const fp = q.contentFingerprint || computeQuestionFingerprint(q);
      return {
        q,
        fp,
        stemNorm: normalizeFingerprintText(q.stem || ''),
        answerNorm: normalizeFingerprintText(q.correctAnswer || ''),
      };
    });

    const newIds = new Set(prepared.map((item) => item.q.id));
    const rebindings = [];

    this.#runInTx(() => {
      const previousRows = this.#db
        .prepare(
          `SELECT question_id, source_path, kind, stem, correct_answer,
                  content_fingerprint, stem_norm, answer_norm
           FROM question_index
           WHERE source = ?`,
        )
        .all(source);

      const previousById = new Map(
        previousRows.map((row) => [row.question_id, row]),
      );

      // Candidates that disappeared from the catalog (renamed file or edited stem).
      const missingOld = previousRows.filter(
        (row) => !newIds.has(row.question_id),
      );
      // Newly appeared IDs that were not in the previous index.
      const unmatchedNew = prepared.filter(
        (item) => !previousById.has(item.q.id),
      );

      const claimedNew = new Set();
      const matchedOld = new Set();

      // Pass 1: exact content_fingerprint match (file rename/move or tag edit).
      const newByFp = new Map();
      for (const item of unmatchedNew) {
        const bucket = newByFp.get(item.fp) ?? [];
        bucket.push(item);
        newByFp.set(item.fp, bucket);
      }

      for (const oldRow of missingOld) {
        const bucket = newByFp.get(oldRow.content_fingerprint);
        if (!bucket) continue;
        const candidate = bucket.find((item) => !claimedNew.has(item.q.id));
        if (!candidate) continue;
        claimedNew.add(candidate.q.id);
        matchedOld.add(oldRow.question_id);
        rebindings.push({
          oldId: oldRow.question_id,
          canonicalId: candidate.q.id,
          reason: 'fingerprint',
          contentFingerprint: candidate.fp,
          sourcePath: candidate.q.sourcePath,
        });
      }

      // Pass 2: minor stem edit match (same kind + same file or same answer, similarity >= 0.65).
      const remainingOld = missingOld.filter(
        (row) => !matchedOld.has(row.question_id),
      );
      const remainingNew = unmatchedNew.filter(
        (item) => !claimedNew.has(item.q.id),
      );

      const scoredPairs = [];
      for (const oldRow of remainingOld) {
        for (const item of remainingNew) {
          if (oldRow.kind !== item.q.kind) continue;
          const sameFile = oldRow.source_path === item.q.sourcePath;
          const sameAnswer =
            Boolean(oldRow.answer_norm) &&
            oldRow.answer_norm === item.answerNorm;
          if (!sameFile && !sameAnswer) continue;
          const sim = stemSimilarity(oldRow.stem, item.q.stem);
          if (sim >= 0.65) {
            scoredPairs.push({
              oldRow,
              item,
              score: sim + (sameFile ? 0.05 : 0) + (sameAnswer ? 0.05 : 0),
            });
          }
        }
      }
      scoredPairs.sort((a, b) => b.score - a.score);
      for (const { oldRow, item } of scoredPairs) {
        if (matchedOld.has(oldRow.question_id) || claimedNew.has(item.q.id)) {
          continue;
        }
        matchedOld.add(oldRow.question_id);
        claimedNew.add(item.q.id);
        rebindings.push({
          oldId: oldRow.question_id,
          canonicalId: item.q.id,
          reason: 'stem_similarity',
          contentFingerprint: item.fp,
          sourcePath: item.q.sourcePath,
        });
      }

      // Also check existing aliases in case progressMap still carries an older aliased ID.
      if (progressMap && typeof progressMap === 'object') {
        const upsertAlias = this.#db.prepare(`
          INSERT INTO question_aliases (
            source, old_id, canonical_id, content_fingerprint, source_path, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(source, old_id) DO UPDATE SET
            canonical_id = excluded.canonical_id,
            content_fingerprint = excluded.content_fingerprint,
            source_path = excluded.source_path,
            updated_at = excluded.updated_at
        `);
        const updateChain = this.#db.prepare(`
          UPDATE question_aliases
          SET canonical_id = ?, updated_at = ?
          WHERE source = ? AND canonical_id = ?
        `);
        const rebindEvents = this.#db.prepare(`
          UPDATE learning_events
          SET question_id = ?
          WHERE source = ? AND question_id = ?
        `);

        for (const r of rebindings) {
          upsertAlias.run(
            source,
            r.oldId,
            r.canonicalId,
            r.contentFingerprint,
            r.sourcePath,
            nowIso,
          );
          updateChain.run(r.canonicalId, nowIso, source, r.oldId);
          rebindEvents.run(r.canonicalId, source, r.oldId);
        }

        // Check if progressMap has any orphaned keys that match a stored alias.
        const reboundOldSet = new Set(rebindings.map((r) => r.oldId));
        for (const key of Object.keys(progressMap)) {
          if (newIds.has(key) || reboundOldSet.has(key)) continue;
          const mapped = this.resolveCanonicalId(source, key);
          if (mapped && mapped !== key && newIds.has(mapped)) {
            const target = prepared.find((p) => p.q.id === mapped);
            rebindings.push({
              oldId: key,
              canonicalId: mapped,
              reason: 'stored_alias',
              contentFingerprint: target?.fp || '',
              sourcePath: target?.q.sourcePath || '',
            });
            rebindEvents.run(mapped, source, key);
          }
        }
      } else if (rebindings.length > 0) {
        const upsertAlias = this.#db.prepare(`
          INSERT INTO question_aliases (
            source, old_id, canonical_id, content_fingerprint, source_path, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(source, old_id) DO UPDATE SET
            canonical_id = excluded.canonical_id,
            content_fingerprint = excluded.content_fingerprint,
            source_path = excluded.source_path,
            updated_at = excluded.updated_at
        `);
        const updateChain = this.#db.prepare(`
          UPDATE question_aliases
          SET canonical_id = ?, updated_at = ?
          WHERE source = ? AND canonical_id = ?
        `);
        const rebindEvents = this.#db.prepare(`
          UPDATE learning_events
          SET question_id = ?
          WHERE source = ? AND question_id = ?
        `);
        for (const r of rebindings) {
          upsertAlias.run(
            source,
            r.oldId,
            r.canonicalId,
            r.contentFingerprint,
            r.sourcePath,
            nowIso,
          );
          updateChain.run(r.canonicalId, nowIso, source, r.oldId);
          rebindEvents.run(r.canonicalId, source, r.oldId);
        }
      }

      // Refresh question_index & question_fts cleanly for this source.
      this.#db
        .prepare('DELETE FROM question_index WHERE source = ?')
        .run(source);
      this.#db.prepare('DELETE FROM question_fts WHERE source = ?').run(source);

      const insertIndex = this.#db.prepare(`
        INSERT INTO question_index (
          source, question_id, source_path, subject, deck, kind,
          stem, correct_answer, knowledge_links_json,
          content_fingerprint, stem_norm, answer_norm, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertFts = this.#db.prepare(`
        INSERT INTO question_fts (
          source, question_id, subject, deck, stem, answer, knowledge_links
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      for (const { q, fp, stemNorm, answerNorm } of prepared) {
        const links = Array.isArray(q.knowledgeLinks) ? q.knowledgeLinks : [];
        insertIndex.run(
          source,
          q.id,
          q.sourcePath || '',
          q.subject || '',
          q.deck || '',
          q.kind || 'qa',
          q.stem || '',
          q.correctAnswer || '',
          JSON.stringify(links),
          fp,
          stemNorm,
          answerNorm,
          nowIso,
        );
        insertFts.run(
          source,
          q.id,
          tokenizeForFts(q.subject || ''),
          tokenizeForFts(q.deck || ''),
          tokenizeForFts(q.stem || ''),
          tokenizeForFts(q.correctAnswer || ''),
          tokenizeForFts(links.join(' ')),
        );
      }
    });

    return { indexed: prepared.length, rebindings };
  }

  searchQuestions({
    source = 'vault',
    query = '',
    subject = '',
    scope = 'all',
    limit = 20,
    offset = 0,
    progressMap = {},
    nowMs = Date.now(),
  } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const trimmedQuery = String(query || '').trim();
    const trimmedSubject = String(subject || '').trim();
    const ftsExpr = buildFtsMatchQuery(trimmedQuery);

    let rows;
    if (ftsExpr) {
      const subjectClause = trimmedSubject ? 'AND qi.subject = ?' : '';
      const params = [source, ftsExpr];
      if (trimmedSubject) params.push(trimmedSubject);
      rows = this.#db
        .prepare(
          `SELECT qi.question_id, qi.source_path, qi.subject, qi.deck, qi.kind,
                  qi.stem, qi.knowledge_links_json, bm25(question_fts) AS rank
           FROM question_fts
           JOIN question_index qi
             ON qi.source = question_fts.source
            AND qi.question_id = question_fts.question_id
           WHERE question_fts.source = ?
             AND question_fts MATCH ?
             ${subjectClause}
           ORDER BY rank ASC, qi.source_path ASC, qi.question_id ASC`,
        )
        .all(...params);
    } else if (trimmedQuery) {
      // Query consisted only of symbols stripped by FTS sanitization.
      rows = [];
    } else {
      const subjectClause = trimmedSubject ? 'AND subject = ?' : '';
      const params = [source];
      if (trimmedSubject) params.push(trimmedSubject);
      rows = this.#db
        .prepare(
          `SELECT question_id, source_path, subject, deck, kind,
                  stem, knowledge_links_json, 0 AS rank
           FROM question_index
           WHERE source = ? ${subjectClause}
           ORDER BY source_path ASC, question_id ASC`,
        )
        .all(...params);
    }

    const filtered = [];
    for (const row of rows) {
      const progress = Object.hasOwn(progressMap, row.question_id)
        ? progressMap[row.question_id]
        : undefined;
      const attempted = Boolean(progress?.attempts?.length);
      const mistakeActive = Boolean(progress?.mistakeActive);
      const starred = Boolean(progress?.starred);
      const dueFsrs = isFsrsDue(progress?.fsrs, nowMs);

      if (scope === 'mistakes' && !mistakeActive) continue;
      if (scope === 'unattempted' && attempted) continue;
      if (scope === 'due' && !dueFsrs) continue;
      if (scope === 'starred' && !starred) continue;

      filtered.push({
        id: row.question_id,
        sourcePath: row.source_path,
        subject: row.subject,
        deck: row.deck,
        kind: row.kind,
        stem: row.stem,
        knowledgeLinks: safeJsonParse(row.knowledge_links_json, []),
        attempted,
        mistakeActive,
        starred,
        dueFsrs,
        rank: Number(row.rank || 0),
      });
    }

    const total = filtered.length;
    const items = filtered.slice(safeOffset, safeOffset + safeLimit);
    const nextOffset =
      safeOffset + safeLimit < total ? safeOffset + safeLimit : null;
    return {
      source,
      query: trimmedQuery,
      items,
      total,
      limit: safeLimit,
      offset: safeOffset,
      nextOffset,
    };
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#db.close();
    } catch {
      // Ignore already-closed database errors.
    }
  }
}
