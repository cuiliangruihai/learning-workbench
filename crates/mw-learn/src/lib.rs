//! MyWorld Workbench M3 Learning & Spaced Repetition Engine (`mw-learn`).
//!
//! Submodules:
//! - `fsrs7`: Exact Rust port of `ts-fsrs@6.0.0` 34-weight dual-stability FSRS-7 + FSRS-6/SM-2 fallback.
//! - `sr_md_store`: Lossless optimistic-locked reader/writer for `Spaced Repetition/schedule-data.sr.md`.
//! - `card_parser`: Obsidian Spaced Repetition flashcard parser (`::`, `:::`, `?`, `??`, `==cloze==`, `#flashcards/...`, `^sr-id-*`).
//! - `learning_loop`: Decoupled Attempt/Hint/Correction ledger, Next-Day Independent Retry queue, `review-scratch.md`, and `knowledge/` `%% 待学习/未学 %%` coverage analyzer.

pub mod card_parser;
pub mod fsrs7;
pub mod learning_loop;
pub mod sr_md_store;

use card_parser::{
    attach_schedule, build_deck_tree, build_review_queue, extract_knowledge_links_from_frontmatter,
    parse_markdown_cards, CardOrder, CardParserConfig,
};
use fsrs7::{format_interval_label, Fsrs7Config, Fsrs7Scheduler, ParsedSchedule, Rating};
use learning_loop::{
    compute_knowledge_coverage, date_yyyy_mm_dd, KnowledgeNoteInput, LearningLedgerStore,
    ReviewSettingsPatch,
};
use mw_core::{
    CreateAttemptInput, DeckSummary, Fsrs7ScheduleSnapshot, KnowledgeCoverageSummary,
    LearningAttemptRecord, MwError, MwResult, ParsedFlashcard, RateCardInput, RateCardResult,
    RetryQueueItem, ReviewQueueResponse, ReviewSessionSettings, SubmitRetryInput, VaultPath,
};
use mw_vault::VaultStore;
use sr_md_store::{
    format_multi_schedule, generate_sr_block_id, inject_block_id_into_markdown, SrMdStore,
    DEFAULT_SR_MD_PATH,
};
use std::borrow::Cow;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone)]
struct UndoRatingRecord {
    note_path: String,
    block_id: String,
    prev_raw_schedule: Option<String>,
    prev_snapshot: Option<Fsrs7ScheduleSnapshot>,
}

/// High-level facade coordinating FSRS-7 scheduling, `schedule-data.sr.md`,
/// `check/` card parsing, `.myworld/learning/` attempt ledger, and `knowledge/` coverage.
pub struct LearningService {
    sr_md: SrMdStore,
    sr_md_loaded: bool,
    ledger: LearningLedgerStore,
    parser_config: CardParserConfig,
    last_undo: Option<UndoRatingRecord>,
}

impl LearningService {
    /// Opens the learning service against `vault` without writing any files on disk.
    ///
    /// - If `Spaced Repetition/schedule-data.sr.md` exists, parses and validates it into memory.
    /// - If it does not exist yet, stays unloaded in memory (never creates files during read-only open).
    /// - Opens `.myworld/learning/` read-only (never creates `.myworld/` until first write).
    pub fn open(vault: &VaultStore) -> MwResult<Self> {
        let ledger = LearningLedgerStore::open(vault.root())?;
        let sr_path = VaultPath::parse(DEFAULT_SR_MD_PATH)?;
        let (sr_md, sr_md_loaded) = match vault.read_text(&sr_path) {
            Ok((content, _)) => (SrMdStore::load_from_str(&content, None)?, true),
            Err(MwError::NotFound(_)) => (SrMdStore::new(None)?, false),
            Err(err) => return Err(err),
        };
        Ok(Self {
            sr_md,
            sr_md_loaded,
            ledger,
            parser_config: CardParserConfig::default(),
            last_undo: None,
        })
    }

