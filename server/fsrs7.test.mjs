import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CardState,
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_MODEL_BOUNDS,
  Fsrs7Algorithm,
  Fsrs7Scheduler,
  MS_PER_DAY,
  Rating,
  cardRetrievability,
  clipFsrs7Parameters,
  createFsrs7Card,
  createFsrs7Scheduler,
  createInitialFsrsState,
  fitPersonalFsrsParams,
  formatIntervalLabel,
  formatNextInterval,
  isFsrsDue,
  isFsrsNew,
  scheduleFsrs,
  upgradeLegacyFsrsState,
} from './practice/fsrs.mjs';

const fixturePath = fileURLToPath(
  new URL(
    '../crates/mw-learn/tests/fixtures/fsrs7_golden_1050.json',
    import.meta.url,
  ),
);

test('FSRS-7 matches all 1,050 Rust / ts-fsrs golden transitions within exact tolerance', () => {
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  assert.equal(fixture.cases.length, 150);

  let count = 0;
  for (const tc of fixture.cases) {
    const scheduler = createFsrs7Scheduler({
      desiredRetention: tc.desiredRetention,
      maximumInterval: tc.maximumInterval,
    });
    let card = scheduler.newCard(tc.initNowMs, tc.cardId);
    assert.equal(scheduler.forgettingCurve(card, tc.initNowMs), null);

    for (const step of tc.steps) {
      const outcome = scheduler.review(card, step.nowMs, step.grade);
      assert.deepEqual(outcome.prevCard, card);
      card = outcome.nextCard;
      const exp = step.expected;
      assert.ok(
        Math.abs(card.stability - exp.stability) < 1e-6,
        `${tc.cardId}: S ${card.stability} != ${exp.stability}`,
      );
      assert.ok(
        Math.abs(card.stabilityFast - exp.stabilityFast) < 1e-6,
        `${tc.cardId}: Sf ${card.stabilityFast} != ${exp.stabilityFast}`,
      );
      assert.ok(
        Math.abs(card.difficulty - exp.difficulty) < 1e-6,
        `${tc.cardId}: D ${card.difficulty} != ${exp.difficulty}`,
      );
      assert.ok(
        Math.abs(card.scheduledDays - exp.scheduledDays) < 1e-6,
        `${tc.cardId}: days ${card.scheduledDays} != ${exp.scheduledDays}`,
      );
      assert.ok(
        Math.abs(card.dueAtMs - exp.dueMs) <= 2,
        `${tc.cardId}: due ${card.dueAtMs} != ${exp.dueMs}`,
      );
      assert.equal(card.state, exp.state);
      assert.equal(card.reps, exp.reps);
      assert.equal(card.lapses, exp.lapses);
      assert.equal(card.learningStep, exp.learningStep);
      assert.equal(card.lastReviewAtMs, exp.lastReviewMs);
      count++;
    }

    // Also verify forgettingCurve & preview on matured card.
    const rLater = scheduler.forgettingCurve(
      card,
      card.lastReviewAtMs + MS_PER_DAY,
    );
    assert.ok(rLater > 0 && rLater < 1);
    const previews = scheduler.preview(card, card.dueAtMs);
    assert.equal(previews.length, 4);
  }
  assert.equal(count, 1050);
});

