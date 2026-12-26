mod support;

use chrono::TimeZone;
use mw_core::{
    CreateAttemptInput, Fsrs7ScheduleSnapshot, HintStep, LearningAttemptRecord, MwError,
    ParsedFlashcard, ReviewSessionSettings, SubmitRetryInput,
};
use mw_learn::learning_loop::{
    compute_knowledge_coverage, date_yyyy_mm_dd, next_day_yyyy_mm_dd, scan_unlearned_regions,
    KnowledgeNoteInput, LearningLedgerStore, ReviewSettingsPatch,
};
use std::fs;
use tempfile::TempDir;

fn utc_ms(year: i32, month: u32, day: u32, hour: u32, min: u32, sec: u32) -> i64 {
    chrono::Utc
        .with_ymd_and_hms(year, month, day, hour, min, sec)
        .single()
        .expect("valid test UTC timestamp")
        .timestamp_millis()
}

fn sample_create_input(source_path: &str, original_attempt: &str) -> CreateAttemptInput {
    CreateAttemptInput {
        source_path: source_path.to_string(),
        card_id: Some("check/变上限积分函数求导检测.md::^q1::0".to_string()),
        knowledge_paths: vec!["knowledge/变上限积分函数的求导.md".to_string()],
        problem_prompt: "求 H(x) = ∫_0^{x^2} (t^2 + 1) dt 的导数".to_string(),
        stuck_step: Some("忘了乘以复合函数上限的导数 2x".to_string()),
        source_page: None,
        source_line: Some(12),
        original_attempt: original_attempt.to_string(),
        hints: vec![HintStep {
            id: String::new(),
            level: 99,
            title: "第一步：拆成复合函数".to_string(),
            body: "令 u = x^2，先求 F'(u)。".to_string(),
            revealed_at_ms: None,
        }],
        correction: None,
        independent_pass: false,
        retry_due_date: None,
    }
}

fn make_card(
    id: &str,
    note_path: &str,
    knowledge_links: Vec<&str>,
    status: &str,
    reps: u32,
    last_review_at_ms: Option<i64>,
) -> ParsedFlashcard {
    ParsedFlashcard {
        id: id.to_string(),
        note_path: note_path.to_string(),
        block_id: Some("^blk1".to_string()),
        card_index_in_question: 0,
        deck_path: "flashcards/math".to_string(),
        card_type: "single".to_string(),
        context: "Math > Calculus".to_string(),
        front: "Q".to_string(),
        back: "A".to_string(),
        start_line: 1,
        end_line: 3,
        separator_line: 2,
        audio_embeds: Vec::new(),
        knowledge_links: knowledge_links.into_iter().map(String::from).collect(),
        schedule: if reps > 0 || last_review_at_ms.is_some() {
            Some(Fsrs7ScheduleSnapshot {
                card_id: id.to_string(),
                due_at_ms: last_review_at_ms.unwrap_or(0) + 86_400_000,
                due_iso: "2026-04-20".to_string(),
                scheduled_days: 3.0,
                stability: 3.0,
                stability_fast: 3.0,
                difficulty: 5.0,
                state: 2,
                reps,
                lapses: 0,
                learning_step: 0,
                last_review_at_ms,
                last_review_iso: Some("2026-04-17".to_string()),
                retrievability: Some(0.92),
                algorithm: "fsrs7".to_string(),
            })
        } else {
            None
        },
        status: status.to_string(),
    }
}

#[test]
fn attempt_hint_correction_decoupling_preserves_immutable_original_attempt() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open store");

    // Pure open must not create .myworld/ on disk.
    assert!(!dir.path().join(".myworld").exists());

    let t0 = utc_ms(2026, 4, 10, 9, 0, 0);
    let raw_attempt = "  我直接代入 u = x^2 得 (x^4 + 1)\n  忘记链式法则了  ";
    let created = store
        .create_attempt(
            sample_create_input("check\\变上限积分函数求导检测.md", raw_attempt),
            t0,
        )
        .expect("create attempt");

    assert_eq!(created.source_path, "check/变上限积分函数求导检测.md");
    assert_eq!(created.original_attempt, raw_attempt);
    assert_eq!(created.hints.len(), 1);
    assert_eq!(created.hints[0].level, 1);
    assert!(!created.hints[0].id.is_empty());
    assert!(!created.independent_pass);
    assert_eq!(created.retry_due_date.as_deref(), Some("2026-04-11"));

    let t1 = utc_ms(2026, 4, 10, 9, 5, 0);
    let after_hint = store
        .append_hint(
            &created.id,
            "第二步：链式法则".to_string(),
            "d/dx F(u(x)) = F'(u(x)) * u'(x)".to_string(),
            t1,
        )
        .expect("append hint");

    assert_eq!(after_hint.original_attempt, raw_attempt);
    assert_eq!(after_hint.hints.len(), 2);
    assert_eq!(after_hint.hints[0].level, 1);
    assert_eq!(after_hint.hints[1].level, 2);
    assert_eq!(after_hint.hints[1].title, "第二步：链式法则");
    assert!(after_hint.correction.is_none());

    let t2 = utc_ms(2026, 4, 10, 9, 10, 0);
    let after_corr = store
        .update_correction(
            &created.id,
            "正确结果：H'(x) = (x^4 + 1) * 2x".to_string(),
            t2,
        )
        .expect("update correction");

    assert_eq!(after_corr.original_attempt, raw_attempt);
    assert_eq!(after_corr.hints.len(), 2);
    assert_eq!(
        after_corr.correction.as_deref(),
        Some("正确结果：H'(x) = (x^4 + 1) * 2x")
    );
    assert_eq!(after_corr.updated_at_ms, t2);

    // Verify durable version-1 JSON schema & round-trip reload.
    let raw_json = fs::read_to_string(dir.path().join(".myworld/learning/attempts.json"))
        .expect("read persisted attempts.json");
    let parsed_json: serde_json::Value = serde_json::from_str(&raw_json).expect("valid json");
    assert_eq!(parsed_json["version"], 1);
    assert_eq!(parsed_json["records"].as_array().map(Vec::len), Some(1));

    let reopened = LearningLedgerStore::open(dir.path()).expect("reopen");
    let listed = reopened.list_attempts(Some("check/变上限积分函数求导检测.md"));
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0], after_corr);
    assert!(reopened.list_attempts(Some("check/other.md")).is_empty());

    // Validation checks on invalid inputs.
    let mut bad = sample_create_input("../escape.md", "attempt");
    assert!(matches!(
        store.create_attempt(bad.clone(), t2),
        Err(MwError::PathEscape(_))
    ));
    bad.source_path = "check/valid.md".to_string();
    bad.problem_prompt = "   ".to_string();
    assert!(matches!(
        store.create_attempt(bad, t2),
        Err(MwError::InvalidArgument(_))
    ));
}

