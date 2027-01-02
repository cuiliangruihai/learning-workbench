//! Exact Rust port of `ts-fsrs@6.0.0` FSRS-7 dual-stability spaced repetition engine,
//! with snapshot and upgrade support for legacy FSRS-6 and SM-2-OSR schedules.

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use mw_core::{Fsrs7ScheduleSnapshot, MwError, MwResult};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const MS_PER_DAY: f64 = 86_400_000.0;
pub const SECONDS_PER_DAY: f64 = 86_400.0;
pub const MINUTES_PER_DAY: f64 = 1_440.0;
pub const SECONDS_PER_MINUTE: f64 = 60.0;

const MIN_T: f64 = 1.0 / SECONDS_PER_DAY;
const DR_MIN: f64 = 1e-4;
const DR_MAX: f64 = 0.9999;

/// Exact 34 default FSRS-7 weights from `ts-fsrs@6.0.0`.
pub const FSRS7_DEFAULT_WEIGHTS: [f64; 34] = [
    0.1104, 2.2395, 3.9221, 11.7841, 6.1686, 0.6457, 3.6807, 1.9795, 0.0, 1.3826, 0.7024, 0.5999,
    0.8146, 0.6398, 1.0, 1.3207, 0.6707, 3.8668, 0.4416, 0.0934, 1.8631, 0.6162, 1.0869, 0.1567,
    0.0801, 0.2421, 0.9464, 0.1433, 0.7145, 0.0, 0.5667, 0.3734, 0.5333, 0.3048,
];

/// Default decay for legacy schedule snapshots.
pub const FSRS6_DECAY: f64 = 0.1542;

pub const LEGACY_MIN_EASE: f64 = 130.0;
pub const LEGACY_MAX_EASE: f64 = 370.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fsrs7ModelBounds {
    pub s_min: f64,
    pub s_max: f64,
    pub stability_fast_min: f64,
    pub stability_fast_max: f64,
    pub d_min: f64,
    pub d_max: f64,
}

pub const FSRS7_MODEL_BOUNDS: Fsrs7ModelBounds = Fsrs7ModelBounds {
    s_min: 1e-4,
    s_max: 36_500.0,
    stability_fast_min: 1e-4,
    stability_fast_max: 36_500.0,
    d_min: 1.0,
    d_max: 10.0,
};

