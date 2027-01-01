import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileRevision, writeRawJsonAtomic } from './atomic-json.mjs';
import {
  createInitialFsrsState,
  isFsrsDue,
  isFsrsNew,
  scheduleFsrs,
} from './fsrs.mjs';

export const DEFAULT_SETTINGS = {
  autoEnqueueMistakes: true,
  ratingMode: 'two',
  showSourceBadge: true,
  handedness: 'right',
  penOnlyMode: 'auto',
  barrelAction: 'eraser',
  defaultPaper: 'dot',
  inkStabilizer: 'smooth',
  inkSheetMode: 'fit',
  tabletPxPerMm: 0,
  tabletOrientation: 'landscape',
  tabletPortraitRotation: 90,
  otdAutoLock: true,
  otdOffsetY: 0,
  inkStemOnPaper: true,
  splitRatio: 0.32,
};

const RATING_MODES = new Set(['two', 'four']);
const HANDEDNESS_VALUES = new Set(['right', 'left']);
const PEN_ONLY_VALUES = new Set(['auto', 'pen-only', 'all']);
const BARREL_ACTION_VALUES = new Set(['eraser', 'pan']);
const PAPER_VALUES = new Set(['dot', 'grid', 'ruled', 'blank']);
const STABILIZER_VALUES = new Set(['off', 'light', 'smooth']);
const SHEET_MODE_VALUES = new Set(['fit', 'physical']);
const ORIENTATION_VALUES = new Set(['portrait', 'landscape']);
const PORTRAIT_ROTATION_VALUES = new Set([90, 270]);

function sanitizeSettings(patch, base) {
  const next = { ...base };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return next;
  }
  if (typeof patch.autoEnqueueMistakes === 'boolean') {
    next.autoEnqueueMistakes = patch.autoEnqueueMistakes;
  }
  if (RATING_MODES.has(patch.ratingMode)) {
    next.ratingMode = patch.ratingMode;
  }
  if (typeof patch.showSourceBadge === 'boolean') {
    next.showSourceBadge = patch.showSourceBadge;
  }
  if (HANDEDNESS_VALUES.has(patch.handedness)) {
    next.handedness = patch.handedness;
  }
  if (PEN_ONLY_VALUES.has(patch.penOnlyMode)) {
    next.penOnlyMode = patch.penOnlyMode;
  }
  if (BARREL_ACTION_VALUES.has(patch.barrelAction)) {
    next.barrelAction = patch.barrelAction;
  }
  if (PAPER_VALUES.has(patch.defaultPaper)) {
    next.defaultPaper = patch.defaultPaper;
  }
  if (STABILIZER_VALUES.has(patch.inkStabilizer)) {
    next.inkStabilizer = patch.inkStabilizer;
  }
  if (SHEET_MODE_VALUES.has(patch.inkSheetMode)) {
    next.inkSheetMode = patch.inkSheetMode;
  }
  if (ORIENTATION_VALUES.has(patch.tabletOrientation)) {
    next.tabletOrientation = patch.tabletOrientation;
  }
  if (PORTRAIT_ROTATION_VALUES.has(patch.tabletPortraitRotation)) {
    next.tabletPortraitRotation = patch.tabletPortraitRotation;
  }
  if (patch.tabletPxPerMm === 0 || patch.tabletPxPerMm === null) {
    next.tabletPxPerMm = 0;
  } else if (
    typeof patch.tabletPxPerMm === 'number' &&
    Number.isFinite(patch.tabletPxPerMm) &&
    patch.tabletPxPerMm > 0
  ) {
    const clampedPx = Math.min(7, Math.max(3, patch.tabletPxPerMm));
    next.tabletPxPerMm = Math.round(clampedPx * 100) / 100;
  }
  if (typeof patch.otdAutoLock === 'boolean') {
    next.otdAutoLock = patch.otdAutoLock;
  }
  if (
    typeof patch.otdOffsetY === 'number' &&
    Number.isFinite(patch.otdOffsetY)
  ) {
    next.otdOffsetY = Math.round(Math.min(80, Math.max(-80, patch.otdOffsetY)));
  }
  if (typeof patch.inkStemOnPaper === 'boolean') {
    next.inkStemOnPaper = patch.inkStemOnPaper;
  }
  if (
    typeof patch.splitRatio === 'number' &&
    Number.isFinite(patch.splitRatio)
  ) {
    const clamped = Math.min(0.6, Math.max(0.22, patch.splitRatio));
    next.splitRatio = Math.round(clamped * 1000) / 1000;
  }
  return next;
}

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
    settings: sanitizeSettings(state.settings, DEFAULT_SETTINGS),
  };
}

