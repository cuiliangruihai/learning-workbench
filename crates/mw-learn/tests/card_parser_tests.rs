mod support;

use mw_core::{Fsrs7ScheduleSnapshot, ParsedFlashcard, ReviewSessionSettings};
use mw_learn::card_parser::{
    attach_schedule, build_deck_tree, build_review_queue, extract_knowledge_links_from_frontmatter,
    parse_markdown_cards, CardOrder, CardParserConfig,
};
use std::fs;

fn make_schedule(card_id: &str, state: u8, due_at_ms: i64) -> Fsrs7ScheduleSnapshot {
    Fsrs7ScheduleSnapshot {
        card_id: card_id.to_string(),
        due_at_ms,
        due_iso: "2026-12-25T00:00:00.000Z".to_string(),
        scheduled_days: 1.0,
        stability: 3.0,
        stability_fast: 2.0,
        difficulty: 5.0,
        state,
        reps: 1,
        lapses: 0,
        learning_step: 0,
        last_review_at_ms: Some(due_at_ms - 60_000),
        last_review_iso: Some("2026-12-24T23:59:00.000Z".to_string()),
        retrievability: Some(0.9),
        algorithm: "fsrs7".to_string(),
    }
}

#[test]
fn default_config_matches_obsidian_sr_settings() {
    let cfg = CardParserConfig::default();
    assert_eq!(cfg.flashcard_tags, vec!["#flashcards"]);
    assert!(cfg.flashcard_tags_to_ignore.is_empty());
    assert_eq!(cfg.single_line_separator, "::");
    assert_eq!(cfg.single_line_reversed_separator, ":::");
    assert_eq!(cfg.multiline_separator, "?");
    assert_eq!(cfg.multiline_reversed_separator, "??");
    assert!(cfg.convert_highlights_to_clozes);
    assert!(!cfg.convert_bold_to_clozes);
    assert!(!cfg.convert_curly_to_clozes);
}

