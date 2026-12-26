//! Obsidian Spaced Repetition flashcard parser, deck tree builder, and review queue engine.

use mw_core::{
    DeckSummary, Fsrs7ScheduleSnapshot, ParsedFlashcard, ReviewQueueResponse, ReviewSessionSettings,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Intra-session learning window (20 minutes) during which learning/relearning cards
/// remain surfaced as `"learning"` in the active review queue.
const INTRA_SESSION_LEARNING_WINDOW_MS: i64 = 20 * 60 * 1000;

/// Parser configuration mirroring `obsidian-spaced-repetition/data.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardParserConfig {
    pub flashcard_tags: Vec<String>,
    pub flashcard_tags_to_ignore: Vec<String>,
    pub single_line_separator: String,
    pub single_line_reversed_separator: String,
    pub multiline_separator: String,
    pub multiline_reversed_separator: String,
    pub convert_highlights_to_clozes: bool,
    pub convert_bold_to_clozes: bool,
    pub convert_curly_to_clozes: bool,
}

impl Default for CardParserConfig {
    fn default() -> Self {
        Self {
            flashcard_tags: vec!["#flashcards".to_string()],
            flashcard_tags_to_ignore: Vec::new(),
            single_line_separator: "::".to_string(),
            single_line_reversed_separator: ":::".to_string(),
            multiline_separator: "?".to_string(),
            multiline_reversed_separator: "??".to_string(),
            convert_highlights_to_clozes: true,
            convert_bold_to_clozes: false,
            convert_curly_to_clozes: false,
        }
    }
}

/// Queue ordering strategies matching Obsidian Spaced Repetition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum CardOrder {
    #[default]
    DueFirstRandom,
    DueFirstSequential,
    NewFirstSequential,
}

/// Extract canonical note targets from the YAML frontmatter `knowledge:` property.
///
/// Examples:
/// - `- "[[极限与连续性]]"` -> `"极限与连续性"`
/// - `- "[[变上限积分函数的求导|别名]]"` -> `"变上限积分函数的求导"`
/// - `- "[[Web 用户登录与会话#1. 提交登录信息|密码验证]]"` -> `"Web 用户登录与会话"`
pub fn extract_knowledge_links_from_frontmatter(content: &str) -> Vec<String> {
    let lines = split_normalized_lines(content);
    parse_frontmatter(&lines).knowledge_links
}

/// Parse all Obsidian Spaced Repetition flashcards from a Markdown note.
pub fn parse_markdown_cards(
    note_path: &str,
    content: &str,
    config: &CardParserConfig,
) -> Vec<ParsedFlashcard> {
    let lines = split_normalized_lines(content);
    if lines.is_empty() {
        return Vec::new();
    }

    let fm = parse_frontmatter(&lines);
    let flashcard_tags: Vec<String> = config
        .flashcard_tags
        .iter()
        .filter_map(|t| normalize_tag(t))
        .collect();
    if flashcard_tags.is_empty() {
        return Vec::new();
    }
    let ignore_tags: Vec<String> = config
        .flashcard_tags_to_ignore
        .iter()
        .filter_map(|t| normalize_tag(t))
        .collect();

    let body_lines = classify_body_lines(&lines, fm.body_start_index, &flashcard_tags);

    // Check ignore tags across frontmatter + non-opaque body lines.
    if fm
        .tags
        .iter()
        .chain(body_lines.iter().flat_map(|bl| bl.tags.iter()))
        .any(|tag| matches_any_tag(tag, &ignore_tags))
    {
        return Vec::new();
    }

    // Determine primary flashcard deck tag (frontmatter first, then first matching body tag).
    let primary_deck = fm
        .tags
        .iter()
        .chain(body_lines.iter().flat_map(|bl| bl.tags.iter()))
        .find(|tag| matches_any_tag(tag, &flashcard_tags))
        .cloned();

    let Some(primary_deck) = primary_deck else {
        return Vec::new();
    };

    let note_title = note_title_from_path(note_path);
    let mut active_deck = primary_deck;
    let mut heading_stack: Vec<(u8, String)> = Vec::new();
    let mut current_block: Vec<&BodyLine<'_>> = Vec::new();
    let mut cards: Vec<ParsedFlashcard> = Vec::new();

    for bl in &body_lines {
        match &bl.kind {
            BodyLineKind::Blank | BodyLineKind::Comment => {
                if !current_block.is_empty() {
                    parse_block(
                        &current_block,
                        note_path,
                        &note_title,
                        &heading_stack,
                        &fm.knowledge_links,
                        &flashcard_tags,
                        &mut active_deck,
                        config,
                        &mut cards,
                    );
                    current_block.clear();
                }
            }
            BodyLineKind::Heading { level, text } => {
                if !current_block.is_empty() {
                    parse_block(
                        &current_block,
                        note_path,
                        &note_title,
                        &heading_stack,
                        &fm.knowledge_links,
                        &flashcard_tags,
                        &mut active_deck,
                        config,
                        &mut cards,
                    );
                    current_block.clear();
                }
                if let Some(deck) = bl.tags.iter().rev().find(|t| matches_any_tag(t, &flashcard_tags))
                {
                    active_deck = deck.clone();
                }
                while heading_stack
                    .last()
                    .is_some_and(|(existing_level, _)| *existing_level >= *level)
                {
                    heading_stack.pop();
                }
                heading_stack.push((*level, text.clone()));
            }
            BodyLineKind::StandaloneTags => {
                if !current_block.is_empty() {
                    parse_block(
                        &current_block,
                        note_path,
                        &note_title,
                        &heading_stack,
                        &fm.knowledge_links,
                        &flashcard_tags,
                        &mut active_deck,
                        config,
                        &mut cards,
                    );
                    current_block.clear();
                }
                if let Some(deck) = bl.tags.iter().rev().find(|t| matches_any_tag(t, &flashcard_tags))
                {
                    active_deck = deck.clone();
                }
            }
            BodyLineKind::Normal | BodyLineKind::Opaque => {
                current_block.push(bl);
            }
        }
    }

    if !current_block.is_empty() {
        parse_block(
            &current_block,
            note_path,
            &note_title,
            &heading_stack,
            &fm.knowledge_links,
            &flashcard_tags,
            &mut active_deck,
            config,
            &mut cards,
        );
    }

    cards
}

