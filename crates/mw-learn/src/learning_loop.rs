//! Decoupled Learning Attempt / Hint / Correction Ledger, "隔天独立重试" (Next-Day Independent
//! Retry) queue, `review-scratch.md` persistence, and `knowledge/` `%% 待学习/未学 %%` Coverage
//! Analyzer.
//!
//! All authoritative durable state lives inside `<vault_root>/.myworld/learning/` using atomic
//! sibling-temp + `sync_data` + `rename` writes. This module never mutates Markdown YAML
//! frontmatter and never modifies `.obsidian/`.

use chrono::{DateTime, Days, NaiveDate, Utc};
use mw_core::{
    CreateAttemptInput, HintStep, KnowledgeCoverageEntry, KnowledgeCoverageSummary,
    LearningAttemptRecord, MwError, MwResult, ParsedFlashcard, RetryEntry, RetryQueueItem,
    ReviewSessionSettings, SubmitRetryInput, UnlearnedRegion, VaultPath,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use uuid::Uuid;

/// Relative directory inside `<vault_root>` holding durable M3 learning state.
pub const LEARNING_DIR_REL: &str = ".myworld/learning";
pub const ATTEMPTS_FILE_NAME: &str = "attempts.json";
pub const SETTINGS_FILE_NAME: &str = "settings.json";
pub const REVIEW_SCRATCH_FILE_NAME: &str = "review-scratch.md";

const ATTEMPTS_SCHEMA_VERSION: u32 = 1;
const MS_PER_DAY: i64 = 86_400_000;
const PARTIAL_LEARNED_CHAR_THRESHOLD: usize = 40;
const MAX_PREVIEW_CHARS: usize = 80;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

// ============================================================================
// Atomic Durable File Helpers (local to mw-learn; mirrors mw-collab/atomic_json)
// ============================================================================

enum LoadOutcome<T> {
    Loaded(T),
    Missing,
    Corrupt(String),
}

fn load_json_guarded<T: DeserializeOwned>(path: &Path) -> MwResult<LoadOutcome<T>> {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<T>(&raw) {
            Ok(val) => Ok(LoadOutcome::Loaded(val)),
            Err(err) => Ok(LoadOutcome::Corrupt(format!(
                "corrupt JSON at {}: {err}",
                path.display()
            ))),
        },
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(LoadOutcome::Missing),
        Err(e) => Err(MwError::Io(e)),
    }
}

fn save_bytes_atomic(path: &Path, bytes: &[u8]) -> MwResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("state.tmp");
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!("{name}.mw-tmp-{}-{seq}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_data()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(MwError::Io(err));
    }

    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(MwError::Io(err));
    }
    Ok(())
}

fn save_json_atomic<T: Serialize>(path: &Path, value: &T) -> MwResult<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    save_bytes_atomic(path, &bytes)
}

// ============================================================================
// Date Helpers
// ============================================================================

/// Formats a UTC millisecond timestamp as `YYYY-MM-DD`.
pub fn date_yyyy_mm_dd(now_ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(now_ms)
        .unwrap_or_else(Utc::now)
        .date_naive()
        .format("%Y-%m-%d")
        .to_string()
}

/// Computes tomorrow's date (`YYYY-MM-DD`, UTC + 1 day) for "隔天独立重试" scheduling.
pub fn next_day_yyyy_mm_dd(now_ms: i64) -> String {
    let base = DateTime::<Utc>::from_timestamp_millis(now_ms)
        .unwrap_or_else(Utc::now)
        .date_naive();
    let next = base.checked_add_days(Days::new(1)).unwrap_or(base);
    next.format("%Y-%m-%d").to_string()
}

fn validate_yyyy_mm_dd(raw: &str) -> MwResult<String> {
    let trimmed = raw.trim();
    if trimmed.len() != 10 || NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(MwError::InvalidArgument(format!(
            "invalid date (expected YYYY-MM-DD): {raw}"
        )));
    }
    Ok(trimmed.to_string())
}

// ============================================================================
// Part A: LearningLedgerStore (`.myworld/learning/`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedAttempts {
    version: u32,
    records: Vec<LearningAttemptRecord>,
}

/// Partial patch payload for updating [`ReviewSessionSettings`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSettingsPatch {
    pub rating_mode: Option<String>,
    pub show_intervals: Option<bool>,
    pub auto_play_audio: Option<bool>,
    pub desired_retention: Option<f64>,
    pub maximum_interval: Option<u32>,
}

/// Durable ledger storing decoupled learning attempts, progressive hints, corrections,
/// next-day independent retry history, review session settings, and review scratchpad.
pub struct LearningLedgerStore {
    vault_root: PathBuf,
    attempts_path: PathBuf,
    settings_path: PathBuf,
    scratch_path: PathBuf,
    records: Vec<LearningAttemptRecord>,
    settings: ReviewSessionSettings,
    attempts_read_only_reason: Option<String>,
    settings_read_only_reason: Option<String>,
}

impl LearningLedgerStore {
    /// Opens `<vault_root>/.myworld/learning/` read-only without creating directories on disk.
    ///
    /// If `attempts.json` or `settings.json` exists with corrupt JSON (or unsupported schema
    /// version), latches read-only mode so corrupt user learning records are never overwritten.
    pub fn open(vault_root: impl Into<PathBuf>) -> MwResult<Self> {
        let vault_root = vault_root.into();
        let learning_dir = vault_root.join(".myworld").join("learning");
        let mut store = Self {
            vault_root,
            attempts_path: learning_dir.join(ATTEMPTS_FILE_NAME),
            settings_path: learning_dir.join(SETTINGS_FILE_NAME),
            scratch_path: learning_dir.join(REVIEW_SCRATCH_FILE_NAME),
            records: Vec::new(),
            settings: ReviewSessionSettings::default(),
            attempts_read_only_reason: None,
            settings_read_only_reason: None,
        };
        store.load_attempts_from_disk()?;
        store.load_settings_from_disk()?;
        Ok(store)
    }