export class PracticeStore {
  #state;
  #revision;

  constructor(vaultDir, customStatePath, initialFactory = createEmptyState) {
    this.statePath =
      customStatePath || path.join(vaultDir, '.myworld', 'practice-state.json');
    this.factory = initialFactory;
    this.ensuredDirs = new Set();
  }

  getState() {
    try {
      const revision = fileRevision(this.statePath);
      if (revision === this.#revision) return this.#state;
      // A disappearing synced file is not a new library.
      if (revision === null && this.#state) {
        throw new Error('原练习进度文件已不在目录中。');
      }
      this.#state =
        revision === null
          ? this.factory()
          : parseState(fs.readFileSync(this.statePath, 'utf8'));
      this.#revision = revision;
      return this.#state;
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

  #commit(next) {
    const state = { ...next, updatedAt: new Date().toISOString() };
    this.#revision = writeRawJsonAtomic(
      this.statePath,
      JSON.stringify(state, null, 2),
      this.ensuredDirs,
      this.#revision,
    );
    this.#state = state;
  }

  #saveProgress(questionId, progress) {
    // Use the same revision as ensureProgress, even if a sync just finished.
    const state = this.#state;
    this.#commit({
      ...state,
      progress: { ...state.progress, [questionId]: progress },
    });
    return progress;
  }

  resetState() {
    this.getState();
    this.#commit(this.factory());
    return this.#state;
  }

  ensureProgress(questionId) {
    if (
      typeof questionId !== 'string' ||
      !questionId ||
      questionId === '__proto__' ||
      questionId === 'constructor' ||
      questionId === 'prototype'
    ) {
      throw Object.assign(new Error('无效的题目 ID。'), { status: 400 });
    }
    const { progress } = this.getState();
    return Object.hasOwn(progress, questionId)
      ? { ...progress[questionId] }
      : { attempts: [] };
  }

  recordAttempt(input) {
    const now = new Date();
    const prog = this.ensureProgress(input.questionId);
    const attempt = {
      id: `att_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: now.toISOString(),
      mode: input.mode,
      outcome: input.outcome,
      userAnswer: input.userAnswer,
      sketchDataUrl: input.sketchDataUrl,
      inkSnapshotId:
        typeof input.inkSnapshotId === 'string' && input.inkSnapshotId
          ? input.inkSnapshotId
          : undefined,
      usedHint: input.usedHint,
      mistakeReasons: input.mistakeReasons?.length
        ? input.mistakeReasons
        : undefined,
      note: input.note?.trim() || undefined,
      durationMs: input.durationMs,
    };

    prog.attempts = [...prog.attempts.slice(-39), attempt];

    const skipFsrs = Boolean(input.skipAutoFsrs);
    const { autoEnqueueMistakes } = this.#state.settings;

    if (input.outcome === 'wrong' || input.outcome === 'partial') {
      prog.mistakeActive = true;
      if (!skipFsrs && autoEnqueueMistakes && !prog.fsrs?.enabled) {
        prog.fsrs = createInitialFsrsState(now, 'mistake', true);
      }
    } else if (input.outcome === 'correct' && !input.usedHint) {
      prog.mistakeActive = false;
    }

    if (!skipFsrs) {
      if (input.fsrsRating) {
        prog.fsrs = scheduleFsrs(
          prog.fsrs,
          input.fsrsRating,
          now,
          input.defaultInFsrs ? 'default' : 'mistake',
        );
      } else if (input.mode === 'fsrs') {
        const mapped =
          input.outcome === 'correct' ? 3 : input.outcome === 'partial' ? 2 : 1;
        prog.fsrs = scheduleFsrs(
          prog.fsrs,
          mapped,
          now,
          input.defaultInFsrs ? 'default' : 'mistake',
        );
      } else if (
        (input.outcome === 'wrong' || input.outcome === 'partial') &&
        autoEnqueueMistakes
      ) {
        prog.fsrs = scheduleFsrs(prog.fsrs, 1, now, 'mistake');
      }
    }

    return this.#saveProgress(input.questionId, prog);
  }

  saveDraft(questionId, draftText, draftSketch) {
    const prog = this.ensureProgress(questionId);
    if (draftText !== undefined) prog.draftText = draftText;
    if (draftSketch !== undefined) prog.draftSketch = draftSketch;
    return this.#saveProgress(questionId, prog);
  }

  toggleFsrs(questionId, enabled, defaultInFsrs = false) {
    const prog = this.ensureProgress(questionId);
    const now = new Date();
    if (!prog.fsrs) {
      prog.fsrs = createInitialFsrsState(
        now,
        defaultInFsrs ? 'default' : 'manual',
        enabled,
      );
    } else {
      prog.fsrs = { ...prog.fsrs, enabled };
      if (enabled && !prog.fsrs.enqueuedReason) {
        prog.fsrs.enqueuedReason = 'manual';
      }
    }
    return this.#saveProgress(questionId, prog);
  }

  toggleStar(questionId, starred) {
    const prog = this.ensureProgress(questionId);
    prog.starred = starred;
    return this.#saveProgress(questionId, prog);
  }

  resolveMistake(questionId, resolved) {
    const prog = this.ensureProgress(questionId);
    prog.mistakeActive = !resolved;
    return this.#saveProgress(questionId, prog);
  }

  updateAttemptMeta(questionId, attemptId, patch) {
    const prog = this.ensureProgress(questionId);
    const index = prog.attempts.findIndex((a) => a.id === attemptId);
    if (index === -1) return prog;

    const target = { ...prog.attempts[index] };
    if (patch.mistakeReasons !== undefined) {
      target.mistakeReasons = patch.mistakeReasons.length
        ? patch.mistakeReasons
        : undefined;
    }
    if (patch.note !== undefined) {
      target.note = patch.note.trim() || undefined;
    }
    if (patch.outcome !== undefined) {
      target.outcome = patch.outcome;
      prog.mistakeActive = patch.outcome !== 'correct';
    }
    prog.attempts = prog.attempts.with(index, target);
    return this.#saveProgress(questionId, prog);
  }

  updateSettings(patch) {
    const state = this.getState();
    const settings = sanitizeSettings(patch, state.settings);
    this.#commit({ ...state, settings });
    return settings;
  }

  recordSession(summary) {
    const entry = {
      ...summary,
      id: `sess_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
    };
    const state = this.getState();
    const sessions = [entry, ...state.sessions.slice(0, 99)];
    this.#commit({ ...state, sessions });
    return entry;
  }
}