const FSRS7_PARAM_BOUNDS: [(f64, f64); 34] = [
    (FSRS7_MODEL_BOUNDS.s_min, 50.0),
    (FSRS7_MODEL_BOUNDS.s_min, 100.0),
    (FSRS7_MODEL_BOUNDS.s_min, 100.0),
    (FSRS7_MODEL_BOUNDS.s_min, 100.0),
    (FSRS7_MODEL_BOUNDS.d_min, FSRS7_MODEL_BOUNDS.d_max),
    (1e-3, 4.0),
    (0.1, 4.0),
    (0.0, 4.0),
    (0.0, 1.2),
    (0.3, 3.0),
    (0.01, 1.5),
    (0.1, 1.0),
    (0.0, 3.5),
    (0.0, 1.0),
    (1.0, 7.0),
    (0.0, 4.0),
    (0.0, 2.0),
    (0.5, 6.0),
    (1e-3, 1.5),
    (1e-3, 1.0),
    (0.0, 5.0),
    (0.0, 1.0),
    (1.0, 7.0),
    (0.01, 0.25),
    (0.01, 0.95),
    (0.2, 0.85),
    (0.5, 0.99),
    (0.01, 1.0),
    (0.1, 1.0),
    (0.0, 0.9),
    (0.1, 1.1),
    (0.0, 1.0),
    (0.0, 0.6),
    (0.0, 0.6),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[repr(u8)]
pub enum Rating {
    Again = 1,
    Hard = 2,
    Good = 3,
    Easy = 4,
}

impl Rating {
    pub const ALL: [Rating; 4] = [Rating::Again, Rating::Hard, Rating::Good, Rating::Easy];

    pub fn from_u8(value: u8) -> MwResult<Self> {
        match value {
            1 => Ok(Self::Again),
            2 => Ok(Self::Hard),
            3 => Ok(Self::Good),
            4 => Ok(Self::Easy),
            _ => Err(MwError::InvalidArgument(format!(
                "invalid FSRS-7 rating {value}, expected 1..=4"
            ))),
        }
    }

    #[inline]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    #[inline]
    pub const fn index(self) -> usize {
        (self as usize) - 1
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum CardState {
    New = 0,
    Learning = 1,
    Review = 2,
    Relearning = 3,
}

impl CardState {
    pub fn from_u8(value: u8) -> MwResult<Self> {
        match value {
            0 => Ok(Self::New),
            1 => Ok(Self::Learning),
            2 => Ok(Self::Review),
            3 => Ok(Self::Relearning),
            _ => Err(MwError::CorruptData(format!(
                "invalid FSRS card state {value}, expected 0..=3"
            ))),
        }
    }

    #[inline]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    #[inline]
    pub const fn next_learning_state(self) -> Self {
        match self {
            Self::New => Self::Learning,
            Self::Review => Self::Relearning,
            other => other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MemoryState {
    pub stability: f64,
    pub stability_fast: f64,
    pub difficulty: f64,
}

impl MemoryState {
    pub const ZERO: Self = Self {
        stability: 0.0,
        stability_fast: 0.0,
        difficulty: 0.0,
    };

    #[inline]
    pub fn is_zero(self) -> bool {
        self.stability == 0.0 && self.stability_fast == 0.0 && self.difficulty == 0.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FastParams {
    pub decay: f64,
    pub scale: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FastComponent {
    pub recall: f64,
    pub derivative: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CurveParams {
    pub fast: FastParams,
    pub decay: f64,
    pub scale: f64,
    pub weight1: f64,
    pub weight2: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CurvePoint {
    pub retrievability: f64,
    pub derivative: f64,
    pub fast: f64,
    pub slow: f64,
    pub fast_weight: f64,
    pub slow_weight: f64,
    pub total: f64,
}

/// JS-exact `clamp3(value, min, max) = Math.min(Math.max(value, min), max)` (propagates NaN).
#[inline]
pub fn clamp(value: f64, min: f64, max: f64) -> f64 {
    if value.is_nan() {
        return f64::NAN;
    }
    if value < min {
        min
    } else if value > max {
        max
    } else {
        value
    }
}

/// Exact ECMAScript `Math.round` semantics (rounds half toward `+∞`).
#[inline]
pub fn js_math_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let floored = x.floor();
    if x - floored >= 0.5 {
        floored + 1.0
    } else {
        floored
    }
}

/// Exact JS `roundTo(num, decimals) = Math.round(num * 10**decimals) / 10**decimals`.
#[inline]
pub fn round_to(num: f64, decimals: u32) -> f64 {
    let factor = 10_f64.powi(decimals as i32);
    js_math_round(num * factor) / factor
}

pub fn prepare_fast(w: &[f64; 34], s_fast: f64) -> FastParams {
    let decay = -clamp(w[23] * s_fast.powf(w[33] - 0.3), 0.01, 0.95);
    let scale = ((w[25].ln() / decay).min(60.0).exp() - 1.0) / s_fast;
    FastParams { decay, scale }
}

pub fn fast_component(t: f64, params: FastParams) -> FastComponent {
    let days = t.max(0.0);
    let base = 1.0 + params.scale * days;
    FastComponent {
        recall: base.powf(params.decay),
        derivative: params.decay * base.powf(params.decay - 1.0) * params.scale,
    }
}

pub fn prepare_curve(w: &[f64; 34], state: MemoryState, bounds: &Fsrs7ModelBounds) -> CurveParams {
    let s = clamp(state.stability, bounds.s_min, bounds.s_max);
    let s_fast = clamp(
        state.stability_fast,
        bounds.stability_fast_min,
        bounds.stability_fast_max,
    );
    let d = clamp(state.difficulty, bounds.d_min, bounds.d_max);
    let fast = prepare_fast(w, s_fast);
    let decay = -clamp(w[24], 0.01, 0.95);
    let scale = (w[26].powf(1.0 / decay) - 1.0) * ((d - 5.0) * (w[32] - 0.3)).exp() / s;
    let weight1 = w[27] * s_fast.powf(-w[29]);
    let weight2 = w[28] * s.powf(w[30]) * ((d - 5.0) * (w[31] - 0.5)).exp();
    CurveParams {
        fast,
        decay,
        scale,
        weight1,
        weight2,
        total: weight1 + weight2,
    }
}

pub fn compute_curve(t: f64, params: &CurveParams) -> CurvePoint {
    let days = t.max(0.0);
    let fast = fast_component(days, params.fast);
    let base = 1.0 + params.scale * days;
    let slow = base.powf(params.decay);
    let derivative = params.decay * base.powf(params.decay - 1.0) * params.scale;
    CurvePoint {
        retrievability: (params.weight1 * fast.recall + params.weight2 * slow) / params.total
            * 0.99998
            + 1e-5,
        derivative: (params.weight1 * fast.derivative + params.weight2 * derivative) / params.total
            * 0.99998,
        fast: fast.recall,
        slow,
        fast_weight: params.weight1,
        slow_weight: params.weight2,
        total: params.total,
    }
}

pub fn clip_fsrs7_parameters(parameters: &[f64; 34]) -> [f64; 34] {
    let mut clipped = *parameters;
    for (index, &(min, max)) in FSRS7_PARAM_BOUNDS.iter().enumerate() {
        let low = if index > 0 && index < 4 {
            min.max(clipped[index - 1])
        } else if index == 26 {
            min.max(clipped[25])
        } else {
            min
        };
        let value = if clipped[index].is_finite() {
            clipped[index]
        } else {
            low
        };
        clipped[index] = clamp(value, low, max);
    }
    clipped
}

/// Core FSRS-7 dual-stability memory model (`ts-fsrs@6.0.0` `FSRS7Algorithm`).
#[derive(Debug, Clone)]
pub struct Fsrs7Algorithm {
    weights: [f64; 34],
    bounds: Fsrs7ModelBounds,
    log_s_max: f64,
    log_min_t: f64,
}

impl Default for Fsrs7Algorithm {
    fn default() -> Self {
        Self {
            weights: FSRS7_DEFAULT_WEIGHTS,
            bounds: FSRS7_MODEL_BOUNDS,
            log_s_max: FSRS7_MODEL_BOUNDS.s_max.ln(),
            log_min_t: MIN_T.ln(),
        }
    }
}

impl Fsrs7Algorithm {
    pub fn new(weights: [f64; 34], bounds: Fsrs7ModelBounds) -> MwResult<Self> {
        if !weights.iter().all(|w| w.is_finite()) {
            return Err(MwError::InvalidArgument(
                "FSRS7Algorithm requires exactly 34 finite weights".into(),
            ));
        }
        Ok(Self {
            weights,
            bounds,
            log_s_max: bounds.s_max.ln(),
            log_min_t: MIN_T.ln(),
        })
    }

    pub fn init_stability(&self, grade: Rating) -> f64 {
        clamp(
            self.weights[grade.index()],
            self.bounds.s_min,
            self.bounds.s_max,
        )
    }

    pub fn init_difficulty(&self, grade: Rating) -> f64 {
        let w = &self.weights;
        w[4] - (w[5] * (grade.as_u8() as f64 - 1.0)).exp() + 1.0
    }

    pub fn curve(&self, t: f64, state: MemoryState) -> CurvePoint {
        compute_curve(t, &prepare_curve(&self.weights, state, &self.bounds))
    }

    /// Raw fractional days for desired retention in `(0, 1)`; rates `>= 0.9999` yield `0.0`.
    pub fn next_interval(&self, state: MemoryState, desired_retention: f64) -> MwResult<f64> {
        if !desired_retention.is_finite() || desired_retention <= 0.0 || desired_retention >= 1.0 {
            return Err(MwError::InvalidArgument(
                "desired retention rate should be in the range (0, 1)".into(),
            ));
        }
        let target = clamp(desired_retention, DR_MIN, DR_MAX);
        if target >= 0.9999 {
            return Ok(0.0);
        }
        let s = clamp(state.stability, self.bounds.s_min, self.bounds.s_max);
        let s_fast = clamp(
            state.stability_fast,
            self.bounds.stability_fast_min,
            self.bounds.stability_fast_max,
        );
        let max_stability = s.max(s_fast);
        let params = prepare_curve(&self.weights, state, &self.bounds);

        let mut log_t = max_stability.ln();
        for _ in 0..7 {
            log_t = clamp(log_t, self.log_min_t, self.log_s_max);
            let t = clamp(log_t.exp(), MIN_T, self.bounds.s_max);
            let point = compute_curve(t, &params);
            let denom = (point.derivative * t).min(-1e-12);
            log_t -= clamp((point.retrievability - target) / denom, -4.0, 4.0);
            if !log_t.is_finite() {
                break;
            }
        }
        if log_t.is_finite() {
            let interval = clamp(log_t.exp(), 0.0, self.bounds.s_max);
            if (compute_curve(interval, &params).retrievability - target).abs() <= 1e-3 {
                return Ok(interval);
            }
        }

        let mut low = 0.0_f64;
        let mut high = max_stability.max(1.0).min(self.bounds.s_max);
        while compute_curve(high, &params).retrievability > target && high < self.bounds.s_max {
            high = (high * 2.0).min(self.bounds.s_max);
        }
        for _ in 0..50 {
            let mid = (low + high) / 2.0;
            if compute_curve(mid, &params).retrievability > target {
                low = mid;
            } else {
                high = mid;
            }
        }
        Ok((low + high) / 2.0)
    }

    pub fn next_stability(&self, s: f64, d: f64, r: f64, grade: Rating, start: usize) -> f64 {
        let w = &self.weights;
        let fail =
            w[start + 3] * ((s + 1.0).powf(w[start + 4]) - 1.0) * ((1.0 - r) * w[start + 5]).exp();
        let pls = s.min(fail);
        if grade == Rating::Again {
            return pls;
        }
        let hard_penalty = if grade == Rating::Hard {
            w[start + 6]
        } else {
            1.0
        };
        let easy_bonus = if grade == Rating::Easy {
            w[start + 7]
        } else {
            1.0
        };
        let increase = (w[start] - 1.5).exp()
            * (11.0 - d)
            * s.powf(-w[start + 1])
            * (((1.0 - r) * w[start + 2]).exp() - 1.0)
            * hard_penalty
            * easy_bonus
            + 1.0;
        pls.max(s * increase)
    }

    pub fn next_state(
        &self,
        memory_state: Option<MemoryState>,
        elapsed_days: f64,
        grade: Rating,
        retrievability: Option<f64>,
    ) -> MwResult<MemoryState> {
        let state = memory_state.unwrap_or(MemoryState::ZERO);
        if state.is_zero() {
            let stability = self.init_stability(grade);
            return Ok(MemoryState {
                stability: clamp(round_to(stability, 8), self.bounds.s_min, self.bounds.s_max),
                stability_fast: clamp(
                    round_to(stability * 0.8, 8),
                    self.bounds.stability_fast_min,
                    self.bounds.stability_fast_max,
                ),
                difficulty: clamp(
                    round_to(self.init_difficulty(grade), 8),
                    self.bounds.d_min,
                    self.bounds.d_max,
                ),
            });
        }
        if state.stability <= 0.0 || state.stability_fast <= 0.0 {
            return Err(MwError::InvalidArgument(
                "invalid FSRS-7 memory state: both stabilities must be positive".into(),
            ));
        }
        if let Some(r) = retrievability {
            if !r.is_finite() || r <= 0.0 || r >= 1.0 {
                return Err(MwError::InvalidArgument(
                    "retrievability should be in the range (0, 1)".into(),
                ));
            }
        }
        let s = clamp(state.stability, self.bounds.s_min, self.bounds.s_max);
        let s_fast = clamp(
            state.stability_fast,
            self.bounds.stability_fast_min,
            self.bounds.stability_fast_max,
        );
        let d = clamp(state.difficulty, self.bounds.d_min, self.bounds.d_max);
        let r = match retrievability {
            Some(r) => r,
            None => {
                compute_curve(elapsed_days, &prepare_curve(&self.weights, state, &self.bounds))
                    .retrievability
            }
        };

        let stability = self.next_stability(s, d, r, grade, 7);
        let fast_r = fast_component(elapsed_days, prepare_fast(&self.weights, s_fast)).recall;
        let mut stability_fast = self.next_stability(s_fast, d, fast_r, grade, 15);
        if grade == Rating::Again {
            stability_fast = stability_fast.min(stability * 0.8);
        }

        let mut delta_d = -self.weights[6] * (grade.as_u8() as f64 - 3.0);
        if grade == Rating::Again {
            delta_d *= r + 0.1;
        }
        let difficulty =
            0.01 * self.init_difficulty(Rating::Easy) + 0.99 * (d + (10.0 - d) * delta_d / 9.0);

        Ok(MemoryState {
            stability: clamp(round_to(stability, 8), self.bounds.s_min, self.bounds.s_max),
            stability_fast: clamp(
                round_to(stability_fast, 8),
                self.bounds.stability_fast_min,
                self.bounds.stability_fast_max,
            ),
            difficulty: clamp(round_to(difficulty, 8), self.bounds.d_min, self.bounds.d_max),
        })
    }
}

mod weights_serde {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S>(weights: &[f64; 34], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        weights.as_slice().serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<[f64; 34], D::Error>
    where
        D: Deserializer<'de>,
    {
        let vec = Vec::<f64>::deserialize(deserializer)?;
        vec.try_into().map_err(|v: Vec<f64>| {
            serde::de::Error::invalid_length(v.len(), &"an array of 34 FSRS-7 weights")
        })
    }
}

/// Scheduler configuration matching `createFsrs7` in `obsidian-spaced-repetition`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fsrs7Config {
    #[serde(with = "weights_serde")]
    pub weights: [f64; 34],
    pub desired_retention: f64,
    pub maximum_interval: u32,
    pub enable_short_term: bool,
    pub fractional_days: bool,
    pub learning_steps: Vec<String>,
    pub relearning_steps: Vec<String>,
    pub allow_model_override: bool,
    pub graduating_interval: f64,
    pub enable_fuzz: bool,
}

impl Default for Fsrs7Config {
    fn default() -> Self {
        Self {
            weights: FSRS7_DEFAULT_WEIGHTS,
            desired_retention: 0.9,
            maximum_interval: 36_525,
            enable_short_term: true,
            fractional_days: true,
            learning_steps: vec!["1m".to_string(), "10m".to_string()],
            relearning_steps: vec!["10m".to_string()],
            allow_model_override: true,
            graduating_interval: 1.0,
            enable_fuzz: false,
        }
    }
}

/// Persistent FSRS-7 scheduling state for a single flashcard.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fsrs7Card {
    pub card_id: String,
    pub due_at_ms: i64,
    pub scheduled_days: f64,
    pub stability: f64,
    pub stability_fast: f64,
    pub difficulty: f64,
    pub state: CardState,
    pub reps: u32,
    pub lapses: u32,
    pub learning_step: u32,
    pub last_review_at_ms: Option<i64>,
}

impl Fsrs7Card {
    pub fn new(now_ms: i64, card_id: Option<String>) -> Self {
        Self {
            card_id: card_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            due_at_ms: now_ms,
            scheduled_days: 0.0,
            stability: 0.0,
            stability_fast: 0.0,
            difficulty: 0.0,
            state: CardState::New,
            reps: 0,
            lapses: 0,
            learning_step: 0,
            last_review_at_ms: None,
        }
    }

    #[inline]
    pub fn memory_state(&self) -> MemoryState {
        MemoryState {
            stability: self.stability,
            stability_fast: self.stability_fast,
            difficulty: self.difficulty,
        }
    }

    /// Snapshot using a specific scheduler (e.g., custom weights) for retrievability.
    pub fn to_snapshot_with_scheduler(
        &self,
        scheduler: &Fsrs7Scheduler,
        now_ms: i64,
    ) -> Fsrs7ScheduleSnapshot {
        let due_iso = format_iso_utc_ms(self.due_at_ms).unwrap_or_else(|_| "-".to_string());
        let last_review_iso = self
            .last_review_at_ms
            .and_then(|ms| format_iso_utc_ms(ms).ok());
        Fsrs7ScheduleSnapshot {
            card_id: self.card_id.clone(),
            due_at_ms: self.due_at_ms,
            due_iso,
            scheduled_days: self.scheduled_days,
            stability: self.stability,
            stability_fast: self.stability_fast,
            difficulty: self.difficulty,
            state: self.state.as_u8(),
            reps: self.reps,
            lapses: self.lapses,
            learning_step: self.learning_step,
            last_review_at_ms: self.last_review_at_ms,
            last_review_iso,
            retrievability: scheduler.forgetting_curve(self, now_ms),
            algorithm: "fsrs7".to_string(),
        }
    }
}

/// Result of a single FSRS-7 review transition, retaining `prev_card` for clean 1-step undo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReviewOutcome {
    pub grade: Rating,
    pub prev_card: Fsrs7Card,
    pub next_card: Fsrs7Card,
    pub elapsed_days: f64,
    pub retrievability: Option<f64>,
    pub next_interval_label: String,
}

#[derive(Debug, Clone, Copy)]
struct LearningStepSpec {
    interval_days: f64,
    next_step: u32,
}

impl LearningStepSpec {
    fn from_minutes(minutes: f64, next_step: u32) -> Option<Self> {
        let minutes = js_math_round(minutes.max(0.0) * SECONDS_PER_MINUTE) / SECONDS_PER_MINUTE;
        (minutes > 0.0).then_some(Self {
            interval_days: minutes / MINUTES_PER_DAY,
            next_step,
        })
    }
}

/// Complete FSRS-7 scheduler with `ts-fsrs@6.0.0` middleware pipeline:
/// DesiredRetention -> Stats -> ScheduledDays -> LearningSteps -> MaximumInterval -> MonotonicInterval.
#[derive(Debug, Clone)]
pub struct Fsrs7Scheduler {
    config: Fsrs7Config,
    algorithm: Fsrs7Algorithm,
    learning_step_minutes: Vec<f64>,
    relearning_step_minutes: Vec<f64>,
}

impl Default for Fsrs7Scheduler {
    fn default() -> Self {
        Self {
            config: Fsrs7Config::default(),
            algorithm: Fsrs7Algorithm::default(),
            learning_step_minutes: vec![1.0, 10.0],
            relearning_step_minutes: vec![10.0],
        }
    }
}

impl Fsrs7Scheduler {
    pub fn new(config: Fsrs7Config) -> MwResult<Self> {
        if !config.desired_retention.is_finite()
            || config.desired_retention <= 0.0
            || config.desired_retention >= 1.0
        {
            return Err(MwError::InvalidArgument(
                "desired_retention must be finite and in (0, 1)".into(),
            ));
        }
        if config.maximum_interval == 0 {
            return Err(MwError::InvalidArgument(
                "maximum_interval must be > 0".into(),
            ));
        }
        if !config.graduating_interval.is_finite() || config.graduating_interval <= 0.0 {
            return Err(MwError::InvalidArgument(
                "graduating_interval must be finite and > 0".into(),
            ));
        }

        let learning_step_minutes = config
            .learning_steps
            .iter()
            .map(|s| parse_step_unit_to_minutes(s))
            .collect::<MwResult<Vec<_>>>()?;
        let relearning_step_minutes = config
            .relearning_steps
            .iter()
            .map(|s| parse_step_unit_to_minutes(s))
            .collect::<MwResult<Vec<_>>>()?;

        let clipped = clip_fsrs7_parameters(&config.weights);
        for (idx, (&orig, &clip)) in config.weights.iter().zip(clipped.iter()).enumerate() {
            if !orig.is_finite() || orig != clip {
                return Err(MwError::InvalidArgument(format!(
                    "FSRS-7 weight[{idx}] = {orig} is outside valid model bounds"
                )));
            }
        }

        let algorithm = Fsrs7Algorithm::new(config.weights, FSRS7_MODEL_BOUNDS)?;
        Ok(Self {
            config,
            algorithm,
            learning_step_minutes,
            relearning_step_minutes,
        })
    }

    pub fn new_card(&self, now_ms: i64, card_id: Option<String>) -> Fsrs7Card {
        Fsrs7Card::new(now_ms, card_id)
    }

    /// Current retrievability in `(0, 1)` for a scheduled card, or `None` if `New` / uninitialized.
    pub fn forgetting_curve(&self, card: &Fsrs7Card, now_ms: i64) -> Option<f64> {
        if card.state == CardState::New || card.stability <= 0.0 || card.stability_fast <= 0.0 {
            return None;
        }
        let ref_ms = card.last_review_at_ms.unwrap_or(card.due_at_ms);
        let elapsed_days = elapsed_days_between(ref_ms, now_ms, self.config.fractional_days);
        Some(
            self.algorithm
                .curve(elapsed_days, card.memory_state())
                .retrievability,
        )
    }

    /// Execute one FSRS-7 review transition matching `ts-fsrs@6.0.0` `BaseScheduler.review`.
    pub fn review(
        &self,
        card: &Fsrs7Card,
        now_ms: i64,
        grade: Rating,
    ) -> MwResult<ReviewOutcome> {
        let elapsed_days = if card.state == CardState::New {
            0.0
        } else {
            let ref_ms = card.last_review_at_ms.unwrap_or(card.due_at_ms);
            elapsed_days_between(ref_ms, now_ms, self.config.fractional_days)
        };

        let memory_state = card.memory_state();
        let retrievability = if card.state == CardState::New || memory_state.is_zero() {
            None
        } else {
            Some(
                self.algorithm
                    .curve(elapsed_days, memory_state)
                    .retrievability,
            )
        };

        let step_minutes: &[f64] = match card.state {
            _ if !self.config.enable_short_term => &[],
            CardState::Relearning | CardState::Review => &self.relearning_step_minutes,
            CardState::New | CardState::Learning => &self.learning_step_minutes,
        };
        let steps = calculate_learning_steps(step_minutes, card.state, card.learning_step);
        let eval_grade = |g: Rating| -> MwResult<(MemoryState, f64)> {
            let next =
                self.algorithm
                    .next_state(Some(memory_state), elapsed_days, g, retrievability)?;
            let interval = get_learning_step_interval(
                steps[g.index()],
                g,
                !step_minutes.is_empty(),
                &self.config,
                || {
                    self.algorithm
                        .next_interval(next, self.config.desired_retention)
                },
            )?;
            Ok((next, interval))
        };

        // Keep the selected grade's memory state. Lower grades constrain its interval.
        let (next_memory_state, grade_interval) = eval_grade(grade)?;
        let idx = grade.index();
        let mut intervals = [0.0; Rating::ALL.len()];
        intervals[idx] = grade_interval;
        for &prior in &Rating::ALL[..idx] {
            intervals[prior.index()] = eval_grade(prior)?.1;
        }

        // A fixed learning step takes precedence over monotonic and maximum interval limits.
        let step = steps[idx];
        let overrides_step = step.is_some_and(|step| grade_interval != step.interval_days);
        let scheduled_days = match step {
            Some(step) if !overrides_step => step.interval_days,
            _ => calculate_schedule_day(&intervals[..=idx], self.config.maximum_interval)
                .min(self.config.maximum_interval as f64),
        };

        let (next_state, next_learning_step) = if (grade == Rating::Again && overrides_step)
            || scheduled_days < self.config.graduating_interval
        {
            (
                card.state.next_learning_state(),
                step.map_or(0, |step| step.next_step),
            )
        } else {
            (CardState::Review, 0)
        };

        let clamped_days = scheduled_days.max(0.0);
        let final_scheduled_days = if self.config.fractional_days {
            clamped_days
        } else {
            clamped_days.floor()
        };

        let is_lapse = grade == Rating::Again && card.state == CardState::Review;
        let next_reps = card.reps.saturating_add(1);
        let next_lapses = if is_lapse {
            card.lapses.saturating_add(1)
        } else {
            card.lapses
        };

        // JS Date truncates the unrounded due time toward zero.
        let due_at_ms = (now_ms as f64 + scheduled_days * MS_PER_DAY).trunc() as i64;

        let next_card = Fsrs7Card {
            card_id: card.card_id.clone(),
            due_at_ms,
            scheduled_days: final_scheduled_days,
            stability: next_memory_state.stability,
            stability_fast: next_memory_state.stability_fast,
            difficulty: next_memory_state.difficulty,
            state: next_state,
            reps: next_reps,
            lapses: next_lapses,
            learning_step: next_learning_step,
            last_review_at_ms: Some(now_ms),
        };

        let next_interval_label = format_interval_label(next_card.scheduled_days);

        Ok(ReviewOutcome {
            grade,
            prev_card: card.clone(),
            next_card,
            elapsed_days,
            retrievability,
            next_interval_label,
        })
    }

    /// Preview all four ratings (`Again`, `Hard`, `Good`, `Easy`) without mutating state.
    pub fn preview(&self, card: &Fsrs7Card, now_ms: i64) -> MwResult<[ReviewOutcome; 4]> {
        Ok([
            self.review(card, now_ms, Rating::Again)?,
            self.review(card, now_ms, Rating::Hard)?,
            self.review(card, now_ms, Rating::Good)?,
            self.review(card, now_ms, Rating::Easy)?,
        ])
    }

    /// Review any parsed schedule (`FSRS-7`, legacy `FSRS-6`, or legacy `SM-2`),
    /// seamlessly upgrading legacy cards to FSRS-7 without losing due date, stability, or difficulty.
    pub fn review_parsed(
        &self,
        schedule: &ParsedSchedule,
        now_ms: i64,
        grade: Rating,
    ) -> MwResult<ReviewOutcome> {
        let upgraded = schedule.to_fsrs7_card();
        self.review(&upgraded, now_ms, grade)
    }
}

fn calculate_learning_steps(
    step_minutes: &[f64],
    state: CardState,
    learning_step: u32,
) -> [Option<LearningStepSpec>; 4] {
    let mut result = [None; 4];
    let step_idx = learning_step as usize;
    if step_idx >= step_minutes.len() {
        return result;
    }

    if state == CardState::Review {
        result[Rating::Again.index()] = LearningStepSpec::from_minutes(step_minutes[step_idx], 0);
        return result;
    }

    let first = step_minutes[0];
    let hard = match step_minutes.get(1) {
        None => first * 1.5,
        Some(second) => (first + second) / 2.0,
    };
    result[Rating::Again.index()] = LearningStepSpec::from_minutes(first, 0);
    result[Rating::Hard.index()] = LearningStepSpec::from_minutes(hard, learning_step);
    if let Some(&next) = step_minutes.get(step_idx + 1) {
        result[Rating::Good.index()] = LearningStepSpec::from_minutes(next, learning_step + 1);
    }
    result
}

fn get_learning_step_interval(
    step: Option<LearningStepSpec>,
    grade: Rating,
    has_steps: bool,
    config: &Fsrs7Config,
    model_interval: impl FnOnce() -> MwResult<f64>,
) -> MwResult<f64> {
    match step {
        Some(step) if !config.allow_model_override => Ok(step.interval_days),
        Some(step) if grade == Rating::Again => Ok(step
            .interval_days
            .max(model_interval()?.min(config.graduating_interval))),
        Some(step) => Ok(step.interval_days.max(model_interval()?)),
        None if grade != Rating::Again && has_steps => {
            Ok(model_interval()?.max(config.graduating_interval))
        }
        None => model_interval(),
    }
}

#[inline]
fn to_seconds(days: f64) -> f64 {
    js_math_round(days * SECONDS_PER_DAY)
}

fn calculate_schedule_day(candidates: &[f64], maximum_interval: u32) -> f64 {
    let max_i = maximum_interval as f64;
    let mut scheduled_day: Option<f64> = None;
    let mut sub_day = candidates[0];

    for (index, &interval) in candidates.iter().enumerate() {
        if interval >= 1.0 {
            let next = match scheduled_day {
                None => interval,
                Some(prev) => interval.max(prev + 1.0),
            };
            scheduled_day = Some(next.min(max_i));
        } else if scheduled_day.is_none() && index > 0 {
            let raised = interval.max(sub_day);
            sub_day = if sub_day > 0.0
                && to_seconds(interval) >= to_seconds(candidates[index - 1])
                && to_seconds(raised) == to_seconds(sub_day)
            {
                sub_day + 1.0 / SECONDS_PER_DAY
            } else {
                raised
            };
        }
    }

    scheduled_day.unwrap_or(sub_day)
}

fn elapsed_days_between(from_ms: i64, to_ms: i64, fractional_days: bool) -> f64 {
    if fractional_days {
        ((to_ms - from_ms) as f64 / MS_PER_DAY).max(0.0)
    } else {
        let d1 = from_ms.div_euclid(MS_PER_DAY as i64);
        let d2 = to_ms.div_euclid(MS_PER_DAY as i64);
        ((d2 - d1) as f64).max(0.0)
    }
}

fn parse_step_unit_to_minutes(step: &str) -> MwResult<f64> {
    let mut chars = step.chars();
    let Some(unit) = chars.next_back() else {
        return Err(MwError::InvalidArgument(format!(
            "invalid learning step unit: {step}"
        )));
    };
    let num_part = chars.as_str();
    if num_part.is_empty() {
        return Err(MwError::InvalidArgument(format!(
            "invalid learning step unit: {step}"
        )));
    }
    let value: f64 = num_part
        .parse()
        .map_err(|_| MwError::InvalidArgument(format!("invalid learning step value: {step}")))?;
    if !value.is_finite() || value < 0.0 {
        return Err(MwError::InvalidArgument(format!(
            "invalid learning step value: {step}"
        )));
    }
    let minutes = match unit {
        'm' => value,
        'h' => value * 60.0,
        'd' => value * MINUTES_PER_DAY,
        _ => {
            return Err(MwError::InvalidArgument(format!(
                "invalid learning step unit: {step}, expected m/h/d"
            )))
        }
    };
    if !minutes.is_finite() || !(minutes * 90_000.0).is_finite() {
        return Err(MwError::InvalidArgument(format!(
            "learning step value out of range: {step}"
        )));
    }
    Ok(minutes)
}

// ============================================================================
// Legacy FSRS-6 and SM-2-OSR snapshots and upgrades
// ============================================================================

/// Convert legacy SM-2 ease (130..=370) to FSRS difficulty (1.0..=10.0).
pub fn ease_to_difficulty(ease: f64) -> f64 {
    let clamped = clamp(ease, LEGACY_MIN_EASE, LEGACY_MAX_EASE);
    let normalized = (clamped - LEGACY_MIN_EASE) / (LEGACY_MAX_EASE - LEGACY_MIN_EASE);
    clamp(10.0 - normalized * 9.0, 1.0, 10.0)
}

/// FSRS-6 power-law forgetting curve: `(1 + factor * elapsed_days / stability) ^ (-decay_weight)`.
pub fn fsrs6_forgetting_curve(elapsed_days: f64, stability: f64, decay_weight: f64) -> f64 {
    if stability <= 0.0 {
        return 0.0;
    }
    let decay = -decay_weight;
    let factor = round_to((decay.recip() * 0.9_f64.ln()).exp() - 1.0, 8);
    round_to(
        (1.0 + factor * elapsed_days.max(0.0) / stability).powf(decay),
        8,
    )
}

/// Legacy FSRS-5/6 schedule parsed from `!fsrs,<due>,<interval>,<S>,<D>,<state>,<reps>,<lapses>,<step>,<last>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LegacyFsrs6Schedule {
    pub due_at_ms: i64,
    pub scheduled_days: f64,
    pub stability: f64,
    pub difficulty: f64,
    pub state: CardState,
    pub reps: u32,
    pub lapses: u32,
    pub learning_step: u32,
    pub last_review_at_ms: Option<i64>,
}

impl LegacyFsrs6Schedule {
    pub fn forgetting_curve(&self, now_ms: i64) -> Option<f64> {
        if self.state == CardState::New || self.stability <= 0.0 {
            return None;
        }
        let ref_ms = self.last_review_at_ms.unwrap_or(self.due_at_ms);
        let elapsed_days = elapsed_days_between(ref_ms, now_ms, true);
        Some(fsrs6_forgetting_curve(
            elapsed_days,
            self.stability,
            FSRS6_DECAY,
        ))
    }

    /// Upgrade a legacy FSRS-6 schedule into an `Fsrs7Card` without losing due date,
    /// stability, difficulty, reps, lapses, or review history.
    pub fn to_fsrs7_card(&self, card_id: Option<String>) -> Fsrs7Card {
        let (stability, stability_fast, difficulty) = if self.state == CardState::New
            && self.stability == 0.0
            && self.difficulty == 0.0
        {
            (0.0, 0.0, 0.0)
        } else {
            let s = clamp(
                round_to(self.stability.max(FSRS7_MODEL_BOUNDS.s_min), 8),
                FSRS7_MODEL_BOUNDS.s_min,
                FSRS7_MODEL_BOUNDS.s_max,
            );
            let s_fast = clamp(
                round_to(s * 0.8, 8),
                FSRS7_MODEL_BOUNDS.stability_fast_min,
                FSRS7_MODEL_BOUNDS.stability_fast_max,
            );
            let d = clamp(
                round_to(self.difficulty, 8),
                FSRS7_MODEL_BOUNDS.d_min,
                FSRS7_MODEL_BOUNDS.d_max,
            );
            (s, s_fast, d)
        };

        Fsrs7Card {
            card_id: card_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            due_at_ms: self.due_at_ms,
            scheduled_days: self.scheduled_days.max(0.0),
            stability,
            stability_fast,
            difficulty,
            state: self.state,
            reps: self.reps,
            lapses: self.lapses,
            learning_step: self.learning_step,
            last_review_at_ms: self.last_review_at_ms,
        }
    }

    pub fn to_snapshot(&self, now_ms: i64) -> Fsrs7ScheduleSnapshot {
        let due_iso = format_iso_utc_ms(self.due_at_ms).unwrap_or_else(|_| "-".to_string());
        let last_review_iso = self
            .last_review_at_ms
            .and_then(|ms| format_iso_utc_ms(ms).ok());
        Fsrs7ScheduleSnapshot {
            card_id: String::new(),
            due_at_ms: self.due_at_ms,
            due_iso,
            scheduled_days: self.scheduled_days,
            stability: self.stability,
            stability_fast: 0.0,
            difficulty: self.difficulty,
            state: self.state.as_u8(),
            reps: self.reps,
            lapses: self.lapses,
            learning_step: self.learning_step,
            last_review_at_ms: self.last_review_at_ms,
            last_review_iso,
            retrievability: self.forgetting_curve(now_ms),
            algorithm: "fsrs6".to_string(),
        }
    }
}

/// Legacy SM-2-OSR schedule parsed from `!<YYYY-MM-DD>,<interval>,<ease>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LegacySm2Schedule {
    pub due_at_ms: i64,
    pub due_date: String,
    pub interval: f64,
    pub ease: f64,
}

impl LegacySm2Schedule {
    /// Convert a legacy SM-2-OSR schedule into an `Fsrs7Card` matching `sm2ScheduleToFsrsCard`.
    pub fn to_fsrs7_card(&self, card_id: Option<String>) -> Fsrs7Card {
        let interval = js_math_round(self.interval).max(1.0);
        let stability = clamp(
            round_to(interval.max(0.1), 8),
            FSRS7_MODEL_BOUNDS.s_min,
            FSRS7_MODEL_BOUNDS.s_max,
        );
        let stability_fast = clamp(
            round_to(stability * 0.8, 8),
            FSRS7_MODEL_BOUNDS.stability_fast_min,
            FSRS7_MODEL_BOUNDS.stability_fast_max,
        );
        let difficulty = clamp(
            round_to(ease_to_difficulty(self.ease), 8),
            FSRS7_MODEL_BOUNDS.d_min,
            FSRS7_MODEL_BOUNDS.d_max,
        );
        let last_review_at_ms = Some(self.due_at_ms - (interval * MS_PER_DAY).round() as i64);
        let reps = js_math_round((interval + 1.0).log2()).max(1.0) as u32;

        Fsrs7Card {
            card_id: card_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            due_at_ms: self.due_at_ms,
            scheduled_days: interval,
            stability,
            stability_fast,
            difficulty,
            state: CardState::Review,
            reps,
            lapses: 0,
            learning_step: 0,
            last_review_at_ms,
        }
    }

    pub fn to_snapshot(&self, now_ms: i64) -> Fsrs7ScheduleSnapshot {
        let due_iso = format_iso_utc_ms(self.due_at_ms).unwrap_or_else(|_| self.due_date.clone());
        let interval = self.interval.max(1.0);
        let last_review_ms = self.due_at_ms - (interval * MS_PER_DAY).round() as i64;
        let last_review_iso = format_iso_utc_ms(last_review_ms).ok();
        let difficulty = round_to(ease_to_difficulty(self.ease), 8);
        let elapsed = elapsed_days_between(last_review_ms, now_ms, true);
        let retrievability = Some(fsrs6_forgetting_curve(elapsed, interval, FSRS6_DECAY));
        Fsrs7ScheduleSnapshot {
            card_id: String::new(),
            due_at_ms: self.due_at_ms,
            due_iso,
            scheduled_days: interval,
            stability: interval,
            stability_fast: 0.0,
            difficulty,
            state: CardState::Review.as_u8(),
            reps: js_math_round((interval + 1.0).log2()).max(1.0) as u32,
            lapses: 0,
            learning_step: 0,
            last_review_at_ms: Some(last_review_ms),
            last_review_iso,
            retrievability,
            algorithm: "sm2".to_string(),
        }
    }
}

/// Unified parsed schedule across FSRS-7, legacy FSRS-6, and legacy SM-2-OSR.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ParsedSchedule {
    Fsrs7(Fsrs7Card),
    Fsrs6(LegacyFsrs6Schedule),
    Sm2(LegacySm2Schedule),
}

impl ParsedSchedule {
    pub fn algorithm(&self) -> &'static str {
        match self {
            Self::Fsrs7(_) => "fsrs7",
            Self::Fsrs6(_) => "fsrs6",
            Self::Sm2(_) => "sm2",
        }
    }

    /// Convert/upgrade to `Fsrs7Card` while preserving existing due date, stability, and difficulty.
    pub fn to_fsrs7_card(&self) -> Fsrs7Card {
        match self {
            Self::Fsrs7(c) => c.clone(),
            Self::Fsrs6(c) => c.to_fsrs7_card(None),
            Self::Sm2(c) => c.to_fsrs7_card(None),
        }
    }

    pub fn to_snapshot(&self, now_ms: i64) -> Fsrs7ScheduleSnapshot {
        let scheduler = Fsrs7Scheduler::default();
        self.to_snapshot_with_scheduler(&scheduler, now_ms)
    }

    pub fn to_snapshot_with_scheduler(
        &self,
        scheduler: &Fsrs7Scheduler,
        now_ms: i64,
    ) -> Fsrs7ScheduleSnapshot {
        match self {
            Self::Fsrs7(c) => c.to_snapshot_with_scheduler(scheduler, now_ms),
            Self::Fsrs6(c) => c.to_snapshot(now_ms),
            Self::Sm2(c) => c.to_snapshot(now_ms),
        }
    }
}

// ============================================================================
// Formatting Helpers (ISO-8601 UTC ms & Chinese Interval Labels)
// ============================================================================

/// Format Unix epoch milliseconds as JS `Date.prototype.toISOString()` (`YYYY-MM-DDTHH:MM:SS.sssZ`).
pub fn format_iso_utc_ms(ms: i64) -> MwResult<String> {
    let dt = DateTime::<Utc>::from_timestamp_millis(ms).ok_or_else(|| {
        MwError::InvalidArgument(format!("timestamp out of range for ISO-8601 UTC: {ms}"))
    })?;
    Ok(dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
}

/// Parse an RFC3339 / ISO-8601 timestamp string into Unix epoch milliseconds.
pub fn parse_iso_utc_ms(raw: &str) -> MwResult<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(MwError::CorruptData("empty ISO-8601 timestamp".into()));
    }
    let dt = DateTime::parse_from_rfc3339(trimmed).map_err(|err| {
        MwError::CorruptData(format!("invalid ISO-8601 timestamp `{trimmed}`: {err}"))
    })?;
    Ok(dt.timestamp_millis())
}

/// Parse a `YYYY-MM-DD` date string into UTC midnight epoch milliseconds.
pub(crate) fn parse_ymd_utc_ms(raw: &str) -> MwResult<(NaiveDate, i64)> {
    let trimmed = raw.trim();
    let date = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|err| {
        MwError::CorruptData(format!("invalid YYYY-MM-DD date `{trimmed}`: {err}"))
    })?;
    let dt = Utc
        .with_ymd_and_hms(date.year(), date.month(), date.day(), 0, 0, 0)
        .single()
        .ok_or_else(|| MwError::CorruptData(format!("ambiguous UTC date `{trimmed}`")))?;
    Ok((date, dt.timestamp_millis()))
}

use chrono::Datelike;

/// Format an interval in days into a human-readable Chinese label
/// (e.g. `"1 分钟"`, `"10 分钟"`, `"5 天"`, `"1.2 个月"`, `"1.5 年"`).
pub fn format_interval_label(days: f64) -> String {
    if !days.is_finite() || days <= 0.0 {
        return "现在".to_string();
    }
    if days < 1.0 / MINUTES_PER_DAY {
        let secs = js_math_round(days * SECONDS_PER_DAY).max(1.0) as u64;
        if secs >= 60 {
            return "1 分钟".to_string();
        }
        return format!("{secs} 秒");
    }
    if days < 1.0 / 24.0 {
        let mins = js_math_round(days * MINUTES_PER_DAY).max(1.0) as u64;
        if mins >= 60 {
            return "1 小时".to_string();
        }
        return format!("{mins} 分钟");
    }
    if days < 1.0 {
        let hours = days * 24.0;
        if hours >= 23.5 {
            return "1 天".to_string();
        }
        return format!("{} 小时", format_one_decimal(hours));
    }
    if days < 30.0 {
        let d = js_math_round(days).max(1.0) as u64;
        if d >= 30 {
            return "1 个月".to_string();
        }
        return format!("{d} 天");
    }
    if days < 365.0 {
        let months = days / 30.0;
        if months >= 12.0 {
            return "1 年".to_string();
        }
        return format!("{} 个月", format_one_decimal(months));
    }
    let years = days / 365.0;
    format!("{} 年", format_one_decimal(years))
}

fn format_one_decimal(value: f64) -> String {
    let rounded = js_math_round(value * 10.0) / 10.0;
    if (rounded - rounded.round()).abs() < 1e-9 {
        format!("{}", rounded.round() as u64)
    } else {
        format!("{rounded:.1}")
    }
}

// ============================================================================
// Personal Parameter Calibration & Log-Loss Evaluation
// ============================================================================

/// Single historical review event used for FSRS-7 log-loss evaluation and calibration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewLogEntry {
    pub card_id: String,
    pub review_at_ms: i64,
    pub rating: Rating,
}

/// Goodness-of-fit metrics for FSRS-7 retrievability predictions over historical reviews.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationMetrics {
    pub sample_count: usize,
    pub log_loss: f64,
    pub rmse: f64,
    pub mean_predicted_retention: f64,
    pub observed_retention: f64,
    pub retention_gap: f64,
}

