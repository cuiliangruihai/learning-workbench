// Exact JS port of `ts-fsrs@6.0.0` / `crates/mw-learn/src/fsrs7.rs` FSRS-7 dual-stability engine,
// with legacy FSRS-4.5/5/6 & SM-2 upgrade support and personal parameter calibration.

export const MS_PER_DAY = 86_400_000;
export const SECONDS_PER_DAY = 86_400;
export const MINUTES_PER_DAY = 1_440;
export const SECONDS_PER_MINUTE = 60;

const MIN_T = 1 / SECONDS_PER_DAY;
const DR_MIN = 1e-4;
const DR_MAX = 0.9999;

export const FSRS7_DEFAULT_WEIGHTS = Object.freeze([
  0.1104, 2.2395, 3.9221, 11.7841, 6.1686, 0.6457, 3.6807, 1.9795, 0.0, 1.3826,
  0.7024, 0.5999, 0.8146, 0.6398, 1.0, 1.3207, 0.6707, 3.8668, 0.4416, 0.0934,
  1.8631, 0.6162, 1.0869, 0.1567, 0.0801, 0.2421, 0.9464, 0.1433, 0.7145, 0.0,
  0.5667, 0.3734, 0.5333, 0.3048,
]);

export const FSRS7_MODEL_BOUNDS = Object.freeze({
  sMin: 1e-4,
  sMax: 36_500,
  stabilityFastMin: 1e-4,
  stabilityFastMax: 36_500,
  dMin: 1,
  dMax: 10,
});

const FSRS7_PARAM_BOUNDS = Object.freeze([
  [FSRS7_MODEL_BOUNDS.sMin, 50],
  [FSRS7_MODEL_BOUNDS.sMin, 100],
  [FSRS7_MODEL_BOUNDS.sMin, 100],
  [FSRS7_MODEL_BOUNDS.sMin, 100],
  [FSRS7_MODEL_BOUNDS.dMin, FSRS7_MODEL_BOUNDS.dMax],
  [1e-3, 4],
  [0.1, 4],
  [0, 4],
  [0, 1.2],
  [0.3, 3],
  [0.01, 1.5],
  [0.1, 1],
  [0, 3.5],
  [0, 1],
  [1, 7],
  [0, 4],
  [0, 2],
  [0.5, 6],
  [1e-3, 1.5],
  [1e-3, 1],
  [0, 5],
  [0, 1],
  [1, 7],
  [0.01, 0.25],
  [0.01, 0.95],
  [0.2, 0.85],
  [0.5, 0.99],
  [0.01, 1],
  [0.1, 1],
  [0, 0.9],
  [0.1, 1.1],
  [0, 1],
  [0, 0.6],
  [0, 0.6],
]);

export const Rating = Object.freeze({
  Again: 1,
  Hard: 2,
  Good: 3,
  Easy: 4,
  ALL: Object.freeze([1, 2, 3, 4]),
});

export const CardState = Object.freeze({
  New: 0,
  Learning: 1,
  Review: 2,
  Relearning: 3,
});

const STATE_NAME_BY_CODE = Object.freeze([
  'new',
  'learning',
  'review',
  'relearning',
]);

const STATE_CODE_BY_NAME = Object.freeze({
  new: 0,
  learning: 1,
  review: 2,
  relearning: 3,
});

export const FSRS7_DEFAULT_CONFIG = Object.freeze({
  weights: FSRS7_DEFAULT_WEIGHTS,
  desiredRetention: 0.9,
  maximumInterval: 36_525,
  enableShortTerm: true,
  fractionalDays: true,
  learningSteps: Object.freeze(['1m', '10m']),
  relearningSteps: Object.freeze(['10m']),
  allowModelOverride: true,
  graduatingInterval: 1,
  enableFuzz: false,
});

const WORKBENCH_MAX_INTERVAL_DAYS = 3650;

