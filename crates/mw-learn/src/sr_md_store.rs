//! Lossless `Spaced Repetition/schedule-data.sr.md` repository with optimistic concurrency control,
//! corrupt-file read-only latch, moved-file key resolution, strict schedule parsing/formatting,
//! and `^sr-id-` block ID generation & injection.

use crate::fsrs7::{
    format_iso_utc_ms, parse_iso_utc_ms, parse_ymd_utc_ms, CardState, Fsrs7Card,
    LegacyFsrs6Schedule, LegacySm2Schedule, ParsedSchedule,
};
use mw_core::{MwError, MwResult, VaultPath};
use mw_vault::VaultStore;
use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::{HashMap, HashSet};
use std::fmt;
use uuid::Uuid;

pub const DEFAULT_SR_MD_PATH: &str = "Spaced Repetition/schedule-data.sr.md";
pub const SCHEDULE_DATA_VERSION: u32 = 1;
pub const DUMMY_NEW_CARD_DATE: &str = "2000-01-01";
pub const DUMMY_NEW_CARD_SEGMENT: &str = "!2000-01-01,1,250";

/// Verbatim preamble written at the top of `Spaced Repetition/schedule-data.sr.md`.
pub const SCHEDULE_DATA_PREAMBLE: &str =
    "This file stores Spaced Repetition scheduling data.\nIt is managed by the plugin \u{2014} avoid editing it by hand.\n\n";

/// Flickr Base58 alphabet used by `short-uuid` for `^sr-id-<22 chars>` block IDs.
pub const FLICKR_BASE58_ALPHABET: &[u8; 58] =
    b"123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";

/// Insertion-order-preserving `String -> String` map with O(1) lookup so
/// `schedule-data.sr.md` round-trips byte-for-byte identically without reordering keys.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OrderedStringMap {
    entries: Vec<(String, String)>,
    index: HashMap<String, usize>,
}

impl OrderedStringMap {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.index.contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.index
            .get(key)
            .and_then(|&i| self.entries.get(i))
            .map(|(_, v)| v.as_str())
    }

    /// Insert or update in place, preserving original key position on update.
    pub fn insert(&mut self, key: String, value: String) -> Option<String> {
        if let Some(&idx) = self.index.get(&key) {
            if let Some((_, slot)) = self.entries.get_mut(idx) {
                return Some(std::mem::replace(slot, value));
            }
        }
        let idx = self.entries.len();
        self.index.insert(key.clone(), idx);
        self.entries.push((key, value));
        None
    }

    /// Remove a key while preserving the relative insertion order of all remaining entries.
    pub fn remove(&mut self, key: &str) -> Option<String> {
        let idx = self.index.remove(key)?;
        let (_, removed) = self.entries.remove(idx);
        for (new_idx, (k, _)) in self.entries.iter().enumerate().skip(idx) {
            self.index.insert(k.clone(), new_idx);
        }
        Some(removed)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.index.clear();
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.entries.iter().map(|(k, v)| (k.as_str(), v.as_str()))
    }

    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().map(|(k, _)| k.as_str())
    }
}

impl Serialize for OrderedStringMap {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(Some(self.entries.len()))?;
        for (k, v) in &self.entries {
            map.serialize_entry(k, v)?;
        }
        map.end()
    }
}

impl<'de> Deserialize<'de> for OrderedStringMap {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct OrderedStringMapVisitor;

        impl<'de> Visitor<'de> for OrderedStringMapVisitor {
            type Value = OrderedStringMap;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object mapping strings to strings")
            }

            fn visit_map<A>(self, mut access: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                let mut map = OrderedStringMap::new();
                while let Some((key, value)) = access.next_entry::<String, String>()? {
                    map.insert(key, value);
                }
                Ok(map)
            }
        }

        deserializer.deserialize_map(OrderedStringMapVisitor)
    }
}

/// Top-level JSON structure inside `Spaced Repetition/schedule-data.sr.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleDataFile {
    pub version: u32,
    pub cards: OrderedStringMap,
    pub notes: OrderedStringMap,
}

impl Default for ScheduleDataFile {
    fn default() -> Self {
        Self::empty()
    }
}

impl ScheduleDataFile {
    pub fn empty() -> Self {
        Self {
            version: SCHEDULE_DATA_VERSION,
            cards: OrderedStringMap::new(),
            notes: OrderedStringMap::new(),
        }
    }
}

/// Build the note-scoped JSON array key `["note_path","^sr-id-..."]` matching `JSON.stringify([notePath, id])`.
pub fn make_scoped_key(note_path: &str, id: &str) -> String {
    serde_json::to_string(&(note_path, id)).unwrap_or_else(|_| format!("[\"{note_path}\",\"{id}\"]"))
}