test('Fsrs7Scheduler validates config, handles non-fractional days, fixed steps, and bounds', () => {
  assert.throws(() => new Fsrs7Algorithm([1, 2, 3]), /34 finite/);
  assert.throws(
    () => new Fsrs7Scheduler({ desiredRetention: 1.2 }),
    /desiredRetention/,
  );
  assert.throws(
    () => new Fsrs7Scheduler({ maximumInterval: 0 }),
    /maximumInterval/,
  );
  assert.throws(
    () => new Fsrs7Scheduler({ graduatingInterval: 0 }),
    /graduatingInterval/,
  );
  assert.throws(
    () => new Fsrs7Scheduler({ learningSteps: ['bad'] }),
    /invalid learning step/,
  );
  assert.throws(
    () => new Fsrs7Scheduler({ learningSteps: ['10x'] }),
    /invalid learning step/,
  );
  assert.throws(
    () => new Fsrs7Scheduler({ learningSteps: ['-1m'] }),
    /invalid learning step/,
  );
  const badWeights = [...FSRS7_DEFAULT_WEIGHTS];
  badWeights[0] = -1;
  assert.throws(() => new Fsrs7Scheduler({ weights: badWeights }), /bounds/);
  assert.throws(() => clipFsrs7Parameters([1]), /34 weights/);

  // Clipping enforces monotonicity for initial stabilities and w[26] >= w[25].
  const raw = [...FSRS7_DEFAULT_WEIGHTS];
  raw[0] = 5;
  raw[1] = 2;
  raw[25] = 0.8;
  raw[26] = 0.6;
  raw[10] = Number.NaN;
  const clipped = clipFsrs7Parameters(raw);
  assert.ok(clipped[1] >= clipped[0]);
  assert.ok(clipped[26] >= clipped[25]);
  assert.ok(Number.isFinite(clipped[10]));

  // Fixed learning steps without model override & non-fractional days.
  const fixed = new Fsrs7Scheduler({
    learningSteps: ['1m', '2h', '1d'],
    allowModelOverride: false,
    fractionalDays: false,
    enableShortTerm: true,
  });
  const t0 = 1_767_258_000_000;
  const c0 = createFsrs7Card(t0, 'fixed');
  const r1 = fixed.review(c0, t0, Rating.Good);
  assert.equal(r1.nextCard.state, CardState.Learning);
  assert.equal(r1.nextCard.learningStep, 1);
  assert.equal(r1.nextCard.scheduledDays, 0);
  assert.throws(() => fixed.review(c0, t0, 5), /invalid FSRS-7 rating/);

  const noShortTerm = new Fsrs7Scheduler({ enableShortTerm: false });
  const rNoSt = noShortTerm.review(c0, t0, Rating.Again);
  assert.ok(rNoSt.nextCard.stability > 0);

  // Algorithm error edges and extreme desiredRetention (>=0.9999 -> 0, bisection fallback).
  const algo = new Fsrs7Algorithm(FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS);
  assert.throws(
    () =>
      algo.nextState({ stability: -1, stabilityFast: 1, difficulty: 5 }, 1, 3),
    /positive/,
  );
  assert.throws(
    () =>
      algo.nextState(
        { stability: 1, stabilityFast: 1, difficulty: 5 },
        1,
        3,
        1.5,
      ),
    /retrievability/,
  );
  assert.throws(
    () =>
      algo.nextInterval({ stability: 1, stabilityFast: 1, difficulty: 5 }, 0),
    /desired retention/,
  );
  assert.equal(
    algo.nextInterval(
      { stability: 5, stabilityFast: 4, difficulty: 5 },
      0.99995,
    ),
    0,
  );
  const longInterval = algo.nextInterval(
    { stability: 20_000, stabilityFast: 16_000, difficulty: 1 },
    0.05,
  );
  assert.ok(longInterval > 0 && longInterval <= FSRS7_MODEL_BOUNDS.sMax);
});