#[test]
fn retry_queue_hides_tomorrow_surfaces_next_day_and_marks_overdue() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open store");

    let day1_ms = utc_ms(2026, 4, 10, 14, 0, 0);
    assert_eq!(date_yyyy_mm_dd(day1_ms), "2026-04-10");
    assert_eq!(next_day_yyyy_mm_dd(day1_ms), "2026-04-11");

    let attempt = store
        .create_attempt(
            sample_create_input("check/变上限积分函数求导检测.md", "初始草稿"),
            day1_ms,
        )
        .expect("create attempt");
    assert_eq!(attempt.retry_due_date.as_deref(), Some("2026-04-11"));

    // Also create an already-passed attempt (must never enter retry queue).
    let mut passed_input = sample_create_input("check/已掌握.md", "独立解出");
    passed_input.independent_pass = true;
    let passed = store
        .create_attempt(passed_input, day1_ms)
        .expect("create passed attempt");
    assert!(passed.retry_due_date.is_none());

    // Same day (2026-04-10): tomorrow's due item is hidden.
    let q_day1 = store.list_retry_queue("2026-04-10", day1_ms);
    assert!(q_day1.is_empty());

    // Next day (2026-04-11): surfaces with hide_hints_initially = true, not overdue.
    let day2_ms = utc_ms(2026, 4, 11, 15, 0, 0);
    let q_day2 = store.list_retry_queue("2026-04-11", day2_ms);
    assert_eq!(q_day2.len(), 1);
    assert_eq!(q_day2[0].record.id, attempt.id);
    assert!(!q_day2[0].is_overdue);
    assert_eq!(q_day2[0].days_since_stuck, 1);
    assert!(q_day2[0].hide_hints_initially);

    // Day after (2026-04-12): surfaces as overdue. Add a second item due today (2026-04-12)
    // to verify overdue items sort ahead of due-today items.
    let mut due_today_input = sample_create_input("check/第二题.md", "卡在换元");
    due_today_input.retry_due_date = Some("2026-04-12".to_string());
    let due_today = store
        .create_attempt(due_today_input, day2_ms)
        .expect("create second attempt");

    let day3_ms = utc_ms(2026, 4, 12, 16, 0, 0);
    let q_day3 = store.list_retry_queue("2026-04-12", day3_ms);
    assert_eq!(q_day3.len(), 2);
    assert_eq!(q_day3[0].record.id, attempt.id);
    assert!(q_day3[0].is_overdue);
    assert_eq!(q_day3[0].days_since_stuck, 2);
    assert!(q_day3[0].hide_hints_initially);

    assert_eq!(q_day3[1].record.id, due_today.id);
    assert!(!q_day3[1].is_overdue);
    assert_eq!(q_day3[1].days_since_stuck, 1);
    assert!(q_day3[1].hide_hints_initially);
}