    /// Reloads `attempts.json` and `settings.json` from disk, returning `MwError::CorruptData`
    /// and latching read-only mode if either file contains invalid JSON or an unsupported version.
    pub fn reload(&mut self) -> MwResult<()> {
        self.load_attempts_from_disk()?;
        self.load_settings_from_disk()?;
        if let Some(reason) = self.read_only_reason() {
            return Err(MwError::CorruptData(reason.to_string()));
        }
        Ok(())
    }

    pub fn vault_root(&self) -> &Path {
        &self.vault_root
    }

    /// Returns `true` if either `attempts.json` or `settings.json` latched read-only due to corruption.
    pub fn is_read_only(&self) -> bool {
        self.attempts_read_only_reason.is_some() || self.settings_read_only_reason.is_some()
    }

    pub fn is_attempts_read_only(&self) -> bool {
        self.attempts_read_only_reason.is_some()
    }

    pub fn is_settings_read_only(&self) -> bool {
        self.settings_read_only_reason.is_some()
    }

    pub fn read_only_reason(&self) -> Option<&str> {
        self.attempts_read_only_reason
            .as_deref()
            .or(self.settings_read_only_reason.as_deref())
    }

    /// Returns the currently loaded [`ReviewSessionSettings`] (defaults if missing or corrupt).
    pub fn settings(&self) -> &ReviewSessionSettings {
        &self.settings
    }

    /// Returns persisted [`ReviewSessionSettings`], or `MwError::CorruptData` if `settings.json`
    /// latched read-only due to invalid JSON on disk.
    pub fn get_settings(&self) -> MwResult<ReviewSessionSettings> {
        self.ensure_settings_writable()?;
        Ok(self.settings.clone())
    }

    /// Validates and atomically persists full [`ReviewSessionSettings`] to `settings.json`.
    pub fn save_settings(
        &mut self,
        settings: ReviewSessionSettings,
    ) -> MwResult<ReviewSessionSettings> {
        self.ensure_settings_writable()?;
        validate_settings(&settings)?;
        save_json_atomic(&self.settings_path, &settings)?;
        self.settings = settings.clone();
        Ok(settings)
    }

    /// Applies a partial [`ReviewSettingsPatch`], validates, and persists atomically.
    pub fn update_settings(
        &mut self,
        patch: ReviewSettingsPatch,
    ) -> MwResult<ReviewSessionSettings> {
        self.ensure_settings_writable()?;
        let mut next = self.settings.clone();
        if let Some(rating_mode) = patch.rating_mode {
            next.rating_mode = rating_mode;
        }
        if let Some(show_intervals) = patch.show_intervals {
            next.show_intervals = show_intervals;
        }
        if let Some(auto_play_audio) = patch.auto_play_audio {
            next.auto_play_audio = auto_play_audio;
        }
        if let Some(desired_retention) = patch.desired_retention {
            next.desired_retention = desired_retention;
        }
        if let Some(maximum_interval) = patch.maximum_interval {
            next.maximum_interval = maximum_interval;
        }
        validate_settings(&next)?;
        save_json_atomic(&self.settings_path, &next)?;
        self.settings = next.clone();
        Ok(next)
    }

    /// Reads the review scratchpad without creating `.myworld/`:
    /// 1. `<vault_root>/.myworld/learning/review-scratch.md` if present;
    /// 2. Legacy read-only fallback `<vault_root>/.obsidian/plugins/note-activity/review-scratch.md`;
    /// 3. Legacy read-only fallback `<vault_root>/.obsidian/plugins/note-activity/review-scratch.txt`;
    /// 4. Empty string `""` if none exist.
    pub fn read_review_scratch(&self) -> MwResult<String> {
        let legacy_dir = self
            .vault_root
            .join(".obsidian")
            .join("plugins")
            .join("note-activity");
        let candidates = [
            self.scratch_path.clone(),
            legacy_dir.join("review-scratch.md"),
            legacy_dir.join("review-scratch.txt"),
        ];
        for candidate in &candidates {
            match fs::read_to_string(candidate) {
                Ok(content) => return Ok(content),
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(MwError::Io(e)),
            }
        }
        Ok(String::new())
    }

    /// Atomically writes UTF-8 Markdown to `<vault_root>/.myworld/learning/review-scratch.md`,
    /// creating parent directories on first write and never modifying `.obsidian/`.
    pub fn write_review_scratch(&self, content: &str) -> MwResult<()> {
        save_bytes_atomic(&self.scratch_path, content.as_bytes())
    }

    /// Looks up a single learning attempt record by ID.
    pub fn get_attempt(&self, attempt_id: &str) -> Option<&LearningAttemptRecord> {
        self.records.iter().find(|r| r.id == attempt_id)
    }

    /// Returns all persisted learning attempts, or `MwError::CorruptData` if `attempts.json`
    /// latched read-only due to invalid JSON or an unsupported schema version on disk.
    pub fn load_attempts(&self) -> MwResult<Vec<LearningAttemptRecord>> {
        self.ensure_attempts_writable()?;
        Ok(self.list_attempts(None))
    }

