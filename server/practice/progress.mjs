import {
  createInitialFsrsState,
  scheduleFsrs,
  upgradeLegacyFsrsState,
} from './fsrs.mjs';

const ATTEMPT_LIMIT = 40;

function ratingForAttempt(input, enqueueMistake) {
  if (input.skipAutoFsrs) return undefined;
  if (input.fsrsRating) return input.fsrsRating;
  if (input.mode === 'fsrs') {
    if (input.outcome === 'correct') return 3;
    if (input.outcome === 'partial') return 2;
    return 1;
  }
  return enqueueMistake ? 1 : undefined;
}

export function applyAttempt(
  progress,
  input,
  { id, now, autoEnqueueMistakes, preserveAllAttempts = false },
) {
  const attempt = {
    id,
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
  const nextAttempts = preserveAllAttempts
    ? [...progress.attempts, attempt]
    : [...progress.attempts.slice(1 - ATTEMPT_LIMIT), attempt];
  const next = {
    ...progress,
    attempts: nextAttempts,
  };

  const mistake = input.outcome === 'wrong' || input.outcome === 'partial';
  if (mistake) {
    next.mistakeActive = true;
  } else if (input.outcome === 'correct' && !input.usedHint) {
    next.mistakeActive = false;
  }

  const enqueueMistake = mistake && autoEnqueueMistakes;
  const rating = ratingForAttempt(input, enqueueMistake);
  if (rating) {
    // Automatic re-entry starts a fresh card. Active cards keep their history and reason.
    const restart = enqueueMistake && !progress.fsrs?.enabled;
    const reason = input.defaultInFsrs && !restart ? 'default' : 'mistake';
    next.fsrs = scheduleFsrs(
      restart ? undefined : progress.fsrs,
      rating,
      now,
      reason,
    );
  } else if (progress.fsrs) {
    next.fsrs = upgradeLegacyFsrsState(progress.fsrs);
  }
  return next;
}

export function editAttempt(progress, attemptId, patch) {
  const index = progress.attempts.findIndex((entry) => entry.id === attemptId);
  if (index === -1) return progress;

  const target = { ...progress.attempts[index] };
  if (patch.mistakeReasons !== undefined) {
    target.mistakeReasons = patch.mistakeReasons.length
      ? patch.mistakeReasons
      : undefined;
  }
  if (patch.note !== undefined) target.note = patch.note.trim() || undefined;
  const next = { ...progress };
  if (patch.outcome !== undefined) {
    target.outcome = patch.outcome;
    next.mistakeActive = patch.outcome !== 'correct';
  }
  next.attempts = progress.attempts.with(index, target);
  return next;
}

export function setFsrsEnabled(progress, enabled, defaultInFsrs, now) {
  if (!progress.fsrs) {
    const reason = defaultInFsrs ? 'default' : 'manual';
    return { ...progress, fsrs: createInitialFsrsState(now, reason, enabled) };
  }
  const fsrs = { ...upgradeLegacyFsrsState(progress.fsrs), enabled };
  if (enabled && !fsrs.enqueuedReason) fsrs.enqueuedReason = 'manual';
  return { ...progress, fsrs };
}