export function clamp(value, min, max) {
  if (Number.isNaN(value)) return Number.NaN;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function roundTo(num, decimals) {
  const factor = 10 ** decimals;
  return Math.round(num * factor) / factor;
}

export function prepareFast(w, sFast) {
  const decay = -clamp(w[23] * sFast ** (w[33] - 0.3), 0.01, 0.95);
  const scale = (Math.exp(Math.min(Math.log(w[25]) / decay, 60)) - 1) / sFast;
  return { decay, scale };
}

export function fastComponent(t, params) {
  const days = Math.max(t, 0);
  const base = 1 + params.scale * days;
  return {
    recall: base ** params.decay,
    derivative: params.decay * base ** (params.decay - 1) * params.scale,
  };
}

export function prepareCurve(w, state, bounds = FSRS7_MODEL_BOUNDS) {
  const s = clamp(state.stability, bounds.sMin, bounds.sMax);
  const sFast = clamp(
    state.stabilityFast,
    bounds.stabilityFastMin,
    bounds.stabilityFastMax,
  );
  const d = clamp(state.difficulty, bounds.dMin, bounds.dMax);
  const fast = prepareFast(w, sFast);
  const decay = -clamp(w[24], 0.01, 0.95);
  const scale =
    ((w[26] ** (1 / decay) - 1) * Math.exp((d - 5) * (w[32] - 0.3))) / s;
  const weight1 = w[27] * sFast ** -w[29];
  const weight2 = w[28] * s ** w[30] * Math.exp((d - 5) * (w[31] - 0.5));
  return {
    fast,
    decay,
    scale,
    weight1,
    weight2,
    total: weight1 + weight2,
  };
}

export function computeCurve(t, params) {
  const days = Math.max(t, 0);
  const fast = fastComponent(days, params.fast);
  const base = 1 + params.scale * days;
  const slow = base ** params.decay;
  const derivative = params.decay * base ** (params.decay - 1) * params.scale;
  return {
    retrievability:
      ((params.weight1 * fast.recall + params.weight2 * slow) / params.total) *
        0.99998 +
      1e-5,
    derivative:
      ((params.weight1 * fast.derivative + params.weight2 * derivative) /
        params.total) *
      0.99998,
    fast: fast.recall,
    slow,
    fastWeight: params.weight1,
    slowWeight: params.weight2,
    total: params.total,
  };
}

export function clipFsrs7Parameters(parameters) {
  if (!Array.isArray(parameters) || parameters.length !== 34) {
    throw new Error('FSRS-7 requires exactly 34 weights.');
  }
  const clipped = Array.from(parameters);
  for (let index = 0; index < 34; index++) {
    const [min, max] = FSRS7_PARAM_BOUNDS[index];
    let low = min;
    if (index > 0 && index < 4) low = Math.max(min, clipped[index - 1]);
    else if (index === 26) low = Math.max(min, clipped[25]);
    const value = Number.isFinite(clipped[index]) ? clipped[index] : low;
    clipped[index] = clamp(value, low, max);
  }
  return clipped;
}

function isZeroMemoryState(state) {
  return (
    !state ||
    (state.stability === 0 &&
      state.stabilityFast === 0 &&
      state.difficulty === 0)
  );
}

export class Fsrs7Algorithm {
  constructor(weights = FSRS7_DEFAULT_WEIGHTS, bounds = FSRS7_MODEL_BOUNDS) {
    if (
      !Array.isArray(weights) ||
      weights.length !== 34 ||
      !weights.every((w) => Number.isFinite(w))
    ) {
      throw new Error('FSRS7Algorithm requires exactly 34 finite weights');
    }
    this.weights = Array.from(weights);
    this.bounds = bounds;
    this.logSMax = Math.log(bounds.sMax);
    this.logMinT = Math.log(MIN_T);
  }

  initStability(grade) {
    return clamp(this.weights[grade - 1], this.bounds.sMin, this.bounds.sMax);
  }

  initDifficulty(grade) {
    const w = this.weights;
    return w[4] - Math.exp(w[5] * (grade - 1)) + 1;
  }

  curve(t, state) {
    return computeCurve(t, prepareCurve(this.weights, state, this.bounds));
  }

  nextInterval(state, desiredRetention) {
    if (
      !Number.isFinite(desiredRetention) ||
      desiredRetention <= 0 ||
      desiredRetention >= 1
    ) {
      throw new Error('desired retention rate should be in the range (0, 1)');
    }
    const target = clamp(desiredRetention, DR_MIN, DR_MAX);
    if (target >= 0.9999) return 0;

    const s = clamp(state.stability, this.bounds.sMin, this.bounds.sMax);
    const sFast = clamp(
      state.stabilityFast,
      this.bounds.stabilityFastMin,
      this.bounds.stabilityFastMax,
    );
    const maxStability = Math.max(s, sFast);
    const params = prepareCurve(this.weights, state, this.bounds);

    let logT = Math.log(maxStability);
    for (let i = 0; i < 7; i++) {
      logT = clamp(logT, this.logMinT, this.logSMax);
      const t = clamp(Math.exp(logT), MIN_T, this.bounds.sMax);
      const point = computeCurve(t, params);
      const denom = Math.min(point.derivative * t, -1e-12);
      logT -= clamp((point.retrievability - target) / denom, -4, 4);
      if (!Number.isFinite(logT)) break;
    }
    if (Number.isFinite(logT)) {
      const interval = clamp(Math.exp(logT), 0, this.bounds.sMax);
      if (
        Math.abs(computeCurve(interval, params).retrievability - target) <= 1e-3
      ) {
        return interval;
      }
    }

    let low = 0;
    let high = Math.min(Math.max(maxStability, 1), this.bounds.sMax);
    while (
      computeCurve(high, params).retrievability > target &&
      high < this.bounds.sMax
    ) {
      high = Math.min(high * 2, this.bounds.sMax);
    }
    for (let i = 0; i < 50; i++) {
      const mid = (low + high) / 2;
      if (computeCurve(mid, params).retrievability > target) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  }

  nextStability(s, d, r, grade, start) {
    const w = this.weights;
    const fail =
      w[start + 3] *
      ((s + 1) ** w[start + 4] - 1) *
      Math.exp((1 - r) * w[start + 5]);
    const pls = Math.min(s, fail);
    if (grade === Rating.Again) return pls;
    const hardPenalty = grade === Rating.Hard ? w[start + 6] : 1;
    const easyBonus = grade === Rating.Easy ? w[start + 7] : 1;
    const increase =
      Math.exp(w[start] - 1.5) *
        (11 - d) *
        s ** -w[start + 1] *
        (Math.exp((1 - r) * w[start + 2]) - 1) *
        hardPenalty *
        easyBonus +
      1;
    return Math.max(pls, s * increase);
  }

  nextState(memoryState, elapsedDays, grade, retrievability = null) {
    if (isZeroMemoryState(memoryState)) {
      const stability = this.initStability(grade);
      return {
        stability: clamp(
          roundTo(stability, 8),
          this.bounds.sMin,
          this.bounds.sMax,
        ),
        stabilityFast: clamp(
          roundTo(stability * 0.8, 8),
          this.bounds.stabilityFastMin,
          this.bounds.stabilityFastMax,
        ),
        difficulty: clamp(
          roundTo(this.initDifficulty(grade), 8),
          this.bounds.dMin,
          this.bounds.dMax,
        ),
      };
    }
    if (memoryState.stability <= 0 || memoryState.stabilityFast <= 0) {
      throw new Error(
        'invalid FSRS-7 memory state: both stabilities must be positive',
      );
    }
    if (
      retrievability !== null &&
      (!Number.isFinite(retrievability) ||
        retrievability <= 0 ||
        retrievability >= 1)
    ) {
      throw new Error('retrievability should be in the range (0, 1)');
    }
    const s = clamp(memoryState.stability, this.bounds.sMin, this.bounds.sMax);
    const sFast = clamp(
      memoryState.stabilityFast,
      this.bounds.stabilityFastMin,
      this.bounds.stabilityFastMax,
    );
    const d = clamp(memoryState.difficulty, this.bounds.dMin, this.bounds.dMax);
    const r =
      retrievability !== null
        ? retrievability
        : computeCurve(
            elapsedDays,
            prepareCurve(this.weights, memoryState, this.bounds),
          ).retrievability;

    const stability = this.nextStability(s, d, r, grade, 7);
    const fastR = fastComponent(
      elapsedDays,
      prepareFast(this.weights, sFast),
    ).recall;
    let stabilityFast = this.nextStability(sFast, d, fastR, grade, 15);
    if (grade === Rating.Again) {
      stabilityFast = Math.min(stabilityFast, stability * 0.8);
    }

    let deltaD = -this.weights[6] * (grade - 3);
    if (grade === Rating.Again) {
      deltaD *= r + 0.1;
    }
    const difficulty =
      0.01 * this.initDifficulty(Rating.Easy) +
      0.99 * (d + ((10 - d) * deltaD) / 9);

    return {
      stability: clamp(
        roundTo(stability, 8),
        this.bounds.sMin,
        this.bounds.sMax,
      ),
      stabilityFast: clamp(
        roundTo(stabilityFast, 8),
        this.bounds.stabilityFastMin,
        this.bounds.stabilityFastMax,
      ),
      difficulty: clamp(
        roundTo(difficulty, 8),
        this.bounds.dMin,
        this.bounds.dMax,
      ),
    };
  }
}

function parseStepUnitToMinutes(step) {
  if (typeof step !== 'string' || step.length < 2) {
    throw new Error(`invalid learning step unit: ${step}`);
  }
  const unit = step.slice(-1);
  const value = Number(step.slice(0, -1));
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`invalid learning step value: ${step}`);
  }
  let minutes;
  if (unit === 'm') minutes = value;
  else if (unit === 'h') minutes = value * 60;
  else if (unit === 'd') minutes = value * MINUTES_PER_DAY;
  else throw new Error(`invalid learning step unit: ${step}`);
  if (!Number.isFinite(minutes) || !Number.isFinite(minutes * 90_000)) {
    throw new Error(`learning step value out of range: ${step}`);
  }
  return minutes;
}