/// Extract the fenced JSON payload from a `schedule-data.sr.md` file and validate its schema.
pub fn parse_schedule_data_markdown(content: &str) -> MwResult<ScheduleDataFile> {
    let stripped = content.strip_prefix('\u{feff}').unwrap_or(content);
    let json_text = extract_json_fence(stripped)?;
    let parsed: ScheduleDataFile = serde_json::from_str(json_text).map_err(|err| {
        MwError::CorruptData(format!("invalid schedule-data.sr.md JSON payload: {err}"))
    })?;
    if parsed.version != SCHEDULE_DATA_VERSION {
        return Err(MwError::CorruptData(format!(
            "unsupported schedule-data.sr.md version {}, expected {}",
            parsed.version, SCHEDULE_DATA_VERSION
        )));
    }
    Ok(parsed)
}

/// Serialize `ScheduleDataFile` with the exact verbatim preamble and fenced `json` block.
pub fn serialize_schedule_data_markdown(data: &ScheduleDataFile) -> MwResult<String> {
    let json = serde_json::to_string_pretty(data)?;
    Ok(format!("{SCHEDULE_DATA_PREAMBLE}```json\n{json}\n```\n"))
}

fn extract_json_fence(content: &str) -> MwResult<&str> {
    let mut offset = 0usize;
    let mut found_open: Option<usize> = None;

    for raw_line in content.split_inclusive('\n') {
        let line_no_eol = raw_line
            .strip_suffix('\n')
            .unwrap_or(raw_line)
            .strip_suffix('\r')
            .unwrap_or(raw_line.strip_suffix('\n').unwrap_or(raw_line));
        let trimmed = line_no_eol.trim();

        match found_open {
            None => {
                if let Some(lang) = trimmed.strip_prefix("```") {
                    if lang.trim().eq_ignore_ascii_case("json") {
                        found_open = Some(offset + raw_line.len());
                    }
                }
            }
            Some(body_start) => {
                if trimmed == "```" {
                    let body = &content[body_start..offset];
                    let body = body
                        .strip_suffix('\n')
                        .unwrap_or(body)
                        .strip_suffix('\r')
                        .unwrap_or(body.strip_suffix('\n').unwrap_or(body));
                    return Ok(body);
                }
            }
        }
        offset += raw_line.len();
    }

    if found_open.is_some() {
        return Err(MwError::CorruptData(
            "unterminated ```json code block in schedule-data.sr.md".into(),
        ));
    }

    Ok(content.trim())
}

// ============================================================================
// Schedule Segment Formatting & Strict Validation/Parsing
// ============================================================================

#[inline]
fn format_js_f64(value: f64) -> String {
    let normalized = if value == 0.0 { 0.0 } else { value };
    format!("{normalized}")
}

/// Exact `!fsrs7,<due_iso>,<interval>,<stability>,<stabilityFast>,<difficulty>,<state>,<reps>,<lapses>,<learningStep>,<lastReviewIso_or_->,<cardId>` formatter.
pub fn format_fsrs7_schedule(card: &Fsrs7Card) -> String {
    let due_iso = format_iso_utc_ms(card.due_at_ms).unwrap_or_else(|_| "-".to_string());
    let last_iso = card
        .last_review_at_ms
        .and_then(|ms| format_iso_utc_ms(ms).ok())
        .unwrap_or_else(|| "-".to_string());
    format!(
        "!fsrs7,{},{},{},{},{},{},{},{},{},{},{}",
        due_iso,
        format_js_f64(card.scheduled_days),
        format_js_f64(card.stability),
        format_js_f64(card.stability_fast),
        format_js_f64(card.difficulty),
        card.state.as_u8(),
        card.reps,
        card.lapses,
        card.learning_step,
        last_iso,
        card.card_id
    )
}

/// Exact `!fsrs,<due_iso>,<interval>,<stability>,<difficulty>,<state>,<reps>,<lapses>,<learningStep>,<lastReviewIso_or_->` formatter.
pub fn format_fsrs6_schedule(schedule: &LegacyFsrs6Schedule) -> String {
    let due_iso = format_iso_utc_ms(schedule.due_at_ms).unwrap_or_else(|_| "-".to_string());
    let last_iso = schedule
        .last_review_at_ms
        .and_then(|ms| format_iso_utc_ms(ms).ok())
        .unwrap_or_else(|| "-".to_string());
    format!(
        "!fsrs,{},{},{},{},{},{},{},{},{}",
        due_iso,
        format_js_f64(schedule.scheduled_days),
        format_js_f64(schedule.stability),
        format_js_f64(schedule.difficulty),
        schedule.state.as_u8(),
        schedule.reps,
        schedule.lapses,
        schedule.learning_step,
        last_iso
    )
}

/// Exact `!<YYYY-MM-DD>,<interval>,<ease>` formatter.
pub fn format_sm2_schedule(schedule: &LegacySm2Schedule) -> String {
    format!(
        "!{},{},{}",
        schedule.due_date,
        format_js_f64(schedule.interval),
        format_js_f64(schedule.ease)
    )
}