#[test]
fn submit_retry_requires_hintless_pass_for_independent_pass() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open store");

    let day1 = utc_ms(2026, 4, 10, 10, 0, 0);
    let raw_initial = "最初卡住的作答";
    let created = store
        .create_attempt(
            sample_create_input("check/变上限积分函数求导检测.md", raw_initial),
            day1,
        )
        .expect("create attempt");

    // Day 2: passes WITH hints -> must NOT set independent_pass = true; reschedules to Day 3.
    let day2 = utc_ms(2026, 4, 11, 10, 0, 0);
    let with_hints = store
        .submit_retry(
            SubmitRetryInput {
                attempt_id: created.id.clone(),
                attempt_text: "看提示后算出了 2x(x^4 + 1)".to_string(),
                used_hints: true,
                passed: true,
                reflection: Some("还依赖提示 2 才想起链式法则".to_string()),
                next_retry_due_date: None,
            },
            day2,
        )
        .expect("submit retry with hints");

    assert!(!with_hints.independent_pass);
    assert_eq!(with_hints.retry_due_date.as_deref(), Some("2026-04-12"));
    assert_eq!(with_hints.original_attempt, raw_initial);
    assert_eq!(with_hints.retry_history.len(), 1);
    assert!(with_hints.retry_history[0].used_hints);
    assert!(with_hints.retry_history[0].passed);

    // Hidden for the rest of Day 2, resurfaces on Day 3.
    assert!(store.list_retry_queue("2026-04-11", day2).is_empty());
    let day3 = utc_ms(2026, 4, 12, 10, 0, 0);
    assert_eq!(store.list_retry_queue("2026-04-12", day3).len(), 1);

    // Empty attempt_text with passed = true is rejected; failed attempt with reflection is allowed.
    assert!(matches!(
        store.submit_retry(
            SubmitRetryInput {
                attempt_id: created.id.clone(),
                attempt_text: "   ".to_string(),
                used_hints: false,
                passed: true,
                reflection: None,
                next_retry_due_date: None,
            },
            day3,
        ),
        Err(MwError::InvalidArgument(_))
    ));

    let failed_reflection = store
        .submit_retry(
            SubmitRetryInput {
                attempt_id: created.id.clone(),
                attempt_text: String::new(),
                used_hints: false,
                passed: false,
                reflection: Some("完全卡壳，重新复习链式法则后再试".to_string()),
                next_retry_due_date: Some("2026-04-13".to_string()),
            },
            day3,
        )
        .expect("failed attempt with reflection allowed");
    assert!(!failed_reflection.independent_pass);
    assert_eq!(
        failed_reflection.retry_due_date.as_deref(),
        Some("2026-04-13")
    );
    assert_eq!(failed_reflection.retry_history.len(), 2);

    // Day 4: passes WITHOUT hints -> independent_pass = true and removed from retry queue!
    let day4 = utc_ms(2026, 4, 13, 10, 0, 0);
    let independent = store
        .submit_retry(
            SubmitRetryInput {
                attempt_id: created.id.clone(),
                attempt_text: "独立推导：令 u=x^2，F'(u)=u^2+1，故 H'(x)=(x^4+1)*2x".to_string(),
                used_hints: false,
                passed: true,
                reflection: Some("不看提示完整解出".to_string()),
                next_retry_due_date: None,
            },
            day4,
        )
        .expect("submit independent pass");

    assert!(independent.independent_pass);
    assert!(independent.retry_due_date.is_none());
    assert_eq!(independent.original_attempt, raw_initial);
    assert_eq!(independent.retry_history.len(), 3);
    assert!(!independent.retry_history[2].used_hints);
    assert!(independent.retry_history[2].passed);
    assert!(store.list_retry_queue("2026-04-13", day4).is_empty());
    assert!(store.list_retry_queue("2026-05-01", day4).is_empty());
}

#[test]
fn corrupt_attempts_and_settings_latch_read_only_and_refuse_overwrite() {
    let dir = TempDir::new().expect("tempdir");
    let learning_dir = dir.path().join(".myworld/learning");
    fs::create_dir_all(&learning_dir).expect("mkdir");

    let corrupt_attempts = "{ not valid json !!!";
    let attempts_path = learning_dir.join("attempts.json");
    fs::write(&attempts_path, corrupt_attempts).expect("write corrupt attempts");

    let corrupt_settings = "{ broken settings";
    let settings_path = learning_dir.join("settings.json");
    fs::write(&settings_path, corrupt_settings).expect("write corrupt settings");

    let mut store = LearningLedgerStore::open(dir.path()).expect("open with corrupt files");
    assert!(store.is_read_only());
    assert!(store.is_attempts_read_only());
    assert!(store.is_settings_read_only());
    assert!(store.read_only_reason().is_some());

    // Explicit load/reload & all writes must return CorruptData.
    assert!(matches!(store.reload(), Err(MwError::CorruptData(_))));
    assert!(matches!(
        store.load_attempts(),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.create_attempt(sample_create_input("check/a.md", "x"), 1_000),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.append_hint("id", "t".into(), "b".into(), 1_000),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.update_correction("id", "c".into(), 1_000),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.submit_retry(
            SubmitRetryInput {
                attempt_id: "id".into(),
                attempt_text: "x".into(),
                used_hints: false,
                passed: true,
                reflection: None,
                next_retry_due_date: None,
            },
            1_000
        ),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.migrate_path("check/a.md", "check/b.md"),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(store.get_settings(), Err(MwError::CorruptData(_))));
    assert!(matches!(
        store.save_settings(ReviewSessionSettings::default()),
        Err(MwError::CorruptData(_))
    ));
    assert!(matches!(
        store.update_settings(ReviewSettingsPatch {
            show_intervals: Some(true),
            ..Default::default()
        }),
        Err(MwError::CorruptData(_))
    ));

    // Exact corrupt bytes on disk must remain untouched!
    assert_eq!(
        fs::read_to_string(&attempts_path).expect("read attempts"),
        corrupt_attempts
    );
    assert_eq!(
        fs::read_to_string(&settings_path).expect("read settings"),
        corrupt_settings
    );

    // Unsupported attempts schema version also latches read-only.
    let dir2 = TempDir::new().expect("tempdir2");
    let learning_dir2 = dir2.path().join(".myworld/learning");
    fs::create_dir_all(&learning_dir2).expect("mkdir2");
    let future_schema = r#"{ "version": 99, "records": [] }"#;
    fs::write(learning_dir2.join("attempts.json"), future_schema).expect("write future schema");
    let mut store2 = LearningLedgerStore::open(dir2.path()).expect("open store2");
    assert!(store2.is_attempts_read_only());
    assert!(matches!(
        store2.create_attempt(sample_create_input("check/a.md", "x"), 1_000),
        Err(MwError::CorruptData(_))
    ));
    assert_eq!(
        fs::read_to_string(learning_dir2.join("attempts.json")).expect("read future schema"),
        future_schema
    );
}

#[test]
fn settings_update_validates_and_persists_atomically() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open");
    assert_eq!(store.settings(), &ReviewSessionSettings::default());

    let updated = store
        .update_settings(ReviewSettingsPatch {
            rating_mode: Some("four-button".to_string()),
            show_intervals: Some(true),
            desired_retention: Some(0.92),
            maximum_interval: Some(3650),
            ..Default::default()
        })
        .expect("update settings");

    assert_eq!(updated.rating_mode, "four-button");
    assert!(updated.show_intervals);
    assert!((updated.desired_retention - 0.92).abs() < 1e-12);
    assert_eq!(updated.maximum_interval, 3650);

    let reopened = LearningLedgerStore::open(dir.path()).expect("reopen");
    assert_eq!(reopened.get_settings().expect("get settings"), updated);

    assert!(matches!(
        store.update_settings(ReviewSettingsPatch {
            rating_mode: Some("invalid-mode".to_string()),
            ..Default::default()
        }),
        Err(MwError::InvalidArgument(_))
    ));
    assert!(matches!(
        store.update_settings(ReviewSettingsPatch {
            desired_retention: Some(1.2),
            ..Default::default()
        }),
        Err(MwError::InvalidArgument(_))
    ));
}