function makeLearningStepSpec(minutes, nextStep) {
  const rounded =
    Math.round(Math.max(minutes, 0) * SECONDS_PER_MINUTE) / SECONDS_PER_MINUTE;
  if (rounded <= 0) return null;
  return { intervalDays: rounded / MINUTES_PER_DAY, nextStep };
}

function calculateLearningSteps(stepMinutes, state, learningStep) {
  const result = [null, null, null, null];
  if (learningStep >= stepMinutes.length) return result;
  if (state === CardState.Review) {
    result[0] = makeLearningStepSpec(stepMinutes[learningStep], 0);
    return result;
  }
  const first = stepMinutes[0];
  const hard =
    stepMinutes.length > 1 ? (first + stepMinutes[1]) / 2 : first * 1.5;
  result[0] = makeLearningStepSpec(first, 0);
  result[1] = makeLearningStepSpec(hard, learningStep);
  if (learningStep + 1 < stepMinutes.length) {
    result[2] = makeLearningStepSpec(
      stepMinutes[learningStep + 1],
      learningStep + 1,
    );
  }
  return result;
}

function getLearningStepInterval(step, grade, hasSteps, config, modelInterval) {
  if (step) {
    if (!config.allowModelOverride) return step.intervalDays;
    if (grade === Rating.Again) {
      return Math.max(
        step.intervalDays,
        Math.min(modelInterval(), config.graduatingInterval),
      );
    }
    return Math.max(step.intervalDays, modelInterval());
  }
  if (grade !== Rating.Again && hasSteps) {
    return Math.max(modelInterval(), config.graduatingInterval);
  }
  return modelInterval();
}

