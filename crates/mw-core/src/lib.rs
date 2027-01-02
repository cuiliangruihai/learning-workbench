use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MwError {
    #[error("invalid vault path: {0}")]
    InvalidPath(String),
    #[error("path escapes vault root: {0}")]
    PathEscape(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("cycle detected: {0}")]
    CycleDetected(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("invalid operation: {0}")]
    InvalidOperation(String),
    #[error("corrupt data: {0}")]
    CorruptData(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

// Desktop callers expect the same plain-text error as Display, including its prefix.
impl Serialize for MwError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

pub type MwResult<T> = Result<T, MwError>;

/// Deterministic clock seam for testable time-dependent modules.
pub trait Clock: Send + Sync {
    fn now_ms(&self) -> i64;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FixedClock(pub i64);

impl Clock for FixedClock {
    fn now_ms(&self) -> i64 {
        self.0
    }
}

/// Normalized forward-slash vault-relative path guaranteed not to escape vault root.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct VaultPath(String);

impl VaultPath {
    pub fn parse(raw: &str) -> MwResult<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(MwError::InvalidPath(raw.to_string()));
        }
        let replaced = trimmed.replace('\\', "/");
        if replaced.starts_with('/') {
            return Err(MwError::PathEscape(raw.to_string()));
        }
        let mut parts: Vec<&str> = Vec::new();
        for seg in replaced.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                return Err(MwError::PathEscape(raw.to_string()));
            }
            parts.push(seg);
        }
        if parts.is_empty() {
            return Err(MwError::InvalidPath(raw.to_string()));
        }
        Ok(Self(parts.join("/")))
    }

    pub fn from_relative_os_path(path: &Path) -> MwResult<Self> {
        let mut parts: Vec<String> = Vec::new();
        for comp in path.components() {
            match comp {
                Component::Normal(os) => {
                    let s = os
                        .to_str()
                        .ok_or_else(|| MwError::InvalidPath(format!("{path:?}")))?;
                    parts.push(s.to_string());
                }
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(MwError::PathEscape(format!("{path:?}")));
                }
            }
        }
        if parts.is_empty() {
            return Err(MwError::InvalidPath(format!("{path:?}")));
        }
        Ok(Self(parts.join("/")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn to_os_path(&self, vault_root: &Path) -> PathBuf {
        let mut pb = vault_root.to_path_buf();
        for seg in self.0.split('/') {
            pb.push(seg);
        }
        pb
    }

    pub fn parent(&self) -> Option<String> {
        self.0.rsplit_once('/').map(|(p, _)| p.to_string())
    }

    pub fn file_name(&self) -> &str {
        self.0.rsplit_once('/').map(|(_, n)| n).unwrap_or(&self.0)
    }

    pub fn stem(&self) -> &str {
        let name = self.file_name();
        name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name)
    }

    pub fn extension(&self) -> Option<&str> {
        let name = self.file_name();
        name.rsplit_once('.').map(|(_, e)| e)
    }

    pub fn is_markdown(&self) -> bool {
        self.extension()
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
    }

    pub fn is_knowledge_note(&self) -> bool {
        self.is_markdown()
            && self.0.starts_with("knowledge/")
            && !self.0.starts_with("knowledge/assets/")
    }

    pub fn is_knowledge_root_note(&self) -> bool {
        self.is_knowledge_note() && self.parent().as_deref() == Some("knowledge")
    }

    pub fn is_hidden_or_system(&self) -> bool {
        self.0.split('/').any(|seg| seg.starts_with('.'))
            || self.0.starts_with("node_modules/")
            || self.0.starts_with("dot-scheduler-extension/")
    }

    /// Excluded from "Recent Added" panel (matches note-activity vault.js contract).
    pub fn is_recent_excluded(&self) -> bool {
        self.is_hidden_or_system()
            || self.0.starts_with("每日待办/")
            || self.0.starts_with("What I Own/")
            || self.0.starts_with("SetNote/")
            || self.0.starts_with("Spaced Repetition/")
            || self.0.starts_with("assets/")
            || self.0.starts_with("knowledge/assets/")
            || self.0 == "AGENTS.md"
            || self.0 == "知识库改造共识.md"
    }

    /// Excluded from Activity Ledger (matches note-activity activity.js contract).
    pub fn is_activity_excluded(&self) -> bool {
        self.is_hidden_or_system() || self.0.starts_with("What I Own/")
    }

    /// Draft candidate paths for the note index.
    pub fn is_draft_candidate(&self) -> bool {
        self.is_markdown() && !self.is_recent_excluded() && !self.0.starts_with("book/")
    }

    /// APFS case-insensitive comparison key.
    pub fn case_folded(&self) -> String {
        self.0.to_lowercase()
    }
}