    /// Creates a new learning attempt record while keeping `original_attempt` immutable and
    /// decoupled from `hints` and `correction`.
    ///
    /// If `!input.independent_pass` and `input.retry_due_date` is absent, defaults `retry_due_date`
    /// to tomorrow (`next_day_yyyy_mm_dd(now_ms)`) to queue a blind "隔天独立重试".
    pub fn create_attempt(
        &mut self,
        input: CreateAttemptInput,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ensure_attempts_writable()?;

        let source_vp = VaultPath::parse(&input.source_path)?;
        if input.problem_prompt.trim().is_empty() {
            return Err(MwError::InvalidArgument(
                "problem_prompt must not be empty".to_string(),
            ));
        }

        let knowledge_paths = normalize_vault_path_list(input.knowledge_paths)?;
        let retry_due_date = if input.independent_pass {
            None
        } else {
            match input.retry_due_date {
                Some(raw) if !raw.trim().is_empty() => Some(validate_yyyy_mm_dd(&raw)?),
                _ => Some(next_day_yyyy_mm_dd(now_ms)),
            }
        };

        let attempt_id = format!("attempt-{}", Uuid::new_v4());
        let hints = normalize_hints(&attempt_id, input.hints);
        let correction = input
            .correction
            .filter(|s| !s.trim().is_empty());

        let record = LearningAttemptRecord {
            id: attempt_id,
            source_path: source_vp.as_str().to_string(),
            card_id: normalize_opt_trimmed(input.card_id),
            knowledge_paths,
            problem_prompt: input.problem_prompt,
            stuck_step: normalize_opt_trimmed(input.stuck_step),
            source_page: input.source_page.filter(|&p| p >= 1),
            source_line: input.source_line.filter(|&l| l >= 1),
            original_attempt: input.original_attempt,
            hints,
            correction,
            independent_pass: input.independent_pass,
            retry_due_date,
            retry_history: Vec::new(),
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        };

        let mut next_records = self.records.clone();
        next_records.push(record.clone());
        self.save_attempts(&next_records)?;
        self.records = next_records;

        Ok(record)
    }

    /// Appends a new progressive [`HintStep`] without modifying `original_attempt`.
    pub fn append_hint(
        &mut self,
        attempt_id: &str,
        title: String,
        body: String,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ensure_attempts_writable()?;

        if body.trim().is_empty() {
            return Err(MwError::InvalidArgument(
                "hint body must not be empty".to_string(),
            ));
        }

        let mut next_records = self.records.clone();
        let rec = next_records
            .iter_mut()
            .find(|r| r.id == attempt_id)
            .ok_or_else(|| MwError::NotFound(format!("learning attempt not found: {attempt_id}")))?;

        let next_idx = rec.hints.len() + 1;
        let level = next_idx.min(u8::MAX as usize) as u8;
        let existing_ids: HashSet<String> = rec.hints.iter().map(|h| h.id.clone()).collect();
        let mut hint_id = format!("{}-hint-{next_idx}", rec.id);
        if existing_ids.contains(&hint_id) {
            hint_id = format!("{}-hint-{}", rec.id, Uuid::new_v4());
        }
        let clean_title = if title.trim().is_empty() {
            format!("Hint {level}")
        } else {
            title.trim().to_string()
        };

        rec.hints.push(HintStep {
            id: hint_id,
            level,
            title: clean_title,
            body,
            revealed_at_ms: None,
        });
        rec.updated_at_ms = now_ms;

        let updated = rec.clone();
        self.save_attempts(&next_records)?;
        self.records = next_records;

        Ok(updated)
    }

    /// Updates `correction` without touching `original_attempt` or `hints`.
    pub fn update_correction(
        &mut self,
        attempt_id: &str,
        correction: String,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ensure_attempts_writable()?;

        let mut next_records = self.records.clone();
        let rec = next_records
            .iter_mut()
            .find(|r| r.id == attempt_id)
            .ok_or_else(|| MwError::NotFound(format!("learning attempt not found: {attempt_id}")))?;

        rec.correction = if correction.trim().is_empty() {
            None
        } else {
            Some(correction)
        };
        rec.updated_at_ms = now_ms;

        let updated = rec.clone();
        self.save_attempts(&next_records)?;
        self.records = next_records;

        Ok(updated)
    }

    /// Lists learning attempts optionally filtered by `source_path`, sorted by `updated_at_ms`
    /// descending (with deterministic tie-breakers).
    pub fn list_attempts(&self, source_path: Option<&str>) -> Vec<LearningAttemptRecord> {
        let filter_path = source_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|raw| {
                VaultPath::parse(raw)
                    .map(|vp| vp.as_str().to_string())
                    .unwrap_or_else(|_| raw.replace('\\', "/"))
            });

        let mut list: Vec<LearningAttemptRecord> = self
            .records
            .iter()
            .filter(|r| match &filter_path {
                Some(target) => r.source_path == *target,
                None => true,
            })
            .cloned()
            .collect();