/// Recommended personal desired retention calibrated from review history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesiredRetentionCalibration {
    pub current_desired_retention: f64,
    pub recommended_desired_retention: f64,
    pub observed_retention: f64,
    pub predicted_retention: f64,
    pub sample_count: usize,
    pub log_loss: f64,
    pub rmse: f64,
    pub sufficient_data: bool,
}

/// Deterministic coordinate-descent options for personal FSRS-7 weight calibration.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeightCalibrationOptions {
    pub min_samples: usize,
    pub max_iterations: usize,
    pub regularization: f64,
}

impl Default for WeightCalibrationOptions {
    fn default() -> Self {
        Self {
            min_samples: 20,
            max_iterations: 8,
            regularization: 1e-3,
        }
    }
}

/// Result of deterministic personal FSRS-7 weight calibration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalWeightCalibration {
    #[serde(with = "weights_serde")]
    pub weights: [f64; 34],
    pub before: CalibrationMetrics,
    pub after: CalibrationMetrics,
    pub iterations: usize,
    pub improved: bool,
    pub sufficient_data: bool,
}

const CALIBRATION_RETENTION_MIN: f64 = 0.75;
const CALIBRATION_RETENTION_MAX: f64 = 0.96;
const CALIBRATION_PRIOR_STRENGTH: f64 = 20.0;
const TUNABLE_WEIGHT_INDICES: [usize; 12] = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 15, 24];