#[test]
fn review_scratch_legacy_fallback_and_atomic_write() {
    let dir = TempDir::new().expect("tempdir");
    let store = LearningLedgerStore::open(dir.path()).expect("open");

    // No files anywhere -> returns empty string without creating .myworld/.
    assert_eq!(store.read_review_scratch().expect("read empty"), "");
    assert!(!dir.path().join(".myworld").exists());

    // Legacy .txt fallback (read-only, no .myworld/ created).
    let legacy_dir = dir.path().join(".obsidian/plugins/note-activity");
    fs::create_dir_all(&legacy_dir).expect("mkdir legacy");
    let legacy_txt = legacy_dir.join("review-scratch.txt");
    fs::write(&legacy_txt, "legacy txt scratch").expect("write txt");
    assert_eq!(
        store.read_review_scratch().expect("read legacy txt"),
        "legacy txt scratch"
    );
    assert!(!dir.path().join(".myworld").exists());

    // Legacy .md takes precedence over legacy .txt (still no .myworld/ created).
    let legacy_md = legacy_dir.join("review-scratch.md");
    fs::write(&legacy_md, "# Legacy Markdown Scratch\n$x^2$").expect("write md");
    assert_eq!(
        store.read_review_scratch().expect("read legacy md"),
        "# Legacy Markdown Scratch\n$x^2$"
    );
    assert!(!dir.path().join(".myworld").exists());

    // Writing writes atomically to .myworld/learning/review-scratch.md and leaves .obsidian untouched.
    store
        .write_review_scratch("# New Scratch\n推导草稿")
        .expect("write scratch");
    let myworld_scratch = dir.path().join(".myworld/learning/review-scratch.md");
    assert!(myworld_scratch.exists());
    assert_eq!(
        store.read_review_scratch().expect("read new scratch"),
        "# New Scratch\n推导草稿"
    );
    assert_eq!(
        fs::read_to_string(&legacy_md).expect("legacy md untouched"),
        "# Legacy Markdown Scratch\n$x^2$"
    );

    // Clearing .myworld/learning/review-scratch.md must return "" (NOT revert to legacy!).
    store.write_review_scratch("").expect("clear scratch");
    assert_eq!(store.read_review_scratch().expect("read cleared"), "");
}

#[test]
fn migrate_path_updates_source_path_and_knowledge_paths() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open");
    let now = utc_ms(2026, 4, 10, 12, 0, 0);

    let mut input1 = sample_create_input("knowledge/旧笔记.md", "尝试 1");
    input1.knowledge_paths = vec![
        "knowledge/旧笔记.md".to_string(),
        "knowledge/其他笔记.md".to_string(),
    ];
    let r1 = store.create_attempt(input1, now).expect("create r1");

    let mut input2 = sample_create_input("check/综合检测.md", "尝试 2");
    input2.knowledge_paths = vec!["knowledge/旧笔记.md".to_string()];
    let r2 = store.create_attempt(input2, now + 1000).expect("create r2");

    let mut input3 = sample_create_input("check/无关检测.md", "尝试 3");
    input3.knowledge_paths = vec!["knowledge/其他笔记.md".to_string()];
    let r3 = store.create_attempt(input3, now + 2000).expect("create r3");

    let updated = store
        .migrate_path("knowledge/旧笔记.md", "knowledge/新笔记.md")
        .expect("migrate");
    assert_eq!(updated, 2);

    let reopened = LearningLedgerStore::open(dir.path()).expect("reopen");
    let got1 = reopened.get_attempt(&r1.id).expect("r1");
    assert_eq!(got1.source_path, "knowledge/新笔记.md");
    assert_eq!(
        got1.knowledge_paths,
        vec![
            "knowledge/新笔记.md".to_string(),
            "knowledge/其他笔记.md".to_string()
        ]
    );

    let got2 = reopened.get_attempt(&r2.id).expect("r2");
    assert_eq!(got2.source_path, "check/综合检测.md");
    assert_eq!(
        got2.knowledge_paths,
        vec!["knowledge/新笔记.md".to_string()]
    );

    let got3 = reopened.get_attempt(&r3.id).expect("r3");
    assert_eq!(got3.source_path, "check/无关检测.md");
    assert_eq!(
        got3.knowledge_paths,
        vec!["knowledge/其他笔记.md".to_string()]
    );
}