        list.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| b.created_at_ms.cmp(&a.created_at_ms))
                .then_with(|| a.id.cmp(&b.id))
        });
        list
    }

    /// Lists all unpassed records whose `retry_due_date` is due on or before `today_date`,
    /// always hiding hints initially (`hide_hints_initially = true`).
    ///
    /// Ordered overdue first, then oldest `retry_due_date`, then oldest `created_at_ms`.
    pub fn list_retry_queue(&self, today_date: &str, now_ms: i64) -> Vec<RetryQueueItem> {
        let fallback_today;
        let today = if today_date.trim().is_empty() {
            fallback_today = date_yyyy_mm_dd(now_ms);
            fallback_today.as_str()
        } else {
            today_date.trim()
        };

        let mut items: Vec<RetryQueueItem> = self
            .records
            .iter()
            .filter(|record| {
                !record.independent_pass
                    && record
                        .retry_due_date
                        .as_deref()
                        .is_none_or(|due| due <= today)
            })
            .map(|record| {
                let is_overdue = record
                    .retry_due_date
                    .as_deref()
                    .is_some_and(|due| due < today);
                let days_since_stuck = ((now_ms.saturating_sub(record.created_at_ms)) / MS_PER_DAY)
                    .max(0);
                RetryQueueItem {
                    record: record.clone(),
                    is_overdue,
                    days_since_stuck,
                    hide_hints_initially: true,
                }
            })
            .collect();

        items.sort_by(|a, b| {
            b.is_overdue
                .cmp(&a.is_overdue)
                .then_with(|| {
                    a.record
                        .retry_due_date
                        .as_deref()
                        .unwrap_or("9999-99-99")
                        .cmp(b.record.retry_due_date.as_deref().unwrap_or("9999-99-99"))
                })
                .then_with(|| a.record.created_at_ms.cmp(&b.record.created_at_ms))
                .then_with(|| a.record.id.cmp(&b.record.id))
        });
        items
    }

    /// Appends an immutable [`RetryEntry`] to `retry_history` without mutating `original_attempt`.
    ///
    /// Enforces the core learning invariant: `independent_pass = input.passed && !input.used_hints`.
    /// Passing with hints does NOT grant independent pass and schedules another blind retry for
    /// tomorrow (or `input.next_retry_due_date`).
    pub fn submit_retry(
        &mut self,
        input: SubmitRetryInput,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ensure_attempts_writable()?;

        let reflection = normalize_opt_trimmed(input.reflection);
        let allow_empty_failed_with_reflection = !input.passed && reflection.is_some();
        if input.attempt_text.trim().is_empty() && !allow_empty_failed_with_reflection {
            return Err(MwError::InvalidArgument(
                "retry attempt_text must not be empty".to_string(),
            ));
        }

        let explicit_next_due = match input.next_retry_due_date {
            Some(raw) if !raw.trim().is_empty() => Some(validate_yyyy_mm_dd(&raw)?),
            _ => None,
        };

        let mut next_records = self.records.clone();
        let rec = next_records
            .iter_mut()
            .find(|r| r.id == input.attempt_id)
            .ok_or_else(|| {
                MwError::NotFound(format!("learning attempt not found: {}", input.attempt_id))
            })?;

        let entry_idx = rec.retry_history.len() + 1;
        let existing_ids: HashSet<String> =
            rec.retry_history.iter().map(|e| e.id.clone()).collect();
        let mut entry_id = format!("{}-retry-{entry_idx}", rec.id);
        if existing_ids.contains(&entry_id) {
            entry_id = format!("{}-retry-{}", rec.id, Uuid::new_v4());
        }

        rec.retry_history.push(RetryEntry {
            id: entry_id,
            timestamp_ms: now_ms,
            attempt_text: input.attempt_text,
            used_hints: input.used_hints,
            passed: input.passed,
            reflection,
        });

        let achieved_independent_pass = input.passed && !input.used_hints;
        rec.independent_pass = achieved_independent_pass;
        if achieved_independent_pass {
            rec.retry_due_date = None;
        } else {
            rec.retry_due_date =
                Some(explicit_next_due.unwrap_or_else(|| next_day_yyyy_mm_dd(now_ms)));
        }
        rec.updated_at_ms = now_ms;

        let updated = rec.clone();
        self.save_attempts(&next_records)?;
        self.records = next_records;

        Ok(updated)
    }

    /// Updates `source_path` and `knowledge_paths` across all records when a vault note (or folder)
    /// is renamed or moved. Returns the number of modified records.
    pub fn migrate_path(&mut self, old_path: &str, new_path: &str) -> MwResult<usize> {
        self.ensure_attempts_writable()?;

        let old_vp = VaultPath::parse(old_path)?;
        let new_vp = VaultPath::parse(new_path)?;
        let old_str = old_vp.as_str();
        let new_str = new_vp.as_str();
        if old_str == new_str {
            return Ok(0);
        }

        let old_prefix = format!("{old_str}/");
        let mut next_records = self.records.clone();
        let mut updated_count = 0usize;

        for rec in &mut next_records {
            let mut changed = false;

            if let Some(remapped) = remap_exact_or_prefix(&rec.source_path, old_str, &old_prefix, new_str)
            {
                rec.source_path = remapped;
                changed = true;
            }

            if !rec.knowledge_paths.is_empty() {
                let mut seen = HashSet::new();
                let mut remapped_list = Vec::with_capacity(rec.knowledge_paths.len());
                let mut kp_changed = false;
                for kp in &rec.knowledge_paths {
                    let next_kp = if let Some(remapped) =
                        remap_exact_or_prefix(kp, old_str, &old_prefix, new_str)
                    {
                        kp_changed = true;
                        remapped
                    } else {
                        kp.clone()
                    };
                    if seen.insert(next_kp.clone()) {
                        remapped_list.push(next_kp);
                    }
                }
                if kp_changed {
                    rec.knowledge_paths = remapped_list;
                    changed = true;
                }
            }

            if changed {
                updated_count += 1;
            }
        }

        if updated_count > 0 {
            self.save_attempts(&next_records)?;
            self.records = next_records;
        }
        Ok(updated_count)
    }

    fn load_attempts_from_disk(&mut self) -> MwResult<()> {
        match load_json_guarded::<PersistedAttempts>(&self.attempts_path)? {
            LoadOutcome::Loaded(persisted) => {
                if persisted.version != ATTEMPTS_SCHEMA_VERSION {
                    self.attempts_read_only_reason = Some(format!(
                        "unsupported attempts.json schema version {} at {}",
                        persisted.version,
                        self.attempts_path.display()
                    ));
                } else {
                    self.records = persisted.records;
                    self.attempts_read_only_reason = None;
                }
            }
            LoadOutcome::Missing => {
                self.records = Vec::new();
                self.attempts_read_only_reason = None;
            }
            LoadOutcome::Corrupt(reason) => {
                self.attempts_read_only_reason = Some(reason);
            }
        }
        Ok(())
    }

    fn load_settings_from_disk(&mut self) -> MwResult<()> {
        match load_json_guarded::<ReviewSessionSettings>(&self.settings_path)? {
            LoadOutcome::Loaded(persisted) => {
                if let Err(err) = validate_settings(&persisted) {
                    self.settings_read_only_reason = Some(format!(
                        "invalid settings.json at {}: {err}",
                        self.settings_path.display()
                    ));
                } else {
                    self.settings = persisted;
                    self.settings_read_only_reason = None;
                }
            }
            LoadOutcome::Missing => {
                self.settings = ReviewSessionSettings::default();
                self.settings_read_only_reason = None;
            }
            LoadOutcome::Corrupt(reason) => {
                self.settings_read_only_reason = Some(reason);
            }
        }
        Ok(())
    }

    fn ensure_attempts_writable(&self) -> MwResult<()> {
        if let Some(reason) = &self.attempts_read_only_reason {
            return Err(MwError::CorruptData(reason.clone()));
        }
        Ok(())
    }

    fn ensure_settings_writable(&self) -> MwResult<()> {
        if let Some(reason) = &self.settings_read_only_reason {
            return Err(MwError::CorruptData(reason.clone()));
        }
        Ok(())
    }

    fn save_attempts(&self, records: &[LearningAttemptRecord]) -> MwResult<()> {
        let doc = PersistedAttempts {
            version: ATTEMPTS_SCHEMA_VERSION,
            records: records.to_vec(),
        };
        save_json_atomic(&self.attempts_path, &doc)
    }
}