pub fn format_parsed_schedule(schedule: &ParsedSchedule) -> String {
    match schedule {
        ParsedSchedule::Fsrs7(c) => format_fsrs7_schedule(c),
        ParsedSchedule::Fsrs6(c) => format_fsrs6_schedule(c),
        ParsedSchedule::Sm2(c) => format_sm2_schedule(c),
    }
}

/// Format all sibling card schedules of a multi-card question into a single SR_MD value string.
/// `None` slots use the plugin's dummy unscheduled marker `!2000-01-01,1,250`.
pub fn format_multi_schedule(schedules: &[Option<&ParsedSchedule>]) -> String {
    let mut out = String::new();
    for slot in schedules {
        match slot {
            Some(s) => out.push_str(&format_parsed_schedule(s)),
            None => out.push_str(DUMMY_NEW_CARD_SEGMENT),
        }
    }
    out
}

/// Parse a single `!`-delimited schedule segment (with or without leading `!`).
///
/// - Strictly validates `!fsrs7,...`, `!fsrs,...`, and `!YYYY-MM-DD,interval,ease`.
/// - Returns `Ok(None)` ONLY for valid unscheduled placeholders (e.g. `2000-01-01,1,250` or `fsrs,-,...`).
/// - Rejects `NaN`, `Inf`, invalid state, missing `cardId`, or malformed timestamps with `MwError::CorruptData`.
pub fn parse_schedule_segment(raw_segment: &str) -> MwResult<Option<ParsedSchedule>> {
    let segment = raw_segment.trim().strip_prefix('!').unwrap_or(raw_segment.trim());
    if segment.is_empty() {
        return Err(MwError::CorruptData("empty schedule segment".into()));
    }

    if let Some(rest) = segment.strip_prefix("fsrs7,") {
        return parse_fsrs7_fields(rest).map(Some);
    }
    if let Some(rest) = segment.strip_prefix("fsrs,") {
        return parse_fsrs6_fields(rest);
    }

    parse_sm2_fields(segment)
}

/// Strict parser for a single concrete schedule string (rejects dummy placeholders and multi-segment strings).
pub fn parse_schedule(raw: &str) -> MwResult<ParsedSchedule> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(MwError::CorruptData("empty schedule string".into()));
    }
    let body = trimmed.strip_prefix('!').unwrap_or(trimmed);
    if body.contains('!') {
        return Err(MwError::CorruptData(format!(
            "expected single schedule segment, found multiple in `{raw}`"
        )));
    }
    parse_schedule_segment(body)?
        .ok_or_else(|| MwError::CorruptData(format!("schedule `{raw}` is an unscheduled placeholder")))
}

/// Parse a potentially multi-card schedule value (e.g. `"!fsrs7,...!fsrs7,..."` or `"!fsrs7,...!2000-01-01,1,250"`).
pub fn parse_multi_schedule(raw: &str) -> MwResult<Vec<Option<ParsedSchedule>>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut results = Vec::new();
    for part in trimmed.split('!') {
        let seg = part.trim();
        if seg.is_empty() {
            continue;
        }
        results.push(parse_schedule_segment(seg)?);
    }
    if results.is_empty() {
        return Err(MwError::CorruptData(format!(
            "schedule string `{raw}` contains no valid segments"
        )));
    }
    Ok(results)
}

fn parse_finite_f64(raw: &str, field: &str) -> MwResult<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(MwError::CorruptData(format!("missing numeric field `{field}`")));
    }
    let v: f64 = trimmed.parse().map_err(|_| {
        MwError::CorruptData(format!("invalid numeric field `{field}`: `{trimmed}`"))
    })?;
    if !v.is_finite() {
        return Err(MwError::CorruptData(format!(
            "non-finite numeric field `{field}`: `{trimmed}`"
        )));
    }
    Ok(v)
}

fn parse_non_neg_u32(raw: &str, field: &str) -> MwResult<u32> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(MwError::CorruptData(format!("missing integer field `{field}`")));
    }
    trimmed.parse::<u32>().map_err(|_| {
        MwError::CorruptData(format!(
            "invalid non-negative integer field `{field}`: `{trimmed}`"
        ))
    })
}