function toSeconds(days) {
  return Math.round(days * SECONDS_PER_DAY);
}

function calculateScheduleDay(candidates, maximumInterval) {
  let scheduledDay = null;
  let subDay = candidates[0];
  for (let index = 0; index < candidates.length; index++) {
    const interval = candidates[index];
    if (interval >= 1) {
      const next =
        scheduledDay === null ? interval : Math.max(interval, scheduledDay + 1);
      scheduledDay = Math.min(next, maximumInterval);
    } else if (scheduledDay === null && index > 0) {
      const raised = Math.max(interval, subDay);
      if (
        subDay > 0 &&
        toSeconds(interval) >= toSeconds(candidates[index - 1]) &&
        toSeconds(raised) === toSeconds(subDay)
      ) {
        subDay += 1 / SECONDS_PER_DAY;
      } else {
        subDay = raised;
      }
    }
  }
  return scheduledDay ?? subDay;
}

function elapsedDaysBetween(fromMs, toMs, fractionalDays) {
  if (fractionalDays) return Math.max(0, (toMs - fromMs) / MS_PER_DAY);
  const d1 = Math.floor(fromMs / MS_PER_DAY);
  const d2 = Math.floor(toMs / MS_PER_DAY);
  return Math.max(0, d2 - d1);
}

function nextLearningState(state) {
  if (state === CardState.New) return CardState.Learning;
  if (state === CardState.Review) return CardState.Relearning;
  return state;
}

export function createFsrs7Card(nowMs, cardId = '') {
  return {
    cardId,
    dueAtMs: nowMs,
    scheduledDays: 0,
    stability: 0,
    stabilityFast: 0,
    difficulty: 0,
    state: CardState.New,
    reps: 0,
    lapses: 0,
    learningStep: 0,
    lastReviewAtMs: null,
  };
}

export class Fsrs7Scheduler {
  constructor(overrides = {}) {
    const config = {
      ...FSRS7_DEFAULT_CONFIG,
      ...overrides,
      weights: Array.from(overrides.weights ?? FSRS7_DEFAULT_WEIGHTS),
      learningSteps: Array.from(
        overrides.learningSteps ?? FSRS7_DEFAULT_CONFIG.learningSteps,
      ),
      relearningSteps: Array.from(
        overrides.relearningSteps ?? FSRS7_DEFAULT_CONFIG.relearningSteps,
      ),
    };
    if (
      !Number.isFinite(config.desiredRetention) ||
      config.desiredRetention <= 0 ||
      config.desiredRetention >= 1
    ) {
      throw new Error('desiredRetention must be finite and in (0, 1)');
    }
    if (
      !Number.isInteger(config.maximumInterval) ||
      config.maximumInterval <= 0
    ) {
      throw new Error('maximumInterval must be a positive integer');
    }
    if (
      !Number.isFinite(config.graduatingInterval) ||
      config.graduatingInterval <= 0
    ) {
      throw new Error('graduatingInterval must be finite and > 0');
    }
    this.learningStepMinutes = config.learningSteps.map(parseStepUnitToMinutes);
    this.relearningStepMinutes = config.relearningSteps.map(
      parseStepUnitToMinutes,
    );
    const clipped = clipFsrs7Parameters(config.weights);
    for (let i = 0; i < 34; i++) {
      if (
        !Number.isFinite(config.weights[i]) ||
        config.weights[i] !== clipped[i]
      ) {
        throw new Error(
          `FSRS-7 weight[${i}] = ${config.weights[i]} is outside valid model bounds`,
        );
      }
    }
    this.config = config;
    this.algorithm = new Fsrs7Algorithm(config.weights, FSRS7_MODEL_BOUNDS);
  }

  newCard(nowMs, cardId = '') {
    return createFsrs7Card(nowMs, cardId);
  }

  forgettingCurve(card, nowMs) {
    if (
      !card ||
      card.state === CardState.New ||
      card.stability <= 0 ||
      card.stabilityFast <= 0
    ) {
      return null;
    }
    const refMs = card.lastReviewAtMs ?? card.dueAtMs;
    const elapsedDays = elapsedDaysBetween(
      refMs,
      nowMs,
      this.config.fractionalDays,
    );
    return this.algorithm.curve(elapsedDays, card).retrievability;
  }