#[test]
fn single_line_and_reversed_cards_with_block_ids_and_audio() {
    let md = "\
#flashcards/english

# Phonetics
## Vowels

/i:/::![[assets/phonetic/phonetic-1.mp3]] long i ^sr-id-abc_123
apple:::苹果 ^sr-id-rev-01
cat::猫
^sr-id-nextline_9
";

    let cards = parse_markdown_cards("check/phonetics.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 4);

    // Card 0: single-line with inline block ID and audio embed
    let c0 = &cards[0];
    assert_eq!(c0.card_type, "single");
    assert_eq!(c0.deck_path, "#flashcards/english");
    assert_eq!(c0.context, "phonetics > Phonetics > Vowels");
    assert_eq!(c0.front, "/i:/");
    assert_eq!(c0.back, "![[assets/phonetic/phonetic-1.mp3]] long i");
    assert_eq!(c0.block_id.as_deref(), Some("^sr-id-abc_123"));
    assert_eq!(c0.id, "check/phonetics.md::^sr-id-abc_123::0");
    assert_eq!(c0.card_index_in_question, 0);
    assert_eq!(c0.start_line, 6);
    assert_eq!(c0.separator_line, 6);
    assert_eq!(c0.end_line, 6);
    assert_eq!(c0.audio_embeds, vec!["assets/phonetic/phonetic-1.mp3"]);
    assert_eq!(c0.status, "new");

    // Cards 1 & 2: single-line reversed siblings with block ID stripped from both sides
    let c1 = &cards[1];
    let c2 = &cards[2];
    assert_eq!(c1.card_type, "single-reversed");
    assert_eq!(c2.card_type, "single-reversed");
    assert_eq!(c1.front, "apple");
    assert_eq!(c1.back, "苹果");
    assert_eq!(c1.card_index_in_question, 0);
    assert_eq!(c1.id, "check/phonetics.md::^sr-id-rev-01::0");

    assert_eq!(c2.front, "苹果");
    assert_eq!(c2.back, "apple");
    assert_eq!(c2.card_index_in_question, 1);
    assert_eq!(c2.id, "check/phonetics.md::^sr-id-rev-01::1");
    assert_eq!(c2.block_id.as_deref(), Some("^sr-id-rev-01"));

    // Card 3: single-line with block ID on trailing separate line
    let c3 = &cards[3];
    assert_eq!(c3.front, "cat");
    assert_eq!(c3.back, "猫");
    assert_eq!(c3.block_id.as_deref(), Some("^sr-id-nextline_9"));
    assert_eq!(c3.start_line, 8);
    assert_eq!(c3.separator_line, 8);
    assert_eq!(c3.end_line, 9);
}

#[test]
fn multiline_and_multiline_reversed_with_blockquotes_and_code() {
    let md = "\
#flashcards/dev

## Choice

Which framework is declarative UI?
A. ArkTS
B. ArkUI
?
B
> Explanation line 1.
> Explanation line 2.

What does this print?
```ts
const x = 1 + 2;
console.log(x);
```
?
```text
3
```
> Printed directly.

Term A
??
Definition A
^sr-id-multiRev42
";

    let cards = parse_markdown_cards("check/dev.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 4);

    // Card 0: multi-line with blockquote explanation attached
    assert_eq!(cards[0].card_type, "multi");
    assert_eq!(cards[0].context, "dev > Choice");
    assert_eq!(
        cards[0].front,
        "Which framework is declarative UI?\nA. ArkTS\nB. ArkUI"
    );
    assert_eq!(
        cards[0].back,
        "B\n> Explanation line 1.\n> Explanation line 2."
    );
    assert_eq!(cards[0].start_line, 5);
    assert_eq!(cards[0].separator_line, 8);
    assert_eq!(cards[0].end_line, 11);
    assert_eq!(cards[0].block_id, None);
    assert_eq!(cards[0].id, "check/dev.md::L5::0");

    // Card 1: multi-line with fenced code blocks in both question and answer
    assert_eq!(cards[1].card_type, "multi");
    assert!(cards[1].front.contains("```ts\nconst x = 1 + 2;"));
    assert!(cards[1].back.contains("```text\n3\n```"));
    assert!(cards[1].back.contains("> Printed directly."));

    // Cards 2 & 3: multi-line reversed with separate trailing block ID
    assert_eq!(cards[2].card_type, "multi-reversed");
    assert_eq!(cards[2].front, "Term A");
    assert_eq!(cards[2].back, "Definition A");
    assert_eq!(cards[2].card_index_in_question, 0);
    assert_eq!(cards[2].block_id.as_deref(), Some("^sr-id-multiRev42"));
    assert_eq!(cards[2].id, "check/dev.md::^sr-id-multiRev42::0");

    assert_eq!(cards[3].card_type, "multi-reversed");
    assert_eq!(cards[3].front, "Definition A");
    assert_eq!(cards[3].back, "Term A");
    assert_eq!(cards[3].card_index_in_question, 1);
    assert_eq!(cards[3].block_id.as_deref(), Some("^sr-id-multiRev42"));
    assert_eq!(cards[3].id, "check/dev.md::^sr-id-multiRev42::1");
}

#[test]
fn cloze_cards_support_unnumbered_numbered_hints_and_bold_curly_options() {
    let md = "\
#flashcards/cs

==1;;TCP== is reliable, ==2;;UDP;;fast protocol== is connectionless, and ==1;;TCP== uses a 3-way handshake. ^sr-id-net1

Simple ==alpha== and ==beta;;second letter== with ==$E=mc^2$==.
";
    let cards = parse_markdown_cards("check/net.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 5);

    // Group 1 masks both TCP occurrences together
    assert_eq!(cards[0].card_type, "cloze");
    assert_eq!(cards[0].card_index_in_question, 0);
    assert_eq!(cards[0].block_id.as_deref(), Some("^sr-id-net1"));
    assert_eq!(cards[0].id, "check/net.md::^sr-id-net1::0");
    assert_eq!(
        cards[0].front,
        "[...] is reliable, UDP is connectionless, and [...] uses a 3-way handshake."
    );
    assert_eq!(
        cards[0].back,
        "==TCP== is reliable, UDP is connectionless, and ==TCP== uses a 3-way handshake."
    );

    // Group 2 masks UDP with hint
    assert_eq!(cards[1].card_type, "cloze");
    assert_eq!(cards[1].card_index_in_question, 1);
    assert_eq!(cards[1].id, "check/net.md::^sr-id-net1::1");
    assert_eq!(
        cards[1].front,
        "TCP is reliable, [fast protocol] is connectionless, and TCP uses a 3-way handshake."
    );
    assert_eq!(
        cards[1].back,
        "TCP is reliable, ==UDP== is connectionless, and TCP uses a 3-way handshake."
    );

    // Unnumbered clozes each emit 1 card
    assert_eq!(cards[2].front, "Simple [...] and beta with $E=mc^2$.");
    assert_eq!(cards[2].back, "Simple ==alpha== and beta with $E=mc^2$.");
    assert_eq!(
        cards[3].front,
        "Simple alpha and [second letter] with $E=mc^2$."
    );
    assert_eq!(cards[3].back, "Simple alpha and ==beta== with $E=mc^2$.");
    assert_eq!(cards[4].front, "Simple alpha and beta with [...].");
    assert_eq!(cards[4].back, "Simple alpha and beta with ==$E=mc^2$==.");

    // Bold and curly clozes disabled by default, enabled when configured
    let extra_md = "#flashcards/extra\n\nUse **stack** and {{1;;heap;;dynamic}}.\n";
    assert!(
        parse_markdown_cards("check/extra.md", extra_md, &CardParserConfig::default()).is_empty()
    );

    let cfg = CardParserConfig {
        convert_bold_to_clozes: true,
        convert_curly_to_clozes: true,
        ..CardParserConfig::default()
    };
    let extra_cards = parse_markdown_cards("check/extra.md", extra_md, &cfg);
    assert_eq!(extra_cards.len(), 2);
    assert_eq!(extra_cards[0].front, "Use [...] and heap.");
    assert_eq!(extra_cards[0].back, "Use ==stack== and heap.");
    assert_eq!(extra_cards[1].front, "Use stack and [dynamic].");
    assert_eq!(extra_cards[1].back, "Use stack and ==heap==.");
}

#[test]
fn skips_code_math_comments_wikilinks_and_escaped_separators() {
    let md = "\
---
tags:
  - flashcards/tricky
---

```rust
let x = std::vec::Vec::new();
?
let y = a == b == c;
# Fake Heading
```

~~~python
foo::bar
~~~

$$
f(x) :: g(x)
?
h(x)
$$

<!--
hidden::card
-->

%%
obsidian_hidden::card
%%

Inline %% hidden::sep %% and <!-- also::hidden --> text.

Use `std::fmt` and $a::b$ and [[Note::Title]] and \\:: here::Real answer with \\:: kept!

Not a cloze: `==code==` and $a == b == c$ and === and \\==escaped==.
";

    let cards = parse_markdown_cards("check/tricky.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].card_type, "single");
    assert_eq!(
        cards[0].front,
        "Use `std::fmt` and $a::b$ and [[Note::Title]] and :: here"
    );
    assert_eq!(cards[0].back, "Real answer with :: kept!");
    assert_eq!(cards[0].context, "tricky");
}

#[test]
fn frontmatter_knowledge_links_tags_ignore_and_multi_deck_switching() {
    let md = "\u{feff}---\r\n\
tags: [flashcards/base, \"#study\"]\r\n\
knowledge:\r\n\
  - \"[[极限与连续性]]\"\r\n\
  - \"[[变上限积分函数的求导|别名]]\"\r\n\
  - \"[[Web 用户登录与会话#1. 提交登录信息|密码验证]]\"\r\n\
---\r\n\
First::Card1\r\n\
\r\n\
#flashcards/sub/part2\r\n\
Second::Card2\r\n";

    let links = extract_knowledge_links_from_frontmatter(md);
    assert_eq!(
        links,
        vec!["极限与连续性", "变上限积分函数的求导", "Web 用户登录与会话",]
    );

    let cards = parse_markdown_cards("check/multi_deck.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].deck_path, "#flashcards/base");
    assert_eq!(cards[0].knowledge_links, links);
    assert_eq!(cards[1].deck_path, "#flashcards/sub/part2");
    assert_eq!(cards[1].knowledge_links, links);

    // Ignore tag blocks the whole note
    let cfg = CardParserConfig {
        flashcard_tags_to_ignore: vec!["#study".to_string()],
        ..CardParserConfig::default()
    };
    assert!(parse_markdown_cards("check/multi_deck.md", md, &cfg).is_empty());

    // Note without any flashcard tag produces zero cards
    let no_tag_md = "---\nknowledge:\n  - \"[[A]]\"\n---\nQ::A\n";
    assert!(
        parse_markdown_cards("check/none.md", no_tag_md, &CardParserConfig::default()).is_empty()
    );
}

#[test]
fn audio_embeds_filter_supported_extensions_and_deduplicate() {
    let md = "\
#flashcards/audio

Listen ![[clip.MP3|play]] and ![[diagram.png]]::Answer ![[voice.wav]] ![[note.m4a]] ![[sfx.ogg]] ![[clip.MP3]]
";
    let cards = parse_markdown_cards("check/audio.md", md, &CardParserConfig::default());
    assert_eq!(cards.len(), 1);
    assert_eq!(
        cards[0].audio_embeds,
        vec!["clip.MP3", "voice.wav", "note.m4a", "sfx.ogg"]
    );
}

#[test]
fn reversed_cards_list_front_audio_first_in_each_direction() {
    let cards = parse_markdown_cards(
        "check/audio.md",
        "#flashcards/audio\n\nA ![[a.mp3]]:::B ![[b.wav]] ^sr-id-pair",
        &CardParserConfig::default(),
    );
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].audio_embeds, ["a.mp3", "b.wav"]);
    assert_eq!(cards[1].audio_embeds, ["b.wav", "a.mp3"]);
    assert_eq!(cards[0].id, "check/audio.md::^sr-id-pair::0");
    assert_eq!(cards[1].id, "check/audio.md::^sr-id-pair::1");
}

#[test]
fn heading_stack_builds_and_unwinds_breadcrumbs() {
    let md = "\
#flashcards/h

Root::0

# H1
A::1

## H2A
B::2

### H3
C::3

## H2B
D::4

# H1Next
E::5
";
    let cards = parse_markdown_cards("check/headings.md", md, &CardParserConfig::default());
    let contexts: Vec<&str> = cards.iter().map(|c| c.context.as_str()).collect();
    assert_eq!(
        contexts,
        vec![
            "headings",
            "headings > H1",
            "headings > H1 > H2A",
            "headings > H1 > H2A > H3",
            "headings > H1 > H2B",
            "headings > H1Next",
        ]
    );
}

#[test]
fn attach_schedule_computes_exact_statuses() {
    let now_ms: i64 = 1_700_000_000_000;
    let twenty_min_ms: i64 = 20 * 60 * 1000;

    let mut card = parse_markdown_cards(
        "check/s.md",
        "#flashcards/s\n\nQ::A\n",
        &CardParserConfig::default(),
    )
    .remove(0);

    let card_id = card.id.clone();

    attach_schedule(&mut card, None, now_ms);
    assert_eq!(card.status, "new");

    attach_schedule(&mut card, Some(make_schedule(&card_id, 0, now_ms)), now_ms);
    assert_eq!(card.status, "new");

    // State 1 (Learning) overdue
    attach_schedule(
        &mut card,
        Some(make_schedule(&card_id, 1, now_ms - 1_000)),
        now_ms,
    );
    assert_eq!(card.status, "learning");

    // State 3 (Relearning) due within 20 min intra-session window
    attach_schedule(
        &mut card,
        Some(make_schedule(&card_id, 3, now_ms + twenty_min_ms)),
        now_ms,
    );
    assert_eq!(card.status, "learning");

    // State 1 due beyond 20 min window -> scheduled
    attach_schedule(
        &mut card,
        Some(make_schedule(&card_id, 1, now_ms + twenty_min_ms + 1)),
        now_ms,
    );
    assert_eq!(card.status, "scheduled");

    // State 2 (Review) due now -> due
    attach_schedule(&mut card, Some(make_schedule(&card_id, 2, now_ms)), now_ms);
    assert_eq!(card.status, "due");

    // State 2 (Review) in future -> scheduled
    attach_schedule(
        &mut card,
        Some(make_schedule(&card_id, 2, now_ms + 1)),
        now_ms,
    );
    assert_eq!(card.status, "scheduled");
}

#[test]
fn deck_tree_rolls_up_counts_and_sorts_deterministically() {
    let now_ms: i64 = 1_700_000_000_000;
    let mut cards = Vec::new();

    let mut c_root = make_dummy_card("root-1", "#flashcards");
    attach_schedule(
        &mut c_root,
        Some(make_schedule("root-1", 2, now_ms - 10)),
        now_ms,
    );
    cards.push(c_root); // due

    let mut c_h1_a = make_dummy_card("h1-1", "#flashcards/移动终端开发/01-初识鸿蒙");
    attach_schedule(&mut c_h1_a, None, now_ms);
    cards.push(c_h1_a); // new

    let mut c_h1_b = make_dummy_card("h1-2", "#flashcards/移动终端开发/01-初识鸿蒙");
    attach_schedule(
        &mut c_h1_b,
        Some(make_schedule("h1-2", 1, now_ms + 60_000)),
        now_ms,
    );
    cards.push(c_h1_b); // learning

    let mut c_h2 = make_dummy_card("h2-1", "#flashcards/移动终端开发/02-ArkTS上");
    attach_schedule(
        &mut c_h2,
        Some(make_schedule("h2-1", 2, now_ms + 86_400_000)),
        now_ms,
    );
    cards.push(c_h2); // scheduled

    let mut c_en = make_dummy_card("en-1", "#flashcards/英语音标");
    attach_schedule(
        &mut c_en,
        Some(make_schedule("en-1", 2, now_ms - 5)),
        now_ms,
    );
    cards.push(c_en); // due

    let tree = build_deck_tree(&cards);
    assert_eq!(tree.len(), 1);

    let root = &tree[0];
    assert_eq!(root.path, "#flashcards");
    assert_eq!(root.name, "flashcards");
    assert_eq!(root.depth, 0);
    assert_eq!(root.total_count, 5);
    assert_eq!(root.due_count, 2);
    assert_eq!(root.new_count, 1);
    assert_eq!(root.learning_count, 1);
    assert_eq!(root.children.len(), 2);

    // Deterministic path order
    assert_eq!(root.children[0].path, "#flashcards/移动终端开发");
    assert_eq!(root.children[0].depth, 1);
    assert_eq!(root.children[0].total_count, 3);
    assert_eq!(root.children[0].due_count, 0);
    assert_eq!(root.children[0].new_count, 1);
    assert_eq!(root.children[0].learning_count, 1);
    assert_eq!(root.children[0].children.len(), 2);
    assert_eq!(
        root.children[0].children[0].path,
        "#flashcards/移动终端开发/01-初识鸿蒙"
    );
    assert_eq!(root.children[0].children[0].depth, 2);
    assert_eq!(root.children[0].children[0].total_count, 2);
    assert_eq!(
        root.children[0].children[1].path,
        "#flashcards/移动终端开发/02-ArkTS上"
    );
    assert_eq!(root.children[0].children[1].total_count, 1);

    assert_eq!(root.children[1].path, "#flashcards/英语音标");
    assert_eq!(root.children[1].due_count, 1);
    assert_eq!(root.children[1].total_count, 1);
}

#[test]
fn review_queue_filtering_ordering_random_determinism_and_cram() {
    let now_ms: i64 = 1_700_000_000_000;
    let mut cards = Vec::new();

    for i in 0..4 {
        let mut c = make_dummy_card(&format!("new-{i}"), "#flashcards/math/calc");
        attach_schedule(&mut c, None, now_ms);
        cards.push(c);
    }
    for i in 0..4 {
        let id = format!("due-{i}");
        let mut c = make_dummy_card(&id, "#flashcards/math/calc");
        attach_schedule(&mut c, Some(make_schedule(&id, 2, now_ms - 10_000)), now_ms);
        cards.push(c);
    }
    for i in 0..2 {
        let id = format!("learn-{i}");
        let mut c = make_dummy_card(&id, "#flashcards/math/alg");
        attach_schedule(&mut c, Some(make_schedule(&id, 1, now_ms + 30_000)), now_ms);
        cards.push(c);
    }
    let mut sched = make_dummy_card("sched-0", "#flashcards/math/calc");
    attach_schedule(
        &mut sched,
        Some(make_schedule("sched-0", 2, now_ms + 86_400_000)),
        now_ms,
    );
    cards.push(sched);

    // Unrelated deck + prefix-collision deck
    let other1 = make_dummy_card("other-1", "#flashcards/mathematics");
    let other2 = make_dummy_card("other-2", "#flashcards/english");
    cards.push(other1);
    cards.push(other2);

    // Prefix filter `#flashcards/math` excludes `#flashcards/mathematics` and `#flashcards/english`
    let q_seq = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        false,
        CardOrder::DueFirstSequential,
        42,
        ReviewSessionSettings::default(),
    );
    assert_eq!(q_seq.deck_path, "#flashcards/math");
    assert!(!q_seq.cram);
    assert_eq!(q_seq.learning_count, 2);
    assert_eq!(q_seq.due_count, 4);
    assert_eq!(q_seq.new_count, 4);
    assert_eq!(q_seq.cards.len(), 10);
    let ids_seq: Vec<&str> = q_seq.cards.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        ids_seq,
        vec![
            "learn-0", "learn-1", "due-0", "due-1", "due-2", "due-3", "new-0", "new-1", "new-2",
            "new-3"
        ]
    );

    // NewFirstSequential puts new before learning & due
    let q_new = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        false,
        CardOrder::NewFirstSequential,
        42,
        ReviewSessionSettings::default(),
    );
    let ids_new: Vec<&str> = q_new.cards.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        ids_new,
        vec![
            "new-0", "new-1", "new-2", "new-3", "learn-0", "learn-1", "due-0", "due-1", "due-2",
            "due-3"
        ]
    );

    // DueFirstRandom is deterministic for the same seed and keeps learning/due before new
    let q_rand_a = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        false,
        CardOrder::DueFirstRandom,
        12345,
        ReviewSessionSettings::default(),
    );
    let q_rand_b = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        false,
        CardOrder::DueFirstRandom,
        12345,
        ReviewSessionSettings::default(),
    );
    let q_rand_c = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        false,
        CardOrder::DueFirstRandom,
        99999,
        ReviewSessionSettings::default(),
    );
    assert_eq!(q_rand_a.cards, q_rand_b.cards);
    assert_ne!(q_rand_a.cards, q_rand_c.cards);
    assert!(q_rand_a.cards[..2].iter().all(|c| c.status == "learning"));
    assert!(q_rand_a.cards[2..6].iter().all(|c| c.status == "due"));
    assert!(q_rand_a.cards[6..].iter().all(|c| c.status == "new"));

    // Cram includes scheduled cards too
    let q_cram = build_review_queue(
        &cards,
        Some("#flashcards/math"),
        true,
        CardOrder::DueFirstSequential,
        1,
        ReviewSessionSettings::default(),
    );
    assert!(q_cram.cram);
    assert_eq!(q_cram.cards.len(), 11);
    assert!(q_cram.cards.iter().any(|c| c.id == "sched-0"));

    // None and "#flashcards" include all decks (excluding scheduled when !cram)
    let q_all_none = build_review_queue(
        &cards,
        None,
        false,
        CardOrder::DueFirstSequential,
        1,
        ReviewSessionSettings::default(),
    );
    let q_all_root = build_review_queue(
        &cards,
        Some("#flashcards"),
        false,
        CardOrder::DueFirstSequential,
        1,
        ReviewSessionSettings::default(),
    );
    assert_eq!(q_all_none.cards.len(), 12);
    assert_eq!(q_all_root.cards.len(), 12);
}