fn parse_fsrs7_fields(rest: &str) -> MwResult<ParsedSchedule> {
    let parts: Vec<&str> = rest.split(',').collect();
    if parts.len() != 11 {
        return Err(MwError::CorruptData(format!(
            "invalid FSRS-7 schedule field count: expected 12 comma-separated parts, got {}",
            parts.len() + 1
        )));
    }

    let due_at_ms = parse_iso_utc_ms(parts[0])?;
    let scheduled_days = parse_finite_f64(parts[1], "interval")?;
    let stability = parse_finite_f64(parts[2], "stability")?;
    let stability_fast = parse_finite_f64(parts[3], "stabilityFast")?;
    let difficulty = parse_finite_f64(parts[4], "difficulty")?;
    let state_u8: u8 = parts[5].trim().parse().map_err(|_| {
        MwError::CorruptData(format!("invalid FSRS-7 state `{}`", parts[5]))
    })?;
    let state = CardState::from_u8(state_u8)?;
    let reps = parse_non_neg_u32(parts[6], "reps")?;
    let lapses = parse_non_neg_u32(parts[7], "lapses")?;
    let learning_step = parse_non_neg_u32(parts[8], "learningStep")?;
    let last_raw = parts[9].trim();
    let last_review_at_ms = if last_raw == "-" {
        None
    } else {
        Some(parse_iso_utc_ms(last_raw)?)
    };
    let card_id = parts[10].trim();
    if card_id.is_empty() || card_id.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(MwError::CorruptData(
            "invalid or missing FSRS-7 cardId; refusing to overwrite".into(),
        ));
    }

    if scheduled_days < 0.0 || stability < 0.0 || stability_fast < 0.0 || difficulty < 0.0 {
        return Err(MwError::CorruptData(
            "FSRS-7 numeric fields must be non-negative".into(),
        ));
    }
    if state != CardState::New && (stability <= 0.0 || stability_fast <= 0.0) {
        return Err(MwError::CorruptData(
            "non-New FSRS-7 card must have positive stability and stabilityFast".into(),
        ));
    }

    Ok(ParsedSchedule::Fsrs7(Fsrs7Card {
        card_id: card_id.to_string(),
        due_at_ms,
        scheduled_days,
        stability,
        stability_fast,
        difficulty,
        state,
        reps,
        lapses,
        learning_step,
        last_review_at_ms,
    }))
}

fn parse_fsrs6_fields(rest: &str) -> MwResult<Option<ParsedSchedule>> {
    let parts: Vec<&str> = rest.split(',').collect();
    if parts.len() != 9 {
        return Err(MwError::CorruptData(format!(
            "invalid FSRS-6 schedule field count: expected 10 comma-separated parts, got {}",
            parts.len() + 1
        )));
    }

    let due_raw = parts[0].trim();
    if due_raw == "-" {
        return Ok(None);
    }
    let due_at_ms = parse_iso_utc_ms(due_raw)?;
    let scheduled_days = parse_finite_f64(parts[1], "interval")?;
    let stability = parse_finite_f64(parts[2], "stability")?;
    let difficulty = parse_finite_f64(parts[3], "difficulty")?;
    let state_u8: u8 = parts[4].trim().parse().map_err(|_| {
        MwError::CorruptData(format!("invalid FSRS-6 state `{}`", parts[4]))
    })?;
    let state = CardState::from_u8(state_u8)?;
    let reps = parse_non_neg_u32(parts[5], "reps")?;
    let lapses = parse_non_neg_u32(parts[6], "lapses")?;
    let learning_step = parse_non_neg_u32(parts[7], "learningStep")?;
    let last_raw = parts[8].trim();
    let last_review_at_ms = if last_raw == "-" {
        None
    } else {
        Some(parse_iso_utc_ms(last_raw)?)
    };

    if scheduled_days < 0.0 || stability < 0.0 || difficulty < 0.0 {
        return Err(MwError::CorruptData(
            "FSRS-6 numeric fields must be non-negative".into(),
        ));
    }

    Ok(Some(ParsedSchedule::Fsrs6(LegacyFsrs6Schedule {
        due_at_ms,
        scheduled_days,
        stability,
        difficulty,
        state,
        reps,
        lapses,
        learning_step,
        last_review_at_ms,
    })))
}

fn parse_sm2_fields(segment: &str) -> MwResult<Option<ParsedSchedule>> {
    let parts: Vec<&str> = segment.split(',').collect();
    if parts.len() != 3 {
        return Err(MwError::CorruptData(format!(
            "unrecognized schedule segment `{segment}`"
        )));
    }
    let due_str = parts[0].trim();
    let (date, due_at_ms) = parse_ymd_utc_ms(due_str)?;
    let interval = parse_finite_f64(parts[1], "interval")?;
    let ease = parse_finite_f64(parts[2], "ease")?;
    if interval < 0.0 || ease <= 0.0 {
        return Err(MwError::CorruptData(format!(
            "invalid SM-2 schedule values in `{segment}`"
        )));
    }
    let formatted_date = date.format("%Y-%m-%d").to_string();
    if formatted_date == DUMMY_NEW_CARD_DATE {
        return Ok(None);
    }
    Ok(Some(ParsedSchedule::Sm2(LegacySm2Schedule {
        due_at_ms,
        due_date: formatted_date,
        interval,
        ease,
    })))
}