  review(card, nowMs, grade) {
    if (![1, 2, 3, 4].includes(grade)) {
      throw new Error(`invalid FSRS-7 rating ${grade}, expected 1..4`);
    }
    const elapsedDays =
      card.state === CardState.New
        ? 0
        : elapsedDaysBetween(
            card.lastReviewAtMs ?? card.dueAtMs,
            nowMs,
            this.config.fractionalDays,
          );
    const memoryState = {
      stability: card.stability,
      stabilityFast: card.stabilityFast,
      difficulty: card.difficulty,
    };
    const retrievability =
      card.state === CardState.New || isZeroMemoryState(memoryState)
        ? null
        : this.algorithm.curve(elapsedDays, memoryState).retrievability;

    let stepMinutes;
    if (!this.config.enableShortTerm) stepMinutes = [];
    else if (
      card.state === CardState.Relearning ||
      card.state === CardState.Review
    ) {
      stepMinutes = this.relearningStepMinutes;
    } else {
      stepMinutes = this.learningStepMinutes;
    }
    const steps = calculateLearningSteps(
      stepMinutes,
      card.state,
      card.learningStep,
    );
    const evalGrade = (g) => {
      const next = this.algorithm.nextState(
        memoryState,
        elapsedDays,
        g,
        retrievability,
      );
      const interval = getLearningStepInterval(
        steps[g - 1],
        g,
        stepMinutes.length > 0,
        this.config,
        () => this.algorithm.nextInterval(next, this.config.desiredRetention),
      );
      return { next, interval };
    };

    const idx = grade - 1;
    const selected = evalGrade(grade);
    const intervals = [0, 0, 0, 0];
    intervals[idx] = selected.interval;
    for (let i = 0; i < idx; i++) {
      intervals[i] = evalGrade(i + 1).interval;
    }

    const step = steps[idx];
    const overridesStep =
      step !== null && selected.interval !== step.intervalDays;
    const scheduledDays =
      step !== null && !overridesStep
        ? step.intervalDays
        : Math.min(
            calculateScheduleDay(
              intervals.slice(0, idx + 1),
              this.config.maximumInterval,
            ),
            this.config.maximumInterval,
          );

    const staysLearning =
      (grade === Rating.Again && overridesStep) ||
      scheduledDays < this.config.graduatingInterval;
    const nextState = staysLearning
      ? nextLearningState(card.state)
      : CardState.Review;
    const nextLearningStep = staysLearning ? (step ? step.nextStep : 0) : 0;

    const clampedDays = Math.max(0, scheduledDays);
    const finalScheduledDays = this.config.fractionalDays
      ? clampedDays
      : Math.floor(clampedDays);
    const isLapse = grade === Rating.Again && card.state === CardState.Review;
    const dueAtMs = Math.trunc(nowMs + scheduledDays * MS_PER_DAY);

    const nextCard = {
      cardId: card.cardId,
      dueAtMs,
      scheduledDays: finalScheduledDays,
      stability: selected.next.stability,
      stabilityFast: selected.next.stabilityFast,
      difficulty: selected.next.difficulty,
      state: nextState,
      reps: card.reps + 1,
      lapses: isLapse ? card.lapses + 1 : card.lapses,
      learningStep: nextLearningStep,
      lastReviewAtMs: nowMs,
    };

    return {
      grade,
      prevCard: { ...card },
      nextCard,
      elapsedDays,
      retrievability,
      nextIntervalLabel: formatIntervalLabel(nextCard.scheduledDays),
    };
  }

  preview(card, nowMs) {
    return Rating.ALL.map((g) => this.review(card, nowMs, g));
  }
}

export function createFsrs7Scheduler(config) {
  return new Fsrs7Scheduler(config);
}

const DEFAULT_ALGORITHM = new Fsrs7Algorithm();

/**
 * Smoothly upgrade legacy FSRS-4.5/5/6 card snapshot (lacking `stabilityFast`)
 * into a dual-stability FSRS-7 workbench card snapshot without losing schedule history.
 */
export function upgradeLegacyFsrsState(card) {
  if (!card || typeof card !== 'object') return card;
  const stability = Number.isFinite(card.stability) ? card.stability : 0;
  const hasValidFast =
    Number.isFinite(card.stabilityFast) &&
    (stability === 0 ? card.stabilityFast === 0 : card.stabilityFast > 0);
  const stabilityFast = hasValidFast
    ? card.stabilityFast
    : stability > 0
      ? clamp(
          roundTo(stability * 0.8, 8),
          FSRS7_MODEL_BOUNDS.stabilityFastMin,
          FSRS7_MODEL_BOUNDS.stabilityFastMax,
        )
      : 0;
  const difficulty = Number.isFinite(card.difficulty)
    ? card.state === 'new' && card.reps === 0
      ? card.difficulty
      : clamp(
          roundTo(card.difficulty, 8),
          FSRS7_MODEL_BOUNDS.dMin,
          FSRS7_MODEL_BOUNDS.dMax,
        )
    : 5;

  return {
    ...card,
    stability:
      stability > 0
        ? clamp(
            roundTo(stability, 8),
            FSRS7_MODEL_BOUNDS.sMin,
            FSRS7_MODEL_BOUNDS.sMax,
          )
        : 0,
    stabilityFast,
    difficulty,
    learningStep: Number.isInteger(card.learningStep) ? card.learningStep : 0,
    scheduledDays: Number.isFinite(card.scheduledDays) ? card.scheduledDays : 0,
    algorithm: 'fsrs7',
  };
}