#[test]
fn scan_unlearned_regions_handles_markers_ignores_layout_casual_and_code_fences() {
    let md = "\u{feff}---\ntags:\n  - 微积分\nhuman_reviewed: false\n---\n\
已学正文第一段。\n\
%% col-start:b:transparent,sb:0 %%\n\
%% col-break:62,b:transparent,sb:0 %%\n\
%% col-end %%\n\
%% 计算题 %%\n\
%% 有点专家模型的感觉了 %%\n\
内联代码里的 `%% 待学习 这不是未学区域 %%` 应被忽略。\n\
```markdown\n\
%% 待学习\n\
代码块示例中的注释不应误报\n\
%%\n\
```\n\
~~~\n\
%% 未学 波浪号围栏中的注释也不应误报 %%\n\
~~~\n\
前置内容 %% 待学习：单行未学要点 %% 后置内容\n\
%% 未学\n\
这是一段跨行未学内容，包含足够长的描述用于验证预览截断逻辑是否严格控制在八十个字符以内，确保即使包含中文标点符号与公式也不会超过长度限制一二三四五六七八九十。\n\
第二行未学内容。\n\
%%\n";

    let (total_chars, learned_chars, unlearned_chars, regions) = scan_unlearned_regions(md);
    assert_eq!(total_chars, learned_chars + unlearned_chars);
    assert!(learned_chars > 0);
    assert!(unlearned_chars > 0);
    assert_eq!(regions.len(), 2);

    // Region 1: inline single-line `%% 待学习：单行未学要点 %%` on line 21.
    assert_eq!(regions[0].start_line, 21);
    assert_eq!(regions[0].end_line, 21);
    assert_eq!(regions[0].marker, "待学习");
    assert_eq!(regions[0].char_count, "单行未学要点".chars().count());
    assert_eq!(regions[0].preview, "单行未学要点");

    // Region 2: multiline `%% 未学 ... %%` on lines 22..=25.
    assert_eq!(regions[1].start_line, 22);
    assert_eq!(regions[1].end_line, 25);
    assert_eq!(regions[1].marker, "未学");
    assert!(regions[1].preview.chars().count() <= 80);
    assert!(regions[1].preview.ends_with('…'));
    assert!(regions[1].preview.starts_with("这是一段跨行未学内容"));
}