test('scheduleFsrs smoothly upgrades legacy FSRS-4.5/5/6 cards and preserves workbench contracts', () => {
  const t0 = new Date('2026-04-01T00:00:00.000Z');
  const legacyCard = {
    state: 'review',
    stability: 10,
    difficulty: 5.4,
    due: new Date(t0.getTime() + 10 * MS_PER_DAY).toISOString(),
    lastReview: t0.toISOString(),
    reps: 4,
    lapses: 1,
    enabled: true,
    enqueuedReason: 'default',
  };

  const upgraded = upgradeLegacyFsrsState(legacyCard);
  assert.equal(upgraded.stability, 10);
  assert.equal(upgraded.stabilityFast, 8);
  assert.equal(upgraded.difficulty, 5.4);
  assert.equal(upgraded.algorithm, 'fsrs7');

  const reviewAt = new Date(t0.getTime() + 10 * MS_PER_DAY);
  const r = cardRetrievability(legacyCard, reviewAt);
  assert.ok(r !== null && r > 0 && r < 1);
  assert.equal(
    cardRetrievability(createInitialFsrsState(t0, 'default'), t0),
    null,
  );

  const nextGood = scheduleFsrs(legacyCard, 3, reviewAt, 'default');
  assert.equal(nextGood.algorithm, 'fsrs7');
  assert.equal(nextGood.state, 'review');
  assert.ok(nextGood.stability > legacyCard.stability);
  assert.ok(nextGood.stabilityFast > 0);
  assert.equal(nextGood.reps, 5);
  assert.equal(nextGood.lapses, 1);

  const nextAgain = scheduleFsrs(legacyCard, 1, reviewAt, 'default');
  assert.equal(nextAgain.state, 'relearning');
  assert.equal(nextAgain.lapses, 2);
  assert.ok(nextAgain.stabilityFast <= nextAgain.stability * 0.8 + 1e-6);

  // Interval label coverage across units.
  assert.equal(formatIntervalLabel(0), '现在');
  assert.equal(formatIntervalLabel(20 / 86_400), '20 秒');
  assert.equal(formatIntervalLabel(1 / 1440), '1 分钟');
  assert.equal(formatIntervalLabel(3 / 24), '3 小时');
  assert.equal(formatIntervalLabel(23.9 / 24), '1 天');
  assert.equal(formatIntervalLabel(5), '5 天');
  assert.equal(formatIntervalLabel(36), '1.2 个月');
  assert.equal(formatIntervalLabel(547.5), '1.5 年');
  assert.match(
    formatNextInterval(
      { due: new Date(t0.getTime() + 2 * 60_000).toISOString() },
      t0,
    ),
    /分钟/,
  );
  assert.equal(isFsrsDue(null, t0), false);
  assert.equal(isFsrsNew(null, false), false);
});

test('fitPersonalFsrsParams calibrates retention and adapts weights on review history', () => {
  const empty = fitPersonalFsrsParams([]);
  assert.equal(empty.sampleSize, 0);
  assert.equal(empty.weightsAdapted, false);
  assert.equal(empty.recommendedRetention, 0.9);
  assert.equal(empty.logLoss, null);

  // Generate 30 deterministic transitions with strong forgetting at medium intervals
  // so bounded coordinate search measurably reduces log-loss and adjusts retention.
  const events = [];
  const baseMs = Date.UTC(2026, 0, 1);
  for (let card = 0; card < 6; card++) {
    let t = baseMs;
    const ratings = [3, 1, 3, 1, 2, 1];
    for (let step = 0; step < ratings.length; step++) {
      events.push({
        questionId: `q_${card}`,
        timestamp: new Date(t).toISOString(),
        rating: ratings[step],
      });
      t += (step + 2) * 3 * MS_PER_DAY;
    }
  }
  const fitted = fitPersonalFsrsParams(events, { desiredRetention: 0.9 });
  assert.equal(fitted.sampleSize, 30);
  assert.ok(fitted.logLoss !== null && fitted.baselineLogLoss !== null);
  assert.ok(fitted.logLoss <= fitted.baselineLogLoss + 1e-9);
  assert.ok(fitted.brierScore >= 0 && fitted.brierScore <= 1);
  assert.ok(fitted.observedRetention < 0.8);
  assert.ok(fitted.recommendedRetention < 0.9);
  assert.equal(fitted.weights.length, 34);
  assert.equal(fitted.weightsAdapted, true);

  // High-retention learner recommends gentle retention bump.
  const strongEvents = [];
  for (let card = 0; card < 4; card++) {
    let t = baseMs;
    for (let step = 0; step < 5; step++) {
      strongEvents.push({
        questionId: `s_${card}`,
        timestampMs: t,
        outcome: 'correct',
      });
      t += (step + 1) * 5 * MS_PER_DAY;
    }
  }
  const strong = fitPersonalFsrsParams(strongEvents, {
    desiredRetention: 0.88,
  });
  assert.equal(strong.observedRetention, 1);
  assert.ok(strong.recommendedRetention >= 0.88);
});