/// Replay historical review logs deterministically under `weights` and compute
/// binary cross-entropy (`log_loss`), RMSE, predicted retention, and observed retention.
pub fn evaluate_log_loss(
    weights: &[f64; 34],
    logs: &[ReviewLogEntry],
) -> MwResult<CalibrationMetrics> {
    let algo = Fsrs7Algorithm::new(*weights, FSRS7_MODEL_BOUNDS)?;
    let grouped = group_review_logs(logs);
    evaluate_log_loss_grouped(&algo, &grouped)
}

fn group_review_logs(logs: &[ReviewLogEntry]) -> BTreeMap<&str, Vec<&ReviewLogEntry>> {
    let mut grouped: BTreeMap<&str, Vec<&ReviewLogEntry>> = BTreeMap::new();
    for entry in logs {
        grouped.entry(entry.card_id.as_str()).or_default().push(entry);
    }
    for seq in grouped.values_mut() {
        seq.sort_by_key(|entry| entry.review_at_ms);
    }
    grouped
}

fn evaluate_log_loss_grouped(
    algo: &Fsrs7Algorithm,
    grouped: &BTreeMap<&str, Vec<&ReviewLogEntry>>,
) -> MwResult<CalibrationMetrics> {
    let mut sample_count = 0usize;
    let mut sum_log_loss = 0.0_f64;
    let mut sum_sq_err = 0.0_f64;
    let mut sum_pred = 0.0_f64;
    let mut sum_obs = 0.0_f64;

    for seq in grouped.values() {
        let mut state: Option<MemoryState> = None;
        let mut last_ms: Option<i64> = None;

        for entry in seq {
            if let (Some(prev_state), Some(prev_ms)) = (state, last_ms) {
                let elapsed_days = ((entry.review_at_ms - prev_ms) as f64 / MS_PER_DAY).max(0.0);
                let raw_r = algo.curve(elapsed_days, prev_state).retrievability;
                let prob = clamp(raw_r, 1e-6, 1.0 - 1e-6);
                let recalled = if entry.rating == Rating::Again {
                    0.0
                } else {
                    1.0
                };

                sum_log_loss += -(recalled * prob.ln() + (1.0 - recalled) * (1.0 - prob).ln());
                let diff = recalled - prob;
                sum_sq_err += diff * diff;
                sum_pred += raw_r;
                sum_obs += recalled;
                sample_count += 1;

                state = Some(algo.next_state(
                    Some(prev_state),
                    elapsed_days,
                    entry.rating,
                    Some(raw_r),
                )?);
            } else {
                state = Some(algo.next_state(None, 0.0, entry.rating, None)?);
            }
            last_ms = Some(entry.review_at_ms);
        }
    }

    if sample_count == 0 {
        return Ok(CalibrationMetrics {
            sample_count: 0,
            log_loss: 0.0,
            rmse: 0.0,
            mean_predicted_retention: 0.0,
            observed_retention: 0.0,
            retention_gap: 0.0,
        });
    }

    let n = sample_count as f64;
    let mean_predicted_retention = sum_pred / n;
    let observed_retention = sum_obs / n;
    Ok(CalibrationMetrics {
        sample_count,
        log_loss: round_to(sum_log_loss / n, 8),
        rmse: round_to((sum_sq_err / n).sqrt(), 8),
        mean_predicted_retention: round_to(mean_predicted_retention, 8),
        observed_retention: round_to(observed_retention, 8),
        retention_gap: round_to(observed_retention - mean_predicted_retention, 8),
    })
}