fn validate_settings(settings: &ReviewSessionSettings) -> MwResult<()> {
    match settings.rating_mode.as_str() {
        "again-good" | "hard-easy" | "four-button" => {}
        other => {
            return Err(MwError::InvalidArgument(format!(
                "unsupported rating_mode: {other}"
            )));
        }
    }
    if !settings.desired_retention.is_finite()
        || settings.desired_retention <= 0.0
        || settings.desired_retention >= 1.0
    {
        return Err(MwError::InvalidArgument(format!(
            "desired_retention must be in (0.0, 1.0), got {}",
            settings.desired_retention
        )));
    }
    if settings.maximum_interval == 0 {
        return Err(MwError::InvalidArgument(
            "maximum_interval must be >= 1".to_string(),
        ));
    }
    Ok(())
}

fn normalize_opt_trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn normalize_vault_path_list(paths: Vec<String>) -> MwResult<Vec<String>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let vp = VaultPath::parse(trimmed)?;
        let normalized = vp.as_str().to_string();
        if seen.insert(normalized.clone()) {
            out.push(normalized);
        }
    }
    Ok(out)
}

fn normalize_hints(attempt_id: &str, hints: Vec<HintStep>) -> Vec<HintStep> {
    let mut seen_ids = HashSet::new();
    hints
        .into_iter()
        .enumerate()
        .map(|(idx, mut hint)| {
            let level = (idx + 1).min(u8::MAX as usize) as u8;
            hint.level = level;
            let trimmed_id = hint.id.trim().to_string();
            let id = if trimmed_id.is_empty() || seen_ids.contains(&trimmed_id) {
                let candidate = format!("{attempt_id}-hint-{}", idx + 1);
                if seen_ids.contains(&candidate) {
                    format!("{attempt_id}-hint-{}", Uuid::new_v4())
                } else {
                    candidate
                }
            } else {
                trimmed_id
            };
            seen_ids.insert(id.clone());
            hint.id = id;
            hint
        })
        .collect()
}

fn remap_exact_or_prefix(
    value: &str,
    old_str: &str,
    old_prefix: &str,
    new_str: &str,
) -> Option<String> {
    if value == old_str {
        Some(new_str.to_string())
    } else {
        value
            .strip_prefix(old_prefix)
            .map(|rest| format!("{new_str}/{rest}"))
    }
}

// ============================================================================
// Part B: `knowledge/` Unlearned Marker & Real Coverage Analyzer
// ============================================================================

/// Pure decoupled input describing a `knowledge/` note for coverage analysis.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeNoteInput {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub human_reviewed: Option<bool>,
    pub mtime_ms: i64,
    pub content: String,
}

enum CommentState {
    Normal,
    /// Saw `%%` followed only by whitespace; waiting for first non-whitespace token to classify.
    PendingStart { start_line: usize },
    /// Inside a non-unlearned Obsidian comment block (layout, casual notes, Excalidraw metadata).
    InOther,
    /// Inside an unlearned (`待学习` / `未学`) Obsidian comment block.
    InUnlearned {
        start_line: usize,
        marker: String,
        body: String,
    },
}

