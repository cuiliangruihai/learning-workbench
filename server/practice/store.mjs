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

export class PracticeStore {
  #snapshot;

  constructor(vaultDir, customStatePath, initialFactory = createEmptyState) {
    this.statePath =
      customStatePath || path.join(vaultDir, '.myworld', 'practice-state.json');
    this.factory = initialFactory;
    this.ensuredDirs = new Set();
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
    return state;
  }

  getState() {
    return this.#read().state;
  }

  resetState() {
    const snapshot = this.#read();
    return this.#commit(snapshot, this.factory());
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

  #updateProgress(questionId, update) {
    // Derive the change and check the write against the same file revision.
    const { snapshot, current } = this.#readProgress(questionId);
    const { state } = snapshot;
    const next = update(current, state.settings);
    if (next === current) return { ...current };

    this.#commit(snapshot, {
      ...state,
      progress: { ...state.progress, [questionId]: next },
    });
    return next;
  }

  recordAttempt(input) {
    const now = new Date();
    return this.#updateProgress(input.questionId, (progress, settings) =>
      applyAttempt(progress, input, {
        id: `att_${crypto.randomBytes(6).toString('hex')}`,
        now,
        autoEnqueueMistakes: settings.autoEnqueueMistakes,
      }),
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
    return this.#updateProgress(questionId, (progress) =>
      setFsrsEnabled(progress, enabled, defaultInFsrs, new Date()),
    );
  }

  toggleStar(questionId, starred) {
    return this.#updateProgress(questionId, (progress) => ({
      ...progress,
      starred,
    }));
  }

  resolveMistake(questionId, resolved) {
    return this.#updateProgress(questionId, (progress) => ({
      ...progress,
      mistakeActive: !resolved,
    }));
  }

  updateAttemptMeta(questionId, attemptId, patch) {
    return this.#updateProgress(questionId, (progress) =>
      editAttempt(progress, attemptId, patch),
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
    return entry;
  }
}
