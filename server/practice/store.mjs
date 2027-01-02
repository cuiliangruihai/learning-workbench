import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileRevision, writeRawJsonAtomic } from './atomic-json.mjs';
import { applyAttempt, editAttempt, setFsrsEnabled } from './progress.mjs';
import { DEFAULT_SETTINGS, sanitizeSettings } from './settings.mjs';

export { DEFAULT_SETTINGS };
export { buildSubjectSummaries } from './summary.mjs';

const SESSION_LIMIT = 100;

export function createEmptyState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    progress: {},
    settings: { ...DEFAULT_SETTINGS },
    sessions: [],
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseState(raw) {
  const state = JSON.parse(raw);
  if (
    state?.version !== 1 ||
    !isRecord(state.progress) ||
    !Object.values(state.progress).every(
      (entry) =>
        Array.isArray(entry?.attempts) && entry.attempts.every(isRecord),
    ) ||
    !isRecord(state.settings) ||
    !Array.isArray(state.sessions) ||
    !state.sessions.every(isRecord)
  ) {
    throw new Error('练习进度文件版本或格式不受支持。');
  }
  return {
    ...state,
    updatedAt: state.updatedAt || new Date().toISOString(),
    settings: sanitizeSettings(state.settings),
  };
}

function mergeReboundProgress(existing, incoming) {
  if (!existing) return incoming;
  const seen = new Set();
  const attempts = [];
  for (const a of [
    ...(incoming.attempts || []),
    ...(existing.attempts || []),
  ]) {
    if (a?.id && seen.has(a.id)) continue;
    if (a?.id) seen.add(a.id);
    attempts.push(a);
  }
  attempts.sort(
    (a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0),
  );
  const pickFsrs = () => {
    if (!existing.fsrs) return incoming.fsrs;
    if (!incoming.fsrs) return existing.fsrs;
    const eReps = existing.fsrs.reps || 0;
    const iReps = incoming.fsrs.reps || 0;
    if (iReps !== eReps) return iReps > eReps ? incoming.fsrs : existing.fsrs;
    return Date.parse(incoming.fsrs.lastReview || 0) >=
      Date.parse(existing.fsrs.lastReview || 0)
      ? incoming.fsrs
      : existing.fsrs;
  };
  return {
    ...incoming,
    ...existing,
    attempts: attempts.slice(-40),
    starred: Boolean(existing.starred || incoming.starred) || undefined,
    mistakeActive:
      existing.mistakeActive !== undefined
        ? existing.mistakeActive
        : incoming.mistakeActive,
    draftText: existing.draftText ?? incoming.draftText,
    draftSketch: existing.draftSketch ?? incoming.draftSketch,
    fsrs: pickFsrs(),
  };
}

export class PracticeStore {
  #snapshot;
  #eventStore;
  #eventSource;
  #syncedRevision = null;

  constructor(
    vaultDir,
    customStatePath,
    initialFactory = createEmptyState,
    options = {},
  ) {
    this.statePath =
      customStatePath || path.join(vaultDir, '.myworld', 'practice-state.json');
    this.factory = initialFactory;
    this.ensuredDirs = new Set();
    this.#eventStore = options.eventStore || null;
    this.#eventSource = options.source || 'vault';
  }

  #syncEvents(snapshot) {
    if (!this.#eventStore) return;
    const revKey = snapshot.revision ?? 'empty';
    if (this.#syncedRevision === revKey) return;
    this.#eventStore.syncFromJsonState(this.#eventSource, snapshot.state);
    this.#syncedRevision = revKey;
  }

  #read() {
    try {
      const revision = fileRevision(this.statePath);
      if (revision === this.#snapshot?.revision) return this.#snapshot;
      // A disappearing synced file is not a new library.
      if (revision === null && this.#snapshot) {
        throw new Error('原练习进度文件已不在目录中。');
      }
      const state =
        revision === null
          ? this.factory()
          : parseState(fs.readFileSync(this.statePath, 'utf8'));
      this.#snapshot = { state, revision };
      this.#syncEvents(this.#snapshot);
      return this.#snapshot;
    } catch (cause) {
      throw Object.assign(
        new Error(
          `无法读取练习进度。请检查或恢复 ${path.basename(this.statePath)} 后重试。`,
          { cause },
        ),
        { status: 503 },
      );
    }
  }

  #commit(snapshot, next) {
    const state = { ...next, updatedAt: new Date().toISOString() };
    const revision = writeRawJsonAtomic(
      this.statePath,
      JSON.stringify(state, null, 2),
      this.ensuredDirs,
      snapshot.revision,
    );
    this.#snapshot = { state, revision };
    this.#syncedRevision = revision;
    return state;
  }

  getState() {
    return this.#read().state;
  }

  getAllAttempts(questionId = null) {
    const snapshot = this.#read();
    if (this.#eventStore) {
      return this.#eventStore.getAttempts(this.#eventSource, questionId);
    }
    const { progress } = snapshot.state;
    if (questionId) {
      return (progress[questionId]?.attempts || []).map((a) => ({
        ...a,
        questionId,
      }));
    }
    const out = [];
    for (const [qid, entry] of Object.entries(progress)) {
      for (const a of entry.attempts || []) out.push({ ...a, questionId: qid });
    }
    return out;
  }