/// Attach an optional FSRS-7 schedule snapshot to a parsed flashcard and compute its review status.
pub fn attach_schedule(
    card: &mut ParsedFlashcard,
    schedule: Option<Fsrs7ScheduleSnapshot>,
    now_ms: i64,
) {
    card.status = match &schedule {
        None => "new".to_string(),
        Some(s) => match s.state {
            0 => "new".to_string(),
            1 | 3 => {
                if s.due_at_ms <= now_ms
                    || s.due_at_ms.saturating_sub(now_ms) <= INTRA_SESSION_LEARNING_WINDOW_MS
                {
                    "learning".to_string()
                } else {
                    "scheduled".to_string()
                }
            }
            2 => {
                if s.due_at_ms <= now_ms {
                    "due".to_string()
                } else {
                    "scheduled".to_string()
                }
            }
            _ => "scheduled".to_string(),
        },
    };
    card.schedule = schedule;
}

/// Build a deterministic hierarchical deck tree with rolled-up counts from parsed flashcards.
pub fn build_deck_tree(cards: &[ParsedFlashcard]) -> Vec<DeckSummary> {
    #[derive(Default)]
    struct DeckNode {
        path: String,
        name: String,
        depth: usize,
        direct_due: usize,
        direct_new: usize,
        direct_learning: usize,
        direct_total: usize,
        children: BTreeMap<String, DeckNode>,
    }

    impl DeckNode {
        fn into_summary(self) -> DeckSummary {
            let mut due_count = self.direct_due;
            let mut new_count = self.direct_new;
            let mut learning_count = self.direct_learning;
            let mut total_count = self.direct_total;

            let mut children = Vec::with_capacity(self.children.len());
            for (_, child) in self.children {
                let summary = child.into_summary();
                due_count += summary.due_count;
                new_count += summary.new_count;
                learning_count += summary.learning_count;
                total_count += summary.total_count;
                children.push(summary);
            }

            DeckSummary {
                path: self.path,
                name: self.name,
                depth: self.depth,
                due_count,
                new_count,
                learning_count,
                total_count,
                children,
            }
        }
    }

    let mut roots: BTreeMap<String, DeckNode> = BTreeMap::new();

    for card in cards {
        let normalized = normalize_deck_path(&card.deck_path);
        let segments: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
        if segments.is_empty() {
            continue;
        }

        let root_path = segments[0].to_string();
        let root_name = segments[0].trim_start_matches('#').to_string();
        let mut current = roots.entry(root_path.clone()).or_insert_with(|| DeckNode {
            path: root_path.clone(),
            name: root_name,
            depth: 0,
            ..DeckNode::default()
        });

        let mut prefix = root_path;
        for (idx, seg) in segments.iter().enumerate().skip(1) {
            prefix.push('/');
            prefix.push_str(seg);
            let child_path = prefix.clone();
            current = current
                .children
                .entry(child_path.clone())
                .or_insert_with(|| DeckNode {
                    path: child_path,
                    name: (*seg).to_string(),
                    depth: idx,
                    ..DeckNode::default()
                });
        }

        current.direct_total += 1;
        match card.status.as_str() {
            "due" => current.direct_due += 1,
            "new" => current.direct_new += 1,
            "learning" => current.direct_learning += 1,
            _ => {}
        }
    }

    roots.into_values().map(DeckNode::into_summary).collect()
}

/// Filter and order flashcards into a review session queue.
pub fn build_review_queue(
    cards: &[ParsedFlashcard],
    deck_filter: Option<&str>,
    cram: bool,
    order: CardOrder,
    seed: u64,
    settings: ReviewSessionSettings,
) -> ReviewQueueResponse {
    let normalized_filter = deck_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_deck_path);

    let deck_path = normalized_filter
        .clone()
        .unwrap_or_else(|| "#flashcards".to_string());

    let include_all_decks = match normalized_filter.as_deref() {
        None => true,
        Some(f) => f.eq_ignore_ascii_case("#flashcards"),
    };

    let mut learning: Vec<ParsedFlashcard> = Vec::new();
    let mut due: Vec<ParsedFlashcard> = Vec::new();
    let mut new_cards: Vec<ParsedFlashcard> = Vec::new();
    let mut scheduled: Vec<ParsedFlashcard> = Vec::new();

    for card in cards {
        if !include_all_decks {
            if let Some(ref filter) = normalized_filter {
                let card_deck = normalize_deck_path(&card.deck_path);
                if !tag_matches_prefix(&card_deck, filter) {
                    continue;
                }
            }
        }

        match card.status.as_str() {
            "learning" => learning.push(card.clone()),
            "due" => due.push(card.clone()),
            "new" => new_cards.push(card.clone()),
            _ => {
                if cram {
                    scheduled.push(card.clone());
                }
            }
        }
    }

    let learning_count = learning.len();
    let due_count = due.len();
    let new_count = new_cards.len();

    let mut rng = SplitMix64::new(seed);
    let mut queue =
        Vec::with_capacity(learning.len() + due.len() + new_cards.len() + scheduled.len());

    if cram {
        match order {
            CardOrder::DueFirstRandom => {
                queue.extend(learning);
                queue.extend(due);
                queue.extend(new_cards);
                queue.extend(scheduled);
                fisher_yates_shuffle(&mut queue, &mut rng);
            }
            CardOrder::DueFirstSequential => {
                queue.extend(learning);
                queue.extend(due);
                queue.extend(new_cards);
                queue.extend(scheduled);
            }
            CardOrder::NewFirstSequential => {
                queue.extend(new_cards);
                queue.extend(learning);
                queue.extend(due);
                queue.extend(scheduled);
            }
        }
    } else {
        match order {
            CardOrder::DueFirstRandom => {
                fisher_yates_shuffle(&mut learning, &mut rng);
                fisher_yates_shuffle(&mut due, &mut rng);
                fisher_yates_shuffle(&mut new_cards, &mut rng);
                queue.extend(learning);
                queue.extend(due);
                queue.extend(new_cards);
            }
            CardOrder::DueFirstSequential => {
                queue.extend(learning);
                queue.extend(due);
                queue.extend(new_cards);
            }
            CardOrder::NewFirstSequential => {
                queue.extend(new_cards);
                queue.extend(learning);
                queue.extend(due);
            }
        }
    }

    ReviewQueueResponse {
        deck_path,
        cram,
        due_count,
        new_count,
        learning_count,
        cards: queue,
        settings,
    }
}

// ============================================================================
// Frontmatter Parsing
// ============================================================================

struct FrontmatterData {
    body_start_index: usize,
    tags: Vec<String>,
    knowledge_links: Vec<String>,
}

fn split_normalized_lines(content: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = content
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    if let Some(first) = lines.first_mut() {
        if let Some(stripped) = first.strip_prefix('\u{feff}') {
            *first = stripped;
        }
    }
    // Avoid phantom trailing empty line when content ends with '\n'.
    if content.ends_with('\n') && lines.last() == Some(&"") {
        lines.pop();
    }
    lines
}