// ============================================================================
// SrMdStore: Optimistic Concurrency Control + Corrupt-File Read-Only Latch
// ============================================================================

/// Lossless repository for `Spaced Repetition/schedule-data.sr.md`.
///
/// Safety invariants:
/// 1. Corrupt-file read-only latch: once a read or save detects corruption or external
///    modification, `read_failed` latches `true` and all subsequent `save()` calls are refused
///    until an explicit clean `reload()` succeeds.
/// 2. Optimistic concurrency control: `save()` re-reads the on-disk file and verifies exact
///    byte equality with `last_read_content` before atomically writing via `VaultStore::write_text_atomic`.
#[derive(Debug, Clone)]
pub struct SrMdStore {
    rel_path: VaultPath,
    data: ScheduleDataFile,
    last_read_content: Option<String>,
    read_failed: bool,
}

impl SrMdStore {
    /// Construct an empty, unloaded store targeting `rel_path` (defaults to `Spaced Repetition/schedule-data.sr.md`).
    /// Calling `save()` before `reload()` / `load()` will be refused because `last_read_content` is `None`.
    pub fn new(rel_path: Option<&str>) -> MwResult<Self> {
        let rel = VaultPath::parse(rel_path.unwrap_or(DEFAULT_SR_MD_PATH))?;
        Ok(Self {
            rel_path: rel,
            data: ScheduleDataFile::empty(),
            last_read_content: None,
            read_failed: false,
        })
    }

    /// Parse an in-memory string into an `SrMdStore` (useful for read-only inspection & tests).
    pub fn load_from_str(content: &str, rel_path: Option<&str>) -> MwResult<Self> {
        let rel = VaultPath::parse(rel_path.unwrap_or(DEFAULT_SR_MD_PATH))?;
        let data = parse_schedule_data_markdown(content)?;
        Ok(Self {
            rel_path: rel,
            data,
            last_read_content: Some(content.to_string()),
            read_failed: false,
        })
    }

    /// Load `schedule-data.sr.md` from `vault`.
    ///
    /// - If the file does not exist yet AND no vault markdown note references `^sr-id-` or `sr-id:`,
    ///   initializes an empty file atomically via `vault.write_text_atomic`.
    /// - If the file is missing while notes still carry `^sr-id-` references, refuses with `MwError::CorruptData`.
    /// - If the file exists and is malformed, refuses with `MwError::CorruptData`.
    pub fn load(vault: &VaultStore, rel_path: Option<&str>) -> MwResult<Self> {
        let mut store = Self::new(rel_path)?;
        store.reload(vault)?;
        Ok(store)
    }

    /// Reload from disk, clearing `read_failed` only on a completely valid load.
    /// If parsing or validation fails, latches `read_failed = true` and preserves prior in-memory data.
    pub fn reload(&mut self, vault: &VaultStore) -> MwResult<()> {
        match vault.read_text(&self.rel_path) {
            Ok((content, _stat)) => match parse_schedule_data_markdown(&content) {
                Ok(parsed) => {
                    self.data = parsed;
                    self.last_read_content = Some(content);
                    self.read_failed = false;
                    Ok(())
                }
                Err(err) => {
                    self.read_failed = true;
                    Err(err)
                }
            },
            Err(MwError::NotFound(_)) => {
                if vault_has_schedule_references(vault) {
                    self.read_failed = true;
                    return Err(MwError::CorruptData(
                        "schedule-data.sr.md is missing while notes still reference ^sr-id-; restore it before continuing"
                            .into(),
                    ));
                }
                let empty = ScheduleDataFile::empty();
                let serialized = serialize_schedule_data_markdown(&empty)?;
                vault.write_text_atomic(&self.rel_path, &serialized)?;
                self.data = empty;
                self.last_read_content = Some(serialized);
                self.read_failed = false;
                Ok(())
            }
            Err(err) => {
                self.read_failed = true;
                Err(err)
            }
        }
    }

    /// Persist current in-memory data to disk with optimistic lock verification and atomic write.
    pub fn save(&mut self, vault: &VaultStore) -> MwResult<()> {
        if self.read_failed || self.last_read_content.is_none() {
            return Err(MwError::CorruptData(
                "schedule-data.sr.md is latched read-only; refusing to overwrite".into(),
            ));
        }

        let current_disk = match vault.read_text(&self.rel_path) {
            Ok((text, _stat)) => text,
            Err(MwError::NotFound(_)) => {
                self.read_failed = true;
                return Err(MwError::Conflict(
                    "schedule-data.sr.md is missing on disk; refusing to replace it".into(),
                ));
            }
            Err(err) => {
                self.read_failed = true;
                return Err(err);
            }
        };

        if Some(&current_disk) != self.last_read_content.as_ref() {
            self.read_failed = true;
            return Err(MwError::Conflict(
                "schedule-data.sr.md changed externally; reload before saving".into(),
            ));
        }

        let updated = self.serialize()?;
        if let Err(err) = vault.write_text_atomic(&self.rel_path, &updated) {
            self.read_failed = true;
            return Err(err);
        }
        self.last_read_content = Some(updated);
        Ok(())
    }