#[test]
fn compute_knowledge_coverage_classifies_statuses_and_detects_stale_after_edit() {
    let t_pass = utc_ms(2026, 4, 10, 12, 0, 0);
    let t_before_pass = utc_ms(2026, 4, 9, 12, 0, 0);
    let t_after_pass = utc_ms(2026, 4, 12, 12, 0, 0);

    let notes = vec![
        // 1. unlearned: almost all content inside %% 待学习 %%
        KnowledgeNoteInput {
            path: "knowledge/空间直线在平面上的正交投影.md".to_string(),
            title: "空间直线在平面上的正交投影".to_string(),
            tags: vec!["微积分".to_string()],
            human_reviewed: Some(false),
            mtime_ms: t_before_pass,
            content: "---\ntags: [微积分]\n---\n%% 待学习\n投影直线方向向量与点的投影公式推导。\n%%\n".to_string(),
        },
        // 2. partial: >= 40 learned chars + unlearned block
        KnowledgeNoteInput {
            path: "knowledge/斯托克斯公式的基本关系.md".to_string(),
            title: "斯托克斯公式的基本关系".to_string(),
            tags: vec!["微积分".to_string()],
            human_reviewed: Some(false),
            mtime_ms: t_before_pass,
            content: "---\ntags: [微积分]\n---\n斯托克斯公式在适当条件下，将沿曲面边界的积分与曲面上关于旋度的积分联系起来；边界的绕行方向需要与曲面的方向匹配。\n\n%% 待学习\n完整向量形式与右手定则细节。\n%%\n".to_string(),
        },
        // 3. needs_retest: passed at t_pass, then note was edited at t_after_pass!
        KnowledgeNoteInput {
            path: "knowledge/变上限积分函数的求导.md".to_string(),
            title: "变上限积分函数的求导".to_string(),
            tags: vec!["微积分".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t_after_pass,
            content: "若被积函数在区间上连续，则积分上限函数可导且导数等于被积函数在上限处的值。新增了复合函数求导的补充说明。".to_string(),
        },
        // 4. verified via reviewed cards with zero due cards and mtime <= last_review_at_ms
        KnowledgeNoteInput {
            path: "knowledge/极限与连续性.md".to_string(),
            title: "极限与连续性".to_string(),
            tags: vec!["微积分".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t_before_pass,
            content: "函数在某点连续当且仅当该点极限存在且等于函数值。".to_string(),
        },
        // 5. untested: fully learned text, linked check note exists without flashcards/passes
        KnowledgeNoteInput {
            path: "knowledge/中值定理.md".to_string(),
            title: "中值定理".to_string(),
            tags: vec!["微积分".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t_before_pass,
            content: "罗尔定理、拉格朗日中值定理与柯西中值定理的核心条件与联系。".to_string(),
        },
    ];

    let cards = vec![make_card(
        "check/极限检测.md::^c1::0",
        "check/极限检测.md",
        vec!["极限与连续性"],
        "scheduled",
        2,
        Some(t_pass),
    )];

    let attempts = vec![LearningAttemptRecord {
        id: "attempt-1".to_string(),
        source_path: "check/变上限积分函数求导检测.md".to_string(),
        card_id: None,
        knowledge_paths: vec!["knowledge/变上限积分函数的求导.md".to_string()],
        problem_prompt: "求 H'(x)".to_string(),
        stuck_step: None,
        source_page: None,
        source_line: None,
        original_attempt: "独立推导完成".to_string(),
        hints: Vec::new(),
        correction: None,
        independent_pass: true,
        retry_due_date: None,
        retry_history: Vec::new(),
        created_at_ms: t_pass,
        updated_at_ms: t_pass,
    }];

    // Include Obsidian YAML wikilink check note with zero flashcards.
    let check_links = vec![
        (
            "check/变上限积分函数求导检测.md".to_string(),
            vec!["[[变上限积分函数的求导]]".to_string()],
        ),
        (
            "check/中值定理检测.md".to_string(),
            vec!["[[中值定理]]".to_string()],
        ),
    ];

    let summary = compute_knowledge_coverage(&notes, &cards, &attempts, &check_links);
    assert_eq!(summary.total_notes, 5);
    assert_eq!(summary.fully_learned_notes, 3);
    assert_eq!(summary.partially_learned_notes, 1);
    assert_eq!(summary.verified_notes, 1);
    assert_eq!(summary.needs_retest_notes, 1);
    assert!(summary.overall_learned_ratio > 0.0 && summary.overall_learned_ratio < 1.0);

    // Deterministic priority order: needs_retest -> partial -> unlearned -> untested -> verified.
    let statuses: Vec<&str> = summary
        .entries
        .iter()
        .map(|e| e.coverage_status.as_str())
        .collect();
    assert_eq!(
        statuses,
        vec![
            "needs_retest",
            "partial",
            "unlearned",
            "untested",
            "verified"
        ]
    );

    let retest_entry = &summary.entries[0];
    assert_eq!(retest_entry.path, "knowledge/变上限积分函数的求导.md");
    assert!(retest_entry.stale_after_edit);
    assert_eq!(retest_entry.independent_attempts, 1);
    assert_eq!(retest_entry.independent_passes, 1);
    assert_eq!(
        retest_entry.linked_check_files,
        vec!["check/变上限积分函数求导检测.md".to_string()]
    );

    let untested_entry = &summary.entries[3];
    assert_eq!(untested_entry.path, "knowledge/中值定理.md");
    assert_eq!(
        untested_entry.linked_check_files,
        vec!["check/中值定理检测.md".to_string()]
    );
    assert_eq!(untested_entry.total_cards, 0);

    let verified_entry = &summary.entries[4];
    assert_eq!(verified_entry.path, "knowledge/极限与连续性.md");
    assert!(!verified_entry.stale_after_edit);
    assert_eq!(verified_entry.total_cards, 1);
    assert_eq!(verified_entry.reviewed_cards, 1);
    assert_eq!(verified_entry.due_cards, 0);
    assert_eq!(
        verified_entry.linked_check_files,
        vec!["check/极限检测.md".to_string()]
    );
}

#[test]
#[ignore = "requires WORKBENCH_TEST_VAULT with the reference corpus"]
fn real_vault_read_only_knowledge_unlearned_scan_smoke() {
    let knowledge_dir = support::real_vault().join("knowledge");

    // 1. 空间直线在平面上的正交投影.md -> entire body inside `%% 待学习 ... %%` (lines 7..=28).
    let proj_path = knowledge_dir.join("空间直线在平面上的正交投影.md");
    let proj_content = fs::read_to_string(&proj_path).expect("read 正交投影.md");
    let (proj_total, proj_learned, proj_unlearned, proj_regions) =
        scan_unlearned_regions(&proj_content);
    assert_eq!(proj_total, proj_learned + proj_unlearned);
    assert_eq!(proj_learned, 0);
    assert!(proj_unlearned > 100);
    assert_eq!(proj_regions.len(), 1);
    assert_eq!(proj_regions[0].marker, "待学习");
    assert_eq!(proj_regions[0].start_line, 7);
    assert_eq!(proj_regions[0].end_line, 28);
    assert!(proj_regions[0].preview.chars().count() <= 80);

    // 2. 斯托克斯公式的基本关系.md -> partial: learned intro + `%% 待学习 ... %%` (lines 13..=19).
    let stokes_path = knowledge_dir.join("斯托克斯公式的基本关系.md");
    let stokes_content = fs::read_to_string(&stokes_path).expect("read 斯托克斯公式.md");
    let (stokes_total, stokes_learned, stokes_unlearned, stokes_regions) =
        scan_unlearned_regions(&stokes_content);
    assert_eq!(stokes_total, stokes_learned + stokes_unlearned);
    assert!(stokes_learned >= 40);
    assert!(stokes_unlearned > 50);
    assert_eq!(stokes_regions.len(), 1);
    assert_eq!(stokes_regions[0].marker, "待学习");
    assert_eq!(stokes_regions[0].start_line, 13);
    assert_eq!(stokes_regions[0].end_line, 19);

    // 3. 激活函数.md (`%% col-start:... %%`) must have 0 unlearned regions!
    let act_path = knowledge_dir.join("激活函数.md");
    let act_content = fs::read_to_string(&act_path).expect("read 激活函数.md");
    let (act_total, act_learned, act_unlearned, act_regions) = scan_unlearned_regions(&act_content);
    assert_eq!(act_total, act_learned);
    assert_eq!(act_unlearned, 0);
    assert!(act_regions.is_empty());
    assert!(act_learned > 200);

    // 4. Full read-only scan over all root Markdown files in the reference knowledge directory.
    let mut notes = Vec::new();
    for entry in fs::read_dir(knowledge_dir).expect("read_dir knowledge") {
        let entry = entry.expect("dir entry");
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("md") {
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .expect("utf8 filename");
            let title = file_name.strip_suffix(".md").unwrap_or(file_name);
            let content = fs::read_to_string(&path).expect("read knowledge note");
            notes.push(KnowledgeNoteInput {
                path: format!("knowledge/{file_name}"),
                title: title.to_string(),
                tags: Vec::new(),
                human_reviewed: None,
                mtime_ms: 0,
                content,
            });
        }
    }

    let summary = compute_knowledge_coverage(&notes, &[], &[], &[]);
    assert!(summary.total_notes >= 3);
    assert!(summary.overall_learned_ratio > 0.0 && summary.overall_learned_ratio <= 1.0);

    let unlearned_entries: Vec<_> = summary
        .entries
        .iter()
        .filter(|e| !e.unlearned_regions.is_empty())
        .collect();
    println!(
        "[real-vault coverage] total_notes={}, fully_learned={}, partial={}, unlearned_marked={}, overall_learned_ratio={:.4}",
        summary.total_notes,
        summary.fully_learned_notes,
        summary.partially_learned_notes,
        unlearned_entries.len(),
        summary.overall_learned_ratio
    );
    for e in &unlearned_entries {
        println!(
            "  - {} status={} learned={} unlearned={} regions={}",
            e.path,
            e.coverage_status,
            e.learned_chars,
            e.unlearned_chars,
            e.unlearned_regions.len()
        );
    }

    let proj_entry = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/空间直线在平面上的正交投影.md")
        .expect("proj entry");
    assert_eq!(proj_entry.coverage_status, "unlearned");

    let stokes_entry = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/斯托克斯公式的基本关系.md")
        .expect("stokes entry");
    assert_eq!(stokes_entry.coverage_status, "partial");

    let act_entry = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/激活函数.md")
        .expect("act entry");
    assert_eq!(act_entry.unlearned_chars, 0);
    assert!(act_entry.unlearned_regions.is_empty());

    // Casual comments in 集成学习.md and 机器学习模型评估指标.md must not be flagged either.
    for non_unlearned in [
        "knowledge/集成学习.md",
        "knowledge/机器学习模型评估指标.md",
        "knowledge/数据探索与预处理.md",
    ] {
        if let Some(entry) = summary.entries.iter().find(|e| e.path == non_unlearned) {
            assert_eq!(
                entry.unlearned_chars, 0,
                "unexpected unlearned chars in {non_unlearned}"
            );
            assert!(
                entry.unlearned_regions.is_empty(),
                "unexpected unlearned regions in {non_unlearned}"
            );
        }
    }
}

#[test]
fn scan_unlearned_regions_handles_compact_multiline_unclosed_and_normal_block_comments() {
    let md = "\
%%
普通多行注释（例如 Excalidraw 或说明），不应标记
%%
已学正文。
%%待学习：紧凑单行标记%%
%%
待学习
标题在第二行的未学块
%%
%% 未学
尾部未闭合的未学块内容";

    let (total, learned, unlearned, regions) = scan_unlearned_regions(md);
    assert_eq!(total, learned + unlearned);
    assert_eq!(learned, "已学正文。".chars().count());
    assert_eq!(regions.len(), 3);

    assert_eq!(regions[0].start_line, 5);
    assert_eq!(regions[0].end_line, 5);
    assert_eq!(regions[0].marker, "待学习");
    assert_eq!(regions[0].preview, "紧凑单行标记");

    assert_eq!(regions[1].start_line, 6);
    assert_eq!(regions[1].end_line, 9);
    assert_eq!(regions[1].marker, "待学习");
    assert_eq!(regions[1].preview, "标题在第二行的未学块");

    assert_eq!(regions[2].start_line, 10);
    assert_eq!(regions[2].end_line, 11);
    assert_eq!(regions[2].marker, "未学");
    assert_eq!(regions[2].preview, "尾部未闭合的未学块内容");
}

#[test]
fn coverage_handles_case_insensitive_links_retest_recovery_and_isolated_attempts() {
    let t1 = utc_ms(2026, 4, 10, 10, 0, 0);
    let t_edit = utc_ms(2026, 4, 11, 10, 0, 0);
    let t_repass = utc_ms(2026, 4, 12, 10, 0, 0);

    let notes = vec![
        KnowledgeNoteInput {
            path: "knowledge/Gradient Descent.md".to_string(),
            title: "Gradient Descent".to_string(),
            tags: vec!["ml".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t_edit,
            content: "Update parameters along negative gradient direction.".to_string(),
        },
        KnowledgeNoteInput {
            path: "knowledge/Backprop.md".to_string(),
            title: "Backprop".to_string(),
            tags: vec!["ml".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t1,
            content: "Apply chain rule backward through computation graph.".to_string(),
        },
        KnowledgeNoteInput {
            path: "knowledge/CardStale.md".to_string(),
            title: "CardStale".to_string(),
            tags: vec!["ml".to_string()],
            human_reviewed: Some(true),
            mtime_ms: t_edit,
            content: "Updated note after last card review.".to_string(),
        },
    ];

    // Combined check file links to BOTH Gradient Descent and Backprop.
    let check_links = vec![(
        "check/ml-check.md".to_string(),
        vec![
            "[[GRADIENT DESCENT#Formula|GD]]".to_string(),
            "[[backprop]]".to_string(),
        ],
    )];

    // Card on CardStale was reviewed at t1, before note edit at t_edit -> stale_after_edit!
    let cards = vec![make_card(
        "check/card-stale.md::^c1::0",
        "check/card-stale.md",
        vec!["cardstale"],
        "scheduled",
        3,
        Some(t1),
    )];

    // Independent attempt on check/ml-check.md ONLY lists Gradient Descent, and passed again at t_repass > t_edit!
    let attempts = vec![LearningAttemptRecord {
        id: "attempt-gd".to_string(),
        source_path: "check/ml-check.md".to_string(),
        card_id: None,
        knowledge_paths: vec!["gradient descent".to_string()],
        problem_prompt: "Derive SGD update".to_string(),
        stuck_step: None,
        source_page: None,
        source_line: None,
        original_attempt: "stuck".to_string(),
        hints: Vec::new(),
        correction: None,
        independent_pass: true,
        retry_due_date: None,
        retry_history: vec![mw_core::RetryEntry {
            id: "attempt-gd-retry-1".to_string(),
            timestamp_ms: t_repass,
            attempt_text: "w <- w - lr * grad".to_string(),
            used_hints: false,
            passed: true,
            reflection: None,
        }],
        created_at_ms: t1,
        updated_at_ms: t_repass,
    }];

    let summary = compute_knowledge_coverage(&notes, &cards, &attempts, &check_links);
    let gd = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/Gradient Descent.md")
        .expect("gd");
    assert_eq!(gd.coverage_status, "verified");
    assert!(!gd.stale_after_edit);
    assert_eq!(gd.independent_passes, 1);
    assert_eq!(gd.linked_check_files, vec!["check/ml-check.md".to_string()]);

    // Backprop shares check/ml-check.md, but attempt only covered Gradient Descent -> stays untested!
    let bp = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/Backprop.md")
        .expect("bp");
    assert_eq!(bp.coverage_status, "untested");
    assert_eq!(bp.independent_attempts, 0);
    assert_eq!(bp.independent_passes, 0);
    assert_eq!(bp.linked_check_files, vec!["check/ml-check.md".to_string()]);

    // CardStale edited after last card review -> needs_retest!
    let cs = summary
        .entries
        .iter()
        .find(|e| e.path == "knowledge/CardStale.md")
        .expect("cs");
    assert_eq!(cs.coverage_status, "needs_retest");
    assert!(cs.stale_after_edit);
}

#[test]
fn list_attempts_sorts_by_updated_desc_and_migrate_handles_folder_and_noop() {
    let dir = TempDir::new().expect("tempdir");
    let mut store = LearningLedgerStore::open(dir.path()).expect("open");

    let t1 = utc_ms(2026, 4, 10, 8, 0, 0);
    let t2 = utc_ms(2026, 4, 10, 9, 0, 0);
    let t3 = utc_ms(2026, 4, 10, 10, 0, 0);

    let a1 = store
        .create_attempt(sample_create_input("check/sub/q1.md", "first"), t1)
        .expect("a1");
    let a2 = store
        .create_attempt(sample_create_input("check/sub/q2.md", "second"), t2)
        .expect("a2");

    // Touch a1 at t3 so it becomes most recently updated.
    store
        .update_correction(&a1.id, "updated correction".to_string(), t3)
        .expect("touch a1");

    let all = store.list_attempts(None);
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id, a1.id);
    assert_eq!(all[1].id, a2.id);

    // No-op rename returns 0.
    assert_eq!(
        store
            .migrate_path("check/sub/q1.md", "check/sub/q1.md")
            .expect("noop"),
        0
    );

    // Folder rename updates both records under check/sub/.
    assert_eq!(
        store
            .migrate_path("check/sub", "check/calculus")
            .expect("folder migrate"),
        2
    );
    assert_eq!(
        store.get_attempt(&a1.id).expect("a1").source_path,
        "check/calculus/q1.md"
    );
    assert_eq!(
        store.get_attempt(&a2.id).expect("a2").source_path,
        "check/calculus/q2.md"
    );
}