fn parse_frontmatter(lines: &[&str]) -> FrontmatterData {
    let mut data = FrontmatterData {
        body_start_index: 0,
        tags: Vec::new(),
        knowledge_links: Vec::new(),
    };

    if lines.first().map(|l| l.trim()) != Some("---") {
        return data;
    }

    let Some(end_idx) = lines
        .iter()
        .enumerate()
        .skip(1)
        .find_map(|(idx, line)| {
            let t = line.trim();
            if t == "---" || t == "..." {
                Some(idx)
            } else {
                None
            }
        })
    else {
        return data;
    };

    data.body_start_index = end_idx + 1;

    let mut i = 1;
    while i < end_idx {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || line.starts_with(' ')
            || line.starts_with('\t')
        {
            i += 1;
            continue;
        }

        let Some((raw_key, raw_rest)) = line.split_once(':') else {
            i += 1;
            continue;
        };

        let key = raw_key.trim().to_ascii_lowercase();
        let rest = raw_rest.trim();

        if key != "tags" && key != "tag" && key != "knowledge" {
            i += 1;
            continue;
        }

        let mut raw_items: Vec<(String, bool)> = Vec::new(); // (value, was_scalar_unquoted)

        if rest.is_empty() {
            let mut j = i + 1;
            while j < end_idx {
                let next = lines[j];
                let nt = next.trim();
                if nt.is_empty() || nt.starts_with('#') {
                    j += 1;
                    continue;
                }
                if let Some(item) = nt.strip_prefix('-') {
                    if item.is_empty() || item.starts_with(' ') || item.starts_with('\t') {
                        raw_items.push((item.trim().to_string(), false));
                        j += 1;
                        continue;
                    }
                }
                if next.starts_with(' ') || next.starts_with('\t') {
                    j += 1;
                    continue;
                }
                break;
            }
            i = j;
        } else {
            if rest.starts_with('[') && rest.ends_with(']') {
                let inner = &rest[1..rest.len() - 1];
                for part in split_yaml_flow_list(inner) {
                    if !part.is_empty() {
                        raw_items.push((part, false));
                    }
                }
            } else {
                let quoted = is_quoted_yaml_scalar(rest);
                raw_items.push((rest.to_string(), !quoted));
            }
            i += 1;
        }

        if key == "tags" || key == "tag" {
            for (item, is_unquoted_scalar) in raw_items {
                let unquoted = strip_yaml_quotes(&item);
                if is_unquoted_scalar {
                    for token in unquoted.split(|c: char| c.is_whitespace() || c == ',') {
                        if let Some(norm) = normalize_tag(token) {
                            push_unique(&mut data.tags, norm);
                        }
                    }
                } else if let Some(norm) = normalize_tag(unquoted) {
                    push_unique(&mut data.tags, norm);
                }
            }
        } else if key == "knowledge" {
            for (item, _) in raw_items {
                let unquoted = strip_yaml_quotes(&item).trim();
                if unquoted.is_empty() {
                    continue;
                }
                let extracted = extract_wikilink_targets(unquoted);
                if extracted.is_empty() {
                    push_unique(&mut data.knowledge_links, unquoted.to_string());
                } else {
                    for target in extracted {
                        push_unique(&mut data.knowledge_links, target);
                    }
                }
            }
        }
    }

    data
}

fn is_quoted_yaml_scalar(s: &str) -> bool {
    (s.len() >= 2 && s.starts_with('"') && s.ends_with('"'))
        || (s.len() >= 2 && s.starts_with('\'') && s.ends_with('\''))
}

fn strip_yaml_quotes(s: &str) -> &str {
    let t = s.trim();
    if is_quoted_yaml_scalar(t) {
        &t[1..t.len() - 1]
    } else {
        t
    }
}

fn split_yaml_flow_list(inner: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut bracket_depth: usize = 0;

    for ch in inner.chars() {
        match quote {
            Some(q) => {
                current.push(ch);
                if ch == q {
                    quote = None;
                }
            }
            None => match ch {
                '"' | '\'' => {
                    quote = Some(ch);
                    current.push(ch);
                }
                '[' => {
                    bracket_depth += 1;
                    current.push(ch);
                }
                ']' => {
                    bracket_depth = bracket_depth.saturating_sub(1);
                    current.push(ch);
                }
                ',' if bracket_depth == 0 => {
                    let trimmed = current.trim().to_string();
                    if !trimmed.is_empty() {
                        items.push(trimmed);
                    }
                    current.clear();
                }
                _ => current.push(ch),
            },
        }
    }
    let trimmed = current.trim().to_string();
    if !trimmed.is_empty() {
        items.push(trimmed);
    }
    items
}

fn extract_wikilink_targets(text: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut cursor = 0;
    while let Some(rel_open) = text[cursor..].find("[[") {
        let open = cursor + rel_open + 2;
        let Some(rel_close) = text[open..].find("]]") else {
            break;
        };
        let inner = &text[open..open + rel_close];
        let before_alias = inner.split('|').next().unwrap_or(inner);
        let before_heading = before_alias.split('#').next().unwrap_or(before_alias);
        let target = before_heading.trim();
        if !target.is_empty() {
            results.push(target.to_string());
        }
        cursor = open + rel_close + 2;
    }
    results
}

// ============================================================================
// Body Line Classification
// ============================================================================

#[derive(Debug, PartialEq, Eq)]
enum BodyLineKind {
    Blank,
    Heading { level: u8, text: String },
    Opaque,
    Comment,
    StandaloneTags,
    Normal,
}

struct BodyLine<'a> {
    line_num: usize,
    raw: &'a str,
    effective: String,
    kind: BodyLineKind,
    tags: Vec<String>,
}