export function cardRetrievability(
  card,
  now = Date.now(),
  weights = FSRS7_DEFAULT_WEIGHTS,
) {
  if (!card || card.state === 'new' || !card.reps) return null;
  const upgraded = upgradeLegacyFsrsState(card);
  if (upgraded.stability <= 0 || upgraded.stabilityFast <= 0) return null;
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const refIso = upgraded.lastReview || upgraded.due;
  const refMs = Date.parse(refIso);
  if (!Number.isFinite(refMs)) return null;
  const elapsedDays = Math.max(0, (nowMs - refMs) / MS_PER_DAY);
  const algo =
    weights === FSRS7_DEFAULT_WEIGHTS
      ? DEFAULT_ALGORITHM
      : new Fsrs7Algorithm(weights);
  return algo.curve(elapsedDays, upgraded).retrievability;
}

function addMinutes(now, minutes) {
  return new Date(now.getTime() + minutes * 60 * 1000).toISOString();
}

function addDays(now, days) {
  return new Date(Math.trunc(now.getTime() + days * MS_PER_DAY)).toISOString();
}

export function createInitialFsrsState(now, reason, enabled = true) {
  return {
    state: 'new',
    stability: 0,
    stabilityFast: 0,
    difficulty: 5,
    due: now.toISOString(),
    reps: 0,
    lapses: 0,
    learningStep: 0,
    scheduledDays: 0,
    enabled,
    enqueuedReason: reason,
    algorithm: 'fsrs7',
  };
}