impl std::fmt::Display for VaultPath {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Deterministic short hash for a vault root path (used for ~/.myworld/vaults/<hash>/state.db).
pub fn vault_id_hash(vault_root: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(vault_root.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(16);
    for byte in &digest[..8] {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub ext: String,
    pub size: u64,
    pub ctime_ms: i64,
    pub mtime_ms: i64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadingEntry {
    pub level: u8,
    pub text: String,
    pub line: usize,
    pub slug: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiLinkRef {
    pub raw: String,
    pub target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub is_embed: bool,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRecord {
    pub path: String,
    pub title: String,
    pub folder: String,
    pub ext: String,
    pub size: u64,
    pub ctime_ms: i64,
    pub mtime_ms: i64,
    pub tags: Vec<String>,
    pub human_reviewed: Option<bool>,
    pub aliases: Vec<String>,
    pub cssclasses: Vec<String>,
    pub properties: BTreeMap<String, serde_json::Value>,
    pub headings: Vec<HeadingEntry>,
    pub links: Vec<WikiLinkRef>,
    pub backlinks_count: usize,
    pub word_count: usize,
    pub is_draft: bool,
    pub draft_missing: Vec<String>,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub path: String,
    pub content: String,
    pub mtime_ms: i64,
    pub size: u64,
    pub meta: NoteRecord,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSection {
    /// One of `"signal"`, `"precondition"`, `"counterexample"`, `"mistake"`, `"summary"`.
    pub kind: String,
    pub heading: String,
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckMetadata {
    pub is_check_note: bool,
    pub question_count: usize,
    #[serde(default)]
    pub decks: Vec<String>,
    #[serde(default)]
    pub knowledge_links: Vec<String>,
    #[serde(default)]
    pub mistake_reasons: Vec<String>,
    #[serde(default)]
    pub question_kinds: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub text: String,
    #[serde(default)]
    pub properties: Vec<String>,
    pub folder_scope: Option<String>,
    pub limit: Option<usize>,
    pub sort_by: Option<String>,
    /// Optional ADR-0007 semantic section filter:
    /// `"signal"`, `"precondition"`, `"counterexample"`, `"mistake"`, `"summary"`, or `"any"`.
    #[serde(default)]
    pub signal_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub folder: String,
    pub score: f64,
    pub snippet: String,
    pub tags: Vec<String>,
    pub human_reviewed: Option<bool>,
    pub mtime_ms: i64,
    pub ctime_ms: i64,
    pub is_draft: bool,
    pub matched_properties: Vec<String>,
    /// Matched ADR-0007 semantic section kinds (`signal`, `precondition`, `counterexample`, `mistake`, `summary`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub matched_signals: Vec<String>,
    /// Concise excerpt from the highest-priority matched ADR-0007 semantic section.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal_excerpt: Option<String>,
    /// Structured metadata for `check/` question & flashcard notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_meta: Option<CheckMetadata>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub vault_root: String,
    pub total_files: usize,
    pub markdown_files: usize,
    pub knowledge_files: usize,
    pub reviewed_knowledge_files: usize,
    pub check_files: usize,
    pub what_i_own_files: usize,
    pub book_files: usize,
    pub index_duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub ext: String,
    pub mtime_ms: i64,
    pub human_reviewed: Option<bool>,
    pub tags: Vec<String>,
    pub child_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultChangeEvent {
    pub kind: String,
    pub path: String,
    pub old_path: Option<String>,
    pub internal: bool,
    pub timestamp_ms: i64,
}

// ============================================================================
// M3 FROZEN CONTRACTS: FSRS-7 Review Engine, Check Cards, Retry Loop & Coverage
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fsrs7ScheduleSnapshot {
    pub card_id: String,
    pub due_at_ms: i64,
    pub due_iso: String,
    pub scheduled_days: f64,
    pub stability: f64,
    pub stability_fast: f64,
    pub difficulty: f64,
    /// 0 = New, 1 = Learning, 2 = Review, 3 = Relearning
    pub state: u8,
    pub reps: u32,
    pub lapses: u32,
    pub learning_step: u32,
    pub last_review_at_ms: Option<i64>,
    pub last_review_iso: Option<String>,
    pub retrievability: Option<f64>,
    /// `"fsrs7"` | `"fsrs6"` | `"sm2"`
    pub algorithm: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedFlashcard {
    /// Stable runtime identifier (`note_path::block_id::idx` or fallback line key)
    pub id: String,
    pub note_path: String,
    pub block_id: Option<String>,
    pub card_index_in_question: usize,
    pub deck_path: String,
    /// `"single"` | `"single-reversed"` | `"multi"` | `"multi-reversed"` | `"cloze"`
    pub card_type: String,
    /// Heading breadcrumb (`Title > H1 > H2`)
    pub context: String,
    pub front: String,
    pub back: String,
    /// 1-based inclusive start/end/separator lines in the source Markdown file
    pub start_line: usize,
    pub end_line: usize,
    pub separator_line: usize,
    #[serde(default)]
    pub audio_embeds: Vec<String>,
    #[serde(default)]
    pub knowledge_links: Vec<String>,
    pub schedule: Option<Fsrs7ScheduleSnapshot>,
    /// `"new"` | `"due"` | `"learning"` | `"scheduled"`
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckSummary {
    pub path: String,
    pub name: String,
    pub depth: usize,
    pub due_count: usize,
    pub new_count: usize,
    pub learning_count: usize,
    pub total_count: usize,
    #[serde(default)]
    pub children: Vec<DeckSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSessionSettings {
    /// `"again-good"` | `"hard-easy"` | `"four-button"`
    pub rating_mode: String,
    pub show_intervals: bool,
    pub auto_play_audio: bool,
    pub desired_retention: f64,
    pub maximum_interval: u32,
}

impl Default for ReviewSessionSettings {
    fn default() -> Self {
        Self {
            rating_mode: "again-good".into(),
            show_intervals: false,
            auto_play_audio: true,
            desired_retention: 0.9,
            maximum_interval: 36525,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewQueueResponse {
    pub deck_path: String,
    pub cram: bool,
    pub due_count: usize,
    pub new_count: usize,
    pub learning_count: usize,
    pub cards: Vec<ParsedFlashcard>,
    pub settings: ReviewSessionSettings,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateCardInput {
    pub note_path: String,
    pub card_id: String,
    pub block_id: Option<String>,
    pub card_index_in_question: usize,
    pub start_line: usize,
    pub end_line: usize,
    /// 1 = Again, 2 = Hard, 3 = Good, 4 = Easy
    pub rating: u8,
    pub now_ms: Option<i64>,
    #[serde(default)]
    pub cram: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateCardResult {
    pub card_id: String,
    pub block_id: String,
    pub note_path: String,
    pub schedule: Fsrs7ScheduleSnapshot,
    pub next_interval_label: String,
    pub wrote_block_id: bool,
    pub can_undo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HintStep {
    pub id: String,
    pub level: u8,
    pub title: String,
    pub body: String,
    pub revealed_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryEntry {
    pub id: String,
    pub timestamp_ms: i64,
    pub attempt_text: String,
    pub used_hints: bool,
    pub passed: bool,
    pub reflection: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningAttemptRecord {
    pub id: String,
    pub source_path: String,
    pub card_id: Option<String>,
    #[serde(default)]
    pub knowledge_paths: Vec<String>,
    pub problem_prompt: String,
    pub stuck_step: Option<String>,
    pub source_page: Option<usize>,
    pub source_line: Option<usize>,
    /// User's raw initial independent attempt — immutable once saved.
    pub original_attempt: String,
    #[serde(default)]
    pub hints: Vec<HintStep>,
    pub correction: Option<String>,
    pub independent_pass: bool,
    /// `YYYY-MM-DD` date when next blind independent retry unlocks (typically tomorrow).
    pub retry_due_date: Option<String>,
    #[serde(default)]
    pub retry_history: Vec<RetryEntry>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAttemptInput {
    pub source_path: String,
    pub card_id: Option<String>,
    #[serde(default)]
    pub knowledge_paths: Vec<String>,
    pub problem_prompt: String,
    pub stuck_step: Option<String>,
    pub source_page: Option<usize>,
    pub source_line: Option<usize>,
    pub original_attempt: String,
    #[serde(default)]
    pub hints: Vec<HintStep>,
    pub correction: Option<String>,
    #[serde(default)]
    pub independent_pass: bool,
    pub retry_due_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitRetryInput {
    pub attempt_id: String,
    pub attempt_text: String,
    pub used_hints: bool,
    pub passed: bool,
    pub reflection: Option<String>,
    pub next_retry_due_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryQueueItem {
    pub record: LearningAttemptRecord,
    pub is_overdue: bool,
    pub days_since_stuck: i64,
    /// Always true before user submits a fresh independent attempt on the retry day.
    pub hide_hints_initially: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlearnedRegion {
    pub start_line: usize,
    pub end_line: usize,
    pub marker: String,
    pub char_count: usize,
    pub preview: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeCoverageEntry {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub human_reviewed: Option<bool>,
    pub note_mtime_ms: i64,
    pub total_chars: usize,
    pub learned_chars: usize,
    pub unlearned_chars: usize,
    pub learned_ratio: f64,
    #[serde(default)]
    pub unlearned_regions: Vec<UnlearnedRegion>,
    #[serde(default)]
    pub linked_check_files: Vec<String>,
    pub total_cards: usize,
    pub reviewed_cards: usize,
    pub due_cards: usize,
    pub independent_attempts: usize,
    pub independent_passes: usize,
    pub stale_after_edit: bool,
    /// `"unlearned"` | `"partial"` | `"untested"` | `"needs_retest"` | `"verified"`
    pub coverage_status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeCoverageSummary {
    pub total_notes: usize,
    pub fully_learned_notes: usize,
    pub partially_learned_notes: usize,
    pub verified_notes: usize,
    pub needs_retest_notes: usize,
    pub overall_learned_ratio: f64,
    pub entries: Vec<KnowledgeCoverageEntry>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_path_normalizes_and_rejects_traversal() {
        let p = VaultPath::parse("knowledge\\极限与连续性.md").unwrap();
        assert_eq!(p.as_str(), "knowledge/极限与连续性.md");
        assert!(p.is_markdown());
        assert!(p.is_knowledge_note());
        assert!(p.is_knowledge_root_note());
        assert_eq!(p.stem(), "极限与连续性");
        assert_eq!(p.parent().as_deref(), Some("knowledge"));

        assert!(VaultPath::parse("../secret.md").is_err());
        assert!(VaultPath::parse("/etc/passwd").is_err());
        assert!(VaultPath::parse("knowledge/../other.md").is_err());
        assert!(VaultPath::parse("").is_err());
    }

    #[test]
    fn excluded_path_rules_match_vault_contract() {
        assert!(VaultPath::parse("knowledge/assets/a.svg").unwrap().is_recent_excluded());
        assert!(!VaultPath::parse("knowledge/assets/a.svg").unwrap().is_knowledge_note());
        assert!(VaultPath::parse("AGENTS.md").unwrap().is_recent_excluded());
        assert!(VaultPath::parse("What I Own/Clothes/t.md").unwrap().is_activity_excluded());
        assert!(!VaultPath::parse("knowledge/积分理解.md").unwrap().is_recent_excluded());
    }

    #[test]
    fn vault_id_hash_and_system_clock_work_without_extra_crates() {
        let hash = vault_id_hash(Path::new("/tmp/learning-workbench-vault"));
        assert_eq!(hash.len(), 16);
        assert!(hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(hash, vault_id_hash(Path::new("/tmp/learning-workbench-vault")));
        assert!(SystemClock.now_ms() > 1_700_000_000_000);
    }
}