fn classify_body_lines<'a>(
    lines: &[&'a str],
    start_index: usize,
    flashcard_tags: &[String],
) -> Vec<BodyLine<'a>> {
    let mut out = Vec::with_capacity(lines.len().saturating_sub(start_index));
    let mut in_code_fence: Option<(char, usize)> = None;
    let mut in_display_math = false;
    let mut in_html_comment = false;
    let mut in_obsidian_comment = false;

    for (offset, raw) in lines.iter().enumerate().skip(start_index) {
        let line_num = offset + 1;

        if let Some((fence_ch, fence_len)) = in_code_fence {
            if is_code_fence_close(raw, fence_ch, fence_len) {
                in_code_fence = None;
            }
            out.push(BodyLine {
                line_num,
                raw,
                effective: (*raw).to_string(),
                kind: BodyLineKind::Opaque,
                tags: Vec::new(),
            });
            continue;
        }

        if in_display_math {
            if raw.trim().contains("$$") {
                in_display_math = false;
            }
            out.push(BodyLine {
                line_num,
                raw,
                effective: (*raw).to_string(),
                kind: BodyLineKind::Opaque,
                tags: Vec::new(),
            });
            continue;
        }

        // Check code fence opener and display math opener only when not inside a multi-line comment.
        if !in_html_comment && !in_obsidian_comment {
            if raw.trim().is_empty() {
                out.push(BodyLine {
                    line_num,
                    raw,
                    effective: String::new(),
                    kind: BodyLineKind::Blank,
                    tags: Vec::new(),
                });
                continue;
            }

            if let Some((fence_ch, fence_len)) = detect_code_fence_open(raw) {
                in_code_fence = Some((fence_ch, fence_len));
                out.push(BodyLine {
                    line_num,
                    raw,
                    effective: (*raw).to_string(),
                    kind: BodyLineKind::Opaque,
                    tags: Vec::new(),
                });
                continue;
            }

            let trimmed = raw.trim();
            if let Some(after_delim) = trimmed.strip_prefix("$$") {
                if after_delim.is_empty() || !after_delim.contains("$$") {
                    in_display_math = true;
                }
                out.push(BodyLine {
                    line_num,
                    raw,
                    effective: (*raw).to_string(),
                    kind: BodyLineKind::Opaque,
                    tags: Vec::new(),
                });
                continue;
            }
        }

        let had_comment_state = in_html_comment || in_obsidian_comment;
        let (effective, stripped_comment) =
            strip_line_comments(raw, &mut in_html_comment, &mut in_obsidian_comment);

        if effective.trim().is_empty() {
            let kind = if had_comment_state || stripped_comment {
                BodyLineKind::Comment
            } else {
                BodyLineKind::Blank
            };
            out.push(BodyLine {
                line_num,
                raw,
                effective,
                kind,
                tags: Vec::new(),
            });
            continue;
        }

        if let Some((level, text)) = parse_atx_heading(&effective) {
            let tags = extract_inline_tags(&text);
            out.push(BodyLine {
                line_num,
                raw,
                effective,
                kind: BodyLineKind::Heading { level, text },
                tags,
            });
            continue;
        }

        let tags = extract_inline_tags(&effective);
        let is_standalone = is_standalone_tag_line(&effective, &tags, flashcard_tags);
        let kind = if is_standalone {
            BodyLineKind::StandaloneTags
        } else {
            BodyLineKind::Normal
        };

        out.push(BodyLine {
            line_num,
            raw,
            effective,
            kind,
            tags,
        });
    }

    out
}

fn detect_code_fence_open(line: &str) -> Option<(char, usize)> {
    let leading_spaces = line.chars().take_while(|&c| c == ' ').count();
    if leading_spaces > 3 {
        return None;
    }
    let rest = &line[leading_spaces..];
    let first = rest.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = rest.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let info = &rest[count..];
    if first == '`' && info.contains('`') {
        return None;
    }
    Some((first, count))
}

fn is_code_fence_close(line: &str, fence_ch: char, min_len: usize) -> bool {
    let leading_spaces = line.chars().take_while(|&c| c == ' ').count();
    if leading_spaces > 3 {
        return false;
    }
    let rest = &line[leading_spaces..];
    let count = rest.chars().take_while(|&c| c == fence_ch).count();
    count >= min_len && rest[count..].trim().is_empty()
}

fn strip_line_comments(
    raw: &str,
    in_html_comment: &mut bool,
    in_obsidian_comment: &mut bool,
) -> (String, bool) {
    let mut out = String::with_capacity(raw.len());
    let mut stripped_any = false;
    let bytes = raw.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if *in_html_comment {
            stripped_any = true;
            if let Some(rel) = raw[i..].find("-->") {
                *in_html_comment = false;
                i += rel + 3;
            } else {
                break;
            }
            continue;
        }

        if *in_obsidian_comment {
            stripped_any = true;
            if let Some(rel) = raw[i..].find("%%") {
                *in_obsidian_comment = false;
                i += rel + 2;
            } else {
                break;
            }
            continue;
        }

        // Preserve backslash-escaped characters verbatim so `\%\%` doesn't open a comment.
        if bytes[i] == b'\\' {
            if let Some(next_ch) = raw[i + 1..].chars().next() {
                let step = 1 + next_ch.len_utf8();
                out.push_str(&raw[i..i + step]);
                i += step;
                continue;
            }
        }

        // Preserve inline code spans verbatim.
        if bytes[i] == b'`' {
            let ticks = count_ascii_run(bytes, i, b'`');
            if let Some(close_end) = find_closing_backticks(bytes, i + ticks, ticks) {
                out.push_str(&raw[i..close_end]);
                i = close_end;
                continue;
            }
            out.push_str(&raw[i..i + ticks]);
            i += ticks;
            continue;
        }

        // Preserve inline math spans verbatim.
        if bytes[i] == b'$' {
            if raw[i..].starts_with("$$") {
                if let Some(close_end) = find_closing_double_dollar(raw, i + 2) {
                    out.push_str(&raw[i..close_end]);
                    i = close_end;
                    continue;
                }
                out.push_str("$$");
                i += 2;
                continue;
            }
            if let Some(close_end) = find_closing_single_dollar(raw, i + 1) {
                out.push_str(&raw[i..close_end]);
                i = close_end;
                continue;
            }
            out.push('$');
            i += 1;
            continue;
        }

        if raw[i..].starts_with("<!--") {
            stripped_any = true;
            if let Some(rel) = raw[i + 4..].find("-->") {
                i += 4 + rel + 3;
            } else {
                *in_html_comment = true;
                break;
            }
            continue;
        }

        if raw[i..].starts_with("%%") {
            stripped_any = true;
            if let Some(rel) = raw[i + 2..].find("%%") {
                i += 2 + rel + 2;
            } else {
                *in_obsidian_comment = true;
                break;
            }
            continue;
        }

        if let Some(ch) = raw[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    (out, stripped_any)
}

fn parse_atx_heading(line: &str) -> Option<(u8, String)> {
    let trimmed_start = line.trim_start_matches(' ');
    let leading_spaces = line.len() - trimmed_start.len();
    if leading_spaces > 3 {
        return None;
    }
    let hashes = trimmed_start.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &trimmed_start[hashes..];
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let mut text = after.trim();
    // Strip optional ATX closing hash sequence preceded by whitespace.
    let without_trailing_hashes = text.trim_end_matches('#');
    if without_trailing_hashes.len() < text.len()
        && (without_trailing_hashes.is_empty()
            || without_trailing_hashes.ends_with(' ')
            || without_trailing_hashes.ends_with('\t'))
    {
        text = without_trailing_hashes.trim();
    }
    if text.is_empty() {
        return None;
    }
    Some((hashes as u8, text.to_string()))
}

fn is_standalone_tag_line(line: &str, tags: &[String], flashcard_tags: &[String]) -> bool {
    if !tags.iter().any(|t| matches_any_tag(t, flashcard_tags)) {
        return false;
    }
    let mut tokens = line.split_whitespace().peekable();
    if tokens.peek().is_none() {
        return false;
    }
    tokens.all(|tok| {
        tok.starts_with('#')
            && tok.len() > 1
            && tok[1..].chars().all(is_tag_body_char)
            && tok[1..].chars().any(|c| !c.is_ascii_digit() && c != '/')
    })
}

fn extract_inline_tags(line: &str) -> Vec<String> {
    let protected = inline_protected_ranges(line);
    let mut tags = Vec::new();
    let mut i = 0;

    while i < line.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            i = end;
            continue;
        }
        let Some(ch) = line[i..].chars().next() else {
            break;
        };
        if ch == '#' {
            let preceded_by_boundary = i == 0
                || line[..i]
                    .chars()
                    .next_back()
                    .is_some_and(char::is_whitespace);
            if preceded_by_boundary {
                let mut end = i + 1;
                while end < line.len() {
                    let Some(c) = line[end..].chars().next() else {
                        break;
                    };
                    if is_tag_body_char(c) {
                        end += c.len_utf8();
                    } else {
                        break;
                    }
                }
                let candidate = line[i..end].trim_end_matches('/');
                if candidate.len() > 1
                    && candidate[1..]
                        .chars()
                        .any(|c| !c.is_ascii_digit() && c != '/')
                {
                    tags.push(candidate.to_string());
                }
                i = end;
                continue;
            }
        }
        i += ch.len_utf8();
    }

    tags
}