#[test]
#[ignore = "requires WORKBENCH_TEST_VAULT with the reference corpus"]
fn real_vault_check_directory_smoke_test() {
    let check_dir = support::real_vault().join("check");

    let cfg = CardParserConfig::default();
    let mut all_cards: Vec<ParsedFlashcard> = Vec::new();
    let mut per_file_counts: std::collections::BTreeMap<String, usize> =
        std::collections::BTreeMap::new();

    let entries = fs::read_dir(&check_dir).expect("read_dir check/");
    let mut paths: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    paths.sort();

    for path in &paths {
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .expect("utf-8 filename");
        let note_path = format!("check/{file_name}");
        let content = fs::read_to_string(path).expect("read markdown file");
        let cards = parse_markdown_cards(&note_path, &content, &cfg);
        per_file_counts.insert(file_name.to_string(), cards.len());
        all_cards.extend(cards);
    }

    // 1. 英语音标双向复习卡.md — 48 phonetic cards, all with audio_embeds and ^sr-id- block IDs
    let phonetic_path = check_dir.join("英语音标双向复习卡.md");
    let phonetic_md = fs::read_to_string(&phonetic_path).expect("read phonetic deck");
    let phonetic_cards = parse_markdown_cards("check/英语音标双向复习卡.md", &phonetic_md, &cfg);
    assert_eq!(phonetic_cards.len(), 48);
    assert_eq!(phonetic_cards[0].deck_path, "#flashcards/英语音标");
    assert_eq!(
        phonetic_cards[0].context,
        "英语音标双向复习卡 > 英语音标卡 > 长元音"
    );
    assert_eq!(phonetic_cards[0].front, "/i:/");
    assert_eq!(
        phonetic_cards[0].block_id.as_deref(),
        Some("^sr-id-fKwVqrSrXt7A5fttHxP5Qb")
    );
    for (idx, card) in phonetic_cards.iter().enumerate() {
        assert_eq!(card.card_type, "single");
        assert!(
            card.block_id
                .as_deref()
                .is_some_and(|b| b.starts_with("^sr-id-")),
            "card {idx} missing ^sr-id- block_id"
        );
        assert!(
            !card.back.contains("^sr-id-"),
            "card {idx} did not strip ^sr-id- from back: {}",
            card.back
        );
        assert_eq!(
            card.audio_embeds,
            vec![format!("assets/phonetic/phonetic-{}.mp3", idx + 1)]
        );
    }

    // 2. 鸿蒙第1章｜初识鸿蒙.md — 20 cards (5 填空 + 5 判断 + 6 单选 + 4 简答)
    let hm1_path = check_dir.join("鸿蒙第1章｜初识鸿蒙.md");
    let hm1_md = fs::read_to_string(&hm1_path).expect("read harmony ch1");
    let hm1_cards = parse_markdown_cards("check/鸿蒙第1章｜初识鸿蒙.md", &hm1_md, &cfg);
    assert_eq!(hm1_cards.len(), 20);
    assert_eq!(
        hm1_cards[0].deck_path,
        "#flashcards/移动终端开发/01-初识鸿蒙"
    );
    assert!(hm1_cards[0]
        .knowledge_links
        .contains(&"库、框架、API 与 SDK".to_string()));
    let hm1_single = hm1_cards.iter().filter(|c| c.card_type == "single").count();
    let hm1_multi = hm1_cards.iter().filter(|c| c.card_type == "multi").count();
    assert_eq!(hm1_single, 10);
    assert_eq!(hm1_multi, 10);
    for card in hm1_cards.iter().filter(|c| c.card_type == "multi") {
        assert!(
            card.back.contains("\n> 提纲 "),
            "expected blockquote explanation in back for line {}: {}",
            card.start_line,
            card.back
        );
    }

    // 3. 解题路线识别｜三角函数极限.md — 2 LaTeX multi-line `?` cards
    let trig_path = check_dir.join("解题路线识别｜三角函数极限.md");
    let trig_md = fs::read_to_string(&trig_path).expect("read trig limits");
    let trig_cards = parse_markdown_cards("check/解题路线识别｜三角函数极限.md", &trig_md, &cfg);
    assert_eq!(trig_cards.len(), 2);
    assert_eq!(trig_cards[0].deck_path, "#flashcards/微积分");
    assert_eq!(trig_cards[0].card_type, "multi");
    assert_eq!(trig_cards[1].card_type, "multi");
    assert_eq!(
        trig_cards[0].knowledge_links,
        vec!["极限的运算", "极限与连续性"]
    );
    assert!(trig_cards[0].front.contains("\\cos x"));
    assert!(trig_cards[1].back.contains("双侧极限不存在"));

    // 4. 变上限积分函数求导检测.md — no #flashcards tag, but knowledge link extracted
    let int_path = check_dir.join("变上限积分函数求导检测.md");
    let int_md = fs::read_to_string(&int_path).expect("read integral check");
    assert!(parse_markdown_cards("check/变上限积分函数求导检测.md", &int_md, &cfg).is_empty());
    assert_eq!(
        extract_knowledge_links_from_frontmatter(&int_md),
        vec!["变上限积分函数的求导"]
    );

    // 5. Verify other real flashcard files & full deck tree rollup
    assert_eq!(per_file_counts.get("数据结构基本概念记忆卡.md"), Some(&5));
    assert_eq!(
        per_file_counts.get("登录会话的识别与失效检测.md"),
        Some(&31)
    );
    assert_eq!(
        per_file_counts.get("鸿蒙考前速记｜高频概念与掌握代码.md"),
        Some(&28)
    );
    for ch in [
        "鸿蒙第2章｜ArkTS（上）.md",
        "鸿蒙第3章｜ArkTS（下）.md",
        "鸿蒙第4章｜ArkUI（上）.md",
        "鸿蒙第5章｜ArkUI（下）.md",
        "鸿蒙第6章｜路由、组件导航与Tabs.md",
        "鸿蒙第7章｜生命周期、状态管理与数据保存.md",
        "鸿蒙第8章｜动画和网络请求.md",
        "鸿蒙第9章｜黑马云音乐项目实战.md",
    ] {
        assert_eq!(
            per_file_counts.get(ch),
            Some(&20),
            "unexpected card count for {ch}"
        );
    }

    // 48 + 2 + 5 + 31 + 28 + 9*20 = 294 cards across check/
    assert_eq!(all_cards.len(), 294);

    let tree = build_deck_tree(&all_cards);
    assert_eq!(tree.len(), 1);
    assert_eq!(tree[0].path, "#flashcards");
    assert_eq!(tree[0].total_count, all_cards.len());
    assert_eq!(tree[0].new_count, all_cards.len());
}