/// Scans a Markdown note for Obsidian unlearned comment regions (`%% 待学习 ... %%` and
/// `%% 未学 ... %%`), returning `(total_chars, learned_chars, unlearned_chars, regions)`.
///
/// - Strips YAML frontmatter before character counting while preserving 1-based file line numbers.
/// - Skips fenced code blocks (` ``` ` / `~~~`) and inline backtick code spans.
/// - Ignores layout comments (`%% col-start:... %%`, `%% col-break:... %%`, `%% col-end %%`)
///   and casual comments (`%% 计算题 %%`, `%% 有点专家模型的感觉了 %%`).
pub fn scan_unlearned_regions(content: &str) -> (usize, usize, usize, Vec<UnlearnedRegion>) {
    if content.is_empty() {
        return (0, 0, 0, Vec::new());
    }

    let lines: Vec<(usize, &str)> = content
        .lines()
        .enumerate()
        .map(|(idx, line)| {
            let clean = if idx == 0 {
                line.strip_prefix('\u{feff}').unwrap_or(line)
            } else {
                line
            };
            (idx + 1, clean)
        })
        .collect();

    let last_line_num = lines.last().map(|(n, _)| *n).unwrap_or(1);
    let frontmatter_end = detect_frontmatter_end_line(&lines);

    let mut learned_chars = 0usize;
    let mut unlearned_chars = 0usize;
    let mut regions: Vec<UnlearnedRegion> = Vec::new();
    let mut active_fence: Option<(char, usize)> = None;
    let mut comment_state = CommentState::Normal;

    for &(line_num, line) in &lines {
        if let Some(end_line) = frontmatter_end {
            if line_num <= end_line {
                continue;
            }
        }

        // Handle fenced code blocks when outside Obsidian comments.
        if matches!(comment_state, CommentState::Normal) {
            if let Some((fence_ch, fence_len)) = active_fence {
                if is_closing_fence(line, fence_ch, fence_len) {
                    active_fence = None;
                } else {
                    learned_chars += count_non_ws(line);
                }
                continue;
            }
            if let Some(fence) = detect_opening_fence(line) {
                active_fence = Some(fence);
                continue;
            }
        }

        let mut rest = line;
        loop {
            match &mut comment_state {
                CommentState::Normal => {
                    if let Some(pos) = find_comment_delim_outside_inline_code(rest) {
                        learned_chars += count_non_ws(&rest[..pos]);
                        let after_open = &rest[pos + 2..];
                        if let Some(close_rel) = after_open.find("%%") {
                            let inner = &after_open[..close_rel];
                            if let Some((marker, body_slice)) = parse_unlearned_marker(inner) {
                                let region = build_unlearned_region(
                                    line_num,
                                    line_num,
                                    marker.to_string(),
                                    body_slice,
                                );
                                unlearned_chars += region.char_count;
                                regions.push(region);
                            }
                            rest = &after_open[close_rel + 2..];
                            if rest.is_empty() {
                                break;
                            }
                        } else {
                            // Opens a multiline Obsidian comment block.
                            if let Some((marker, body_slice)) = parse_unlearned_marker(after_open) {
                                comment_state = CommentState::InUnlearned {
                                    start_line: line_num,
                                    marker: marker.to_string(),
                                    body: body_slice.to_string(),
                                };
                            } else if after_open.trim().is_empty() {
                                comment_state = CommentState::PendingStart {
                                    start_line: line_num,
                                };
                            } else {
                                comment_state = CommentState::InOther;
                            }
                            break;
                        }
                    } else {
                        learned_chars += count_non_ws(rest);
                        break;
                    }
                }
                CommentState::PendingStart { start_line } => {
                    let start = *start_line;
                    if let Some(close_pos) = rest.find("%%") {
                        let before = &rest[..close_pos];
                        if let Some((marker, body_slice)) = parse_unlearned_marker(before) {
                            let region = build_unlearned_region(
                                start,
                                line_num,
                                marker.to_string(),
                                body_slice,
                            );
                            unlearned_chars += region.char_count;
                            regions.push(region);
                        }
                        comment_state = CommentState::Normal;
                        rest = &rest[close_pos + 2..];
                        if rest.is_empty() {
                            break;
                        }
                    } else if rest.trim().is_empty() {
                        break;
                    } else if let Some((marker, body_slice)) = parse_unlearned_marker(rest) {
                        comment_state = CommentState::InUnlearned {
                            start_line: start,
                            marker: marker.to_string(),
                            body: body_slice.to_string(),
                        };
                        break;
                    } else {
                        comment_state = CommentState::InOther;
                        break;
                    }
                }
                CommentState::InOther => {
                    if let Some(close_pos) = rest.find("%%") {
                        comment_state = CommentState::Normal;
                        rest = &rest[close_pos + 2..];
                        if rest.is_empty() {
                            break;
                        }
                    } else {
                        break;
                    }
                }
                CommentState::InUnlearned { body, .. } => {
                    if let Some(close_pos) = rest.find("%%") {
                        let before = &rest[..close_pos];
                        append_body_segment(body, before);
                        let after_close = &rest[close_pos + 2..];

                        let finished = std::mem::replace(&mut comment_state, CommentState::Normal);
                        if let CommentState::InUnlearned {
                            start_line,
                            marker,
                            body,
                        } = finished
                        {
                            let region =
                                build_unlearned_region(start_line, line_num, marker, &body);
                            unlearned_chars += region.char_count;
                            regions.push(region);
                        }

                        rest = after_close;
                        if rest.is_empty() {
                            break;
                        }
                    } else {
                        append_body_segment(body, rest);
                        break;
                    }
                }
            }
        }
    }

    // Gracefully close an unclosed unlearned comment extending to EOF.
    if let CommentState::InUnlearned {
        start_line,
        marker,
        body,
    } = comment_state
    {
        let region = build_unlearned_region(start_line, last_line_num, marker, &body);
        unlearned_chars += region.char_count;
        regions.push(region);
    }

    let total_chars = learned_chars + unlearned_chars;
    (total_chars, learned_chars, unlearned_chars, regions)
}