fn is_tag_body_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '/'
}

// ============================================================================
// Block & Card Parsing
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn parse_block(
    block: &[&BodyLine<'_>],
    note_path: &str,
    note_title: &str,
    heading_stack: &[(u8, String)],
    knowledge_links: &[String],
    flashcard_tags: &[String],
    active_deck: &mut String,
    config: &CardParserConfig,
    out: &mut Vec<ParsedFlashcard>,
) {
    if !block.iter().any(|bl| bl.kind == BodyLineKind::Normal) {
        return;
    }

    let context = build_context(note_title, heading_stack);

    // 1. Check for multi-line card separator (`??` or `?`).
    if let Some((sep_idx, is_reversed)) = find_multiline_separator(block, config) {
        if sep_idx > 0 && sep_idx + 1 < block.len() {
            for bl in block {
                if bl.kind == BodyLineKind::Normal {
                    if let Some(deck) = bl
                        .tags
                        .iter()
                        .rev()
                        .find(|t| matches_any_tag(t, flashcard_tags))
                    {
                        *active_deck = deck.clone();
                    }
                }
            }

            let front = join_block_lines(&block[..sep_idx]).trim().to_string();
            let raw_back = join_block_lines(&block[sep_idx + 1..]);
            let (clean_back, block_id) = extract_and_strip_block_id(&raw_back);
            let back = clean_back.trim().to_string();

            if !front.is_empty() && !back.is_empty() {
                let start_line = block[0].line_num;
                let separator_line = block[sep_idx].line_num;
                let end_line = block[block.len() - 1].line_num;
                emit_qa_cards(
                    out,
                    note_path,
                    active_deck,
                    &context,
                    knowledge_links,
                    front,
                    back,
                    block_id,
                    start_line,
                    separator_line,
                    end_line,
                    if is_reversed { "multi-reversed" } else { "multi" },
                    is_reversed,
                );
            }
            return;
        }
    }

    // 2. Otherwise parse single-line cards (`:::` / `::`) and fallback cloze paragraphs.
    let mut cloze_buf: Vec<&BodyLine<'_>> = Vec::new();
    let mut idx = 0;

    while idx < block.len() {
        let bl = block[idx];
        if bl.kind != BodyLineKind::Normal {
            flush_cloze_buf(
                &mut cloze_buf,
                note_path,
                active_deck,
                &context,
                knowledge_links,
                config,
                out,
            );
            idx += 1;
            continue;
        }

        if let Some((sep_pos, sep_len, is_reversed)) =
            find_single_line_separator(&bl.effective, config)
        {
            flush_cloze_buf(
                &mut cloze_buf,
                note_path,
                active_deck,
                &context,
                knowledge_links,
                config,
                out,
            );

            let raw_front = &bl.effective[..sep_pos];
            let raw_back = &bl.effective[sep_pos + sep_len..];

            let (stripped_back, mut block_id) = extract_and_strip_block_id(raw_back);
            let mut end_line = bl.line_num;

            if block_id.is_none() {
                if let Some(next_bl) = block.get(idx + 1) {
                    if next_bl.kind == BodyLineKind::Normal {
                        if let Some(bid) = parse_standalone_block_id(&next_bl.effective) {
                            block_id = Some(bid);
                            end_line = next_bl.line_num;
                            idx += 1;
                        }
                    }
                }
            }

            let front = unescape_single_line_separators(raw_front.trim(), config);
            let back = unescape_single_line_separators(stripped_back.trim(), config);

            // Update active deck if an inline flashcard tag appears alongside text (not as the sole answer).
            if let Some(deck) = bl
                .tags
                .iter()
                .rev()
                .find(|t| matches_any_tag(t, flashcard_tags))
            {
                if back != *deck {
                    *active_deck = deck.clone();
                }
            }

            if !front.is_empty() && !back.is_empty() {
                emit_qa_cards(
                    out,
                    note_path,
                    active_deck,
                    &context,
                    knowledge_links,
                    front,
                    back,
                    block_id,
                    bl.line_num,
                    bl.line_num,
                    end_line,
                    if is_reversed {
                        "single-reversed"
                    } else {
                        "single"
                    },
                    is_reversed,
                );
            }
            idx += 1;
            continue;
        }

        if let Some(deck) = bl
            .tags
            .iter()
            .rev()
            .find(|t| matches_any_tag(t, flashcard_tags))
        {
            *active_deck = deck.clone();
        }
        cloze_buf.push(bl);
        idx += 1;
    }

    flush_cloze_buf(
        &mut cloze_buf,
        note_path,
        active_deck,
        &context,
        knowledge_links,
        config,
        out,
    );
}

fn find_multiline_separator(
    block: &[&BodyLine<'_>],
    config: &CardParserConfig,
) -> Option<(usize, bool)> {
    let rev = config.multiline_reversed_separator.as_str();
    let fwd = config.multiline_separator.as_str();
    if rev.is_empty() && fwd.is_empty() {
        return None;
    }

    for (idx, bl) in block.iter().enumerate() {
        if bl.kind != BodyLineKind::Normal {
            continue;
        }
        let trimmed = bl.effective.trim();
        if !rev.is_empty() && trimmed == rev {
            return Some((idx, true));
        }
        if !fwd.is_empty() && trimmed == fwd {
            return Some((idx, false));
        }
    }
    None
}

fn find_single_line_separator(line: &str, config: &CardParserConfig) -> Option<(usize, usize, bool)> {
    let rev = config.single_line_reversed_separator.as_str();
    let fwd = config.single_line_separator.as_str();
    if rev.is_empty() && fwd.is_empty() {
        return None;
    }

    let protected = inline_protected_ranges(line);
    let mut i = 0;

    while i < line.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            i = end;
            continue;
        }

        if !is_escaped_at(line, i) {
            let rest = &line[i..];
            let rev_matches = !rev.is_empty() && rest.starts_with(rev);
            let fwd_matches = !fwd.is_empty() && rest.starts_with(fwd);

            if rev_matches && (!fwd_matches || rev.len() >= fwd.len()) {
                return Some((i, rev.len(), true));
            }
            if fwd_matches {
                return Some((i, fwd.len(), false));
            }
        }

        let Some(ch) = line[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }

    None
}

fn unescape_single_line_separators(text: &str, config: &CardParserConfig) -> String {
    let rev = config.single_line_reversed_separator.as_str();
    let fwd = config.single_line_separator.as_str();
    if (rev.is_empty() && fwd.is_empty()) || !text.contains('\\') {
        return text.to_string();
    }

    let protected = inline_protected_ranges(text);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;

    while i < text.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            out.push_str(&text[i..end]);
            i = end;
            continue;
        }

        if text.as_bytes()[i] == b'\\' {
            let after = &text[i + 1..];
            if !rev.is_empty() && after.starts_with(rev) && rev.len() >= fwd.len() {
                out.push_str(rev);
                i += 1 + rev.len();
                continue;
            }
            if !fwd.is_empty() && after.starts_with(fwd) {
                out.push_str(fwd);
                i += 1 + fwd.len();
                continue;
            }
        }

        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

#[allow(clippy::too_many_arguments)]
fn emit_qa_cards(
    out: &mut Vec<ParsedFlashcard>,
    note_path: &str,
    deck_path: &str,
    context: &str,
    knowledge_links: &[String],
    front: String,
    back: String,
    block_id: Option<String>,
    start_line: usize,
    separator_line: usize,
    end_line: usize,
    card_type: &str,
    is_reversed: bool,
) {
    let make_card =
        |index, front: String, back: String, block_id: Option<String>| ParsedFlashcard {
            id: make_card_id(note_path, block_id.as_deref(), start_line, index),
            note_path: note_path.to_string(),
            block_id,
            card_index_in_question: index,
            deck_path: deck_path.to_string(),
            card_type: card_type.to_string(),
            context: context.to_string(),
            audio_embeds: extract_audio_embeds(&front, &back),
            front,
            back,
            start_line,
            end_line,
            separator_line,
            knowledge_links: knowledge_links.to_vec(),
            schedule: None,
            status: "new".to_string(),
        };

    let reversed = is_reversed.then(|| make_card(1, back.clone(), front.clone(), block_id.clone()));
    out.push(make_card(0, front, back, block_id));
    out.extend(reversed);
}

// ============================================================================
// Cloze Parsing
// ============================================================================

struct ClozeSpan {
    start: usize,
    end: usize,
    group: Option<String>,
    answer: String,
    hint: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum ClozeTargetKey {
    Numbered(String),
    Single(usize),
}

fn flush_cloze_buf(
    cloze_buf: &mut Vec<&BodyLine<'_>>,
    note_path: &str,
    deck_path: &str,
    context: &str,
    knowledge_links: &[String],
    config: &CardParserConfig,
    out: &mut Vec<ParsedFlashcard>,
) {
    if cloze_buf.is_empty() {
        return;
    }

    let any_enabled = config.convert_highlights_to_clozes
        || config.convert_bold_to_clozes
        || config.convert_curly_to_clozes;
    if !any_enabled {
        cloze_buf.clear();
        return;
    }

    let start_line = cloze_buf[0].line_num;
    let end_line = cloze_buf[cloze_buf.len() - 1].line_num;
    let joined = join_block_lines(cloze_buf);
    cloze_buf.clear();

    let (cleaned, block_id) = extract_and_strip_block_id(&joined);
    let text = cleaned.trim();
    if text.is_empty() {
        return;
    }

    let spans = find_cloze_spans(text, config);
    if spans.is_empty() {
        return;
    }

    let mut targets: Vec<ClozeTargetKey> = Vec::new();
    for (span_idx, span) in spans.iter().enumerate() {
        let key = match &span.group {
            Some(g) => ClozeTargetKey::Numbered(g.clone()),
            None => ClozeTargetKey::Single(span_idx),
        };
        if !targets.contains(&key) {
            targets.push(key);
        }
    }

    for (card_idx, target_key) in targets.iter().enumerate() {
        let mut front = String::with_capacity(text.len());
        let mut back = String::with_capacity(text.len());
        let mut cursor = 0;

        for (span_idx, span) in spans.iter().enumerate() {
            let chunk = &text[cursor..span.start];
            front.push_str(chunk);
            back.push_str(chunk);

            let is_target = match (&span.group, target_key) {
                (Some(g), ClozeTargetKey::Numbered(tg)) => g == tg,
                (None, ClozeTargetKey::Single(idx)) => *idx == span_idx,
                _ => false,
            };

            if is_target {
                match &span.hint {
                    Some(h) => {
                        front.push('[');
                        front.push_str(h);
                        front.push(']');
                    }
                    None => front.push_str("[...]"),
                }
                back.push_str("==");
                back.push_str(&span.answer);
                back.push_str("==");
            } else {
                front.push_str(&span.answer);
                back.push_str(&span.answer);
            }

            cursor = span.end;
        }

        let tail = &text[cursor..];
        front.push_str(tail);
        back.push_str(tail);

        let front = unescape_cloze_delimiters(front.trim(), config);
        let back = unescape_cloze_delimiters(back.trim(), config);
        let audio_embeds = extract_audio_embeds(&front, &back);
        let id = make_card_id(note_path, block_id.as_deref(), start_line, card_idx);

        out.push(ParsedFlashcard {
            id,
            note_path: note_path.to_string(),
            block_id: block_id.clone(),
            card_index_in_question: card_idx,
            deck_path: deck_path.to_string(),
            card_type: "cloze".to_string(),
            context: context.to_string(),
            front,
            back,
            start_line,
            end_line,
            separator_line: start_line,
            audio_embeds,
            knowledge_links: knowledge_links.to_vec(),
            schedule: None,
            status: "new".to_string(),
        });
    }
}

fn find_cloze_spans(text: &str, config: &CardParserConfig) -> Vec<ClozeSpan> {
    let protected = inline_protected_ranges(text);
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut i = 0;

    while i < text.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            i = end;
            continue;
        }

        if !is_escaped_at(text, i) {
            // Skip runs of 3+ identical delimiter characters (`===`, `***`, `{{{`) entirely.
            if config.convert_highlights_to_clozes && bytes[i] == b'=' {
                let run = count_ascii_run(bytes, i, b'=');
                if run >= 3 {
                    i += run;
                    continue;
                }
            }
            if config.convert_bold_to_clozes && bytes[i] == b'*' {
                let run = count_ascii_run(bytes, i, b'*');
                if run >= 3 {
                    i += run;
                    continue;
                }
            }
            if config.convert_curly_to_clozes && bytes[i] == b'{' {
                let run = count_ascii_run(bytes, i, b'{');
                if run >= 3 {
                    i += run;
                    continue;
                }
            }

            let delimiter: Option<(&str, &str, u8)> = if config.convert_highlights_to_clozes
                && text[i..].starts_with("==")
            {
                Some(("==", "==", b'='))
            } else if config.convert_bold_to_clozes && text[i..].starts_with("**") {
                Some(("**", "**", b'*'))
            } else if config.convert_curly_to_clozes && text[i..].starts_with("{{") {
                Some(("{{", "}}", b'}'))
            } else {
                None
            };

            if let Some((open, close, close_byte)) = delimiter {
                let inner_start = i + open.len();
                if let Some(close_pos) =
                    find_cloze_close(text, inner_start, close, close_byte, &protected)
                {
                    let inner = &text[inner_start..close_pos];
                    if let Some((group, answer, hint)) = parse_cloze_inner(inner) {
                        spans.push(ClozeSpan {
                            start: i,
                            end: close_pos + close.len(),
                            group,
                            answer,
                            hint,
                        });
                        i = close_pos + close.len();
                        continue;
                    }
                }
            }
        }

        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }

    spans
}

