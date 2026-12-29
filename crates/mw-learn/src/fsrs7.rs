//! Exact Rust port of `ts-fsrs@6.0.0` FSRS-7 dual-stability spaced repetition engine,
//! plus FSRS-6 (21-weight) and SM-2-OSR fallback conversion & scheduling.

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use mw_core::{Fsrs7ScheduleSnapshot, MwError, MwResult};
use serde::{Deserialize, Serialize};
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

/// Exact 21 default FSRS-6 weights from `ts-fsrs@6.0.0`.
pub const FSRS6_DECAY: f64 = 0.1542;
pub const FSRS6_DEFAULT_WEIGHTS: [f64; 21] = [
    0.212,
    1.2931,
    2.3065,
    8.2956,
    6.4133,
    0.8334,
    3.0194,
    1e-3,
    1.8722,
    0.1666,
    0.796,
    1.4835,
    0.0614,
    0.2629,
    1.6483,
    0.6014,
    1.8729,
    0.5425,
    0.0912,
    0.0658,
    FSRS6_DECAY,
];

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

    pub fn weights(&self) -> &[f64; 34] {
        &self.weights
    }

    pub fn bounds(&self) -> &Fsrs7ModelBounds {
        &self.bounds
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

    /// Snapshot using default FSRS-7 weights to compute current retrievability.
    pub fn to_snapshot(&self, now_ms: i64) -> Fsrs7ScheduleSnapshot {
        let scheduler = Fsrs7Scheduler::default();
        self.to_snapshot_with_scheduler(&scheduler, now_ms)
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
    scheduled_minutes: f64,
    next_step: u32,
}

#[derive(Debug, Clone)]
struct ResolvedLearningSteps {
    steps: [Option<LearningStepSpec>; 4],
    has_steps: bool,
    step_intervals: [Option<f64>; 4],
    overrides_step: [Option<bool>; 4],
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

    pub fn config(&self) -> &Fsrs7Config {
        &self.config
    }

    pub fn algorithm(&self) -> &Fsrs7Algorithm {
        &self.algorithm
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

        let mut step_cache: [Option<MemoryState>; 4] = [None; 4];
        let mut raw_interval_cache: [Option<f64>; 4] = [None; 4];
        let mut resolved = if self.config.enable_short_term {
            Some(self.resolve_learning_steps(card.state, card.learning_step))
        } else {
            None
        };

        // Helper closure-style computation mirroring `candidate.step` + wrapped `candidate.nextInterval`.
        let mut eval_grade = |g: Rating| -> MwResult<(MemoryState, f64)> {
            let idx = g.index();
            let next_ms = if let Some(cached) = step_cache[idx] {
                cached
            } else {
                let computed =
                    self.algorithm
                        .next_state(Some(memory_state), elapsed_days, g, retrievability)?;
                step_cache[idx] = Some(computed);
                computed
            };

            let model_interval = |cache: &mut [Option<f64>; 4]| -> MwResult<f64> {
                if let Some(v) = cache[idx] {
                    Ok(v)
                } else {
                    let v = self
                        .algorithm
                        .next_interval(next_ms, self.config.desired_retention)?;
                    cache[idx] = Some(v);
                    Ok(v)
                }
            };

            let interval = if let Some(res) = resolved.as_mut() {
                let interval = get_learning_step_interval(
                    res,
                    g,
                    self.config.allow_model_override,
                    self.config.graduating_interval,
                    || model_interval(&mut raw_interval_cache),
                )?;
                let step_interval = res.step_intervals[idx];
                res.overrides_step[idx] = Some(step_interval.is_some_and(|si| interval != si));
                interval
            } else {
                model_interval(&mut raw_interval_cache)?
            };

            Ok((next_ms, interval))
        };

        // 1. Terminal handler: step(grade) and compute candidate interval for `grade`.
        let (next_memory_state, grade_interval) = eval_grade(grade)?;

        // 2. MonotonicInterval middleware unwinding: evaluate prior grades in order.
        let mut scheduled_days = match grade {
            Rating::Again => {
                calculate_schedule_day(&[grade_interval], self.config.maximum_interval)
            }
            Rating::Hard => {
                let (_, again_i) = eval_grade(Rating::Again)?;
                calculate_schedule_day(&[again_i, grade_interval], self.config.maximum_interval)
            }
            Rating::Good => {
                let (_, again_i) = eval_grade(Rating::Again)?;
                let (_, hard_i) = eval_grade(Rating::Hard)?;
                calculate_schedule_day(
                    &[again_i, hard_i, grade_interval],
                    self.config.maximum_interval,
                )
            }
            Rating::Easy => {
                let (_, again_i) = eval_grade(Rating::Again)?;
                let (_, hard_i) = eval_grade(Rating::Hard)?;
                let (_, good_i) = eval_grade(Rating::Good)?;
                calculate_schedule_day(
                    &[again_i, hard_i, good_i, grade_interval],
                    self.config.maximum_interval,
                )
            }
        };

        // 3. MaximumInterval middleware unwinding.
        scheduled_days = scheduled_days.min(self.config.maximum_interval as f64);

        // 4. LearningSteps nextInterval middleware unwinding.
        if let Some(res) = resolved.as_ref() {
            let idx = grade.index();
            if let Some(step_interval) = res.step_intervals[idx] {
                if res.overrides_step[idx] != Some(true) {
                    scheduled_days = step_interval;
                }
            }
        }

        // 5. LearningSteps review middleware unwinding.
        let mut next_state = CardState::Review;
        let mut next_learning_step: u32 = 0;
        let again_overrode = resolved
            .as_ref()
            .and_then(|r| r.overrides_step[Rating::Again.index()])
            == Some(true);
        if (grade == Rating::Again && again_overrode)
            || scheduled_days < self.config.graduating_interval
        {
            next_state = card.state.next_learning_state();
            if let Some(res) = resolved.as_ref() {
                let idx = grade.index();
                if res.step_intervals[idx].is_some() {
                    if let Some(step_spec) = res.steps[idx] {
                        next_learning_step = step_spec.next_step;
                    }
                }
            }
        }

        // 6. ScheduledDays middleware unwinding.
        let clamped_days = scheduled_days.max(0.0);
        let final_scheduled_days = if self.config.fractional_days {
            clamped_days
        } else {
            clamped_days.floor()
        };

        // 7. Stats middleware unwinding.
        let is_lapse = grade == Rating::Again && card.state == CardState::Review;
        let next_reps = card.reps.saturating_add(1);
        let next_lapses = if is_lapse {
            card.lapses.saturating_add(1)
        } else {
            card.lapses
        };

        // 8. Chrono defaults: JS `new Date(now.getTime() + scheduledDays * 86400000)` truncates toward 0.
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

    fn resolve_learning_steps(
        &self,
        state: CardState,
        learning_step: u32,
    ) -> ResolvedLearningSteps {
        let step_list: &[f64] = match state {
            CardState::Relearning | CardState::Review => &self.relearning_step_minutes,
            CardState::New | CardState::Learning => &self.learning_step_minutes,
        };
        let steps = calculate_learning_steps(step_list, state, learning_step);
        let mut step_intervals = [None; 4];
        for grade in Rating::ALL {
            let idx = grade.index();
            if let Some(step) = steps[idx] {
                let minutes =
                    js_math_round(step.scheduled_minutes.max(0.0) * SECONDS_PER_MINUTE)
                        / SECONDS_PER_MINUTE;
                if minutes > 0.0 {
                    step_intervals[idx] = Some(minutes / MINUTES_PER_DAY);
                }
            }
        }
        ResolvedLearningSteps {
            steps,
            has_steps: !step_list.is_empty(),
            step_intervals,
            overrides_step: [None; 4],
        }
    }
}

fn calculate_learning_steps(
    step_minutes: &[f64],
    state: CardState,
    learning_step: u32,
) -> [Option<LearningStepSpec>; 4] {
    let mut result = [None; 4];
    let steps_len = step_minutes.len();
    let step_idx = learning_step as usize;
    if steps_len == 0 || step_idx >= steps_len {
        return result;
    }

    if state == CardState::Review {
        result[Rating::Again.index()] = Some(LearningStepSpec {
            scheduled_minutes: step_minutes[step_idx],
            next_step: 0,
        });
        return result;
    }

    let first_minutes = step_minutes[0];
    let second_minutes = step_minutes.get(1).copied();
    let hard_minutes = match second_minutes {
        None => first_minutes * 1.5,
        Some(second) => (first_minutes + second) / 2.0,
    };

    result[Rating::Again.index()] = Some(LearningStepSpec {
        scheduled_minutes: first_minutes,
        next_step: 0,
    });
    result[Rating::Hard.index()] = Some(LearningStepSpec {
        scheduled_minutes: hard_minutes,
        next_step: learning_step,
    });

    if let Some(&next_unit_minutes) = step_minutes.get(step_idx + 1) {
        let next_minutes = if learning_step == 0 {
            second_minutes.unwrap_or(next_unit_minutes)
        } else {
            next_unit_minutes
        };
        if next_minutes > 0.0 {
            result[Rating::Good.index()] = Some(LearningStepSpec {
                scheduled_minutes: next_minutes,
                next_step: learning_step + 1,
            });
        }
    }

    result
}

fn get_learning_step_interval<F>(
    resolved: &ResolvedLearningSteps,
    grade: Rating,
    allow_model_override: bool,
    graduating_interval: f64,
    mut model_interval: F,
) -> MwResult<f64>
where
    F: FnMut() -> MwResult<f64>,
{
    let step_interval = resolved.step_intervals[grade.index()];
    match grade {
        Rating::Again => match step_interval {
            None => model_interval(),
            Some(si) => {
                if allow_model_override {
                    Ok(si.max(model_interval()?.min(graduating_interval)))
                } else {
                    Ok(si)
                }
            }
        },
        Rating::Hard | Rating::Good | Rating::Easy => match step_interval {
            None => {
                let mi = model_interval()?;
                Ok(if resolved.has_steps {
                    mi.max(graduating_interval)
                } else {
                    mi
                })
            }
            Some(si) => {
                if allow_model_override {
                    Ok(si.max(model_interval()?))
                } else {
                    Ok(si)
                }
            }
        },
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
// Legacy FSRS-6 (21-weight) & SM-2-OSR Fallback Conversion & Scheduling
// ============================================================================

/// Convert legacy SM-2 ease (130..=370) to FSRS difficulty (1.0..=10.0).
pub fn ease_to_difficulty(ease: f64) -> f64 {
    let clamped = clamp(ease, LEGACY_MIN_EASE, LEGACY_MAX_EASE);
    let normalized = (clamped - LEGACY_MIN_EASE) / (LEGACY_MAX_EASE - LEGACY_MIN_EASE);
    clamp(10.0 - normalized * 9.0, 1.0, 10.0)
}

/// Convert FSRS difficulty (1.0..=10.0) to legacy SM-2 ease (130..=370).
pub fn difficulty_to_ease(difficulty: f64) -> f64 {
    let clamped = clamp(difficulty, 1.0, 10.0);
    let normalized = (10.0 - clamped) / 9.0;
    js_math_round(LEGACY_MIN_EASE + normalized * (LEGACY_MAX_EASE - LEGACY_MIN_EASE))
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
    /// Compute next SM-2-OSR schedule directly (fallback when staying on SM-2).
    pub fn next_schedule(&self, now_ms: i64, grade: Rating) -> Self {
        let cur_interval = self.interval.max(1.0);
        let cur_ease = clamp(self.ease, LEGACY_MIN_EASE, LEGACY_MAX_EASE);
        let (next_interval, next_ease) = match grade {
            Rating::Again => (1.0, (cur_ease - 20.0).max(LEGACY_MIN_EASE)),
            Rating::Hard => (
                (cur_interval * 0.5).max(1.0),
                (cur_ease - 20.0).max(LEGACY_MIN_EASE),
            ),
            Rating::Good => (js_math_round(cur_interval * cur_ease / 100.0).max(1.0), cur_ease),
            Rating::Easy => (
                js_math_round(cur_interval * cur_ease / 100.0 * 1.3).max(1.0),
                (cur_ease + 20.0).min(LEGACY_MAX_EASE),
            ),
        };
        let due_at_ms = now_ms + (next_interval * MS_PER_DAY).round() as i64;
        let due_date = DateTime::<Utc>::from_timestamp_millis(due_at_ms)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| self.due_date.clone());
        Self {
            due_at_ms,
            due_date,
            interval: next_interval,
            ease: next_ease,
        }
    }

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
    pub fn due_at_ms(&self) -> i64 {
        match self {
            Self::Fsrs7(c) => c.due_at_ms,
            Self::Fsrs6(c) => c.due_at_ms,
            Self::Sm2(c) => c.due_at_ms,
        }
    }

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
}