/// Calibrate a learner's `desired_retention` from historical review logs using empirical-Bayes
/// shrinkage around `current_desired_retention`.
///
/// - When empirical recall lags predicted recall (`observed < predicted`), recommends raising
///   `desired_retention` (scheduling earlier) so actual retention recovers.
/// - When empirical recall exceeds predicted recall (`observed > predicted`), recommends gently
///   lowering `desired_retention` to save review workload without sacrificing target recall.
pub fn calibrate_desired_retention(
    weights: &[f64; 34],
    logs: &[ReviewLogEntry],
    current_desired_retention: f64,
    min_samples: usize,
) -> MwResult<DesiredRetentionCalibration> {
    if !current_desired_retention.is_finite()
        || current_desired_retention <= 0.0
        || current_desired_retention >= 1.0
    {
        return Err(MwError::InvalidArgument(
            "current_desired_retention must be finite and in (0, 1)".into(),
        ));
    }

    let metrics = evaluate_log_loss(weights, logs)?;
    let min_required = min_samples.max(1);
    let current_clamped = clamp(
        current_desired_retention,
        CALIBRATION_RETENTION_MIN,
        CALIBRATION_RETENTION_MAX,
    );

    if metrics.sample_count < min_required {
        return Ok(DesiredRetentionCalibration {
            current_desired_retention,
            recommended_desired_retention: round_to(current_clamped, 4),
            observed_retention: metrics.observed_retention,
            predicted_retention: metrics.mean_predicted_retention,
            sample_count: metrics.sample_count,
            log_loss: metrics.log_loss,
            rmse: metrics.rmse,
            sufficient_data: false,
        });
    }

    let n = metrics.sample_count as f64;
    let confidence = n / (n + CALIBRATION_PRIOR_STRENGTH);
    // Negative retention_gap means the learner forgot more than predicted -> raise desired_retention.
    // Positive retention_gap means the learner recalled more than predicted -> gently lower desired_retention.
    let adjustment = -0.5 * confidence * metrics.retention_gap;
    let recommended = clamp(
        current_desired_retention + adjustment,
        CALIBRATION_RETENTION_MIN,
        CALIBRATION_RETENTION_MAX,
    );

    Ok(DesiredRetentionCalibration {
        current_desired_retention,
        recommended_desired_retention: round_to(recommended, 4),
        observed_retention: metrics.observed_retention,
        predicted_retention: metrics.mean_predicted_retention,
        sample_count: metrics.sample_count,
        log_loss: metrics.log_loss,
        rmse: metrics.rmse,
        sufficient_data: true,
    })
}