export function buildSubjectSummaries(questions, state, now = new Date()) {
  const subjectMap = new Map();
  const nowMs = now.getTime();

  for (const q of questions) {
    let group = subjectMap.get(q.subject);
    if (!group) {
      const summary = {
        subject: q.subject,
        total: 0,
        attempted: 0,
        mistakes: 0,
        dueFsrs: 0,
        newFsrs: 0,
        decks: [],
      };
      group = { summary, decksByPath: new Map() };
      subjectMap.set(q.subject, group);
    }

    const { summary: subj, decksByPath } = group;
    let deck = decksByPath.get(q.sourcePath);
    if (!deck) {
      deck = {
        subject: q.subject,
        deck: q.deck,
        sourcePath: q.sourcePath,
        sourceTitle: q.sourceTitle,
        total: 0,
        byKind: {},
        attempted: 0,
        mistakes: 0,
        dueFsrs: 0,
        newFsrs: 0,
      };
      decksByPath.set(q.sourcePath, deck);
      subj.decks.push(deck);
    }

    const prog = Object.hasOwn(state.progress, q.id)
      ? state.progress[q.id]
      : undefined;
    const attempted = (prog?.attempts?.length || 0) > 0;
    const mistake = Boolean(prog?.mistakeActive);
    const due = isFsrsDue(prog?.fsrs, nowMs);
    const isNew = isFsrsNew(prog?.fsrs, q.defaultInFsrs);

    subj.total++;
    deck.total++;
    deck.byKind[q.kind] = (deck.byKind[q.kind] || 0) + 1;

    if (attempted) {
      subj.attempted++;
      deck.attempted++;
    }
    if (mistake) {
      subj.mistakes++;
      deck.mistakes++;
    }
    if (due) {
      subj.dueFsrs++;
      deck.dueFsrs++;
    }
    if (isNew) {
      subj.newFsrs++;
      deck.newFsrs++;
    }
  }

  return Array.from(subjectMap.values(), (group) => group.summary).sort(
    (a, b) => b.total - a.total || a.subject.localeCompare(b.subject, 'zh-CN'),
  );
}