#[test]
fn edge_cases_unclosed_delimiters_bottom_tag_and_display_math_in_card() {
    // 1. Deck tag declared at bottom of file still activates cards above it
    let bottom_tag_md = "\
First::One

Second::Two

#flashcards/bottom
";
    let cards = parse_markdown_cards(
        "check/bottom.md",
        bottom_tag_md,
        &CardParserConfig::default(),
    );
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].deck_path, "#flashcards/bottom");
    assert_eq!(cards[1].deck_path, "#flashcards/bottom");

    // 2. Display math blocks inside a multi-line card stay intact in front and back
    let math_card_md = "\
#flashcards/calculus

Compute the integral:
$$
\\int_0^1 x^2\\,dx
$$
?
$$
\\frac{1}{3}
$$
";
    let math_cards = parse_markdown_cards(
        "check/math_block.md",
        math_card_md,
        &CardParserConfig::default(),
    );
    assert_eq!(math_cards.len(), 1);
    assert_eq!(math_cards[0].card_type, "multi");
    assert!(math_cards[0].front.contains("\\int_0^1 x^2\\,dx"));
    assert!(math_cards[0].back.contains("\\frac{1}{3}"));

    // 3. Single-line card containing `==highlight==` stays a single-line card (no duplicate cloze)
    //    and stray unclosed backtick/dollar does not swallow the separator.
    let tricky_inline_md = "\
#flashcards/misc