    pub fn reload_sr_md(&mut self, vault: &VaultStore) -> MwResult<()> {
        let sr_path = self.sr_md.rel_path().clone();
        match vault.read_text(&sr_path) {
            Ok((content, _)) => {
                self.sr_md = SrMdStore::load_from_str(&content, Some(sr_path.as_str()))?;
                self.sr_md_loaded = true;
                Ok(())
            }
            Err(MwError::NotFound(_)) => {
                self.sr_md = SrMdStore::new(Some(sr_path.as_str()))?;
                self.sr_md_loaded = false;
                Ok(())
            }
            Err(err) => Err(err),
        }
    }

    pub fn sr_md_store(&self) -> &SrMdStore {
        &self.sr_md
    }

    pub fn ledger(&self) -> &LearningLedgerStore {
        &self.ledger
    }

    pub fn scheduler(&self) -> MwResult<Fsrs7Scheduler> {
        let s = self.ledger.settings();
        let cfg = Fsrs7Config {
            desired_retention: s.desired_retention,
            maximum_interval: s.maximum_interval,
            ..Fsrs7Config::default()
        };
        Fsrs7Scheduler::new(cfg)
    }

    /// Parse all flashcards in a single note and attach live FSRS-7 schedule snapshots.
    pub fn parse_note_cards(
        &self,
        vault: &VaultStore,
        path: &str,
        content_override: Option<&str>,
        now_ms: i64,
    ) -> MwResult<Vec<ParsedFlashcard>> {
        let vp = VaultPath::parse(path)?;
        let content = match content_override {
            Some(c) => Cow::Borrowed(c),
            None => Cow::Owned(vault.read_text(&vp)?.0),
        };
        let mut cards = parse_markdown_cards(vp.as_str(), &content, &self.parser_config);
        let existing_paths = collect_markdown_paths(vault.root());
        let scheduler = self.scheduler()?;
        self.attach_schedules_to_cards(&mut cards, &existing_paths, &scheduler, now_ms);
        Ok(cards)
    }

    /// Scan all Markdown files in the vault and collect all flashcards with live FSRS-7 schedules.
    pub fn list_all_cards(
        &self,
        vault: &VaultStore,
        now_ms: i64,
    ) -> MwResult<Vec<ParsedFlashcard>> {
        let md_files = collect_markdown_paths(vault.root());
        let scheduler = self.scheduler()?;
        let mut all_cards = Vec::new();
        for rel in sorted_paths(&md_files) {
            if rel == DEFAULT_SR_MD_PATH || rel.ends_with(".excalidraw.md") {
                continue;
            }
            let Ok(vp) = VaultPath::parse(rel) else {
                continue;
            };
            let Ok((content, _)) = vault.read_text(&vp) else {
                continue;
            };
            let mut cards = parse_markdown_cards(vp.as_str(), &content, &self.parser_config);
            if !cards.is_empty() {
                self.attach_schedules_to_cards(&mut cards, &md_files, &scheduler, now_ms);
                all_cards.extend(cards);
            }
        }
        Ok(all_cards)
    }

    /// Build the hierarchical nested deck tree (`#flashcards/...`) with due/new/learning totals.
    pub fn list_decks(&self, vault: &VaultStore, now_ms: i64) -> MwResult<Vec<DeckSummary>> {
        let cards = self.list_all_cards(vault, now_ms)?;
        Ok(build_deck_tree(&cards))
    }

    /// Build the active review queue for `deck_path` (or all decks when `None`).
    pub fn get_review_queue(
        &self,
        vault: &VaultStore,
        deck_path: Option<&str>,
        cram: bool,
        now_ms: i64,
    ) -> MwResult<ReviewQueueResponse> {
        let cards = self.list_all_cards(vault, now_ms)?;
        let settings = self.ledger.settings().clone();
        // Daily deterministic seed so queue ordering stays stable within a session day
        let day_seed = (now_ms / 86_400_000).max(1) as u64;
        Ok(build_review_queue(
            &cards,
            deck_path,
            cram,
            CardOrder::DueFirstRandom,
            day_seed,
            settings,
        ))
    }