fn find_cloze_close(
    text: &str,
    from: usize,
    close: &str,
    close_byte: u8,
    protected: &[(usize, usize)],
) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = from;
    while i < text.len() {
        if let Some((_, end)) = find_protected_at(protected, i) {
            i = end;
            continue;
        }
        if bytes[i] == close_byte {
            let run = count_ascii_run(bytes, i, close_byte);
            if run == close.len() && text[i..].starts_with(close) && !is_escaped_at(text, i) {
                return Some(i);
            }
            i += run;
            continue;
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }
    None
}

fn parse_cloze_inner(inner: &str) -> Option<(Option<String>, String, Option<String>)> {
    let parts = split_outside_protected(inner, ";;");
    match parts.len() {
        0 => None,
        1 => {
            let answer = parts[0].trim();
            if answer.is_empty() {
                return None;
            }
            Some((None, answer.to_string(), None))
        }
        2 => {
            let p0 = parts[0].trim();
            let p1 = parts[1].trim();
            if !p0.is_empty() && p0.chars().all(|c| c.is_ascii_digit()) {
                if p1.is_empty() {
                    return None;
                }
                Some((Some(p0.to_string()), p1.to_string(), None))
            } else {
                if p0.is_empty() {
                    return None;
                }
                let hint = if p1.is_empty() {
                    None
                } else {
                    Some(p1.to_string())
                };
                Some((None, p0.to_string(), hint))
            }
        }
        _ => {
            let p0 = parts[0].trim();
            let p1 = parts[1].trim();
            if p1.is_empty() {
                return None;
            }
            let group = if p0.is_empty() {
                None
            } else {
                Some(p0.to_string())
            };
            let rest_hint = parts[2..].join(";;");
            let hint_trimmed = rest_hint.trim();
            let hint = if hint_trimmed.is_empty() {
                None
            } else {
                Some(hint_trimmed.to_string())
            };
            Some((group, p1.to_string(), hint))
        }
    }
}

