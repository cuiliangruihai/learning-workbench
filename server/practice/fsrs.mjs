// FSRS-4.5 / FSRS-5 inspired scheduling kernel (deterministic, zero external deps).
const W = [
  0.4072, 1.1829, 3.1262, 15.4722, 7.2102, 0.5316, 1.0651, 0.0234, 1.616,
  0.1544, 1.0824, 1.9813, 0.0953, 0.2975, 2.2042, 0.2407, 2.9466, 0.5034,
  0.6567,
];

const DESIRED_RETENTION = 0.9;
const FACTOR = 19 / 81;
const DECAY = -0.5;
const MAX_INTERVAL_DAYS = 3650;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function addMinutes(now, minutes) {
  return new Date(now.getTime() + minutes * 60 * 1000).toISOString();
}

function addDays(now, days) {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

function initialStability(rating) {
  return Math.max(0.1, W[rating - 1]);
}

function initialDifficulty(rating) {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextInterval(stability) {
  const raw =
    (stability / FACTOR) * (Math.pow(DESIRED_RETENTION, 1 / DECAY) - 1);
  return clamp(Math.round(raw * 10) / 10, 1, MAX_INTERVAL_DAYS);
}

function retrievability(elapsedDays, stability) {
  if (stability <= 0) return 0;
  return Math.pow(1 + (FACTOR * Math.max(0, elapsedDays)) / stability, DECAY);
}

function nextDifficulty(d, rating) {
  const d0 = initialDifficulty(3);
  const delta = -W[6] * (rating - 3);
  const next = d + delta * ((10 - d) / 9);
  return clamp(W[7] * d0 + (1 - W[7]) * next, 1, 10);
}

function nextRecallStability(d, s, r, rating) {
  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const growth =
    Math.exp(W[8]) *
    (11 - d) *
    Math.pow(s, -W[9]) *
    (Math.exp((1 - r) * W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + growth));
}

function nextForgetStability(d, s, r) {
  const next =
    W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(s + 1, W[13]) - 1) *
    Math.exp((1 - r) * W[14]);
  return Math.max(0.1, Math.min(s, next));
}

export function createInitialFsrsState(now, reason, enabled = true) {
  return {
    state: 'new',
    stability: 0,
    difficulty: 5,
    due: now.toISOString(),
    reps: 0,
    lapses: 0,
    enabled,
    enqueuedReason: reason,
  };
}

export function scheduleFsrs(
  current,
  rating,
  now = new Date(),
  reason = 'default',
) {
  const prev = current ?? createInitialFsrsState(now, reason, true);
  const nowIso = now.toISOString();

  if (prev.state === 'new' || prev.reps === 0) {
    const s = initialStability(rating);
    const d = initialDifficulty(rating);
    if (rating === 1) {
      return {
        ...prev,
        enabled: true,
        state: 'learning',
        stability: s,
        difficulty: d,
        due: addMinutes(now, 5),
        lastReview: nowIso,
        reps: 1,
        lapses: prev.lapses + 1,
      };
    }
    const interval = rating === 2 ? 0.5 : nextInterval(s);
    return {
      ...prev,
      enabled: true,
      state: 'review',
      stability: s,
      difficulty: d,
      due: rating === 2 ? addMinutes(now, 12 * 60) : addDays(now, interval),
      lastReview: nowIso,
      reps: 1,
      lapses: prev.lapses,
    };
  }

  const last = prev.lastReview ? new Date(prev.lastReview) : now;
  const elapsedDays = Math.max(
    0,
    (now.getTime() - last.getTime()) / (24 * 60 * 60 * 1000),
  );
  const r = retrievability(elapsedDays, prev.stability || 1);
  const d = nextDifficulty(prev.difficulty, rating);

  if (rating === 1) {
    const s = nextForgetStability(d, Math.max(0.1, prev.stability), r);
    return {
      ...prev,
      enabled: true,
      state: 'relearning',
      stability: s,
      difficulty: d,
      due: addMinutes(now, 10),
      lastReview: nowIso,
      reps: prev.reps + 1,
      lapses: prev.lapses + 1,
    };
  }

  const s = nextRecallStability(d, Math.max(0.1, prev.stability), r, rating);
  const interval = nextInterval(s);
  return {
    ...prev,
    enabled: true,
    state: 'review',
    stability: s,
    difficulty: d,
    due: addDays(now, interval),
    lastReview: nowIso,
    reps: prev.reps + 1,
    lapses: prev.lapses,
  };
}

export function isFsrsDue(card, now = Date.now()) {
  if (!card || !card.enabled) return false;
  if (card.state === 'new') return false;
  const nowMs = typeof now === 'number' ? now : now.getTime();
  return Date.parse(card.due) <= nowMs;
}

export function isFsrsNew(card, defaultInFsrs) {
  if (card) return card.enabled && card.state === 'new';
  return defaultInFsrs;
}

export function formatNextInterval(card, now = new Date()) {
  const diffMs = Math.max(0, new Date(card.due).getTime() - now.getTime());
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)} 分钟`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.round(diffMs / (24 * 60 * 60 * 1000));
  if (days < 30) return `${days} 天`;
  const months = Math.round((days / 30) * 10) / 10;
  return `${months} 个月`;
}