    /// Rate a flashcard (`1=Again, 2=Hard, 3=Good, 4=Easy`), updating `schedule-data.sr.md`
    /// with optimistic concurrency control and auto-injecting `^sr-id-...` when missing.
    pub fn rate_flashcard(
        &mut self,
        vault: &VaultStore,
        input: RateCardInput,
    ) -> MwResult<RateCardResult> {
        let vp = VaultPath::parse(&input.note_path)?;
        let grade = Rating::from_u8(input.rating)?;
        let now_ms = input.now_ms.unwrap_or_else(current_time_ms);
        let scheduler = self.scheduler()?;
        let existing_paths = collect_markdown_paths(vault.root());

        // Ensure schedule-data.sr.md is loaded/initialized BEFORE writing any new ^sr-id-
        // to Markdown so missing-file protection works cleanly and atomically.
        if !input.cram && !self.sr_md_loaded {
            self.sr_md.reload(vault)?;
            self.sr_md_loaded = true;
        }

        // Resolve or generate ^sr-id- block ID
        let (block_id, wrote_block_id) = match input
            .block_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(bid) => (bid.to_string(), false),
            None if input.cram => (format!("^sr-id-cram-L{}", input.start_line), false),
            None => {
                let fresh_id = generate_sr_block_id();
                let (content, _) = vault.read_text(&vp)?;
                let updated = inject_block_id_into_markdown(&content, input.end_line, &fresh_id)?;
                vault.write_text_atomic(&vp, &updated)?;
                (fresh_id, true)
            }
        };

        let prev_raw = if self.sr_md_loaded {
            self.sr_md
                .get_card_schedule_raw(vp.as_str(), &block_id, &existing_paths)?
                .map(ToString::to_string)
        } else {
            None
        };

        let mut slots = if self.sr_md_loaded {
            self.sr_md
                .get_card_schedules(vp.as_str(), &block_id, &existing_paths)?
        } else {
            Vec::new()
        };

        let slot_idx = input.card_index_in_question;
        let prev_parsed = slots.get(slot_idx).and_then(Option::as_ref);
        let prev_snapshot = prev_parsed.map(|p| p.to_snapshot(now_ms));

        let outcome = match prev_parsed {
            Some(parsed) => scheduler.review_parsed(parsed, now_ms, grade)?,
            None => {
                let fresh = scheduler.new_card(now_ms, None);
                scheduler.review(&fresh, now_ms, grade)?
            }
        };
        let next_snapshot = outcome
            .next_card
            .to_snapshot_with_scheduler(&scheduler, now_ms);
        let next_interval_label = format_interval_label(outcome.next_card.scheduled_days);

        if !input.cram {
            while slots.len() <= slot_idx {
                slots.push(None);
            }
            slots[slot_idx] = Some(ParsedSchedule::Fsrs7(outcome.next_card));
            let refs: Vec<Option<&ParsedSchedule>> = slots.iter().map(|s| s.as_ref()).collect();
            let serialized_entry = format_multi_schedule(&refs);
            self.sr_md
                .set_card_schedule_raw(vp.as_str(), &block_id, serialized_entry, &existing_paths)?;
            self.sr_md.save(vault)?;

            self.last_undo = Some(UndoRatingRecord {
                note_path: vp.as_str().to_string(),
                block_id: block_id.clone(),
                prev_raw_schedule: prev_raw,
                prev_snapshot,
            });
        }