fn split_outside_protected<'a>(text: &'a str, delim: &str) -> Vec<&'a str> {
    let protected = inline_protected_ranges(text);
    let mut parts = Vec::new();
    let mut last = 0;
    let mut i = 0;

    while i < text.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            i = end;
            continue;
        }
        if text[i..].starts_with(delim) && !is_escaped_at(text, i) {
            parts.push(&text[last..i]);
            i += delim.len();
            last = i;
            continue;
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }
    parts.push(&text[last..]);
    parts
}

fn unescape_cloze_delimiters(text: &str, config: &CardParserConfig) -> String {
    if !text.contains('\\') {
        return text.to_string();
    }
    let protected = inline_protected_ranges(text);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;

    while i < text.len() {
        if let Some((_, end)) = find_protected_at(&protected, i) {
            out.push_str(&text[i..end]);
            i = end;
            continue;
        }
        if text.as_bytes()[i] == b'\\' {
            let after = &text[i + 1..];
            if config.convert_highlights_to_clozes && after.starts_with("==") {
                out.push_str("==");
                i += 3;
                continue;
            }
            if config.convert_bold_to_clozes && after.starts_with("**") {
                out.push_str("**");
                i += 3;
                continue;
            }
            if config.convert_curly_to_clozes && (after.starts_with("{{") || after.starts_with("}}"))
            {
                out.push_str(&after[..2]);
                i += 3;
                continue;
            }
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

// ============================================================================
// Inline Protected Spans (Code, Math, Wikilinks, Comments)
// ============================================================================

fn inline_protected_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'\\' {
            if let Some(next_ch) = text[i + 1..].chars().next() {
                i += 1 + next_ch.len_utf8();
                continue;
            }
        }

        if bytes[i] == b'`' {
            let ticks = count_ascii_run(bytes, i, b'`');
            if let Some(close_end) = find_closing_backticks(bytes, i + ticks, ticks) {
                ranges.push((i, close_end));
                i = close_end;
                continue;
            }
            i += ticks;
            continue;
        }

        if text[i..].starts_with("<!--") {
            if let Some(rel) = text[i + 4..].find("-->") {
                let end = i + 4 + rel + 3;
                ranges.push((i, end));
                i = end;
                continue;
            }
            i += 4;
            continue;
        }

        if text[i..].starts_with("%%") {
            if let Some(rel) = text[i + 2..].find("%%") {
                let end = i + 2 + rel + 2;
                ranges.push((i, end));
                i = end;
                continue;
            }
            i += 2;
            continue;
        }

        if text[i..].starts_with("![[") {
            if let Some(rel) = text[i + 3..].find("]]") {
                let end = i + 3 + rel + 2;
                ranges.push((i, end));
                i = end;
                continue;
            }
            i += 3;
            continue;
        }

        if text[i..].starts_with("[[") {
            if let Some(rel) = text[i + 2..].find("]]") {
                let end = i + 2 + rel + 2;
                ranges.push((i, end));
                i = end;
                continue;
            }
            i += 2;
            continue;
        }

        if bytes[i] == b'$' {
            if text[i..].starts_with("$$") {
                if let Some(close_end) = find_closing_double_dollar(text, i + 2) {
                    ranges.push((i, close_end));
                    i = close_end;
                    continue;
                }
                i += 2;
                continue;
            }
            if let Some(close_end) = find_closing_single_dollar(text, i + 1) {
                ranges.push((i, close_end));
                i = close_end;
                continue;
            }
            i += 1;
            continue;
        }

        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }

    ranges
}

fn find_protected_at(ranges: &[(usize, usize)], pos: usize) -> Option<(usize, usize)> {
    ranges
        .iter()
        .copied()
        .find(|&(start, end)| pos >= start && pos < end)
}

fn count_ascii_run(bytes: &[u8], start: usize, target: u8) -> usize {
    let mut n = 0;
    while start + n < bytes.len() && bytes[start + n] == target {
        n += 1;
    }
    n
}

fn find_closing_backticks(bytes: &[u8], mut i: usize, target_len: usize) -> Option<usize> {
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run = count_ascii_run(bytes, i, b'`');
            if run == target_len {
                return Some(i + run);
            }
            i += run;
        } else {
            i += 1;
        }
    }
    None
}

