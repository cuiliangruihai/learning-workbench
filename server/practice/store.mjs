import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

export class PracticeStore {
  constructor(vaultDir, customStatePath, initialFactory = createEmptyState) {
    this.statePath =
      customStatePath || path.join(vaultDir, '.myworld', 'practice-state.json');
    this.factory = initialFactory;
    this.dirEnsured = false;
    this.state = this.loadFromDisk();
  }

  loadFromDisk() {
    try {
      if (!fs.existsSync(this.statePath)) {
        return this.factory();
      }
      const raw = fs.readFileSync(this.statePath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        progress:
          parsed.progress && typeof parsed.progress === 'object'
            ? parsed.progress
            : {},
        settings: sanitizeSettings(parsed.settings, DEFAULT_SETTINGS),
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      };
    } catch (error) {
      console.error('[store] failed to read state, starting fresh:', error);
      return createEmptyState();
    }
  }

  persist() {
    this.state.updatedAt = new Date().toISOString();
    if (!this.dirEnsured) {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      this.dirEnsured = true;
    }
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.statePath);
  }

  getState() {
    return this.state;
  }

  resetState() {
    this.state = this.factory();
    this.persist();
    return this.state;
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
    if (!Object.hasOwn(this.state.progress, questionId)) {
      this.state.progress[questionId] = { attempts: [] };
    }
    return this.state.progress[questionId];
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

    prog.attempts.push(attempt);
    if (prog.attempts.length > 40) {
      prog.attempts = prog.attempts.slice(-40);
    }

    const skipFsrs = Boolean(input.skipAutoFsrs);

    if (input.outcome === 'wrong' || input.outcome === 'partial') {
      prog.mistakeActive = true;
      if (
        !skipFsrs &&
        this.state.settings.autoEnqueueMistakes &&
        !prog.fsrs?.enabled
      ) {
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
        this.state.settings.autoEnqueueMistakes
      ) {
        prog.fsrs = scheduleFsrs(prog.fsrs, 1, now, 'mistake');
      }
    }

    this.persist();
    return prog;
  }

  saveDraft(questionId, draftText, draftSketch) {
    const prog = this.ensureProgress(questionId);
    if (draftText !== undefined) prog.draftText = draftText;
    if (draftSketch !== undefined) prog.draftSketch = draftSketch;
    this.persist();
    return prog;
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
      prog.fsrs.enabled = enabled;
      if (enabled && !prog.fsrs.enqueuedReason) {
        prog.fsrs.enqueuedReason = 'manual';
      }
    }
    this.persist();
    return prog;
  }

  toggleStar(questionId, starred) {
    const prog = this.ensureProgress(questionId);
    prog.starred = starred;
    this.persist();
    return prog;
  }

  resolveMistake(questionId, resolved) {
    const prog = this.ensureProgress(questionId);
    prog.mistakeActive = !resolved;
    this.persist();
    return prog;
  }

  updateAttemptMeta(questionId, attemptId, patch) {
    const prog = this.ensureProgress(questionId);
    const target = prog.attempts.find((a) => a.id === attemptId);
    if (target) {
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
      this.persist();
    }
    return prog;
  }

  updateSettings(patch) {
    this.state.settings = sanitizeSettings(patch, this.state.settings);
    this.persist();
    return this.state.settings;
  }

  recordSession(summary) {
    const entry = {
      ...summary,
      id: `sess_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
    };
    this.state.sessions.unshift(entry);
    if (this.state.sessions.length > 100) {
      this.state.sessions = this.state.sessions.slice(0, 100);
    }
    this.persist();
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