        let runtime_id = format!("{}::{}::{}", vp.as_str(), block_id, slot_idx);
        Ok(RateCardResult {
            card_id: runtime_id,
            block_id,
            note_path: vp.as_str().to_string(),
            schedule: next_snapshot,
            next_interval_label,
            wrote_block_id,
            can_undo: self.last_undo.is_some(),
        })
    }

    /// Undo the most recent persisted flashcard rating, restoring the previous `schedule-data.sr.md` entry.
    pub fn undo_last_rating(
        &mut self,
        vault: &VaultStore,
        now_ms: i64,
    ) -> MwResult<Option<Fsrs7ScheduleSnapshot>> {
        let Some(undo) = self.last_undo.take() else {
            return Ok(None);
        };
        let existing_paths = collect_markdown_paths(vault.root());
        match undo.prev_raw_schedule {
            Some(prev_raw) => {
                self.sr_md.set_card_schedule_raw(
                    &undo.note_path,
                    &undo.block_id,
                    prev_raw,
                    &existing_paths,
                )?;
            }
            None => {
                self.sr_md
                    .delete_card_schedule(&undo.note_path, &undo.block_id, &existing_paths)?;
            }
        }
        self.sr_md.save(vault)?;
        let _ = now_ms;
        Ok(undo.prev_snapshot)
    }

    // --- Settings & Review Scratchpad ---

    pub fn get_settings(&self) -> MwResult<ReviewSessionSettings> {
        self.ledger.get_settings()
    }

    pub fn update_settings(&mut self, patch: ReviewSettingsPatch) -> MwResult<ReviewSessionSettings> {
        self.ledger.update_settings(patch)
    }

    pub fn read_review_scratch(&self) -> MwResult<String> {
        self.ledger.read_review_scratch()
    }

    pub fn write_review_scratch(&self, content: &str) -> MwResult<()> {
        self.ledger.write_review_scratch(content)
    }

    // --- Decoupled Attempt / Hint / Correction Ledger & Next-Day Independent Retry ---

    pub fn list_attempts(&self, source_path: Option<&str>) -> Vec<LearningAttemptRecord> {
        self.ledger.list_attempts(source_path)
    }

    pub fn create_attempt(
        &mut self,
        input: CreateAttemptInput,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ledger.create_attempt(input, now_ms)
    }

    pub fn append_hint(
        &mut self,
        attempt_id: &str,
        title: String,
        body: String,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ledger.append_hint(attempt_id, title, body, now_ms)
    }

    pub fn update_correction(
        &mut self,
        attempt_id: &str,
        correction: String,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ledger.update_correction(attempt_id, correction, now_ms)
    }

    pub fn list_retry_queue(
        &self,
        today_date: Option<&str>,
        now_ms: i64,
    ) -> Vec<RetryQueueItem> {
        let today = today_date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| date_yyyy_mm_dd(now_ms));
        self.ledger.list_retry_queue(&today, now_ms)
    }

    pub fn submit_retry(
        &mut self,
        input: SubmitRetryInput,
        now_ms: i64,
    ) -> MwResult<LearningAttemptRecord> {
        self.ledger.submit_retry(input, now_ms)
    }

    /// Compute real `knowledge/` coverage combining `%% 待学习/未学 %%` comment scanning,
    /// `check/*.md` YAML `knowledge:` backlinks, FSRS card mastery, and independent attempt passes.
    pub fn compute_coverage(
        &self,
        vault: &VaultStore,
        now_ms: i64,
    ) -> MwResult<KnowledgeCoverageSummary> {
        let md_paths = collect_markdown_paths(vault.root());
        let scheduler = self.scheduler()?;
        let mut knowledge_notes = Vec::new();
        let mut check_links: Vec<(String, Vec<String>)> = Vec::new();
        let mut all_cards = Vec::new();

        for rel in sorted_paths(&md_paths) {
            let Ok(vp) = VaultPath::parse(rel) else {
                continue;
            };
            let Ok((content, stat)) = vault.read_text(&vp) else {
                continue;
            };

            if vp.is_knowledge_root_note() {
                let (tags, human_reviewed) = extract_basic_frontmatter(&content);
                knowledge_notes.push(KnowledgeNoteInput {
                    path: vp.as_str().to_string(),
                    title: vp.stem().to_string(),
                    tags,
                    human_reviewed,
                    mtime_ms: stat.mtime_ms,
                    content,
                });
            } else {
                let klinks = extract_knowledge_links_from_frontmatter(&content);
                if !klinks.is_empty() {
                    check_links.push((vp.as_str().to_string(), klinks));
                }
                let mut cards = parse_markdown_cards(vp.as_str(), &content, &self.parser_config);
                if !cards.is_empty() {
                    self.attach_schedules_to_cards(&mut cards, &md_paths, &scheduler, now_ms);
                    all_cards.extend(cards);
                }
            }
        }

        let attempts = self.ledger.list_attempts(None);
        Ok(compute_knowledge_coverage(
            &knowledge_notes,
            &all_cards,
            &attempts,
            &check_links,
        ))
    }

    pub fn on_path_renamed(&mut self, old_path: &str, new_path: &str) -> MwResult<()> {
        let _ = self.ledger.migrate_path(old_path, new_path)?;
        Ok(())
    }

    fn attach_schedules_to_cards(
        &self,
        cards: &mut [ParsedFlashcard],
        existing_paths: &HashSet<String>,
        scheduler: &Fsrs7Scheduler,
        now_ms: i64,
    ) {
        for card in cards.iter_mut() {
            let snapshot = if self.sr_md_loaded {
                card.block_id.as_deref().and_then(|bid| {
                    let slots = self
                        .sr_md
                        .get_card_schedules(&card.note_path, bid, existing_paths)
                        .ok()?;
                    let parsed = slots.get(card.card_index_in_question)?.as_ref()?;
                    Some(match parsed {
                        ParsedSchedule::Fsrs7(c) => {
                            c.to_snapshot_with_scheduler(scheduler, now_ms)
                        }
                        other => other.to_snapshot(now_ms),
                    })
                })
            } else {
                None
            };
            attach_schedule(card, snapshot, now_ms);
        }
    }
}