  getAllSessions(options = {}) {
    const snapshot = this.#read();
    if (this.#eventStore) {
      return this.#eventStore.getSessions(this.#eventSource, options);
    }
    return snapshot.state.sessions;
  }

  resetState() {
    const snapshot = this.#read();
    const state = this.#commit(snapshot, this.factory());
    if (this.#eventStore) {
      this.#eventStore.clearSource(this.#eventSource);
      this.#eventStore.syncFromJsonState(this.#eventSource, state);
    }
    return state;
  }

  #readProgress(questionId) {
    if (
      typeof questionId !== 'string' ||
      !questionId ||
      questionId === '__proto__' ||
      questionId === 'constructor' ||
      questionId === 'prototype'
    ) {
      throw Object.assign(new Error('无效的题目 ID。'), { status: 400 });
    }
    const snapshot = this.#read();
    const { progress } = snapshot.state;
    const current = Object.hasOwn(progress, questionId)
      ? progress[questionId]
      : { attempts: [] };
    return { snapshot, current };
  }

  ensureProgress(questionId) {
    return { ...this.#readProgress(questionId).current };
  }

  #updateProgress(questionId, update, onCommitted) {
    // Derive the change and check the write against the same file revision.
    const { snapshot, current } = this.#readProgress(questionId);
    const { state } = snapshot;
    const next = update(current, state.settings);
    if (next === current) return { ...current };

    this.#commit(snapshot, {
      ...state,
      progress: { ...state.progress, [questionId]: next },
    });
    if (onCommitted) onCommitted(next);
    return next;
  }

  recordAttempt(input) {
    const now = new Date();
    const attemptId = `att_${crypto.randomBytes(6).toString('hex')}`;
    return this.#updateProgress(
      input.questionId,
      (progress, settings) =>
        applyAttempt(progress, input, {
          id: attemptId,
          now,
          autoEnqueueMistakes: settings.autoEnqueueMistakes,
        }),
      (next) => {
        if (!this.#eventStore) return;
        const attempt = next.attempts.find((a) => a.id === attemptId);
        if (attempt) {
          this.#eventStore.recordAttemptEvent(
            this.#eventSource,
            input.questionId,
            attempt,
            {
              fsrsRating: input.fsrsRating,
              fsrs: next.fsrs ?? null,
            },
          );
        }
      },
    );
  }

  saveDraft(questionId, draftText, draftSketch) {
    return this.#updateProgress(questionId, (progress) => {
      const next = { ...progress };
      if (draftText !== undefined) next.draftText = draftText;
      if (draftSketch !== undefined) next.draftSketch = draftSketch;
      return next;
    });
  }

  toggleFsrs(questionId, enabled, defaultInFsrs = false) {
    return this.#updateProgress(
      questionId,
      (progress) =>
        setFsrsEnabled(progress, enabled, defaultInFsrs, new Date()),
      (next) => {
        this.#eventStore?.recordStateChangeEvent(
          this.#eventSource,
          'fsrs_toggle',
          questionId,
          { enabled: Boolean(enabled), fsrs: next.fsrs ?? null },
        );
      },
    );
  }

  toggleStar(questionId, starred) {
    return this.#updateProgress(questionId, (progress) => ({
      ...progress,
      starred,
    }));
  }

  resolveMistake(questionId, resolved) {
    return this.#updateProgress(
      questionId,
      (progress) => ({
        ...progress,
        mistakeActive: !resolved,
      }),
      () => {
        this.#eventStore?.recordStateChangeEvent(
          this.#eventSource,
          'mistake_resolve',
          questionId,
          { resolved: Boolean(resolved) },
        );
      },
    );
  }

  updateAttemptMeta(questionId, attemptId, patch) {
    return this.#updateProgress(
      questionId,
      (progress) => editAttempt(progress, attemptId, patch),
      () => {
        this.#eventStore?.recordAttemptEditEvent(
          this.#eventSource,
          questionId,
          attemptId,
          patch,
        );
      },
    );
  }

  updateSettings(patch) {
    const snapshot = this.#read();
    const settings = sanitizeSettings(patch, snapshot.state.settings);
    this.#commit(snapshot, { ...snapshot.state, settings });
    return settings;
  }

  recordSession(summary) {
    const entry = {
      ...summary,
      id: `sess_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
    };
    const snapshot = this.#read();
    const sessions = [
      entry,
      ...snapshot.state.sessions.slice(0, SESSION_LIMIT - 1),
    ];
    this.#commit(snapshot, { ...snapshot.state, sessions });
    this.#eventStore?.recordSessionEvent(this.#eventSource, entry);
    return entry;
  }

  rebindQuestionIds(rebindings) {
    if (!Array.isArray(rebindings) || rebindings.length === 0) return 0;
    const snapshot = this.#read();
    const progress = { ...snapshot.state.progress };
    let moved = 0;
    for (const { oldId, canonicalId } of rebindings) {
      if (!oldId || !canonicalId || oldId === canonicalId) continue;
      if (!Object.hasOwn(progress, oldId)) continue;
      const incoming = progress[oldId];
      progress[canonicalId] = mergeReboundProgress(
        Object.hasOwn(progress, canonicalId) ? progress[canonicalId] : null,
        incoming,
      );
      delete progress[oldId];
      moved++;
    }
    if (moved > 0) {
      this.#commit(snapshot, { ...snapshot.state, progress });
    }
    return moved;
  }
}