Price is $5 and stray ` tick::==important== value
";
    let tricky_cards = parse_markdown_cards(
        "check/misc.md",
        tricky_inline_md,
        &CardParserConfig::default(),
    );
    assert_eq!(tricky_cards.len(), 1);
    assert_eq!(tricky_cards[0].card_type, "single");
    assert_eq!(tricky_cards[0].front, "Price is $5 and stray ` tick");
    assert_eq!(tricky_cards[0].back, "==important== value");

    // 4. Empty input, unclosed frontmatter, empty deck tree, and empty queue with seed = 0
    assert!(parse_markdown_cards("check/empty.md", "", &CardParserConfig::default()).is_empty());
    assert!(parse_markdown_cards(
        "check/unclosed_fm.md",
        "---\ntags: [flashcards]\nQ::A\n",
        &CardParserConfig::default()
    )
    .is_empty());
    assert!(build_deck_tree(&[]).is_empty());
    let empty_q = build_review_queue(
        &[],
        None,
        false,
        CardOrder::DueFirstRandom,
        0,
        ReviewSessionSettings::default(),
    );
    assert_eq!(empty_q.deck_path, "#flashcards");
    assert!(empty_q.cards.is_empty());
    assert_eq!(empty_q.due_count, 0);
    assert_eq!(empty_q.new_count, 0);
    assert_eq!(empty_q.learning_count, 0);
}

fn make_dummy_card(id: &str, deck_path: &str) -> ParsedFlashcard {
    ParsedFlashcard {
        id: id.to_string(),
        note_path: "check/dummy.md".to_string(),
        block_id: None,
        card_index_in_question: 0,
        deck_path: deck_path.to_string(),
        card_type: "single".to_string(),
        context: "dummy".to_string(),
        front: format!("Q {id}"),
        back: format!("A {id}"),
        start_line: 1,
        end_line: 1,
        separator_line: 1,
        audio_embeds: Vec::new(),
        knowledge_links: Vec::new(),
        schedule: None,
        status: "new".to_string(),
    }
}