fn current_time_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn sorted_paths(paths: &HashSet<String>) -> Vec<&str> {
    let mut sorted: Vec<_> = paths.iter().map(String::as_str).collect();
    sorted.sort_unstable();
    sorted
}

fn collect_markdown_paths(root: &Path) -> HashSet<String> {
    let mut out = HashSet::new();
    walk_md_dir(root, root, &mut out);
    out
}

fn walk_md_dir(root: &Path, dir: &Path, out: &mut HashSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            walk_md_dir(root, &path, out);
        } else if ft.is_file() && name_str.to_ascii_lowercase().ends_with(".md") {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                out.insert(rel_str);
            }
        }
    }
}

fn extract_basic_frontmatter(content: &str) -> (Vec<String>, Option<bool>) {
    let stripped = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut lines = stripped.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (Vec::new(), None);
    }
    let mut tags = Vec::new();
    let mut human_reviewed = None;
    let mut in_tags = false;

    for raw in lines {
        let trimmed = raw.trim();
        if trimmed == "---" || trimmed == "..." {
            break;
        }
        if in_tags {
            if let Some(rest) = raw
                .trim_start()
                .strip_prefix("- ")
                .filter(|_| raw.starts_with(' ') || raw.starts_with('\t'))
            {
                let clean = rest
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .trim_start_matches('#');
                if !clean.is_empty() {
                    tags.push(clean.to_string());
                }
                continue;
            } else if !trimmed.is_empty() {
                in_tags = false;
            }
        }
        if let Some((key, val)) = trimmed.split_once(':') {
            let k = key.trim();
            let v = val.trim();
            if k == "human_reviewed" {
                if v == "true" {
                    human_reviewed = Some(true);
                } else if v == "false" {
                    human_reviewed = Some(false);
                }
            } else if k == "tags" || k == "tag" {
                if v.is_empty() {
                    in_tags = true;
                } else if v.starts_with('[') && v.ends_with(']') {
                    for part in v[1..v.len() - 1].split(',') {
                        let clean = part
                            .trim()
                            .trim_matches('"')
                            .trim_matches('\'')
                            .trim_start_matches('#');
                        if !clean.is_empty() {
                            tags.push(clean.to_string());
                        }
                    }
                } else {
                    let clean = v
                        .trim_matches('"')
                        .trim_matches('\'')
                        .trim_start_matches('#');
                    if !clean.is_empty() {
                        tags.push(clean.to_string());
                    }
                }
            }
        }
    }
    (tags, human_reviewed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mw_core::HintStep;
    use tempfile::TempDir;

    #[test]
    fn end_to_end_review_rate_undo_retry_and_coverage_in_temp_vault() {
        let tmp = TempDir::new().unwrap();
        let vault = VaultStore::new(tmp.path().to_path_buf()).unwrap();

        vault
            .write_text_atomic(
                &VaultPath::parse("knowledge/二重积分.md").unwrap(),
                "---\ntags:\n  - 微积分\nhuman_reviewed: true\n---\n## 区域拆分\n当积分区域的上边界或下边界在交点处从一条曲线切换到另一条曲线时，应按交点把积分区域拆分为若干个 X-型或 Y-型子区域分别定限计算。\n%% 待学习\n极坐标换元部分。\n%%\n",
            )
            .unwrap();
        vault
            .write_text_atomic(
                &VaultPath::parse("check/微积分卡.md").unwrap(),
                "---\nknowledge:\n  - \"[[二重积分]]\"\n---\n#flashcards/微积分\n\n为什么积分区域要一分为二？::因为上边界分段切换。\n",
            )
            .unwrap();

        let now_ms = 1_798_156_800_000i64; // 2026-12-25T00:00:00Z
        let mut svc = LearningService::open(&vault).unwrap();
        assert!(!tmp.path().join(".myworld").exists(), "read-only open must not create .myworld");

        let decks = svc.list_decks(&vault, now_ms).unwrap();
        assert_eq!(decks.len(), 1);
        assert_eq!(decks[0].total_count, 1);

        let queue = svc
            .get_review_queue(&vault, Some("#flashcards/微积分"), false, now_ms)
            .unwrap();
        assert_eq!(queue.cards.len(), 1);
        let card = &queue.cards[0];
        assert!(card.block_id.is_none());

        // Rate Good -> injects ^sr-id- into check/微积分卡.md and creates schedule-data.sr.md
        let rated = svc
            .rate_flashcard(
                &vault,
                RateCardInput {
                    note_path: card.note_path.clone(),
                    card_id: card.id.clone(),
                    block_id: card.block_id.clone(),
                    card_index_in_question: card.card_index_in_question,
                    start_line: card.start_line,
                    end_line: card.end_line,
                    rating: 3,
                    now_ms: Some(now_ms),
                    cram: false,
                },
            )
            .unwrap();
        assert!(rated.wrote_block_id);
        assert!(rated.block_id.starts_with("^sr-id-"));
        assert!((rated.schedule.scheduled_days - 4.7777218).abs() < 1e-4);

        // Undo removes the newly added schedule cleanly
        let undone = svc.undo_last_rating(&vault, now_ms).unwrap();
        assert!(undone.is_none());

        // Attempt -> Next-day retry -> Coverage
        let att = svc
            .create_attempt(
                CreateAttemptInput {
                    source_path: "check/微积分卡.md".into(),
                    card_id: Some(rated.card_id.clone()),
                    knowledge_paths: vec!["knowledge/二重积分.md".into()],
                    problem_prompt: "写出分段积分限".into(),
                    stuck_step: Some("漏掉交点 x=1".into()),
                    source_page: None,
                    source_line: Some(7),
                    original_attempt: "直接从 0 积到 2".into(),
                    hints: vec![HintStep {
                        id: String::new(),
                        level: 1,
                        title: "看上边界".into(),
                        body: "在 x=1 处边界方程发生变化".into(),
                        revealed_at_ms: None,
                    }],
                    correction: None,
                    independent_pass: false,
                    retry_due_date: None,
                },
                now_ms,
            )
            .unwrap();
        assert!(svc.list_retry_queue(Some("2026-12-25"), now_ms).is_empty());
        let tomorrow_q = svc.list_retry_queue(Some("2026-12-26"), now_ms + 86_400_000);
        assert_eq!(tomorrow_q.len(), 1);
        assert!(tomorrow_q[0].hide_hints_initially);

        svc.submit_retry(
            SubmitRetryInput {
                attempt_id: att.id,
                attempt_text: "拆为 [0,1] 与 [1,2] 两段积分".into(),
                used_hints: false,
                passed: true,
                reflection: Some("先画图找交点".into()),
                next_retry_due_date: None,
            },
            now_ms + 86_400_000,
        )
        .unwrap();
        assert!(svc
            .list_retry_queue(Some("2026-12-26"), now_ms + 86_400_000)
            .is_empty());

        let cov = svc.compute_coverage(&vault, now_ms + 86_400_000).unwrap();
        assert_eq!(cov.total_notes, 1);
        assert_eq!(cov.entries[0].coverage_status, "partial");
        assert_eq!(cov.entries[0].independent_passes, 1);
        assert_eq!(cov.entries[0].linked_check_files, vec!["check/微积分卡.md"]);
    }
}