fn find_closing_double_dollar(text: &str, mut i: usize) -> Option<usize> {
    while i < text.len() {
        if text[i..].starts_with("$$") && !is_escaped_at(text, i) {
            return Some(i + 2);
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }
    None
}

fn find_closing_single_dollar(text: &str, mut i: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'$' && !is_escaped_at(text, i) {
            if text[i..].starts_with("$$") {
                i += 2;
                continue;
            }
            return Some(i + 1);
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }
    None
}

fn is_escaped_at(text: &str, pos: usize) -> bool {
    let bytes = text.as_bytes();
    let mut backslashes = 0;
    let mut idx = pos;
    while idx > 0 && bytes[idx - 1] == b'\\' {
        backslashes += 1;
        idx -= 1;
    }
    backslashes % 2 == 1
}

// ============================================================================
// Block ID, Audio Embeds, Context & Utilities
// ============================================================================

fn is_valid_sr_block_id(token: &str) -> bool {
    let Some(rest) = token.strip_prefix("^sr-id-") else {
        return false;
    };
    !rest.is_empty()
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn parse_standalone_block_id(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if is_valid_sr_block_id(trimmed) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn extract_and_strip_block_id(text: &str) -> (String, Option<String>) {
    let mut lines: Vec<&str> = text.split('\n').collect();
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    let Some(&last_line) = lines.last() else {
        return (String::new(), None);
    };

    let trimmed_end = last_line.trim_end();
    if let Some(bid) = parse_standalone_block_id(trimmed_end) {
        lines.pop();
        return (lines.join("\n"), Some(bid));
    }

    if let Some(ws_idx) = trimmed_end.rfind(char::is_whitespace) {
        let candidate = trimmed_end[ws_idx..].trim();
        if is_valid_sr_block_id(candidate) {
            let prefix = trimmed_end[..ws_idx].trim_end();
            if let Some(slot) = lines.last_mut() {
                *slot = prefix;
            }
            return (lines.join("\n"), Some(candidate.to_string()));
        }
    }

    (text.to_string(), None)
}

fn extract_audio_embeds(front: &str, back: &str) -> Vec<String> {
    let mut embeds = Vec::new();
    for source in [front, back] {
        let mut cursor = 0;
        while let Some(rel_open) = source[cursor..].find("![[") {
            let open = cursor + rel_open + 3;
            let Some(rel_close) = source[open..].find("]]") else {
                break;
            };
            let inner = &source[open..open + rel_close];
            let target = inner.split('|').next().unwrap_or(inner).trim();
            if is_audio_embed_target(target) {
                push_unique(&mut embeds, target.to_string());
            }
            cursor = open + rel_close + 2;
        }
    }
    embeds
}

fn is_audio_embed_target(target: &str) -> bool {
    let Some((_, ext)) = target.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3" | "wav" | "m4a" | "ogg"
    )
}

fn join_block_lines(lines: &[&BodyLine<'_>]) -> String {
    let mut out = String::new();
    for (idx, bl) in lines.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        if bl.kind == BodyLineKind::Opaque {
            out.push_str(bl.raw);
        } else {
            out.push_str(&bl.effective);
        }
    }
    out
}

fn make_card_id(
    note_path: &str,
    block_id: Option<&str>,
    start_line: usize,
    card_index_in_question: usize,
) -> String {
    match block_id {
        Some(bid) => format!("{note_path}::{bid}::{card_index_in_question}"),
        None => format!("{note_path}::L{start_line}::{card_index_in_question}"),
    }
}

fn note_title_from_path(note_path: &str) -> String {
    let file_name = note_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(note_path);
    file_name
        .strip_suffix(".md")
        .or_else(|| file_name.strip_suffix(".MD"))
        .unwrap_or(file_name)
        .to_string()
}

fn build_context(note_title: &str, heading_stack: &[(u8, String)]) -> String {
    let mut parts = Vec::with_capacity(heading_stack.len() + 1);
    if !note_title.is_empty() {
        parts.push(note_title);
    }
    for (_, heading) in heading_stack {
        parts.push(heading.as_str());
    }
    parts.join(" > ")
}

fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed == "#" {
        return None;
    }
    if trimmed.starts_with('#') {
        Some(trimmed.to_string())
    } else {
        Some(format!("#{trimmed}"))
    }
}

fn normalize_deck_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        "#flashcards".to_string()
    } else if trimmed.starts_with('#') {
        trimmed.to_string()
    } else {
        format!("#{trimmed}")
    }
}

fn matches_any_tag(tag: &str, patterns: &[String]) -> bool {
    patterns.iter().any(|pat| tag_matches_prefix(tag, pat))
}

fn tag_matches_prefix(tag: &str, prefix: &str) -> bool {
    let t = tag.to_lowercase();
    let p = prefix.to_lowercase();
    t == p || (t.starts_with(&p) && t.as_bytes().get(p.len()) == Some(&b'/'))
}

fn push_unique(vec: &mut Vec<String>, item: String) {
    if !vec.contains(&item) {
        vec.push(item);
    }
}

// ============================================================================
// Deterministic Seeded PRNG & Fisher-Yates Shuffle
// ============================================================================

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn gen_range_usize(&mut self, upper_exclusive: usize) -> usize {
        if upper_exclusive <= 1 {
            return 0;
        }
        (self.next_u64() % (upper_exclusive as u64)) as usize
    }
}

fn fisher_yates_shuffle<T>(slice: &mut [T], rng: &mut SplitMix64) {
    for i in (1..slice.len()).rev() {
        let j = rng.gen_range_usize(i + 1);
        slice.swap(i, j);
    }
}
