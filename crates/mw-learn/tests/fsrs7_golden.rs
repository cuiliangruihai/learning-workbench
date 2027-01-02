mod support;

use mw_core::{MwError, VaultPath};
use mw_learn::fsrs7::{
    calibrate_desired_retention, calibrate_personal_weights, evaluate_log_loss,
    format_interval_label, format_iso_utc_ms, parse_iso_utc_ms, CardState, Fsrs7Config,
    Fsrs7Scheduler, ParsedSchedule, Rating, ReviewLogEntry, WeightCalibrationOptions,
    FSRS7_DEFAULT_WEIGHTS,
};
use mw_learn::sr_md_store::{
    format_fsrs7_schedule, format_parsed_schedule, generate_sr_block_id,
    inject_block_id_into_markdown, make_scoped_key, parse_multi_schedule, parse_schedule,
    parse_schedule_segment, SrMdStore, DEFAULT_SR_MD_PATH, FLICKR_BASE58_ALPHABET,
    SCHEDULE_DATA_PREAMBLE,
};
use mw_vault::{TrashMode, VaultStore};
use serde::Deserialize;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use tempfile::TempDir;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenFixture {
    generator: String,
    total_transitions: usize,
    cases: Vec<GoldenCase>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenCase {
    card_id: String,
    desired_retention: f64,
    maximum_interval: u32,
    init_now_ms: i64,
    steps: Vec<GoldenStep>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenStep {
    now_ms: i64,
    grade: u8,
    expected: GoldenExpected,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenExpected {
    due_ms: i64,
    scheduled_days: f64,
    stability: f64,
    stability_fast: f64,
    difficulty: f64,
    state: u8,
    reps: u32,
    lapses: u32,
    learning_step: u32,
    last_review_ms: i64,
}

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("fsrs7_golden_1050.json")
}

#[test]
fn replays_all_1050_ts_fsrs_v6_golden_transitions_with_exact_parity() {
    let raw = fs::read_to_string(fixture_path()).expect("read fsrs7_golden_1050.json");
    let fixture: GoldenFixture = serde_json::from_str(&raw).expect("parse golden json");
    assert_eq!(fixture.generator, "ts-fsrs@6.0.0-fsrs7");
    assert_eq!(fixture.total_transitions, 1050);

    let mut total_checked = 0usize;
    let mut max_err_scheduled_days = 0.0_f64;
    let mut max_err_stability = 0.0_f64;
    let mut max_err_stability_fast = 0.0_f64;
    let mut max_err_difficulty = 0.0_f64;
    let mut max_err_due_ms = 0_i64;

    for case in &fixture.cases {
        let config = Fsrs7Config {
            desired_retention: case.desired_retention,
            maximum_interval: case.maximum_interval,
            ..Fsrs7Config::default()
        };
        let scheduler = Fsrs7Scheduler::new(config).expect("valid scheduler config");
        let mut card = scheduler.new_card(case.init_now_ms, Some(case.card_id.clone()));

        for (step_idx, step) in case.steps.iter().enumerate() {
            let grade = Rating::from_u8(step.grade).expect("valid rating");
            let outcome = scheduler
                .review(&card, step.now_ms, grade)
                .unwrap_or_else(|e| {
                    panic!("review failed on {} step {step_idx}: {e}", case.card_id)
                });

            assert_eq!(outcome.prev_card, card, "prev_card mismatch for undo");
            let actual = &outcome.next_card;
            let exp = &step.expected;

            let err_days = (actual.scheduled_days - exp.scheduled_days).abs();
            let err_s = (actual.stability - exp.stability).abs();
            let err_sf = (actual.stability_fast - exp.stability_fast).abs();
            let err_d = (actual.difficulty - exp.difficulty).abs();
            let err_due = (actual.due_at_ms - exp.due_ms).abs();

            max_err_scheduled_days = max_err_scheduled_days.max(err_days);
            max_err_stability = max_err_stability.max(err_s);
            max_err_stability_fast = max_err_stability_fast.max(err_sf);
            max_err_difficulty = max_err_difficulty.max(err_d);
            max_err_due_ms = max_err_due_ms.max(err_due);

            assert!(
                err_days < 1e-6,
                "{} step {step_idx} (grade={}): scheduled_days actual={} expected={} diff={}",
                case.card_id,
                step.grade,
                actual.scheduled_days,
                exp.scheduled_days,
                err_days
            );
            assert!(
                err_s < 1e-6,
                "{} step {step_idx}: stability actual={} expected={} diff={}",
                case.card_id,
                actual.stability,
                exp.stability,
                err_s
            );
            assert!(
                err_sf < 1e-6,
                "{} step {step_idx}: stability_fast actual={} expected={} diff={}",
                case.card_id,
                actual.stability_fast,
                exp.stability_fast,
                err_sf
            );
            assert!(
                err_d < 1e-6,
                "{} step {step_idx}: difficulty actual={} expected={} diff={}",
                case.card_id,
                actual.difficulty,
                exp.difficulty,
                err_d
            );
            assert!(
                err_due <= 2,
                "{} step {step_idx}: due_at_ms actual={} expected={} diff={}",
                case.card_id,
                actual.due_at_ms,
                exp.due_ms,
                err_due
            );
            assert_eq!(
                actual.state.as_u8(),
                exp.state,
                "{} step {step_idx}: state mismatch",
                case.card_id
            );
            assert_eq!(
                actual.reps, exp.reps,
                "{} step {step_idx}: reps mismatch",
                case.card_id
            );
            assert_eq!(
                actual.lapses, exp.lapses,
                "{} step {step_idx}: lapses mismatch",
                case.card_id
            );
            assert_eq!(
                actual.learning_step, exp.learning_step,
                "{} step {step_idx}: learning_step mismatch",
                case.card_id
            );
            assert_eq!(
                actual.last_review_at_ms,
                Some(exp.last_review_ms),
                "{} step {step_idx}: last_review_at_ms mismatch",
                case.card_id
            );

            // Verify snapshot conversion & retrievability sanity
            let snap = actual.to_snapshot_with_scheduler(&scheduler, step.now_ms + 3_600_000);
            assert_eq!(snap.algorithm, "fsrs7");
            assert_eq!(snap.card_id, case.card_id);
            assert_eq!(snap.state, exp.state);
            let r = snap
                .retrievability
                .expect("reviewed card has retrievability");
            assert!(r > 0.0 && r < 1.0, "retrievability {r} out of (0, 1)");

            // Verify schedule string round-trip
            let formatted = format_fsrs7_schedule(actual);
            let reparsed = parse_schedule(&formatted).expect("reparse formatted fsrs7");
            match reparsed {
                ParsedSchedule::Fsrs7(c) => assert_eq!(c, *actual),
                other => panic!("expected Fsrs7, got {other:?}"),
            }

            card = outcome.next_card;
            total_checked += 1;
        }
    }

    assert_eq!(total_checked, 1050);
    eprintln!(
        "GOLDEN_PARITY_STATS transitions={total_checked} max_err_scheduled_days={max_err_scheduled_days:.3e} max_err_stability={max_err_stability:.3e} max_err_stability_fast={max_err_stability_fast:.3e} max_err_difficulty={max_err_difficulty:.3e} max_err_due_ms={max_err_due_ms}"
    );
}

#[test]
fn parses_and_upgrades_legacy_fsrs6_and_sm2_schedules() {
    let scheduler = Fsrs7Scheduler::default();

    // Legacy FSRS-6 string (`!fsrs,...`)
    let raw_fsrs6 =
        "!fsrs,2026-12-20T08:00:00.000Z,12.5,11.2,4.65,2,4,1,0,2026-12-07T20:00:00.000Z";
    let parsed6 = parse_schedule(raw_fsrs6).expect("parse legacy fsrs6");
    assert_eq!(parsed6.algorithm(), "fsrs6");
    assert_eq!(format_parsed_schedule(&parsed6), raw_fsrs6);

    let now_ms = parse_iso_utc_ms("2026-12-20T08:00:00.000Z").unwrap();
    let snap6 = parsed6.to_snapshot(now_ms);
    assert_eq!(snap6.algorithm, "fsrs6");
    assert!((snap6.stability - 11.2).abs() < 1e-9);
    assert!((snap6.difficulty - 4.65).abs() < 1e-9);
    assert!(snap6.retrievability.is_some());

    let upgraded6 = scheduler
        .review_parsed(&parsed6, now_ms, Rating::Good)
        .expect("review legacy fsrs6 -> fsrs7");
    assert_eq!(upgraded6.prev_card.due_at_ms, now_ms);
    assert!((upgraded6.prev_card.stability - 11.2).abs() < 1e-6);
    assert!((upgraded6.prev_card.difficulty - 4.65).abs() < 1e-6);
    assert_eq!(upgraded6.next_card.reps, 5);
    assert_eq!(upgraded6.next_card.lapses, 1);
    assert_eq!(upgraded6.next_card.state, CardState::Review);
    assert!(upgraded6.next_card.scheduled_days > 12.5);
    assert!(!upgraded6.next_card.card_id.is_empty());

    // Legacy SM-2 string (`!YYYY-MM-DD,interval,ease`)
    let raw_sm2 = "!2026-12-20,14,250";
    let parsed_sm2 = parse_schedule(raw_sm2).expect("parse legacy sm2");
    assert_eq!(parsed_sm2.algorithm(), "sm2");
    assert_eq!(format_parsed_schedule(&parsed_sm2), raw_sm2);

    let sm2_now = parse_iso_utc_ms("2026-12-20T00:00:00.000Z").unwrap();
    let upgraded_sm2 = scheduler
        .review_parsed(&parsed_sm2, sm2_now, Rating::Good)
        .expect("review legacy sm2 -> fsrs7");
    assert_eq!(upgraded_sm2.prev_card.due_at_ms, sm2_now);
    assert!((upgraded_sm2.prev_card.stability - 14.0).abs() < 1e-6);
    assert!((upgraded_sm2.prev_card.difficulty - 5.5).abs() < 1e-6);
    assert_eq!(upgraded_sm2.next_card.state, CardState::Review);
    assert!(upgraded_sm2.next_card.scheduled_days > 14.0);

    // Dummy SM-2 placeholder returns Ok(None) in multi-schedule parser
    assert_eq!(parse_schedule_segment("!2000-01-01,1,250").unwrap(), None);
    let multi_raw = format!(
        "{}!2000-01-01,1,250",
        format_fsrs7_schedule(&upgraded_sm2.next_card)
    );
    let multi = parse_multi_schedule(&multi_raw).expect("parse multi schedule");
    assert_eq!(multi.len(), 2);
    assert!(matches!(multi[0], Some(ParsedSchedule::Fsrs7(_))));
    assert!(multi[1].is_none());
}

#[test]
fn sr_md_store_round_trip_optimistic_lock_and_corrupt_latch() {
    let dir = TempDir::new().expect("tempdir");
    let vault = VaultStore::new(dir.path().to_path_buf())
        .expect("open temp vault")
        .with_trash_mode(TrashMode::VaultTrashOnly);

    // 1. Fresh vault initializes empty schedule-data.sr.md with exact preamble & JSON fence
    let mut store = SrMdStore::load(&vault, None).expect("init empty sr.md");
    assert!(!store.is_read_failed());
    assert!(store.data().cards.is_empty());
    assert!(store.data().notes.is_empty());

    let sr_rel = VaultPath::parse(DEFAULT_SR_MD_PATH).unwrap();
    let (disk_init, _) = vault.read_text(&sr_rel).expect("read initialized sr.md");
    assert!(disk_init.starts_with(SCHEDULE_DATA_PREAMBLE));
    assert!(disk_init.contains("```json\n"));
    assert!(disk_init.ends_with("\n```\n"));

    // 2. Write a real FSRS-7 card and verify atomic save + round-trip + InternalWriteRegistry
    let scheduler = Fsrs7Scheduler::default();
    let now_ms = parse_iso_utc_ms("2026-12-25T10:00:00.000Z").unwrap();
    let card0 = scheduler.new_card(now_ms, Some("11111111-2222-4333-8444-555555555555".into()));
    let reviewed = scheduler.review(&card0, now_ms, Rating::Good).unwrap();

    let mut existing = HashSet::new();
    existing.insert("check/微积分.md".to_string());
    let block_id = generate_sr_block_id();
    store
        .set_card_fsrs7("check/微积分.md", &block_id, &reviewed.next_card, &existing)
        .expect("set card fsrs7");
    store.save(&vault).expect("atomic save");
    assert!(vault.is_internal_write(&sr_rel, chrono::Utc::now().timestamp_millis()));

    let reloaded = SrMdStore::load(&vault, None).expect("reload saved sr.md");
    let schedules = reloaded
        .get_card_schedules("check/微积分.md", &block_id, &existing)
        .expect("get card schedules");
    assert_eq!(schedules.len(), 1);
    assert_eq!(
        schedules[0],
        Some(ParsedSchedule::Fsrs7(reviewed.next_card.clone()))
    );

    // 3. Optimistic concurrency control: simulate external edit on disk -> save MUST fail with Conflict
    let (current_disk, _) = vault.read_text(&sr_rel).unwrap();
    let externally_edited = format!("{current_disk}\n");
    fs::write(
        vault.resolve_contained(&sr_rel).unwrap(),
        &externally_edited,
    )
    .unwrap();

    let reviewed2 = scheduler
        .review(&reviewed.next_card, now_ms + 86_400_000, Rating::Easy)
        .unwrap();
    store
        .set_card_fsrs7(
            "check/微积分.md",
            &block_id,
            &reviewed2.next_card,
            &existing,
        )
        .unwrap();
    let conflict = store.save(&vault);
    assert!(
        matches!(conflict, Err(MwError::Conflict(_))),
        "expected Conflict on external edit, got {conflict:?}"
    );
    assert!(store.is_read_failed(), "conflict must latch read_failed");

    // Subsequent save while latched MUST be refused with CorruptData without overwriting disk
    let latched = store.save(&vault);
    assert!(matches!(latched, Err(MwError::CorruptData(_))));
    let (still_external, _) = vault.read_text(&sr_rel).unwrap();
    assert_eq!(still_external, externally_edited);

    // Explicit clean reload clears the latch and restores saving
    store.reload(&vault).expect("clean reload");
    assert!(!store.is_read_failed());
    store
        .set_card_fsrs7(
            "check/微积分.md",
            &block_id,
            &reviewed2.next_card,
            &existing,
        )
        .unwrap();
    store
        .save(&vault)
        .expect("save succeeds after clean reload");

    // 4. Corrupt-file read-only latch: corrupt JSON on disk -> reload fails & save refuses to overwrite
    let corrupt_payload =
        "This file was truncated mid-sync\n```json\n{\"version\": 1, \"cards\": {";
    fs::write(vault.resolve_contained(&sr_rel).unwrap(), corrupt_payload).unwrap();
    let reload_err = store.reload(&vault);
    assert!(matches!(reload_err, Err(MwError::CorruptData(_))));
    assert!(store.is_read_failed());
    let save_err = store.save(&vault);
    assert!(matches!(save_err, Err(MwError::CorruptData(_))));
    let (disk_after_refusal, _) = vault.read_text(&sr_rel).unwrap();
    assert_eq!(
        disk_after_refusal, corrupt_payload,
        "corrupt file must never be silently overwritten"
    );
}

#[test]
fn missing_sr_md_refuses_to_recreate_when_notes_reference_sr_id() {
    let dir = TempDir::new().expect("tempdir");
    let vault = VaultStore::new(dir.path().to_path_buf())
        .expect("open temp vault")
        .with_trash_mode(TrashMode::VaultTrashOnly);

    let note_rel = VaultPath::parse("check/test.md").unwrap();
    vault
        .write_text_atomic(&note_rel, "Q :: A ^sr-id-abc1234567890123456789\n")
        .unwrap();

    let err = SrMdStore::load(&vault, None);
    assert!(
        matches!(err, Err(MwError::CorruptData(_))),
        "expected CorruptData when schedule-data.sr.md is missing while notes reference ^sr-id-"
    );
    assert!(vault
        .read_text(&VaultPath::parse(DEFAULT_SR_MD_PATH).unwrap())
        .is_err());
}

#[test]
fn moved_file_key_resolution_and_ambiguous_conflict_guard() {
    let sample_sched =
        "!fsrs7,2026-12-28T13:00:00.000Z,4.777721809269843,3.9221,3.13768,3.53072398,2,1,0,0,2026-12-23T18:20:04.836Z,2230ab18-0aba-47e5-a27c-a44f7d3aa6aa";

    // Build an in-memory store with:
    // - exact key for note_a
    // - bare legacy key ^sr-id-legacy
    // - moved-file key under old_dir/moved.md (which no longer exists on disk)
    // - two missing owners for ^sr-id-ambiguous (ambiguous conflict!)
    let mut initial = String::from(SCHEDULE_DATA_PREAMBLE);
    let json = serde_json::json!({
        "version": 1,
        "cards": {
            make_scoped_key("check/note_a.md", "^sr-id-exact"): sample_sched,
            "^sr-id-legacy": sample_sched,
            make_scoped_key("old_dir/moved.md", "^sr-id-moved"): sample_sched,
            make_scoped_key("deleted_a/dup.md", "^sr-id-ambiguous"): sample_sched,
            make_scoped_key("deleted_b/dup.md", "^sr-id-ambiguous"): sample_sched,
        },
        "notes": {}
    });
    initial.push_str("```json\n");
    initial.push_str(&serde_json::to_string_pretty(&json).unwrap());
    initial.push_str("\n```\n");

    let mut store = SrMdStore::load_from_str(&initial, None).unwrap();

    let mut existing = HashSet::new();
    existing.insert("check/note_a.md".to_string());
    existing.insert("check/moved.md".to_string());
    existing.insert("check/dup.md".to_string());

    // 1. Exact key wins
    assert_eq!(
        store
            .resolve_card_key("check/note_a.md", "^sr-id-exact", &existing)
            .unwrap(),
        Some(make_scoped_key("check/note_a.md", "^sr-id-exact"))
    );

    // 2. Bare legacy key fallback
    assert_eq!(
        store
            .resolve_card_key("check/any.md", "^sr-id-legacy", &existing)
            .unwrap(),
        Some("^sr-id-legacy".to_string())
    );

    // 3. Unambiguous moved-file resolution
    assert_eq!(
        store
            .resolve_card_key("check/moved.md", "^sr-id-moved", &existing)
            .unwrap(),
        Some(make_scoped_key("old_dir/moved.md", "^sr-id-moved"))
    );

    // Migrating moved key on write removes old_dir key and writes canonical key
    store
        .set_card_schedule_raw(
            "check/moved.md",
            "^sr-id-moved",
            sample_sched.to_string(),
            &existing,
        )
        .unwrap();
    assert!(!store
        .data()
        .cards
        .contains_key(&make_scoped_key("old_dir/moved.md", "^sr-id-moved")));
    assert!(store
        .data()
        .cards
        .contains_key(&make_scoped_key("check/moved.md", "^sr-id-moved")));

    // 4. Ambiguous moved-file conflict (>1 missing owners) returns Conflict without losing data
    let before_count = store.data().cards.len();
    let conflict = store.resolve_card_key("check/dup.md", "^sr-id-ambiguous", &existing);
    assert!(matches!(conflict, Err(MwError::Conflict(_))));
    assert_eq!(store.data().cards.len(), before_count);
    assert!(store
        .data()
        .cards
        .contains_key(&make_scoped_key("deleted_a/dup.md", "^sr-id-ambiguous")));
    assert!(store
        .data()
        .cards
        .contains_key(&make_scoped_key("deleted_b/dup.md", "^sr-id-ambiguous")));
}

#[test]
fn block_id_generation_and_injection_helpers() {
    let mut seen = HashSet::new();
    for _ in 0..32 {
        let id = generate_sr_block_id();
        assert!(id.starts_with("^sr-id-"));
        let suffix = &id["^sr-id-".len()..];
        assert_eq!(suffix.len(), 22);
        assert!(suffix.bytes().all(|b| FLICKR_BASE58_ALPHABET.contains(&b)));
        assert!(seen.insert(id));
    }

    let md = "# Deck\r\nQuestion :: Answer\r\nTrailing line";
    let block_id = generate_sr_block_id();
    let out = inject_block_id_into_markdown(md, 2, &block_id).unwrap();
    assert_eq!(
        out,
        format!("# Deck\r\nQuestion :: Answer {block_id}\r\nTrailing line")
    );

    // Refuses duplicate injection
    assert!(matches!(
        inject_block_id_into_markdown(&out, 2, &generate_sr_block_id()),
        Err(MwError::Conflict(_))
    ));

    // Refuses invalid line index & invalid block ID
    assert!(matches!(
        inject_block_id_into_markdown(md, 0, &block_id),
        Err(MwError::InvalidArgument(_))
    ));
    assert!(matches!(
        inject_block_id_into_markdown(md, 99, &block_id),
        Err(MwError::InvalidArgument(_))
    ));
    assert!(matches!(
        inject_block_id_into_markdown(md, 2, "not-a-block-id"),
        Err(MwError::InvalidArgument(_))
    ));

    // Spot-check helper exports
    assert_eq!(format_interval_label(5.0), "5 天");
    assert_eq!(
        format_iso_utc_ms(1_767_254_400_000).unwrap(),
        "2026-01-01T08:00:00.000Z"
    );
}

#[test]
#[ignore = "requires WORKBENCH_TEST_VAULT with the reference corpus"]
fn read_only_smoke_test_parses_real_vault_schedule_data_sr_md_losslessly() {
    let real_path = support::real_vault().join(DEFAULT_SR_MD_PATH);

    // Strictly read-only read of the real user vault file.
    let raw = fs::read_to_string(&real_path).expect("read real schedule-data.sr.md");
    let store = SrMdStore::load_from_str(&raw, None).expect("parse real schedule-data.sr.md");

    let card_count = store.data().cards.len();
    assert!(
        card_count >= 100,
        "expected ~115 real cards in user vault, found {card_count}"
    );

    let scheduler = Fsrs7Scheduler::default();
    let now_ms = parse_iso_utc_ms("2026-12-25T10:00:00.000Z").unwrap();

    for (key, value) in store.data().cards.iter() {
        let segments = parse_multi_schedule(value)
            .unwrap_or_else(|e| panic!("failed to parse real card `{key}` = `{value}`: {e}"));
        assert!(
            !segments.is_empty(),
            "real card `{key}` parsed zero schedule segments"
        );
        for parsed in segments.iter().flatten() {
            let formatted = format_parsed_schedule(parsed);
            if segments.len() == 1 {
                assert_eq!(
                    formatted, value,
                    "real card `{key}` did not round-trip identically"
                );
            }
            let snap = parsed.to_snapshot_with_scheduler(&scheduler, now_ms);
            assert_eq!(snap.algorithm, "fsrs7");
            assert!(snap.stability > 0.0);
            assert!(snap.stability_fast > 0.0);
            let r = snap.retrievability.expect("real card retrievability");
            assert!(r > 0.0 && r < 1.0);
        }
    }

    // Whole-file lossless round-trip check (handles CRLF or LF on disk)
    let serialized = store
        .serialize()
        .expect("serialize real schedule-data.sr.md");
    let normalized_raw = raw.replace("\r\n", "\n");
    assert_eq!(
        serialized, normalized_raw,
        "real schedule-data.sr.md must round-trip byte-for-byte identically"
    );
    eprintln!(
        "REAL_VAULT_SMOKE_OK cards={card_count} notes={}",
        store.data().notes.len()
    );
}

#[test]
fn preview_is_monotonic_and_multi_card_and_note_schedules_round_trip() {
    let scheduler = Fsrs7Scheduler::default();
    let now_ms = parse_iso_utc_ms("2026-12-25T10:00:00.000Z").unwrap();
    let card = scheduler.new_card(now_ms, Some("preview-card".into()));
    let previews = scheduler.preview(&card, now_ms).unwrap();
    assert!(previews[0].next_card.scheduled_days <= previews[1].next_card.scheduled_days);
    assert!(previews[1].next_card.scheduled_days <= previews[2].next_card.scheduled_days);
    assert!(previews[2].next_card.scheduled_days <= previews[3].next_card.scheduled_days);

    // Multi-card question update (e.g., reversed `:::` card where index 0 and 1 share one block ID)
    let dir = TempDir::new().unwrap();
    let vault = VaultStore::new(dir.path().to_path_buf())
        .unwrap()
        .with_trash_mode(TrashMode::VaultTrashOnly);
    let mut store = SrMdStore::load(&vault, None).unwrap();

    let mut existing = HashSet::new();
    existing.insert("check/bidirectional.md".to_string());
    let block_id = generate_sr_block_id();

    let c0 = scheduler
        .review(&card, now_ms, Rating::Good)
        .unwrap()
        .next_card;
    store
        .set_card_schedule_at_index("check/bidirectional.md", &block_id, 0, 2, &c0, &existing)
        .unwrap();
    let slots_after_0 = store
        .get_card_schedules("check/bidirectional.md", &block_id, &existing)
        .unwrap();
    assert_eq!(slots_after_0.len(), 2);
    assert_eq!(slots_after_0[0], Some(ParsedSchedule::Fsrs7(c0.clone())));
    assert_eq!(slots_after_0[1], None);

    let card1 = scheduler.new_card(now_ms, Some("preview-card-2".into()));
    let c1 = scheduler
        .review(&card1, now_ms, Rating::Easy)
        .unwrap()
        .next_card;
    store
        .set_card_schedule_at_index("check/bidirectional.md", &block_id, 1, 2, &c1, &existing)
        .unwrap();

    // Note schedule round-trip
    store
        .set_note_schedule_raw(
            "knowledge/线性代数.md",
            "note-uuid-1",
            "!2026-12-30,5,250".to_string(),
            &existing,
        )
        .unwrap();
    store.save(&vault).unwrap();

    let reloaded = SrMdStore::load(&vault, None).unwrap();
    let slots_after_both = reloaded
        .get_card_schedules("check/bidirectional.md", &block_id, &existing)
        .unwrap();
    assert_eq!(slots_after_both[0], Some(ParsedSchedule::Fsrs7(c0)));
    assert_eq!(slots_after_both[1], Some(ParsedSchedule::Fsrs7(c1)));
    assert_eq!(
        reloaded
            .get_note_schedule_raw("knowledge/线性代数.md", "note-uuid-1", &existing)
            .unwrap(),
        Some("!2026-12-30,5,250")
    );

    // Reject invalid SR_MD payloads
    assert!(matches!(
        SrMdStore::load_from_str(
            "```json\n{\"version\":2,\"cards\":{},\"notes\":{}}\n```\n",
            None
        ),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        SrMdStore::load_from_str(
            "```json\n{\"version\":1,\"cards\":{\"k\":123},\"notes\":{}}\n```\n",
            None
        ),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        SrMdStore::load_from_str("```json\n{\"version\":1,\"cards\":{},\"notes\":{}}\n", None),
        Err(MwError::CorruptData(_))
    ));
}

#[test]
fn golden_corpus_calibration_and_cross_runtime_reference_vectors_match_exactly() {
    let raw = fs::read_to_string(fixture_path()).expect("read fsrs7_golden_1050.json");
    let fixture: GoldenFixture = serde_json::from_str(&raw).expect("parse golden json");

    // Verify exact multi-step lapse vector shared with Node FSRS-7 runtime (`golden-card-16`).
    let card16 = fixture
        .cases
        .iter()
        .find(|c| c.card_id == "golden-card-16")
        .expect("golden-card-16 present");
    let scheduler = Fsrs7Scheduler::new(Fsrs7Config {
        desired_retention: card16.desired_retention,
        maximum_interval: card16.maximum_interval,
        ..Fsrs7Config::default()
    })
    .unwrap();
    let mut state = scheduler.new_card(card16.init_now_ms, Some(card16.card_id.clone()));
    for step in &card16.steps {
        let out = scheduler
            .review(&state, step.now_ms, Rating::from_u8(step.grade).unwrap())
            .unwrap();
        assert!((out.next_card.stability - step.expected.stability).abs() < 1e-6);
        assert!((out.next_card.stability_fast - step.expected.stability_fast).abs() < 1e-6);
        assert!((out.next_card.difficulty - step.expected.difficulty).abs() < 1e-6);
        assert!((out.next_card.due_at_ms - step.expected.due_ms).abs() <= 2);
        state = out.next_card;
    }

    // Convert the entire 1,050-transition golden corpus into ReviewLogEntry records and verify
    // log-loss evaluation, desired retention calibration, and deterministic weight calibration.
    let mut logs = Vec::with_capacity(fixture.total_transitions);
    for case in &fixture.cases {
        for step in &case.steps {
            logs.push(ReviewLogEntry {
                card_id: case.card_id.clone(),
                review_at_ms: step.now_ms,
                rating: Rating::from_u8(step.grade).unwrap(),
            });
        }
    }

    let metrics = evaluate_log_loss(&FSRS7_DEFAULT_WEIGHTS, &logs).unwrap();
    assert_eq!(metrics.sample_count, fixture.total_transitions - fixture.cases.len());
    assert!(metrics.log_loss.is_finite() && metrics.log_loss > 0.0);
    assert!(metrics.rmse.is_finite() && metrics.rmse >= 0.0 && metrics.rmse <= 1.0);
    assert!(metrics.observed_retention > 0.0 && metrics.observed_retention < 1.0);

    let dr_cal = calibrate_desired_retention(&FSRS7_DEFAULT_WEIGHTS, &logs, 0.9, 20).unwrap();
    assert!(dr_cal.sufficient_data);
    assert!(
        dr_cal.recommended_desired_retention >= 0.75
            && dr_cal.recommended_desired_retention <= 0.96
    );

    let w_cal = calibrate_personal_weights(
        &FSRS7_DEFAULT_WEIGHTS,
        &logs,
        WeightCalibrationOptions {
            min_samples: 20,
            max_iterations: 4,
            regularization: 1e-3,
        },
    )
    .unwrap();
    assert!(w_cal.sufficient_data);
    assert!(w_cal.after.log_loss <= w_cal.before.log_loss + 1e-9);
}