export function scheduleFsrs(
  current,
  rating,
  now = new Date(),
  reason = 'default',
  options = {},
) {
  const prev = current
    ? upgradeLegacyFsrsState(current)
    : createInitialFsrsState(now, reason, true);
  const nowIso = now.toISOString();
  const desiredRetention = options.desiredRetention ?? 0.9;
  const maxInterval = options.maximumInterval ?? WORKBENCH_MAX_INTERVAL_DAYS;
  const algo = options.weights
    ? new Fsrs7Algorithm(clipFsrs7Parameters(options.weights))
    : DEFAULT_ALGORITHM;

  if (prev.state === 'new' || prev.reps === 0) {
    const nextMem = algo.nextState(null, 0, rating, null);
    if (rating === 1) {
      return {
        ...prev,
        enabled: true,
        state: 'learning',
        stability: nextMem.stability,
        stabilityFast: nextMem.stabilityFast,
        difficulty: nextMem.difficulty,
        due: addMinutes(now, 5),
        lastReview: nowIso,
        reps: 1,
        lapses: prev.lapses + 1,
        learningStep: 0,
        scheduledDays: roundTo(5 / MINUTES_PER_DAY, 6),
        algorithm: 'fsrs7',
      };
    }
    if (rating === 2) {
      return {
        ...prev,
        enabled: true,
        state: 'review',
        stability: nextMem.stability,
        stabilityFast: nextMem.stabilityFast,
        difficulty: nextMem.difficulty,
        due: addMinutes(now, 12 * 60),
        lastReview: nowIso,
        reps: 1,
        lapses: prev.lapses,
        learningStep: 0,
        scheduledDays: 0.5,
        algorithm: 'fsrs7',
      };
    }
    const interval = clamp(
      roundTo(algo.nextInterval(nextMem, desiredRetention), 4),
      1,
      maxInterval,
    );
    return {
      ...prev,
      enabled: true,
      state: 'review',
      stability: nextMem.stability,
      stabilityFast: nextMem.stabilityFast,
      difficulty: nextMem.difficulty,
      due: addDays(now, interval),
      lastReview: nowIso,
      reps: 1,
      lapses: prev.lapses,
      learningStep: 0,
      scheduledDays: interval,
      algorithm: 'fsrs7',
    };
  }

  const last = prev.lastReview ? new Date(prev.lastReview) : now;
  const elapsedDays = Math.max(
    0,
    (now.getTime() - last.getTime()) / MS_PER_DAY,
  );
  const mem = {
    stability: Math.max(FSRS7_MODEL_BOUNDS.sMin, prev.stability || 0.1),
    stabilityFast: Math.max(
      FSRS7_MODEL_BOUNDS.stabilityFastMin,
      prev.stabilityFast || Math.max(0.1, prev.stability || 0.1) * 0.8,
    ),
    difficulty: clamp(
      prev.difficulty || 5,
      FSRS7_MODEL_BOUNDS.dMin,
      FSRS7_MODEL_BOUNDS.dMax,
    ),
  };
  const r = algo.curve(elapsedDays, mem).retrievability;
  const nextMem = algo.nextState(mem, elapsedDays, rating, r);

  if (rating === 1) {
    return {
      ...prev,
      enabled: true,
      state: 'relearning',
      stability: nextMem.stability,
      stabilityFast: nextMem.stabilityFast,
      difficulty: nextMem.difficulty,
      due: addMinutes(now, 10),
      lastReview: nowIso,
      reps: prev.reps + 1,
      lapses: prev.lapses + 1,
      learningStep: 0,
      scheduledDays: roundTo(10 / MINUTES_PER_DAY, 6),
      retrievability: roundTo(r, 6),
      algorithm: 'fsrs7',
    };
  }

  const interval = clamp(
    roundTo(algo.nextInterval(nextMem, desiredRetention), 4),
    1,
    maxInterval,
  );
  return {
    ...prev,
    enabled: true,
    state: 'review',
    stability: nextMem.stability,
    stabilityFast: nextMem.stabilityFast,
    difficulty: nextMem.difficulty,
    due: addDays(now, interval),
    lastReview: nowIso,
    reps: prev.reps + 1,
    lapses: prev.lapses,
    learningStep: 0,
    scheduledDays: interval,
    retrievability: roundTo(r, 6),
    algorithm: 'fsrs7',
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

function formatOneDecimal(value) {
  const rounded = Math.round(value * 10) / 10;
  return Math.abs(rounded - Math.round(rounded)) < 1e-9
    ? String(Math.round(rounded))
    : rounded.toFixed(1);
}

export function formatIntervalLabel(days) {
  if (!Number.isFinite(days) || days <= 0) return '现在';
  if (days < 1 / MINUTES_PER_DAY) {
    const secs = Math.max(1, Math.round(days * SECONDS_PER_DAY));
    return secs >= 60 ? '1 分钟' : `${secs} 秒`;
  }
  if (days < 1 / 24) {
    const mins = Math.max(1, Math.round(days * MINUTES_PER_DAY));
    return mins >= 60 ? '1 小时' : `${mins} 分钟`;
  }
  if (days < 1) {
    const hours = days * 24;
    return hours >= 23.5 ? '1 天' : `${formatOneDecimal(hours)} 小时`;
  }
  if (days < 30) {
    const d = Math.max(1, Math.round(days));
    return d >= 30 ? '1 个月' : `${d} 天`;
  }
  if (days < 365) {
    const months = days / 30;
    return months >= 12 ? '1 年' : `${formatOneDecimal(months)} 个月`;
  }
  return `${formatOneDecimal(days / 365)} 年`;
}

export function formatNextInterval(card, now = new Date()) {
  const diffMs = Math.max(0, new Date(card.due).getTime() - now.getTime());
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)} 分钟`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.round(diffMs / MS_PER_DAY);
  if (days < 30) return `${days} 天`;
  const months = Math.round((days / 30) * 10) / 10;
  return `${months} 个月`;
}

function evaluateSequenceMetrics(sequences, weights) {
  const algo = new Fsrs7Algorithm(weights, FSRS7_MODEL_BOUNDS);
  let count = 0;
  let logLossSum = 0;
  let brierSum = 0;
  let recallSum = 0;
  let predSum = 0;

  for (const seq of sequences) {
    let mem = null;
    let prevMs = null;
    for (const ev of seq) {
      const rating = ev.rating;
      if (![1, 2, 3, 4].includes(rating)) continue;
      if (mem !== null) {
        let elapsedDays = ev.elapsedDays;
        if (!Number.isFinite(elapsedDays)) {
          elapsedDays =
            prevMs !== null && Number.isFinite(ev.timestampMs)
              ? Math.max(0, (ev.timestampMs - prevMs) / MS_PER_DAY)
              : 1;
        }
        const r = clamp(
          algo.curve(elapsedDays, mem).retrievability,
          1e-6,
          1 - 1e-6,
        );
        const y = rating === 1 ? 0 : 1;
        logLossSum += -(y * Math.log(r) + (1 - y) * Math.log(1 - r));
        brierSum += (r - y) ** 2;
        recallSum += y;
        predSum += r;
        count++;
        mem = algo.nextState(mem, elapsedDays, rating, r);
      } else {
        mem = algo.nextState(null, 0, rating, null);
      }
      if (Number.isFinite(ev.timestampMs)) prevMs = ev.timestampMs;
    }
  }

  if (count === 0) {
    return {
      sampleSize: 0,
      logLoss: null,
      brierScore: null,
      observedRetention: null,
      predictedRetention: null,
    };
  }
  return {
    sampleSize: count,
    logLoss: roundTo(logLossSum / count, 6),
    brierScore: roundTo(brierSum / count, 6),
    observedRetention: roundTo(recallSum / count, 4),
    predictedRetention: roundTo(predSum / count, 4),
  };
}

function buildReviewSequences(reviewEvents) {
  const byCard = new Map();
  let syntheticIdx = 0;
  for (const raw of reviewEvents || []) {
    if (!raw || typeof raw !== 'object') continue;
    const rating =
      Number(raw.rating ?? raw.fsrsRating) ||
      (raw.outcome === 'wrong'
        ? 1
        : raw.outcome === 'partial'
          ? 2
          : raw.outcome === 'correct'
            ? 3
            : 0);
    if (![1, 2, 3, 4].includes(rating)) continue;
    const cardKey =
      typeof raw.questionId === 'string' && raw.questionId
        ? raw.questionId
        : typeof raw.cardId === 'string' && raw.cardId
          ? raw.cardId
          : `card_${syntheticIdx++}`;
    const ts =
      typeof raw.timestampMs === 'number'
        ? raw.timestampMs
        : raw.timestamp
          ? Date.parse(raw.timestamp)
          : raw.occurredAt
            ? Date.parse(raw.occurredAt)
            : Number.NaN;
    const elapsedDays = Number.isFinite(raw.elapsedDays)
      ? Math.max(0, raw.elapsedDays)
      : Number.NaN;
    const list = byCard.get(cardKey) ?? [];
    list.push({ rating, timestampMs: ts, elapsedDays });
    byCard.set(cardKey, list);
  }
  for (const list of byCard.values()) {
    if (list.every((ev) => Number.isFinite(ev.timestampMs))) {
      list.sort((a, b) => a.timestampMs - b.timestampMs);
    }
  }
  return Array.from(byCard.values());
}

/**
 * Lightweight deterministic personal FSRS-7 parameter & desired-retention optimizer.
 * Evaluates binary cross-entropy log-loss & Brier score over historical review sequences,
 * optimizes key recall/decay/difficulty parameters via bounded coordinate search when
 * sufficient review history (>= 20 transitions) is available, and recommends a calibrated
 * desiredRetention in [0.78, 0.95].
 */
export function fitPersonalFsrsParams(reviewEvents, options = {}) {
  const baseRetention = clamp(options.desiredRetention ?? 0.9, 0.7, 0.97);
  const baseWeights = clipFsrs7Parameters(
    options.baseWeights ?? FSRS7_DEFAULT_WEIGHTS,
  );
  const sequences = buildReviewSequences(reviewEvents);
  const baseline = evaluateSequenceMetrics(sequences, baseWeights);

  if (baseline.sampleSize === 0) {
    return {
      weights: baseWeights,
      desiredRetention: baseRetention,
      recommendedRetention: baseRetention,
      sampleSize: 0,
      observedRetention: null,
      predictedRetention: null,
      baselineLogLoss: null,
      logLoss: null,
      brierScore: null,
      weightsAdapted: false,
    };
  }

  let bestWeights = Array.from(baseWeights);
  let bestMetrics = baseline;
  let weightsAdapted = false;

  // Adapt key stability/decay weights only with enough signal to avoid overfitting.
  if (baseline.sampleSize >= 20) {
    const tunableIndices = [0, 1, 2, 3, 4, 6, 7, 15, 23, 24];
    const stepMultipliers = [0.25, 0.1, 0.04];
    for (const relStep of stepMultipliers) {
      for (const idx of tunableIndices) {
        const [minB, maxB] = FSRS7_PARAM_BOUNDS[idx];
        const span = Math.max(0.05, Math.abs(bestWeights[idx]) * relStep);
        for (const dir of [-1, 1]) {
          const candidate = Array.from(bestWeights);
          candidate[idx] = clamp(bestWeights[idx] + dir * span, minB, maxB);
          const clipped = clipFsrs7Parameters(candidate);
          const metrics = evaluateSequenceMetrics(sequences, clipped);
          if (
            metrics.logLoss !== null &&
            metrics.logLoss + 1e-5 < bestMetrics.logLoss
          ) {
            bestWeights = clipped;
            bestMetrics = metrics;
            weightsAdapted = true;
          }
        }
      }
    }
  }

  // Calibrate recommended desired retention gently toward sustainable high-efficiency band.
  let recommendedRetention = baseRetention;
  if (baseline.sampleSize >= 10 && bestMetrics.observedRetention !== null) {
    const obs = bestMetrics.observedRetention;
    const gap = obs - baseRetention;
    if (gap < -0.08) {
      // Struggling below target: tighten retention slightly or lower target to reduce overload.
      recommendedRetention = roundTo(
        clamp(baseRetention - 0.03, 0.82, 0.95),
        2,
      );
    } else if (gap > 0.06 && baseRetention < 0.93) {
      recommendedRetention = roundTo(
        clamp(baseRetention + 0.02, 0.82, 0.94),
        2,
      );
    } else {
      recommendedRetention = roundTo(clamp(baseRetention, 0.82, 0.95), 2);
    }
  }

  return {
    weights: bestWeights,
    desiredRetention: baseRetention,
    recommendedRetention,
    sampleSize: bestMetrics.sampleSize,
    observedRetention: bestMetrics.observedRetention,
    predictedRetention: bestMetrics.predictedRetention,
    baselineLogLoss: baseline.logLoss,
    logLoss: bestMetrics.logLoss,
    brierScore: bestMetrics.brierScore,
    weightsAdapted,
  };
}

export { STATE_NAME_BY_CODE, STATE_CODE_BY_NAME };