fn weight_regularization_penalty(weights: &[f64; 34], strength: f64) -> f64 {
    if strength <= 0.0 {
        return 0.0;
    }
    let mut penalty = 0.0_f64;
    for &idx in &TUNABLE_WEIGHT_INDICES {
        let (min, max) = FSRS7_PARAM_BOUNDS[idx];
        let span = (max - min).clamp(1.0, 20.0);
        let delta = (weights[idx] - FSRS7_DEFAULT_WEIGHTS[idx]) / span;
        penalty += delta * delta;
    }
    strength * penalty
}

/// Deterministically tune high-leverage FSRS-7 parameters via bounded coordinate descent with L2
/// shrinkage toward `FSRS7_DEFAULT_WEIGHTS`.
///
/// Guarantees:
/// - Returned weights strictly satisfy `clip_fsrs7_parameters` and `Fsrs7Scheduler::new`.
/// - Zero randomness: identical logs and options always yield bit-identical weights.
/// - Monotonic safety: `after.log_loss <= before.log_loss`.
pub fn calibrate_personal_weights(
    initial_weights: &[f64; 34],
    logs: &[ReviewLogEntry],
    options: WeightCalibrationOptions,
) -> MwResult<PersonalWeightCalibration> {
    if !initial_weights.iter().all(|w| w.is_finite()) {
        return Err(MwError::InvalidArgument(
            "initial_weights must contain 34 finite values".into(),
        ));
    }
    if !options.regularization.is_finite() || options.regularization < 0.0 {
        return Err(MwError::InvalidArgument(
            "regularization must be finite and >= 0".into(),
        ));
    }

    let start_weights = clip_fsrs7_parameters(initial_weights);
    let grouped = group_review_logs(logs);
    let start_algo = Fsrs7Algorithm::new(start_weights, FSRS7_MODEL_BOUNDS)?;
    let before = evaluate_log_loss_grouped(&start_algo, &grouped)?;

    if before.sample_count < options.min_samples.max(1) || options.max_iterations == 0 {
        return Ok(PersonalWeightCalibration {
            weights: start_weights,
            after: before.clone(),
            before,
            iterations: 0,
            improved: false,
            sufficient_data: false,
        });
    }

    let mut best_weights = start_weights;
    let mut best_metrics = before.clone();
    let mut best_objective =
        best_metrics.log_loss + weight_regularization_penalty(&best_weights, options.regularization);
    let mut iterations_run = 0usize;

    for iter in 0..options.max_iterations {
        iterations_run = iter + 1;
        let step_scale = 0.12 * 0.5_f64.powi(iter as i32);
        let mut iter_improved = false;

        for &idx in &TUNABLE_WEIGHT_INDICES {
            let (min, max) = FSRS7_PARAM_BOUNDS[idx];
            let effective_span = (max - min).min(12.0);
            let delta = (effective_span * step_scale).max(1e-4);

            for dir in [1.0_f64, -1.0_f64] {
                let mut candidate = best_weights;
                candidate[idx] = round_to(candidate[idx] + dir * delta, 6);
                let candidate = clip_fsrs7_parameters(&candidate);
                if candidate == best_weights {
                    continue;
                }
                let algo = Fsrs7Algorithm::new(candidate, FSRS7_MODEL_BOUNDS)?;
                let metrics = evaluate_log_loss_grouped(&algo, &grouped)?;
                let objective =
                    metrics.log_loss + weight_regularization_penalty(&candidate, options.regularization);

                if objective + 1e-7 < best_objective && metrics.log_loss <= best_metrics.log_loss + 1e-9 {
                    best_weights = candidate;
                    best_metrics = metrics;
                    best_objective = objective;
                    iter_improved = true;
                }
            }
        }

        if !iter_improved {
            break;
        }
    }

    if best_metrics.log_loss > before.log_loss {
        return Ok(PersonalWeightCalibration {
            weights: start_weights,
            after: before.clone(),
            before,
            iterations: iterations_run,
            improved: false,
            sufficient_data: true,
        });
    }

    let improved = best_weights != start_weights && best_metrics.log_loss + 1e-7 < before.log_loss;
    Ok(PersonalWeightCalibration {
        weights: best_weights,
        before,
        after: best_metrics,
        iterations: iterations_run,
        improved,
        sufficient_data: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_to_matches_js_math_round() {
        assert_eq!(js_math_round(0.5), 1.0);
        assert_eq!(js_math_round(0.49999999999999994), 0.0);
        assert_eq!(js_math_round(1.5), 2.0);
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_math_round(-0.5), 0.0);
        assert_eq!(round_to(3.137680005, 8), 3.13768001);
        assert_eq!(round_to(0.1104 * 0.8, 8), 0.08832);
    }

    #[test]
    fn interval_labels_match_editorial_chinese_format() {
        assert_eq!(format_interval_label(0.0), "现在");
        assert_eq!(format_interval_label(30.0 / 86_400.0), "30 秒");
        assert_eq!(format_interval_label(1.0 / 1_440.0), "1 分钟");
        assert_eq!(format_interval_label(10.0 / 1_440.0), "10 分钟");
        assert_eq!(format_interval_label(3.0 / 24.0), "3 小时");
        assert_eq!(format_interval_label(4.7777), "5 天");
        assert_eq!(format_interval_label(36.0), "1.2 个月");
        assert_eq!(format_interval_label(547.5), "1.5 年");
    }

    #[test]
    fn new_card_forgetting_curve_is_none_and_after_review_in_unit_interval() {
        let scheduler = Fsrs7Scheduler::default();
        let now_ms = 1_767_258_000_000;
        let card = scheduler.new_card(now_ms, Some("test-id".into()));
        assert_eq!(scheduler.forgetting_curve(&card, now_ms), None);

        let outcome = scheduler.review(&card, now_ms, Rating::Good).unwrap();
        assert_eq!(outcome.prev_card, card);
        assert_eq!(outcome.next_card.reps, 1);
        assert_eq!(outcome.next_card.state, CardState::Review);

        let r_later = scheduler
            .forgetting_curve(&outcome.next_card, now_ms + 86_400_000)
            .unwrap();
        assert!(r_later > 0.0 && r_later < 1.0);
    }

    #[test]
    fn fixed_learning_steps_keep_equal_intervals_until_graduation() {
        let scheduler = Fsrs7Scheduler::new(Fsrs7Config {
            learning_steps: vec!["1m".into(), "1m".into()],
            allow_model_override: false,
            ..Fsrs7Config::default()
        })
        .unwrap();
        let now = 1_767_258_000_000;
        let card = scheduler.new_card(now, None);
        let first = scheduler
            .review(&card, now, Rating::Good)
            .unwrap()
            .next_card;
        assert_eq!(first.due_at_ms, now + 60_000);
        assert_eq!(first.state, CardState::Learning);
        assert_eq!(first.learning_step, 1);

        let next = scheduler
            .review(&first, first.due_at_ms, Rating::Good)
            .unwrap()
            .next_card;
        assert_eq!(next.state, CardState::Review);
        assert_eq!(next.learning_step, 0);
    }

    #[test]
    fn legacy_sm2_and_fsrs6_upgrade_cleanly_to_fsrs7() {
        let scheduler = Fsrs7Scheduler::default();
        let due_ms = parse_iso_utc_ms("2026-12-20T00:00:00.000Z").unwrap();
        let sm2 = LegacySm2Schedule {
            due_at_ms: due_ms,
            due_date: "2026-12-20".into(),
            interval: 10.0,
            ease: 250.0,
        };
        let upgraded = sm2.to_fsrs7_card(Some("card-sm2".into()));
        assert_eq!(upgraded.due_at_ms, due_ms);
        assert_eq!(upgraded.stability, 10.0);
        assert_eq!(upgraded.stability_fast, 8.0);
        assert!((upgraded.difficulty - 5.5).abs() < 1e-6);
        assert_eq!(upgraded.state, CardState::Review);

        let outcome = scheduler
            .review_parsed(&ParsedSchedule::Sm2(sm2), due_ms, Rating::Good)
            .unwrap();
        assert!(outcome.next_card.scheduled_days > 10.0);
        assert_eq!(outcome.next_card.state, CardState::Review);

        let fsrs6 = LegacyFsrs6Schedule {
            due_at_ms: due_ms,
            scheduled_days: 7.0,
            stability: 6.5,
            difficulty: 4.8,
            state: CardState::Review,
            reps: 3,
            lapses: 1,
            learning_step: 0,
            last_review_at_ms: Some(due_ms - 7 * 86_400_000),
        };
        let up6 = fsrs6.to_fsrs7_card(Some("card-f6".into()));
        assert_eq!(up6.due_at_ms, due_ms);
        assert_eq!(up6.stability, 6.5);
        assert_eq!(up6.stability_fast, 5.2);
        assert_eq!(up6.difficulty, 4.8);
        assert_eq!(up6.reps, 3);
        assert_eq!(up6.lapses, 1);

        let outcome6 = scheduler
            .review_parsed(&ParsedSchedule::Fsrs6(fsrs6), due_ms, Rating::Good)
            .unwrap();
        assert_eq!(outcome6.next_card.reps, 4);
        assert_eq!(outcome6.next_card.lapses, 1);
    }

    #[test]
    fn parse_step_unit_rejects_multibyte_utf8_without_panicking() {
        for invalid in ["", "m", "分", "10分", "1天", "10😀", "-5m"] {
            assert!(
                parse_step_unit_to_minutes(invalid).is_err(),
                "expected invalid learning step error for {invalid:?}"
            );
        }
        assert_eq!(parse_step_unit_to_minutes("10m").unwrap(), 10.0);
        assert_eq!(parse_step_unit_to_minutes("2h").unwrap(), 120.0);
        assert_eq!(parse_step_unit_to_minutes("1d").unwrap(), MINUTES_PER_DAY);
    }

    #[test]
    fn evaluate_log_loss_and_desired_retention_calibration_respond_to_recall_gap() {
        let base_ms = 1_767_254_400_000_i64;
        let day = 86_400_000_i64;

        // Build 30 cards with frequent lapses at 2-day intervals (observed recall << predicted).
        let mut forgetting_logs = Vec::new();
        for i in 0..30 {
            let cid = format!("forget-{i}");
            forgetting_logs.push(ReviewLogEntry {
                card_id: cid.clone(),
                review_at_ms: base_ms,
                rating: Rating::Good,
            });
            forgetting_logs.push(ReviewLogEntry {
                card_id: cid,
                review_at_ms: base_ms + 2 * day,
                rating: if i % 5 == 0 {
                    Rating::Good
                } else {
                    Rating::Again
                },
            });
        }

        let metrics = evaluate_log_loss(&FSRS7_DEFAULT_WEIGHTS, &forgetting_logs).unwrap();
        assert_eq!(metrics.sample_count, 30);
        assert!((metrics.observed_retention - 0.2).abs() < 1e-6);
        assert!(metrics.mean_predicted_retention > 0.85);
        assert!(metrics.retention_gap < -0.6);
        assert!(metrics.log_loss > 1.0);

        let cal_low = calibrate_desired_retention(&FSRS7_DEFAULT_WEIGHTS, &forgetting_logs, 0.9, 20)
            .unwrap();
        assert!(cal_low.sufficient_data);
        assert!(
            cal_low.recommended_desired_retention > 0.9,
            "frequent forgetting should recommend higher desired_retention, got {}",
            cal_low.recommended_desired_retention
        );
        assert!(cal_low.recommended_desired_retention <= CALIBRATION_RETENTION_MAX);

        // Insufficient data preserves current desired_retention.
        let cal_small =
            calibrate_desired_retention(&FSRS7_DEFAULT_WEIGHTS, &forgetting_logs[..10], 0.9, 20)
                .unwrap();
        assert!(!cal_small.sufficient_data);
        assert_eq!(cal_small.recommended_desired_retention, 0.9);

        // Build 40 cards recalled reliably even after 30 days (observed recall >> predicted).
        let mut strong_logs = Vec::new();
        for i in 0..40 {
            let cid = format!("strong-{i}");
            strong_logs.push(ReviewLogEntry {
                card_id: cid.clone(),
                review_at_ms: base_ms,
                rating: Rating::Good,
            });
            strong_logs.push(ReviewLogEntry {
                card_id: cid,
                review_at_ms: base_ms + 30 * day,
                rating: Rating::Good,
            });
        }
        let cal_high =
            calibrate_desired_retention(&FSRS7_DEFAULT_WEIGHTS, &strong_logs, 0.9, 20).unwrap();
        assert!(cal_high.sufficient_data);
        assert!(
            cal_high.recommended_desired_retention < 0.9,
            "strong long-interval recall should allow lower desired_retention, got {}",
            cal_high.recommended_desired_retention
        );
        assert!(cal_high.recommended_desired_retention >= CALIBRATION_RETENTION_MIN);
    }

    #[test]
    fn calibrate_personal_weights_is_deterministic_valid_and_reduces_log_loss() {
        let base_ms = 1_767_254_400_000_i64;
        let day = 86_400_000_i64;
        let mut logs = Vec::new();
        for i in 0..35 {
            let cid = format!("card-{i}");
            logs.push(ReviewLogEntry {
                card_id: cid.clone(),
                review_at_ms: base_ms,
                rating: Rating::Good,
            });
            logs.push(ReviewLogEntry {
                card_id: cid.clone(),
                review_at_ms: base_ms + 3 * day,
                rating: if i % 4 == 0 {
                    Rating::Good
                } else {
                    Rating::Again
                },
            });
            logs.push(ReviewLogEntry {
                card_id: cid,
                review_at_ms: base_ms + 6 * day,
                rating: if i % 2 == 0 {
                    Rating::Good
                } else {
                    Rating::Again
                },
            });
        }

        let opts = WeightCalibrationOptions::default();
        let first = calibrate_personal_weights(&FSRS7_DEFAULT_WEIGHTS, &logs, opts).unwrap();
        let second = calibrate_personal_weights(&FSRS7_DEFAULT_WEIGHTS, &logs, opts).unwrap();

        assert_eq!(first, second, "calibration must be 100% deterministic");
        assert!(first.sufficient_data);
        assert!(first.improved);
        assert!(first.after.log_loss < first.before.log_loss);
        assert_eq!(first.weights, clip_fsrs7_parameters(&first.weights));

        // Tuned weights must construct a valid scheduler cleanly.
        let tuned_scheduler = Fsrs7Scheduler::new(Fsrs7Config {
            weights: first.weights,
            ..Fsrs7Config::default()
        })
        .unwrap();
        let card = tuned_scheduler.new_card(base_ms, Some("check".into()));
        let review = tuned_scheduler.review(&card, base_ms, Rating::Good).unwrap();
        assert!(review.next_card.stability > 0.0);
    }
}