    pub fn rel_path(&self) -> &VaultPath {
        &self.rel_path
    }

    pub fn is_read_failed(&self) -> bool {
        self.read_failed
    }

    pub fn data(&self) -> &ScheduleDataFile {
        &self.data
    }

    pub fn serialize(&self) -> MwResult<String> {
        serialize_schedule_data_markdown(&self.data)
    }

    /// Resolve a card key implementing exact `ScheduleDataFileRepository.resolveKey`:
    /// 1. Exact `["note_path","^sr-id-..."]` JSON array string key.
    /// 2. Bare `"^sr-id-..."` legacy key.
    /// 3. Unambiguous moved-file key `[old_path, block_id]` where `old_path` is not in `existing_note_paths`;
    ///    if `> 1` missing owners match, returns `MwError::Conflict` without losing data.
    pub fn resolve_card_key(
        &self,
        note_path: &str,
        block_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<Option<String>> {
        resolve_key_in_collection(&self.data.cards, note_path, block_id, existing_note_paths)
    }

    /// Resolve a note-level schedule key using the same 3-step algorithm.
    pub fn resolve_note_key(
        &self,
        note_path: &str,
        note_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<Option<String>> {
        resolve_key_in_collection(&self.data.notes, note_path, note_id, existing_note_paths)
    }

    pub fn get_card_schedule_raw(
        &self,
        note_path: &str,
        block_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<Option<&str>> {
        let Some(key) = self.resolve_card_key(note_path, block_id, existing_note_paths)? else {
            return Ok(None);
        };
        Ok(self.data.cards.get(&key))
    }

    pub fn get_card_schedules(
        &self,
        note_path: &str,
        block_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<Vec<Option<ParsedSchedule>>> {
        let Some(raw) = self.get_card_schedule_raw(note_path, block_id, existing_note_paths)? else {
            return Ok(Vec::new());
        };
        parse_multi_schedule(raw)
    }

    /// Store a raw schedule string under the canonical `["note_path","block_id"]` key,
    /// migrating any resolved legacy or moved-file key cleanly.
    pub fn set_card_schedule_raw(
        &mut self,
        note_path: &str,
        block_id: &str,
        schedule: String,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<String> {
        let old_key = self.resolve_card_key(note_path, block_id, existing_note_paths)?;
        let new_key = make_scoped_key(note_path, block_id);
        if let Some(prev) = old_key {
            if prev != new_key {
                self.data.cards.remove(&prev);
            }
        }
        self.data.cards.insert(new_key.clone(), schedule);
        Ok(new_key)
    }

    /// Store a single-card FSRS-7 schedule under `["note_path","block_id"]`.
    pub fn set_card_fsrs7(
        &mut self,
        note_path: &str,
        block_id: &str,
        card: &Fsrs7Card,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<String> {
        self.set_card_schedule_raw(
            note_path,
            block_id,
            format_fsrs7_schedule(card),
            existing_note_paths,
        )
    }

    /// Update one card index inside a single- or multi-card question entry while preserving sibling schedules.
    pub fn set_card_schedule_at_index(
        &mut self,
        note_path: &str,
        block_id: &str,
        card_index: usize,
        total_cards: usize,
        card: &Fsrs7Card,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<String> {
        if total_cards == 0 || card_index >= total_cards {
            return Err(MwError::InvalidArgument(format!(
                "card_index {card_index} out of bounds for total_cards {total_cards}"
            )));
        }
        if total_cards == 1 {
            return self.set_card_fsrs7(note_path, block_id, card, existing_note_paths);
        }
        let mut slots = self.get_card_schedules(note_path, block_id, existing_note_paths)?;
        if slots.len() < total_cards {
            slots.resize(total_cards, None);
        }
        slots[card_index] = Some(ParsedSchedule::Fsrs7(card.clone()));
        let refs: Vec<Option<&ParsedSchedule>> = slots.iter().map(|s| s.as_ref()).collect();
        let encoded = format_multi_schedule(&refs);
        self.set_card_schedule_raw(note_path, block_id, encoded, existing_note_paths)
    }

    pub fn delete_card_schedule(
        &mut self,
        note_path: &str,
        block_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<bool> {
        let Some(key) = self.resolve_card_key(note_path, block_id, existing_note_paths)? else {
            return Ok(false);
        };
        Ok(self.data.cards.remove(&key).is_some())
    }

    pub fn get_note_schedule_raw(
        &self,
        note_path: &str,
        note_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<Option<&str>> {
        let Some(key) = self.resolve_note_key(note_path, note_id, existing_note_paths)? else {
            return Ok(None);
        };
        Ok(self.data.notes.get(&key))
    }

    pub fn set_note_schedule_raw(
        &mut self,
        note_path: &str,
        note_id: &str,
        schedule: String,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<String> {
        let old_key = self.resolve_note_key(note_path, note_id, existing_note_paths)?;
        let new_key = make_scoped_key(note_path, note_id);
        if let Some(prev) = old_key {
            if prev != new_key {
                self.data.notes.remove(&prev);
            }
        }
        self.data.notes.insert(new_key.clone(), schedule);
        Ok(new_key)
    }

    pub fn delete_note_schedule(
        &mut self,
        note_path: &str,
        note_id: &str,
        existing_note_paths: &HashSet<String>,
    ) -> MwResult<bool> {
        let Some(key) = self.resolve_note_key(note_path, note_id, existing_note_paths)? else {
            return Ok(false);
        };
        Ok(self.data.notes.remove(&key).is_some())
    }
}

fn resolve_key_in_collection(
    collection: &OrderedStringMap,
    note_path: &str,
    block_id: &str,
    existing_note_paths: &HashSet<String>,
) -> MwResult<Option<String>> {
    let exact = make_scoped_key(note_path, block_id);
    if collection.contains_key(&exact) {
        return Ok(Some(exact));
    }
    if collection.contains_key(block_id) {
        return Ok(Some(block_id.to_string()));
    }

    let mut missing_owners: Vec<String> = Vec::new();
    for key in collection.keys() {
        let Ok(pair) = serde_json::from_str::<serde_json::Value>(key) else {
            continue;
        };
        let Some(arr) = pair.as_array() else {
            continue;
        };
        if arr.len() != 2 {
            continue;
        }
        let (Some(old_path), Some(stored_id)) = (arr[0].as_str(), arr[1].as_str()) else {
            continue;
        };
        if stored_id != block_id {
            continue;
        }
        if !existing_note_paths.contains(old_path) {
            missing_owners.push(key.to_string());
        }
    }

    if missing_owners.len() > 1 {
        return Err(MwError::Conflict(format!(
            "moved item `{block_id}` has {} possible schedules; existing data was retained",
            missing_owners.len()
        )));
    }
    Ok(missing_owners.into_iter().next())
}

fn vault_has_schedule_references(vault: &VaultStore) -> bool {
    let Ok(folders) = vault.list_folders() else {
        return true;
    };
    for folder in folders {
        let Ok(entries) = vault.list_folder(&folder) else {
            continue;
        };
        for entry in entries {
            if entry.is_dir || !entry.ext.eq_ignore_ascii_case("md") {
                continue;
            }
            let Ok(vp) = VaultPath::parse(&entry.path) else {
                continue;
            };
            let Ok((text, _)) = vault.read_text(&vp) else {
                return true;
            };
            if text.contains("^sr-id-")
                || text.lines().any(|line| line.starts_with("sr-id:"))
            {
                return true;
            }
        }
    }
    false
}

// ============================================================================
// Block ID Generation & Markdown Injection
// ============================================================================

/// Encode a 128-bit UUID using `short-uuid`'s Flickr Base58 alphabet, left-padded to 22 chars.
pub fn encode_uuid_flickr_base58(uuid: Uuid) -> String {
    let mut value = uuid.as_u128();
    let mut buf = [FLICKR_BASE58_ALPHABET[0]; 22];
    let mut idx = 22usize;
    while value > 0 && idx > 0 {
        idx -= 1;
        let rem = (value % 58) as usize;
        value /= 58;
        buf[idx] = FLICKR_BASE58_ALPHABET[rem];
    }
    buf.iter().map(|&b| b as char).collect()
}

/// Generate a fresh `^sr-id-<22 flickrBase58 chars>` Obsidian block ID matching `short-uuid`.
pub fn generate_sr_block_id() -> String {
    format!("^sr-id-{}", encode_uuid_flickr_base58(Uuid::new_v4()))
}

/// Append ` ^sr-id-...` cleanly to `end_line_1based` in `content`, preserving CRLF/LF line endings
/// and refusing to duplicate an existing `^sr-id-` block ID on that line.
pub fn inject_block_id_into_markdown(
    content: &str,
    end_line_1based: usize,
    block_id: &str,
) -> MwResult<String> {
    let suffix = block_id.strip_prefix("^sr-id-").ok_or_else(|| {
        MwError::InvalidArgument(format!(
            "block_id must start with `^sr-id-`, got `{block_id}`"
        ))
    })?;
    if suffix.is_empty()
        || !suffix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(MwError::InvalidArgument(format!(
            "invalid characters in block_id `{block_id}`"
        )));
    }
    if end_line_1based == 0 {
        return Err(MwError::InvalidArgument(
            "end_line_1based must be >= 1".into(),
        ));
    }

    let lines: Vec<&str> = content.split_inclusive('\n').collect();
    if end_line_1based > lines.len() {
        return Err(MwError::InvalidArgument(format!(
            "end_line_1based {end_line_1based} exceeds total lines {}",
            lines.len()
        )));
    }

    let target_idx = end_line_1based - 1;
    let target_line = lines[target_idx];
    let (body, eol) = if let Some(b) = target_line.strip_suffix("\r\n") {
        (b, "\r\n")
    } else if let Some(b) = target_line.strip_suffix('\n') {
        (b, "\n")
    } else {
        (target_line, "")
    };

    if body.contains("^sr-id-") {
        return Err(MwError::Conflict(format!(
            "line {end_line_1based} already contains an ^sr-id- block id"
        )));
    }

    let trimmed = body.trim_end_matches([' ', '\t']);
    let mut out = String::with_capacity(content.len() + block_id.len() + 2);
    for (i, line) in lines.iter().enumerate() {
        if i == target_idx {
            if trimmed.is_empty() {
                out.push_str(block_id);
            } else {
                out.push_str(trimmed);
                out.push(' ');
                out.push_str(block_id);
            }
            out.push_str(eol);
        } else {
            out.push_str(line);
        }
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_uuid_flickr_base58_produces_22_chars_from_alphabet() {
        let zero = encode_uuid_flickr_base58(Uuid::nil());
        assert_eq!(zero, "1".repeat(22));

        let max = encode_uuid_flickr_base58(Uuid::max());
        assert_eq!(max.len(), 22);
        assert!(max.bytes().all(|b| FLICKR_BASE58_ALPHABET.contains(&b)));

        let id = generate_sr_block_id();
        assert!(id.starts_with("^sr-id-"));
        assert_eq!(id.len(), "^sr-id-".len() + 22);
        assert!(id["^sr-id-".len()..]
            .bytes()
            .all(|b| FLICKR_BASE58_ALPHABET.contains(&b)));
    }

    #[test]
    fn inject_block_id_preserves_lf_and_crlf_and_rejects_duplicates() {
        let lf = "Q1 :: A1\nQ2 :: A2\n";
        let injected = inject_block_id_into_markdown(lf, 1, "^sr-id-abc123").unwrap();
        assert_eq!(injected, "Q1 :: A1 ^sr-id-abc123\nQ2 :: A2\n");

        let crlf = "Q1 :: A1   \r\nQ2 :: A2\r\n";
        let injected_crlf = inject_block_id_into_markdown(crlf, 1, "^sr-id-abc123").unwrap();
        assert_eq!(injected_crlf, "Q1 :: A1 ^sr-id-abc123\r\nQ2 :: A2\r\n");

        let no_trailing = "Q1 :: A1";
        let injected_no_nl =
            inject_block_id_into_markdown(no_trailing, 1, "^sr-id-abc123").unwrap();
        assert_eq!(injected_no_nl, "Q1 :: A1 ^sr-id-abc123");

        let dup = inject_block_id_into_markdown(&injected, 1, "^sr-id-xyz789");
        assert!(matches!(dup, Err(MwError::Conflict(_))));
    }

    #[test]
    fn strict_fsrs7_parser_rejects_corrupt_fields() {
        let valid = "!fsrs7,2026-11-19T11:56:04.534Z,4.979321488157896,3.97025398,3.5027711,3.49771674,2,2,0,0,2026-11-14T12:25:51.158Z,3fb99c55-9a49-44a6-b723-65c74777d246";
        let parsed = parse_schedule(valid).unwrap();
        assert_eq!(format_parsed_schedule(&parsed), valid);

        // NaN, Inf, invalid state, missing cardId, invalid timestamp
        let corrupt_cases = [
            "!fsrs7,2026-11-19T11:56:04.534Z,NaN,3.9,3.5,3.4,2,2,0,0,-,cid",
            "!fsrs7,2026-11-19T11:56:04.534Z,1,Infinity,3.5,3.4,2,2,0,0,-,cid",
            "!fsrs7,2026-11-19T11:56:04.534Z,1,3.9,-Infinity,3.4,2,2,0,0,-,cid",
            "!fsrs7,2026-11-19T11:56:04.534Z,1,3.9,3.5,3.4,9,2,0,0,-,cid",
            "!fsrs7,2026-11-19T11:56:04.534Z,1,3.9,3.5,3.4,2,2,0,0,-,",
            "!fsrs7,not-a-timestamp,1,3.9,3.5,3.4,2,2,0,0,-,cid",
            "!fsrs7,2026-11-19T11:56:04.534Z,1,3.9,3.5,3.4,2,2,0,0,bad-last,cid",
            "!fsrs7,",
        ];
        for bad in corrupt_cases {
            assert!(
                matches!(parse_schedule(bad), Err(MwError::CorruptData(_))),
                "expected CorruptData for `{bad}`"
            );
        }
    }
}