/// Computes real knowledge coverage across `knowledge/` notes, combining:
/// - `%% 待学习` / `%% 未学` unlearned marker analysis;
/// - linked `check/` notes (both via `check_knowledge_links` and `ParsedFlashcard`);
/// - FSRS card review status (`total_cards`, `reviewed_cards`, `due_cards`);
/// - independent learning attempts & passes;
/// - stale-after-edit detection (`note.mtime_ms > latest_pass_ms`).
pub fn compute_knowledge_coverage(
    notes: &[KnowledgeNoteInput],
    cards: &[ParsedFlashcard],
    attempts: &[LearningAttemptRecord],
    check_knowledge_links: &[(String, Vec<String>)],
) -> KnowledgeCoverageSummary {
    let mut entries: Vec<KnowledgeCoverageEntry> = Vec::with_capacity(notes.len());
    let mut sum_learned_chars = 0usize;
    let mut sum_total_chars = 0usize;

    for note in notes {
        let normalized_note_path = normalize_vault_path_lossy(&note.path);
        let keys = NoteMatchKeys::from_note(&normalized_note_path, &note.title);

        let (total_chars, learned_chars, unlearned_chars, unlearned_regions) =
            scan_unlearned_regions(&note.content);
        let learned_ratio = if total_chars == 0 {
            if unlearned_regions.is_empty() {
                1.0
            } else {
                0.0
            }
        } else {
            learned_chars as f64 / total_chars as f64
        };

        sum_learned_chars += learned_chars;
        sum_total_chars += total_chars;

        // Collect linked check files from explicit check -> knowledge link table.
        let mut linked_check_files = BTreeSet::new();
        for (check_path, targets) in check_knowledge_links {
            if targets.iter().any(|t| keys.matches(t)) {
                let normalized_check = normalize_vault_path_lossy(check_path);
                if !normalized_check.is_empty() && normalized_check != normalized_note_path {
                    linked_check_files.insert(normalized_check);
                }
            }
        }

        // Match cards linked to this knowledge note either via card.knowledge_links,
        // via a linked check file, or directly embedded in this note.
        let mut total_cards = 0usize;
        let mut reviewed_cards = 0usize;
        let mut due_cards = 0usize;
        let mut latest_card_review_ms: Option<i64> = None;

        for card in cards {
            let card_note_path = normalize_vault_path_lossy(&card.note_path);
            let matched = card.knowledge_links.iter().any(|link| keys.matches(link))
                || linked_check_files.contains(&card_note_path)
                || keys.matches(&card_note_path);
            if !matched {
                continue;
            }

            if !card_note_path.is_empty() && card_note_path != normalized_note_path {
                linked_check_files.insert(card_note_path);
            }

            total_cards += 1;
            if let Some(sched) = &card.schedule {
                if sched.reps > 0 {
                    reviewed_cards += 1;
                    if let Some(ts) = sched.last_review_at_ms {
                        latest_card_review_ms =
                            Some(latest_card_review_ms.map_or(ts, |prev| prev.max(ts)));
                    }
                }
            }
            if card.status == "due" || card.status == "learning" {
                due_cards += 1;
            }
        }

        // Match independent learning attempts explicitly referencing this knowledge note.
        let mut independent_attempts = 0usize;
        let mut independent_passes = 0usize;
        let mut latest_independent_pass_ms: Option<i64> = None;

        for attempt in attempts {
            let matched = attempt.knowledge_paths.iter().any(|kp| keys.matches(kp))
                || keys.matches(&attempt.source_path);
            if !matched {
                continue;
            }

            independent_attempts += 1;
            if attempt.independent_pass {
                independent_passes += 1;
                let pass_ts = attempt
                    .retry_history
                    .iter()
                    .filter(|r| r.passed && !r.used_hints)
                    .map(|r| r.timestamp_ms)
                    .max()
                    .unwrap_or(attempt.updated_at_ms);
                latest_independent_pass_ms =
                    Some(latest_independent_pass_ms.map_or(pass_ts, |prev| prev.max(pass_ts)));
            }
        }

        // Determine latest valid verification timestamp for stale-after-edit detection.
        let card_verified_ts = if reviewed_cards > 0 && due_cards == 0 {
            latest_card_review_ms
        } else {
            None
        };
        let latest_pass_ms = match (latest_independent_pass_ms, card_verified_ts) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let stale_after_edit = latest_pass_ms.is_some_and(|ts| note.mtime_ms > ts);

        let coverage_status = if unlearned_chars > 0
            && learned_chars < PARTIAL_LEARNED_CHAR_THRESHOLD
        {
            "unlearned"
        } else if unlearned_chars > 0 {
            "partial"
        } else if stale_after_edit {
            "needs_retest"
        } else if independent_passes > 0 || (reviewed_cards > 0 && due_cards == 0) {
            "verified"
        } else {
            "untested"
        };

        entries.push(KnowledgeCoverageEntry {
            path: normalized_note_path,
            title: note.title.clone(),
            tags: note.tags.clone(),
            human_reviewed: note.human_reviewed,
            note_mtime_ms: note.mtime_ms,
            total_chars,
            learned_chars,
            unlearned_chars,
            learned_ratio,
            unlearned_regions,
            linked_check_files: linked_check_files.into_iter().collect(),
            total_cards,
            reviewed_cards,
            due_cards,
            independent_attempts,
            independent_passes,
            stale_after_edit,
            coverage_status: coverage_status.to_string(),
        });
    }

    entries.sort_by(|a, b| {
        coverage_status_rank(&a.coverage_status)
            .cmp(&coverage_status_rank(&b.coverage_status))
            .then_with(|| a.path.cmp(&b.path))
    });

    let total_notes = entries.len();
    let fully_learned_notes = entries.iter().filter(|e| e.unlearned_chars == 0).count();
    let partially_learned_notes = entries
        .iter()
        .filter(|e| e.coverage_status == "partial")
        .count();
    let verified_notes = entries
        .iter()
        .filter(|e| e.coverage_status == "verified")
        .count();
    let needs_retest_notes = entries
        .iter()
        .filter(|e| e.coverage_status == "needs_retest")
        .count();
    let overall_learned_ratio = if sum_total_chars == 0 {
        1.0
    } else {
        sum_learned_chars as f64 / sum_total_chars as f64
    };

    KnowledgeCoverageSummary {
        total_notes,
        fully_learned_notes,
        partially_learned_notes,
        verified_notes,
        needs_retest_notes,
        overall_learned_ratio,
        entries,
    }
}

// ============================================================================
// Internal Markdown & Link Matching Helpers
// ============================================================================

fn detect_frontmatter_end_line(lines: &[(usize, &str)]) -> Option<usize> {
    let (_, first) = lines.first()?;
    if first.trim() != "---" {
        return None;
    }
    for &(line_num, text) in lines.iter().skip(1) {
        let trimmed = text.trim();
        if trimmed == "---" || trimmed == "..." {
            return Some(line_num);
        }
    }
    None
}

fn strip_blockquote_and_indent(line: &str) -> &str {
    let mut s = line;
    loop {
        let trimmed = s.trim_start_matches([' ', '\t']);
        if let Some(after_gt) = trimmed.strip_prefix('>') {
            s = after_gt;
        } else {
            return trimmed;
        }
    }
}

fn detect_opening_fence(line: &str) -> Option<(char, usize)> {
    let s = strip_blockquote_and_indent(line);
    let first = s.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = s.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let rest = &s[count..];
    // Per CommonMark, backtick fence info strings cannot contain backticks.
    if first == '`' && rest.contains('`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(line: &str, fence_ch: char, fence_len: usize) -> bool {
    let s = strip_blockquote_and_indent(line);
    let count = s.chars().take_while(|&c| c == fence_ch).count();
    if count < fence_len {
        return false;
    }
    s[count..].trim().is_empty()
}

/// Finds the byte offset of the next `"%%"` outside inline backtick code spans.
fn find_comment_delim_outside_inline_code(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - start;
            if let Some(close_end) = find_matching_backtick_run(bytes, i, tick_len) {
                i = close_end;
            }
            continue;
        }
        if bytes[i] == b'%' && i + 1 < bytes.len() && bytes[i + 1] == b'%' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn find_matching_backtick_run(bytes: &[u8], from: usize, target_len: usize) -> Option<usize> {
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            if i - start == target_len {
                return Some(i);
            }
        } else {
            i += 1;
        }
    }
    None
}

/// Detects an unlearned marker (`待学习`, `未学习`, `未学`) at the start of an Obsidian comment.
/// Returns `Some((marker, body_after_marker))` if matched.
fn parse_unlearned_marker(comment_start: &str) -> Option<(&'static str, &str)> {
    let trimmed = comment_start.trim_start();
    let (marker, rest) = if let Some(r) = trimmed.strip_prefix("待学习") {
        ("待学习", r)
    } else if let Some(r) = trimmed.strip_prefix("未学习") {
        ("未学习", r)
    } else if let Some(r) = trimmed.strip_prefix("未学") {
        ("未学", r)
    } else {
        return None;
    };

    let cleaned_rest = rest.trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, ':' | '：' | '-' | '—' | '–')
    });
    Some((marker, cleaned_rest))
}

fn append_body_segment(body: &mut String, segment: &str) {
    if segment.is_empty() {
        return;
    }
    if !body.is_empty() {
        body.push('\n');
    }
    body.push_str(segment);
}

fn build_unlearned_region(
    start_line: usize,
    end_line: usize,
    marker: String,
    body: &str,
) -> UnlearnedRegion {
    let char_count = count_non_ws(body);
    let preview = format_preview(body, MAX_PREVIEW_CHARS);
    UnlearnedRegion {
        start_line,
        end_line,
        marker,
        char_count,
        preview,
    }
}

fn count_non_ws(s: &str) -> usize {
    s.chars().filter(|c| !c.is_whitespace()).count()
}

fn format_preview(body: &str, max_chars: usize) -> String {
    let mut collapsed = String::new();
    let mut in_ws = true;
    for ch in body.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                collapsed.push(' ');
                in_ws = true;
            }
        } else {
            collapsed.push(ch);
            in_ws = false;
        }
    }
    let trimmed = collapsed.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    if max_chars <= 1 {
        return trimmed.chars().take(max_chars).collect();
    }
    let mut out: String = trimmed.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

fn coverage_status_rank(status: &str) -> u8 {
    match status {
        "needs_retest" => 0,
        "partial" => 1,
        "unlearned" => 2,
        "untested" => 3,
        "verified" => 4,
        _ => 5,
    }
}

fn normalize_vault_path_lossy(raw: &str) -> String {
    VaultPath::parse(raw)
        .map(|vp| vp.as_str().to_string())
        .unwrap_or_else(|_| raw.trim().replace('\\', "/"))
}

fn normalize_link_target(raw: &str) -> String {
    let mut s = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if let Some(inner) = s.strip_prefix("![[") {
        s = inner;
    } else if let Some(inner) = s.strip_prefix("[[") {
        s = inner;
    }
    if let Some(inner) = s.strip_suffix("]]") {
        s = inner;
    }
    if let Some((before_alias, _)) = s.split_once('|') {
        s = before_alias;
    }
    if let Some((before_heading, _)) = s.split_once('#') {
        s = before_heading;
    }
    let normalized = s.trim().replace('\\', "/");
    let stripped = normalized
        .trim_start_matches("./")
        .trim_start_matches('/')
        .trim();
    stripped.to_lowercase()
}

struct NoteMatchKeys {
    keys: HashSet<String>,
}

impl NoteMatchKeys {
    fn from_note(normalized_path: &str, title: &str) -> Self {
        let mut keys = HashSet::new();
        let lower_path = normalized_path.trim().to_lowercase();
        if !lower_path.is_empty() {
            keys.insert(lower_path.clone());
            if let Some(no_ext) = lower_path.strip_suffix(".md") {
                keys.insert(no_ext.to_string());
            }
            let file_name = lower_path
                .rsplit_once('/')
                .map(|(_, n)| n)
                .unwrap_or(&lower_path);
            if !file_name.is_empty() {
                keys.insert(file_name.to_string());
                let stem = file_name.strip_suffix(".md").unwrap_or(file_name);
                if !stem.is_empty() {
                    keys.insert(stem.to_string());
                }
            }
        }
        let lower_title = title.trim().to_lowercase();
        if !lower_title.is_empty() {
            keys.insert(lower_title);
        }
        Self { keys }
    }

    fn matches(&self, raw_target: &str) -> bool {
        let key = normalize_link_target(raw_target);
        !key.is_empty() && self.keys.contains(&key)
    }
}
