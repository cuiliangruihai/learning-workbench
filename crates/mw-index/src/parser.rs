use mw_core::{CheckMetadata, HeadingEntry, NoteRecord, SemanticSection, VaultPath, WikiLinkRef};
use regex::Regex;
use serde_json::{Map, Number, Value};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

const SNIPPET_MAX_CHARS: usize = 180;
const SEMANTIC_SECTION_MAX_CHARS: usize = 520;

/// Internal parser output containing the public `NoteRecord`, cleaned searchable body text,
/// ADR-0007 semantic sections, and optional `check/` question metadata.
#[derive(Debug, Clone)]
pub(crate) struct ParsedNote {
    pub record: NoteRecord,
    pub body_text: String,
    pub semantic_sections: Vec<SemanticSection>,
    pub check_meta: Option<CheckMetadata>,
}

/// Parses a Markdown note's YAML frontmatter, tags, headings, wikilinks/embeds, word count,
/// draft state, and plain-text snippet into a `NoteRecord`.
pub fn parse_markdown_note(
    path: &VaultPath,
    content: &str,
    size: u64,
    ctime_ms: i64,
    mtime_ms: i64,
) -> NoteRecord {
    parse_markdown_full(path, content, size, ctime_ms, mtime_ms).record
}

/// Parses a Markdown note and also returns cleaned body text for full-text indexing.
pub(crate) fn parse_markdown_full(
    path: &VaultPath,
    content: &str,
    size: u64,
    ctime_ms: i64,
    mtime_ms: i64,
) -> ParsedNote {
    let content_no_bom = content.strip_prefix('\u{FEFF}').unwrap_or(content);
    let raw_lines: Vec<&str> = content_no_bom
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();

    let (frontmatter_range, body_start_idx) = locate_frontmatter(&raw_lines);

    let properties = match frontmatter_range {
        Some((start, end)) => parse_yaml_frontmatter(&raw_lines[start..end]),
        None => BTreeMap::new(),
    };

    let human_reviewed = properties.get("human_reviewed").and_then(Value::as_bool);
    let aliases = extract_string_list(&properties, &["aliases", "alias"], false);
    let cssclasses = extract_string_list(&properties, &["cssclasses", "cssclass"], true);

    let mut tags: Vec<String> = Vec::new();
    let mut seen_tags: HashSet<String> = HashSet::new();
    for raw_tag in extract_yaml_tags(&properties) {
        push_tag(&mut tags, &mut seen_tags, &raw_tag);
    }

    let mut links: Vec<WikiLinkRef> = Vec::new();
    if let Some((fm_start, fm_end)) = frontmatter_range {
        for (offset, line) in raw_lines[fm_start..fm_end].iter().enumerate() {
            let line_no = fm_start + offset + 1;
            extract_wikilinks_from_segment(line, line_no, &mut links);
        }
    }

    let body_lines = &raw_lines[body_start_idx..];
    let body_without_comments = strip_obsidian_comments_preserving_lines(body_lines);

    let mut headings: Vec<HeadingEntry> = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut searchable_body_lines: Vec<&str> = Vec::with_capacity(body_without_comments.len());

    for (offset, line) in body_without_comments.iter().enumerate() {
        let line_no = body_start_idx + offset + 1;

        if let Some((fence_char, fence_len)) = fence {
            if is_closing_fence(line, fence_char, fence_len) {
                fence = None;
            }
            searchable_body_lines.push(line);
            continue;
        }

        if let Some(opened) = detect_opening_fence(line) {
            fence = Some(opened);
            continue;
        }

        searchable_body_lines.push(line);

        if let Some(heading) = parse_atx_heading(line, line_no) {
            headings.push(heading);
        }

        let no_inline_code = mask_inline_code(line);
        extract_wikilinks_from_segment(&no_inline_code, line_no, &mut links);
        extract_inline_tags(&no_inline_code, &mut tags, &mut seen_tags);
    }

    let body_text = searchable_body_lines.join("\n");
    let word_count = count_cjk_aware_words(&body_text);
    let snippet = build_plain_snippet(&body_without_comments);
    let semantic_sections = extract_semantic_sections(&body_without_comments, body_start_idx);
    let check_meta = extract_check_metadata(path, &properties, &tags, &body_without_comments);

    let mut draft_missing = Vec::new();
    let is_draft = if path.is_draft_candidate() {
        if human_reviewed != Some(true) {
            draft_missing.push("human_reviewed".to_string());
        }
        if tags.is_empty() {
            draft_missing.push("tags".to_string());
        }
        !draft_missing.is_empty()
    } else {
        false
    };

    let record = NoteRecord {
        path: path.as_str().to_string(),
        title: path.stem().to_string(),
        folder: path.parent().unwrap_or_default(),
        ext: path.extension().unwrap_or_default().to_ascii_lowercase(),
        size,
        ctime_ms,
        mtime_ms,
        tags,
        human_reviewed,
        aliases,
        cssclasses,
        properties,
        headings,
        links,
        backlinks_count: 0,
        word_count,
        is_draft,
        draft_missing,
        snippet,
    };

    ParsedNote {
        record,
        body_text,
        semantic_sections,
        check_meta,
    }
}

/// Computes a normalized, Unicode/CJK-preserving heading slug.
pub fn heading_slug(text: &str) -> String {
    let mut slug = String::with_capacity(text.len());
    let mut pending_dash = false;

    for ch in text.trim().chars() {
        if ch.is_alphanumeric() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            for lc in ch.to_lowercase() {
                slug.push(lc);
            }
        } else if !slug.is_empty() {
            pending_dash = true;
        }
    }

    if slug.is_empty() {
        text.trim().to_lowercase()
    } else {
        slug
    }
}

/// Locates YAML frontmatter lines `[start..end)` and returns `(frontmatter_range, body_start_idx)`.
fn locate_frontmatter(lines: &[&str]) -> (Option<(usize, usize)>, usize) {
    let Some(first) = lines.first() else {
        return (None, 0);
    };
    if first.trim_end() != "---" {
        return (None, 0);
    }

    for (idx, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.trim_end();
        if trimmed == "---" || trimmed == "..." {
            return (Some((1, idx)), idx + 1);
        }
    }

    (None, 0)
}

/// Parses YAML frontmatter lines into a deterministic `BTreeMap<String, Value>`.
fn parse_yaml_frontmatter(lines: &[&str]) -> BTreeMap<String, Value> {
    let mut map = BTreeMap::new();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            i += 1;
            continue;
        }

        let indent = leading_spaces(line);
        if indent > 0 {
            i += 1;
            continue;
        }

        let Some((key, rest)) = split_yaml_key_value(line) else {
            i += 1;
            continue;
        };

        let val_str = rest.trim();
        if val_str.is_empty() {
            let (value, next_i) = parse_yaml_indented_block(lines, i + 1, indent);
            map.insert(key, value);
            i = next_i;
        } else if matches!(val_str, "|" | "|-" | "|+" | ">" | ">-" | ">+") {
            let fold = val_str.starts_with('>');
            let (value, next_i) = parse_yaml_block_scalar(lines, i + 1, indent, fold);
            map.insert(key, Value::String(value));
            i = next_i;
        } else {
            map.insert(key, parse_yaml_value(val_str));
            i += 1;
        }
    }

    map
}

fn parse_yaml_indented_block(lines: &[&str], start: usize, parent_indent: usize) -> (Value, usize) {
    let mut i = start;
    while i < lines.len() {
        let t = lines[i].trim();
        if t.is_empty() || t.starts_with('#') {
            i += 1;
        } else {
            break;
        }
    }
    if i >= lines.len() {
        return (Value::Null, start);
    }

    let first_indent = leading_spaces(lines[i]);
    let first_trimmed = lines[i].trim_start();

    // YAML allows block sequences at indent >= parent_indent (`tags:\n- a`).
    if first_indent >= parent_indent && is_yaml_seq_line(first_trimmed) {
        let seq_indent = first_indent;
        let mut items = Vec::new();
        while i < lines.len() {
            let line = lines[i];
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                i += 1;
                continue;
            }
            let ind = leading_spaces(line);
            let ltrim = line.trim_start();
            if ind < seq_indent || (ind == seq_indent && !is_yaml_seq_line(ltrim)) {
                break;
            }
            if ind == seq_indent && is_yaml_seq_line(ltrim) {
                let item_rest = ltrim.strip_prefix('-').unwrap_or("").trim();
                if item_rest.is_empty() {
                    let (nested, next_i) = parse_yaml_indented_block(lines, i + 1, ind);
                    items.push(nested);
                    i = next_i;
                } else {
                    items.push(parse_yaml_value(item_rest));
                    i += 1;
                }
            } else {
                // Indented continuation of previous sequence entry (best-effort skip/keep)
                i += 1;
            }
        }
        return (Value::Array(items), i);
    }

    // Nested mapping strictly more indented than parent.
    if first_indent > parent_indent && split_yaml_key_value(first_trimmed).is_some() {
        let map_indent = first_indent;
        let mut obj = Map::new();
        while i < lines.len() {
            let line = lines[i];
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                i += 1;
                continue;
            }
            let ind = leading_spaces(line);
            if ind < map_indent {
                break;
            }
            if ind == map_indent {
                let ltrim = line.trim_start();
                if let Some((k, rest)) = split_yaml_key_value(ltrim) {
                    let val_str = rest.trim();
                    if val_str.is_empty() {
                        let (v, next_i) = parse_yaml_indented_block(lines, i + 1, ind);
                        obj.insert(k, v);
                        i = next_i;
                    } else if matches!(val_str, "|" | "|-" | "|+" | ">" | ">-" | ">+") {
                        let fold = val_str.starts_with('>');
                        let (v, next_i) = parse_yaml_block_scalar(lines, i + 1, ind, fold);
                        obj.insert(k, Value::String(v));
                        i = next_i;
                    } else {
                        obj.insert(k, parse_yaml_value(val_str));
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            } else {
                i += 1;
            }
        }
        return (Value::Object(obj), i);
    }

    (Value::Null, start)
}

fn parse_yaml_block_scalar(
    lines: &[&str],
    start: usize,
    parent_indent: usize,
    fold: bool,
) -> (String, usize) {
    let mut i = start;
    let mut block_indent: Option<usize> = None;
    let mut out_lines: Vec<String> = Vec::new();

    while i < lines.len() {
        let line = lines[i];
        if line.trim().is_empty() {
            out_lines.push(String::new());
            i += 1;
            continue;
        }
        let ind = leading_spaces(line);
        if ind <= parent_indent {
            break;
        }
        let target_ind = *block_indent.get_or_insert(ind);
        let mut consumed_cols = 0usize;
        let mut slice_start = 0usize;
        for (byte_idx, ch) in line.char_indices() {
            if consumed_cols >= target_ind {
                slice_start = byte_idx;
                break;
            }
            if ch == ' ' {
                consumed_cols += 1;
                slice_start = byte_idx + 1;
            } else if ch == '\t' {
                consumed_cols += 2;
                slice_start = byte_idx + 1;
            } else {
                slice_start = byte_idx;
                break;
            }
        }
        out_lines.push(line[slice_start..].to_string());
        i += 1;
    }

    while out_lines.last().is_some_and(|l| l.is_empty()) {
        out_lines.pop();
    }

    let text = if fold {
        out_lines.join(" ")
    } else {
        out_lines.join("\n")
    };
    (text, i)
}

fn is_yaml_seq_line(trimmed_start: &str) -> bool {
    trimmed_start == "-"
        || trimmed_start.starts_with("- ")
        || trimmed_start.starts_with("-\t")
}

fn leading_spaces(line: &str) -> usize {
    line.chars()
        .take_while(|c| *c == ' ' || *c == '\t')
        .map(|c| if c == '\t' { 2 } else { 1 })
        .sum()
}

fn split_yaml_key_value(line: &str) -> Option<(String, &str)> {
    let bytes = line.as_bytes();
    if bytes.is_empty() {
        return None;
    }

    if bytes[0] == b'"' || bytes[0] == b'\'' {
        let quote = bytes[0];
        let mut idx = 1;
        while idx < bytes.len() {
            if quote == b'"' && bytes[idx] == b'\\' {
                idx += 2;
                continue;
            }
            if quote == b'\'' && bytes[idx] == b'\'' && idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                idx += 2;
                continue;
            }
            if bytes[idx] == quote {
                let raw_key = &line[..=idx];
                let after = &line[idx + 1..];
                let after_trim = after.trim_start();
                if let Some(rest) = after_trim.strip_prefix(':') {
                    if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                        return Some((unquote_yaml_string(raw_key), rest));
                    }
                }
                return None;
            }
            idx += 1;
        }
        return None;
    }

    for (idx, ch) in line.char_indices() {
        if ch == ':' {
            let rest = &line[idx + 1..];
            if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                let key = line[..idx].trim();
                if !key.is_empty() {
                    return Some((key.to_string(), rest));
                }
            }
        }
    }

    None
}

fn parse_yaml_value(raw: &str) -> Value {
    let trimmed = strip_yaml_trailing_comment(raw.trim()).trim();
    if trimmed.is_empty() {
        return Value::Null;
    }

    if trimmed.starts_with('[') && trimmed.ends_with(']') {
        let inner = &trimmed[1..trimmed.len() - 1];
        let parts = split_flow_items(inner);
        let items = parts
            .into_iter()
            .filter(|s| !s.is_empty())
            .map(|s| parse_yaml_value(&s))
            .collect();
        return Value::Array(items);
    }

    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        let inner = &trimmed[1..trimmed.len() - 1];
        let mut obj = Map::new();
        for part in split_flow_items(inner) {
            if let Some((k, v)) = split_yaml_key_value(&part) {
                obj.insert(k, parse_yaml_value(v));
            }
        }
        return Value::Object(obj);
    }

    if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
    {
        return Value::String(unquote_yaml_string(trimmed));
    }

    match trimmed {
        "true" | "True" | "TRUE" => return Value::Bool(true),
        "false" | "False" | "FALSE" => return Value::Bool(false),
        "null" | "Null" | "NULL" | "~" => return Value::Null,
        _ => {}
    }

    if let Some(num) = parse_yaml_number(trimmed) {
        return Value::Number(num);
    }

    Value::String(trimmed.to_string())
}

fn parse_yaml_number(s: &str) -> Option<Number> {
    if s.is_empty() {
        return None;
    }
    let unsigned = s.strip_prefix('-').or_else(|| s.strip_prefix('+')).unwrap_or(s);
    if unsigned.is_empty() || !unsigned.as_bytes()[0].is_ascii_digit() {
        return None;
    }
    // Avoid turning leading-zero identifiers like "0123" into integers.
    if unsigned.len() > 1 && unsigned.starts_with('0') && !unsigned.starts_with("0.") {
        return None;
    }
    if s.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'+') {
        if let Ok(i) = s.parse::<i64>() {
            return Some(Number::from(i));
        }
    }
    if s.contains('.') && s.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.' | b'e' | b'E')) {
        if let Ok(f) = s.parse::<f64>() {
            if f.is_finite() {
                return Number::from_f64(f);
            }
        }
    }
    None
}

/// Strips an unquoted YAML inline `# comment` preceded by whitespace, respecting quotes.
fn strip_yaml_trailing_comment(s: &str) -> &str {
    let bytes = s.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = 0;

    while i < bytes.len() {
        if let Some(q) = quote {
            if q == b'"' && bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if q == b'\'' && bytes[i] == b'\'' && i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                i += 2;
                continue;
            }
            if bytes[i] == q {
                quote = None;
            }
        } else if bytes[i] == b'"' || bytes[i] == b'\'' {
            quote = Some(bytes[i]);
        } else if bytes[i] == b'#' && i > 0 && (bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
            return &s[..i];
        }
        i += 1;
    }
    s
}

fn split_flow_items(inner: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    let mut bracket_depth: usize = 0;
    let mut brace_depth: usize = 0;

    for ch in inner.chars() {
        if let Some(q) = quote {
            cur.push(ch);
            if q == '"' && escape {
                escape = false;
            } else if q == '"' && ch == '\\' {
                escape = true;
            } else if ch == q {
                quote = None;
            }
            continue;
        }

        match ch {
            '"' | '\'' => {
                quote = Some(ch);
                cur.push(ch);
            }
            '[' => {
                bracket_depth += 1;
                cur.push(ch);
            }
            ']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                cur.push(ch);
            }
            '{' => {
                brace_depth += 1;
                cur.push(ch);
            }
            '}' => {
                brace_depth = brace_depth.saturating_sub(1);
                cur.push(ch);
            }
            ',' if bracket_depth == 0 && brace_depth == 0 => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }

    let last = cur.trim();
    if !last.is_empty() {
        out.push(last.to_string());
    }
    out
}

fn unquote_yaml_string(raw: &str) -> String {
    if raw.len() < 2 {
        return raw.to_string();
    }
    if raw.starts_with('"') && raw.ends_with('"') {
        let inner = &raw[1..raw.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push('\n'),
                    Some('r') => out.push('\r'),
                    Some('t') => out.push('\t'),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => out.push('\\'),
                }
            } else {
                out.push(c);
            }
        }
        return out;
    }
    if raw.starts_with('\'') && raw.ends_with('\'') {
        let inner = &raw[1..raw.len() - 1];
        return inner.replace("''", "'");
    }
    raw.to_string()
}

fn extract_yaml_tags(props: &BTreeMap<String, Value>) -> Vec<String> {
    let mut out = Vec::new();
    for key in ["tags", "tag"] {
        if let Some(val) = props.get(key) {
            match val {
                Value::Array(arr) => {
                    for item in arr {
                        if let Some(s) = scalar_to_string(item) {
                            out.push(s);
                        }
                    }
                }
                Value::String(s) => {
                    for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                        let trimmed = part.trim();
                        if !trimmed.is_empty() {
                            out.push(trimmed.to_string());
                        }
                    }
                }
                other => {
                    if let Some(s) = scalar_to_string(other) {
                        out.push(s);
                    }
                }
            }
        }
    }
    out
}

fn extract_string_list(
    props: &BTreeMap<String, Value>,
    keys: &[&str],
    split_whitespace_and_comma: bool,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for key in keys {
        if let Some(val) = props.get(*key) {
            match val {
                Value::Array(arr) => {
                    for item in arr {
                        if let Some(s) = scalar_to_string(item) {
                            let t = s.trim();
                            if !t.is_empty() && seen.insert(t.to_string()) {
                                out.push(t.to_string());
                            }
                        }
                    }
                }
                Value::String(s) => {
                    if split_whitespace_and_comma {
                        for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                            let t = part.trim();
                            if !t.is_empty() && seen.insert(t.to_string()) {
                                out.push(t.to_string());
                            }
                        }
                    } else {
                        let t = s.trim();
                        if !t.is_empty() && seen.insert(t.to_string()) {
                            out.push(t.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    out
}

fn scalar_to_string(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn push_tag(tags: &mut Vec<String>, seen: &mut HashSet<String>, raw: &str) {
    let cleaned = raw
        .trim()
        .trim_start_matches('#')
        .trim_end_matches('/');
    if cleaned.is_empty() {
        return;
    }
    if seen.insert(cleaned.to_string()) {
        tags.push(cleaned.to_string());
    }
}

/// Strips blockquote prefixes (`> `) and up to 3 leading spaces to inspect code fences.
fn strip_quote_and_indent(line: &str) -> &str {
    let mut rest = line;
    loop {
        let trimmed = rest.trim_start_matches(' ');
        let spaces = rest.len() - trimmed.len();
        if spaces <= 3 {
            if let Some(after_gt) = trimmed.strip_prefix('>') {
                rest = after_gt.strip_prefix(' ').unwrap_or(after_gt);
                continue;
            }
        }
        return trimmed;
    }
}

fn detect_opening_fence(line: &str) -> Option<(char, usize)> {
    let s = strip_quote_and_indent(line);
    let first = s.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = s.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let rest = &s[count..];
    // Per CommonMark, a backtick fence info string cannot contain backticks (otherwise inline code).
    if first == '`' && rest.contains('`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(line: &str, fence_char: char, fence_len: usize) -> bool {
    let s = strip_quote_and_indent(line);
    let count = s.chars().take_while(|&c| c == fence_char).count();
    count >= fence_len && s[count..].trim().is_empty()
}

/// Strips matched Obsidian `%%...%%` comments outside fenced/inline code while preserving line count.
fn strip_obsidian_comments_preserving_lines<'a>(lines: &[&'a str]) -> Vec<Cow<'a, str>> {
    let mut out_lines: Vec<_> = lines.iter().map(|&line| Cow::Borrowed(line)).collect();
    if !lines.iter().any(|line| line.contains("%%")) {
        return out_lines;
    }

    // Only lines with candidate markers need an inline code mask.
    let mut markers: Vec<(usize, usize)> = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for (li, line) in lines.iter().enumerate() {
        if let Some((fc, fl)) = fence {
            if is_closing_fence(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = detect_opening_fence(line) {
            fence = Some(opened);
            continue;
        }
        if !line.contains("%%") {
            continue;
        }
        let mut mask = vec![false; line.len()];
        mark_inline_code_bytes(line, &mut mask);
        let bytes = line.as_bytes();
        let mut bi = 0;
        while bi + 1 < bytes.len() {
            if !mask[bi] && !mask[bi + 1] && bytes[bi] == b'%' && bytes[bi + 1] == b'%' {
                markers.push((li, bi));
                bi += 2;
            } else {
                bi += 1;
            }
        }
    }

    // Pair consecutive markers and blank out the regions while preserving line boundaries.
    let mut pair_idx = 0;
    while pair_idx + 1 < markers.len() {
        let (sl, sb) = markers[pair_idx];
        let (el, eb) = markers[pair_idx + 1];
        let end_byte = eb + 2;
        if sl == el {
            replace_range_with_spaces(out_lines[sl].to_mut(), sb, end_byte);
        } else {
            let sl_len = out_lines[sl].len();
            replace_range_with_spaces(out_lines[sl].to_mut(), sb, sl_len);
            for mid_line in out_lines.iter_mut().take(el).skip(sl + 1) {
                *mid_line = Cow::Borrowed("");
            }
            replace_range_with_spaces(out_lines[el].to_mut(), 0, end_byte);
        }
        pair_idx += 2;
    }

    out_lines
}

fn replace_range_with_spaces(s: &mut String, start: usize, end: usize) {
    if start >= end || end > s.len() || !s.is_char_boundary(start) || !s.is_char_boundary(end) {
        return;
    }
    let width = end - start;
    s.replace_range(start..end, &" ".repeat(width));
}

fn mark_inline_code_bytes(line: &str, mask: &mut [bool]) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - start;
            if let Some(close_end) = find_closing_backticks(bytes, i, tick_len) {
                for m in &mut mask[start..close_end] {
                    *m = true;
                }
                i = close_end;
            }
        } else {
            i += 1;
        }
    }
}

fn find_closing_backticks(bytes: &[u8], from: usize, tick_len: usize) -> Option<usize> {
    let mut j = from;
    while j < bytes.len() {
        if bytes[j] == b'`' {
            let run_start = j;
            while j < bytes.len() && bytes[j] == b'`' {
                j += 1;
            }
            if j - run_start == tick_len {
                return Some(j);
            }
        } else {
            j += 1;
        }
    }
    None
}

/// Replaces inline code spans `` `...` `` with spaces of the same byte length so indices stay valid.
fn mask_inline_code(line: &str) -> Cow<'_, str> {
    if !line.contains('`') {
        return Cow::Borrowed(line);
    }
    let bytes = line.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - start;
            if let Some(close_end) = find_closing_backticks(bytes, i, tick_len) {
                out.resize(out.len() + (close_end - start), b' ');
                i = close_end;
            } else {
                out.extend_from_slice(&bytes[start..i]);
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }

    String::from_utf8(out)
        .map(Cow::Owned)
        .unwrap_or(Cow::Borrowed(line))
}

fn parse_atx_heading(line: &str, line_no: usize) -> Option<HeadingEntry> {
    let trimmed_left = line.trim_start_matches(' ');
    let leading = line.len() - trimmed_left.len();
    if leading > 3 || !trimmed_left.starts_with('#') {
        return None;
    }

    let hashes = trimmed_left.bytes().take_while(|&b| b == b'#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }

    let after = &trimmed_left[hashes..];
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }

    let mut text = after.trim();
    // Strip optional CommonMark closing hashes (`## Title ##`).
    let without_trailing_hashes = text.trim_end_matches('#');
    if without_trailing_hashes.len() < text.len()
        && (without_trailing_hashes.is_empty()
            || without_trailing_hashes.ends_with(' ')
            || without_trailing_hashes.ends_with('\t'))
    {
        text = without_trailing_hashes.trim_end();
    }

    if text.is_empty() {
        return None;
    }

    Some(HeadingEntry {
        level: hashes as u8,
        text: text.to_string(),
        line: line_no,
        slug: heading_slug(text),
    })
}

fn extract_wikilinks_from_segment(line: &str, line_no: usize, out: &mut Vec<WikiLinkRef>) {
    if !line.contains("[[") {
        return;
    }
    let bytes = line.as_bytes();
    let mut i = 0;

    while i + 1 < bytes.len() {
        let is_embed = bytes[i] == b'!' && i + 2 < bytes.len() && bytes[i + 1] == b'[' && bytes[i + 2] == b'[';
        let is_link = !is_embed && bytes[i] == b'[' && bytes[i + 1] == b'[';

        if !is_embed && !is_link {
            i += 1;
            continue;
        }

        // Skip escaped `\[[` or `\![[`.
        if i > 0 && bytes[i - 1] == b'\\' {
            i += if is_embed { 3 } else { 2 };
            continue;
        }

        let open_end = i + if is_embed { 3 } else { 2 };
        let Some(rel_close) = line[open_end..].find("]]") else {
            break;
        };
        let close_start = open_end + rel_close;
        let inner = &line[open_end..close_start];
        let raw = &line[i..close_start + 2];

        if !inner.trim().is_empty() {
            let (target_and_heading, alias) = split_wikilink_alias(inner);
            let (target, heading) = split_wikilink_heading(target_and_heading);
            out.push(WikiLinkRef {
                raw: raw.to_string(),
                target: target.trim().to_string(),
                heading: heading
                    .map(|h| h.trim().to_string())
                    .filter(|h| !h.is_empty()),
                alias: alias
                    .map(|a| a.trim().to_string())
                    .filter(|a| !a.is_empty()),
                is_embed,
                line: line_no,
            });
        }

        i = close_start + 2;
    }
}

fn split_wikilink_alias(inner: &str) -> (&str, Option<&str>) {
    if let Some((left, right)) = inner.split_once("\\|") {
        return (left, Some(right));
    }
    if let Some((left, right)) = inner.split_once('|') {
        return (left, Some(right));
    }
    (inner, None)
}

fn split_wikilink_heading(target_part: &str) -> (&str, Option<&str>) {
    if let Some((target, heading)) = target_part.split_once('#') {
        (target, Some(heading))
    } else {
        (target_part, None)
    }
}

fn url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:https?|ftp|mailto|obsidian)://[^\s<>)\]]+|mailto:[^\s<>)\]]+").unwrap())
}

fn md_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[[^\]]*\]\([^)]*\)").unwrap())
}

fn wikilink_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[\[[^\]]+\]\]").unwrap())
}

fn extract_inline_tags(
    line_no_inline_code: &str,
    tags: &mut Vec<String>,
    seen: &mut HashSet<String>,
) {
    if !line_no_inline_code.contains('#') {
        return;
    }

    // Mask wikilinks, markdown links, and bare URLs so `#heading` / `#anchor` never becomes a tag.
    let masked = wikilink_regex().replace_all(line_no_inline_code, " ");
    let masked = md_link_regex().replace_all(&masked, " ");
    let masked = url_regex().replace_all(&masked, " ");

    let chars: Vec<(usize, char)> = masked.char_indices().collect();
    let mut idx = 0;
    while idx < chars.len() {
        let (byte_pos, ch) = chars[idx];
        if ch != '#' {
            idx += 1;
            continue;
        }

        // Must be at start of line or preceded by whitespace or Chinese opening/separator punctuation.
        let prev_ok = if idx == 0 {
            true
        } else {
            let prev = chars[idx - 1].1;
            prev.is_whitespace()
                || matches!(prev, '，' | '。' | '；' | '：' | '、' | '（' | '【' | '《')
        };
        if !prev_ok {
            idx += 1;
            continue;
        }

        // Must not be `##...` or `# ` (heading).
        if idx + 1 >= chars.len() {
            break;
        }
        let next = chars[idx + 1].1;
        if next == '#' || !is_tag_char(next) || next == '/' {
            idx += 1;
            continue;
        }

        let start_byte = byte_pos + 1;
        let mut end_idx = idx + 1;
        while end_idx < chars.len() && is_tag_char(chars[end_idx].1) {
            end_idx += 1;
        }
        let end_byte = if end_idx < chars.len() {
            chars[end_idx].0
        } else {
            masked.len()
        };

        let candidate = masked[start_byte..end_byte].trim_end_matches('/');
        if is_valid_tag(candidate) {
            push_tag(tags, seen, candidate);
        }
        idx = end_idx;
    }
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

fn is_valid_tag(tag: &str) -> bool {
    if tag.is_empty() {
        return false;
    }
    // Obsidian tags must contain at least one non-digit character (so `#123` is not a tag).
    tag.chars().any(|c| !c.is_ascii_digit())
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x309F // Hiragana
            | 0x30A0..=0x30FF // Katakana
            | 0x3400..=0x4DBF // CJK Ext A
            | 0x4E00..=0x9FFF // CJK Unified Ideographs
            | 0xAC00..=0xD7AF // Hangul Syllables
            | 0xF900..=0xFAFF // CJK Compatibility Ideographs
            | 0x20000..=0x2FA1F // CJK Ext B..F
    )
}

fn count_cjk_aware_words(text: &str) -> usize {
    let mut count = 0usize;
    let mut in_word = false;

    for ch in text.chars() {
        if is_cjk_char(ch) {
            if in_word {
                count += 1;
                in_word = false;
            }
            count += 1;
        } else if ch.is_alphanumeric() {
            in_word = true;
        } else if in_word && (ch == '\'' || ch == '-') {
            // Keep hyphenated/apostrophe Latin words together if followed by alphanumeric.
            continue;
        } else if in_word {
            count += 1;
            in_word = false;
        }
    }

    if in_word {
        count += 1;
    }
    count
}

fn build_plain_snippet(body_lines: &[Cow<'_, str>]) -> String {
    let mut pieces: Vec<String> = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut approx_chars = 0usize;

    for line in body_lines {
        if let Some((fc, fl)) = fence {
            if is_closing_fence(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = detect_opening_fence(line) {
            fence = Some(opened);
            continue;
        }

        let cleaned = clean_markdown_line_for_snippet(line);
        if cleaned.is_empty() {
            continue;
        }

        approx_chars += cleaned.chars().count() + 1;
        pieces.push(cleaned);
        if approx_chars > SNIPPET_MAX_CHARS + 40 {
            break;
        }
    }

    let joined = pieces.join(" ");
    let collapsed: String = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&collapsed, SNIPPET_MAX_CHARS)
}

fn clean_markdown_line_for_snippet(line: &str) -> String {
    let mut s = line.trim();
    if s.is_empty() {
        return String::new();
    }

    // Skip horizontal rules and bare math delimiters.
    if s == "$$"
        || (s.len() >= 3 && s.chars().all(|c| c == '-' || c == '*' || c == '_' || c == ' '))
    {
        return String::new();
    }

    // Strip blockquote markers.
    while let Some(after_gt) = s.strip_prefix('>') {
        s = after_gt.trim_start();
    }

    // Strip Obsidian callout directive (`[!note]- Title` -> `Title`).
    if s.starts_with("[!") {
        if let Some(close) = s.find(']') {
            let after = s[close + 1..].trim_start_matches(['+', '-']).trim_start();
            s = after;
        }
    }

    // Strip ATX heading markers.
    if s.starts_with('#') {
        let hashes = s.bytes().take_while(|&b| b == b'#').count();
        if hashes <= 6 && s[hashes..].starts_with([' ', '\t']) {
            s = s[hashes..].trim();
        }
    }

    // Strip task/list bullets (`- [ ] `, `- `, `* `, `1. `).
    if let Some(rest) = s
        .strip_prefix("- [ ] ")
        .or_else(|| s.strip_prefix("- [x] "))
        .or_else(|| s.strip_prefix("- [X] "))
        .or_else(|| s.strip_prefix("- "))
        .or_else(|| s.strip_prefix("* "))
        .or_else(|| s.strip_prefix("+ "))
    {
        s = rest.trim_start();
    } else if let Some(dot_idx) = s.find(". ") {
        if dot_idx > 0 && dot_idx <= 4 && s[..dot_idx].bytes().all(|b| b.is_ascii_digit()) {
            s = s[dot_idx + 2..].trim_start();
        }
    }

    // Remove embeds `![[...]]`, unwrap wikilinks `[[Target|Alias]]` -> `Alias` or `Target`.
    let unwrapped = unwrap_links_for_snippet(s);
    let cleaned = unwrapped
        .replace("**", "")
        .replace("__", "")
        .replace("~~", "")
        .replace('`', "");

    cleaned.trim().to_string()
}

fn unwrap_links_for_snippet(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        // Skip embeds `![[...]]`.
        if bytes[i] == b'!' && i + 2 < bytes.len() && bytes[i + 1] == b'[' && bytes[i + 2] == b'[' {
            if let Some(rel_close) = s[i + 3..].find("]]") {
                i = i + 3 + rel_close + 2;
                continue;
            }
        }
        // Unwrap wikilinks `[[Target#H|Alias]]`.
        if bytes[i] == b'[' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(rel_close) = s[i + 2..].find("]]") {
                let inner = &s[i + 2..i + 2 + rel_close];
                let (target_part, alias) = split_wikilink_alias(inner);
                let display = alias
                    .filter(|a| !a.trim().is_empty())
                    .unwrap_or_else(|| split_wikilink_heading(target_part).0);
                out.push_str(display.trim());
                i = i + 2 + rel_close + 2;
                continue;
            }
        }
        // Unwrap Markdown links `[text](url)` and skip images `![alt](url)`.
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some((alt, end_idx)) = parse_md_link_at(s, i + 1) {
                let _ = alt;
                i = end_idx;
                continue;
            }
        }
        if bytes[i] == b'[' {
            if let Some((text, end_idx)) = parse_md_link_at(s, i) {
                out.push_str(text);
                i = end_idx;
                continue;
            }
        }

        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn parse_md_link_at(s: &str, start_bracket: usize) -> Option<(&str, usize)> {
    let close_bracket = s[start_bracket + 1..].find(']')? + start_bracket + 1;
    if !s[close_bracket + 1..].starts_with('(') {
        return None;
    }
    let close_paren = s[close_bracket + 2..].find(')')? + close_bracket + 2;
    Some((&s[start_bracket + 1..close_bracket], close_paren + 1))
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut iter = s.char_indices();
    if let Some((idx, _)) = iter.nth(max_chars) {
        let mut truncated = s[..idx].trim_end().to_string();
        if truncated.chars().count() >= max_chars {
            if let Some((cut, _)) = truncated.char_indices().nth(max_chars.saturating_sub(1)) {
                truncated.truncate(cut);
            }
        }
        truncated.push('…');
        truncated
    } else {
        s.to_string()
    }
}

// ============================================================================
// ADR-0007 Semantic Sections & check/ Question Metadata Extraction
// ============================================================================

fn strip_leading_section_numbering(title: &str) -> &str {
    let mut s = title.trim();
    // Strip optional leading Chinese/ASCII numbering like `1. `, `2、`, `（一）`, `(1)`
    if let Some(rest) = s.strip_prefix('（').or_else(|| s.strip_prefix('(')) {
        if let Some(close) = rest.find(['）', ')']) {
            if close > 0 && close <= 6 {
                s = rest[close + rest[close..].chars().next().map_or(1, char::len_utf8)..]
                    .trim_start();
            }
        }
    }
    let bytes = s.as_bytes();
    let mut digit_end = 0usize;
    while digit_end < bytes.len()
        && (bytes[digit_end].is_ascii_digit() || bytes[digit_end] == b'.')
    {
        digit_end += 1;
    }
    if digit_end > 0 && digit_end < s.len() {
        let after = &s[digit_end..];
        if let Some(rest) = after
            .strip_prefix(' ')
            .or_else(|| after.strip_prefix('\t'))
            .or_else(|| after.strip_prefix('、'))
            .or_else(|| after.strip_prefix(')'))
            .or_else(|| after.strip_prefix('）'))
        {
            s = rest.trim_start();
        }
    }
    s.trim_start_matches(['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'])
        .strip_prefix('、')
        .map(str::trim_start)
        .unwrap_or(s)
}

fn classify_semantic_kinds(raw_title: &str) -> Vec<&'static str> {
    let cleaned = raw_title
        .trim()
        .replace("**", "")
        .replace("__", "")
        .replace('`', "");
    let title = strip_leading_section_numbering(&cleaned);
    if title.is_empty() || title.contains("回查") {
        return Vec::new();
    }

    let mut kinds = Vec::new();
    let signal_keys = [
        "解题信号",
        "触发信号",
        "做题信号",
        "题型信号",
        "识别信号",
        "切入点",
        "思路切入",
    ];
    let precondition_keys = [
        "成立前提",
        "适用前提",
        "前提条件",
        "适用条件",
        "前提边界",
        "边界条件",
        "前提与反例",
    ];
    let counterexample_keys = [
        "反例",
        "假信号",
        "伪装变式",
        "易错点",
        "易错",
        "避坑",
        "陷阱",
        "常见误区",
        "失效边界",
    ];
    let mistake_keys = ["常见错因", "错题复盘", "错因", "复盘", "卡点", "失分点"];
    let summary_keys = [
        "核心总结",
        "核心结论",
        "本章小结",
        "考场落点",
        "一句话落点",
        "总结",
        "小结",
        "结论",
        "落点",
    ];

    if signal_keys.iter().any(|k| title.contains(k))
        || title == "信号"
        || title.starts_with("信号：")
        || title.starts_with("信号:")
        || title.starts_with("信号与")
    {
        kinds.push("signal");
    }
    if precondition_keys.iter().any(|k| title.contains(k))
        || title == "前提"
        || title.starts_with("前提：")
        || title.starts_with("前提:")
    {
        kinds.push("precondition");
    }
    if counterexample_keys.iter().any(|k| title.contains(k)) {
        kinds.push("counterexample");
    }
    if mistake_keys.iter().any(|k| title.contains(k)) {
        kinds.push("mistake");
    }
    if summary_keys.iter().any(|k| title.contains(k)) {
        kinds.push("summary");
    }
    kinds
}

fn parse_callout_header(line: &str) -> Option<&str> {
    let trimmed = line.trim_start();
    let after_gt = trimmed.strip_prefix('>')?.trim_start();
    if !after_gt.starts_with("[!") {
        return None;
    }
    let close = after_gt.find(']')?;
    let title = after_gt[close + 1..]
        .trim_start_matches(['+', '-'])
        .trim();
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

fn extract_inline_semantic_label(line: &str) -> Option<(Vec<&'static str>, String, String)> {
    let mut s = line.trim();
    if s.is_empty() || s.starts_with('#') {
        return None;
    }
    while let Some(after_gt) = s.strip_prefix('>') {
        s = after_gt.trim_start();
    }
    if s.starts_with("[!") {
        return None;
    }
    if let Some(rest) = s
        .strip_prefix("- ")
        .or_else(|| s.strip_prefix("* "))
        .or_else(|| s.strip_prefix("+ "))
    {
        s = rest.trim_start();
    }

    let (raw_label, raw_body) = s
        .split_once('：')
        .or_else(|| s.split_once(':'))?;
    let label = raw_label
        .replace("**", "")
        .replace("__", "")
        .replace('`', "")
        .trim()
        .to_string();
    // Avoid matching full sentences before a colon; semantic labels are short headers.
    if label.is_empty() || label.chars().count() > 16 {
        return None;
    }
    let kinds = classify_semantic_kinds(&label);
    if kinds.is_empty() {
        return None;
    }
    let body = clean_markdown_line_for_snippet(raw_body.trim_start_matches("**").trim());
    if body.is_empty() {
        return None;
    }
    Some((kinds, label, body))
}

struct ActiveSemanticHeading {
    kinds: Vec<&'static str>,
    heading: String,
    level: u8,
    line: usize,
    lines: Vec<String>,
}

fn flush_active_semantic(active: ActiveSemanticHeading, out: &mut Vec<SemanticSection>) {
    let joined = active.lines.join(" ");
    let collapsed: String = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = truncate_chars(&collapsed, SEMANTIC_SECTION_MAX_CHARS);
    for kind in active.kinds {
        out.push(SemanticSection {
            kind: kind.to_string(),
            heading: active.heading.clone(),
            line: active.line,
            text: text.clone(),
        });
    }
}

fn extract_semantic_sections(
    body_lines: &[Cow<'_, str>],
    body_start_idx: usize,
) -> Vec<SemanticSection> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut active_heading: Option<ActiveSemanticHeading> = None;
    let mut active_callout: Option<ActiveSemanticHeading> = None;

    for (offset, line) in body_lines.iter().enumerate() {
        let line_no = body_start_idx + offset + 1;

        if let Some((fc, fl)) = fence {
            if is_closing_fence(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = detect_opening_fence(line) {
            fence = Some(opened);
            continue;
        }

        if let Some(callout) = active_callout.take() {
            let trimmed = line.trim_start();
            if let Some(after_gt) = trimmed.strip_prefix('>') {
                let mut cur = callout;
                let cleaned = clean_markdown_line_for_snippet(after_gt);
                if !cleaned.is_empty() {
                    cur.lines.push(cleaned);
                }
                active_callout = Some(cur);
                continue;
            } else {
                flush_active_semantic(callout, &mut out);
            }
        }

        if let Some(heading) = parse_atx_heading(line, line_no) {
            let kinds = classify_semantic_kinds(&heading.text);
            if let Some(prev) = active_heading.take() {
                if !kinds.is_empty() || heading.level <= prev.level {
                    flush_active_semantic(prev, &mut out);
                } else {
                    let mut cur = prev;
                    cur.lines.push(heading.text.clone());
                    active_heading = Some(cur);
                    continue;
                }
            }
            if !kinds.is_empty() {
                active_heading = Some(ActiveSemanticHeading {
                    kinds,
                    heading: heading.text,
                    level: heading.level,
                    line: line_no,
                    lines: Vec::new(),
                });
            }
            continue;
        }

        if let Some(callout_title) = parse_callout_header(line) {
            let kinds = classify_semantic_kinds(callout_title);
            if !kinds.is_empty() {
                active_callout = Some(ActiveSemanticHeading {
                    kinds,
                    heading: callout_title.to_string(),
                    level: 6,
                    line: line_no,
                    lines: Vec::new(),
                });
                continue;
            }
        }

        if let Some((kinds, label, body)) = extract_inline_semantic_label(line) {
            let already_covered = active_heading
                .as_ref()
                .is_some_and(|ah| kinds.iter().all(|k| ah.kinds.contains(k)));
            if !already_covered {
                for kind in kinds {
                    out.push(SemanticSection {
                        kind: kind.to_string(),
                        heading: label.clone(),
                        line: line_no,
                        text: truncate_chars(&body, SEMANTIC_SECTION_MAX_CHARS),
                    });
                }
            }
        }

        if let Some(cur) = active_heading.as_mut() {
            let cleaned = clean_markdown_line_for_snippet(line);
            if !cleaned.is_empty() {
                cur.lines.push(cleaned);
            }
        }
    }

    if let Some(callout) = active_callout {
        flush_active_semantic(callout, &mut out);
    }
    if let Some(heading) = active_heading {
        flush_active_semantic(heading, &mut out);
    }
    out.sort_by_key(|sec| sec.line);
    out
}

fn is_flashcard_tag(tag: &str) -> bool {
    let lower = tag.to_ascii_lowercase();
    lower == "flashcards" || lower.starts_with("flashcards/")
}

fn unwrap_knowledge_target(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'').trim();
    if trimmed.is_empty() {
        return None;
    }
    let inner = trimmed
        .strip_prefix("[[")
        .and_then(|s| s.strip_suffix("]]"))
        .unwrap_or(trimmed);
    let (before_alias, _) = split_wikilink_alias(inner);
    let (target, _) = split_wikilink_heading(before_alias);
    let clean = target.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

fn push_unique_str(vec: &mut Vec<String>, seen: &mut HashSet<String>, value: &str) {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return;
    }
    let key = trimmed.to_lowercase();
    if seen.insert(key) {
        vec.push(trimmed.to_string());
    }
}

fn looks_like_choice_option(line: &str) -> bool {
    let t = line.trim_start();
    let bytes = t.as_bytes();
    bytes.len() >= 2
        && matches!(bytes[0], b'A'..=b'F')
        && matches!(bytes[1], b'.' | b')' | b' ' | b'\t')
        || t.starts_with("A、")
        || t.starts_with("B、")
        || t.starts_with("C、")
        || t.starts_with("D、")
}

fn is_archive_question_heading(text: &str) -> bool {
    let t = text.trim();
    t.starts_with("原题")
        || t.starts_with("变式")
        || t.starts_with("母题")
        || t.starts_with("迁移题")
        || t.starts_with("例题")
        || t.starts_with("题目")
        || (t.starts_with('第') && t.contains('题'))
        || (t.starts_with('题')
            && t.chars().nth(1).is_some_and(|c| c.is_ascii_digit() || c == ' '))
}

fn extract_check_metadata(
    path: &VaultPath,
    properties: &BTreeMap<String, Value>,
    tags: &[String],
    body_lines: &[Cow<'_, str>],
) -> Option<CheckMetadata> {
    let decks: Vec<String> = tags
        .iter()
        .filter(|t| is_flashcard_tag(t))
        .cloned()
        .collect();
    let is_check_path = path.as_str().starts_with("check/");
    if !is_check_path && decks.is_empty() {
        return None;
    }

    let mut knowledge_links = Vec::new();
    let mut seen_klinks = HashSet::new();
    for raw in extract_string_list(properties, &["knowledge", "知识点"], false) {
        if let Some(target) = unwrap_knowledge_target(&raw) {
            push_unique_str(&mut knowledge_links, &mut seen_klinks, &target);
        }
    }

    let mut mistake_reasons = Vec::new();
    let mut seen_mistakes = HashSet::new();
    for raw in extract_string_list(
        properties,
        &["mistake_reasons", "mistakeReasons", "错因"],
        false,
    ) {
        for part in raw.split(['、', ',', '，', ';', '；']) {
            push_unique_str(&mut mistake_reasons, &mut seen_mistakes, part);
        }
    }

    let mut question_count = 0usize;
    let mut question_kinds = Vec::new();
    let mut seen_kinds = HashSet::new();
    let mut archive_heading_count = 0usize;
    let mut fence: Option<(char, usize)> = None;

    for (idx, line) in body_lines.iter().enumerate() {
        if let Some((fc, fl)) = fence {
            if is_closing_fence(line, fc, fl) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = detect_opening_fence(line) {
            fence = Some(opened);
            continue;
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Capture inline mistake reasons like `> 错因：条件遗漏、切入点没想到`
        let stripped_prefix = trimmed
            .trim_start_matches('>')
            .trim_start()
            .trim_start_matches(['-', '*', '+'])
            .trim_start()
            .replace("**", "");
        if let Some(rest) = stripped_prefix
            .strip_prefix("错因：")
            .or_else(|| stripped_prefix.strip_prefix("错因:"))
            .or_else(|| stripped_prefix.strip_prefix("常见错因："))
            .or_else(|| stripped_prefix.strip_prefix("常见错因:"))
        {
            for part in rest.split(['、', ',', '，', ';', '；']) {
                let clean = clean_markdown_line_for_snippet(part);
                if !clean.is_empty() && clean.chars().count() <= 32 {
                    push_unique_str(&mut mistake_reasons, &mut seen_mistakes, &clean);
                }
            }
        }

        if let Some(heading) = parse_atx_heading(line, idx + 1) {
            if is_archive_question_heading(&heading.text) {
                archive_heading_count += 1;
            }
            continue;
        }

        if trimmed == "?" || trimmed == "??" {
            question_count += 1;
            let mut has_option = false;
            let mut back = idx;
            while back > 0 {
                back -= 1;
                let prev = body_lines[back].trim();
                if prev.is_empty() || prev.starts_with('#') {
                    break;
                }
                if looks_like_choice_option(prev) {
                    has_option = true;
                    break;
                }
            }
            let kind = if has_option { "choice" } else { "qa" };
            push_unique_str(&mut question_kinds, &mut seen_kinds, kind);
            continue;
        }

        let masked = mask_inline_code(line);
        if masked.contains("::") {
            question_count += 1;
            let kind = if trimmed.contains("【判断】") {
                "judge"
            } else {
                "card"
            };
            push_unique_str(&mut question_kinds, &mut seen_kinds, kind);
            continue;
        }

        if !decks.is_empty() && masked.matches("==").count() >= 2 {
            question_count += 1;
            push_unique_str(&mut question_kinds, &mut seen_kinds, "cloze");
        }
    }

    if question_count == 0 && archive_heading_count > 0 {
        question_count = archive_heading_count;
        push_unique_str(&mut question_kinds, &mut seen_kinds, "archive");
    }

    question_kinds.sort();

    Some(CheckMetadata {
        is_check_note: true,
        question_count,
        decks,
        knowledge_links,
        mistake_reasons,
        question_kinds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserves_code_and_borrows_unchanged_lines_around_comments() {
        let lines = [
            "正文 `%%`",
            "```",
            "%% inside code %%",
            "```",
            "开头%%",
            "中间",
            "%%结尾",
        ];
        let clean = strip_obsidian_comments_preserving_lines(&lines);
        assert!(matches!(clean[0], Cow::Borrowed("正文 `%%`")));
        assert!(matches!(clean[2], Cow::Borrowed("%% inside code %%")));
        assert_eq!(&clean[4..], &["开头  ", "", "  结尾"]);
    }

    #[test]
    fn parses_yaml_chinese_keys_arrays_and_scalars() {
        let path = VaultPath::parse("What I Own/Computers/笔记本.md").unwrap();
        let md = concat!(
            "\u{FEFF}---\n",
            "类型: 电脑配件\n",
            "类别: 电脑\n",
            "商品名称: \"机械革命耀世15Pro\"\n",
            "\"review date\": 2026-01-15\n",
            "数量: 1\n",
            "购买金额: 6699.5\n",
            "订单号: 240610-645802237752908\n",
            "规格: i7-13650HX,16GB,1TB SSD\n",
            "tags: [硬件, \"外设, 配件\"]\n",
            "aliases:\n",
            "  - 游戏本\n",
            "  - 'My Laptop'\n",
            "cssclasses:\n",
            "  - center-figures\n",
            "human_reviewed: true # comment\n",
            "---\n",
            "![[What I Own/Computers/assets/laptop.png|400]]\n",
        );

        let rec = parse_markdown_note(&path, md, md.len() as u64, 1000, 2000);
        assert_eq!(rec.title, "笔记本");
        assert_eq!(rec.folder, "What I Own/Computers");
        assert_eq!(rec.ext, "md");
        assert_eq!(rec.human_reviewed, Some(true));
        assert_eq!(rec.tags, vec!["硬件", "外设, 配件"]);
        assert_eq!(rec.aliases, vec!["游戏本", "My Laptop"]);
        assert_eq!(rec.cssclasses, vec!["center-figures"]);
        assert_eq!(rec.properties.get("类型"), Some(&json!("电脑配件")));
        assert_eq!(rec.properties.get("review date"), Some(&json!("2026-01-15")));
        assert_eq!(rec.properties.get("数量"), Some(&json!(1)));
        assert_eq!(rec.properties.get("购买金额"), Some(&json!(6699.5)));
        assert_eq!(
            rec.properties.get("订单号"),
            Some(&json!("240610-645802237752908"))
        );
        assert_eq!(
            rec.properties.get("规格"),
            Some(&json!("i7-13650HX,16GB,1TB SSD"))
        );
        // What I Own is not a draft candidate
        assert!(!rec.is_draft);
        assert!(rec.draft_missing.is_empty());
        assert_eq!(rec.links.len(), 1);
        assert!(rec.links[0].is_embed);
        assert_eq!(rec.links[0].target, "What I Own/Computers/assets/laptop.png");
        assert_eq!(rec.links[0].alias.as_deref(), Some("400"));
        assert_eq!(rec.links[0].line, 18);
    }

    #[test]
    fn merges_yaml_and_inline_tags_ignoring_code_urls_headings_and_comments() {
        let path = VaultPath::parse("knowledge/一元函数的求导法则.md").unwrap();
        let md = concat!(
            "---\n",
            "tags:\n",
            "  - '#微积分'\n",
            "  - 一元微分\n",
            "human_reviewed: false\n",
            "---\n",
            "# 一级标题\n",
            "## 二级标题\n",
            "正文包含 #一元微分 和 #导数/高阶 以及 #408考研，还有 #微积分。\n",
            "忽略纯数字 #123 与转义 \\#escaped 与双井 ##notatag 与词内 word#notatag。\n",
            "忽略链接 https://example.com/doc#section 和 [锚点](a.md#frag) 和 [[笔记#章节]]。\n",
            "忽略行内代码 `#code_tag` 和 ``#double_code``。\n",
            "%% 忽略注释里的 #comment_tag %%\n",
            "```rust\n",
            "// #fenced_tag\n",
            "let x = \"#another\";\n",
            "```\n",
            "~~~python\n",
            "# tilde_fenced_tag\n",
            "~~~\n",
            "代码块之后 #有效标签\n",
        );

        let rec = parse_markdown_note(&path, md, md.len() as u64, 10, 20);
        assert_eq!(
            rec.tags,
            vec!["微积分", "一元微分", "导数/高阶", "408考研", "有效标签"]
        );
        assert_eq!(rec.headings.len(), 2);
        assert_eq!(rec.headings[0].level, 1);
        assert_eq!(rec.headings[0].text, "一级标题");
        assert_eq!(rec.headings[0].line, 7);
        assert_eq!(rec.headings[0].slug, "一级标题");
        assert_eq!(rec.headings[1].level, 2);
        assert_eq!(rec.headings[1].line, 8);
    }

    #[test]
    fn extracts_headings_wikilinks_and_embeds_with_exact_lines() {
        let path = VaultPath::parse("check/泰勒检测.md").unwrap();
        let md = concat!(
            "---\n",
            "knowledge:\n",
            "  - \"[[泰勒定理与常用公式]]\"\n",
            "---\n",
            "## Hello, World! ##\n",
            "### 1.2 隐函数与链式法则\n",
            "由 [[多元复合函数求导#偏导|链式法则]] 与 ![[assets/graph.svg|320]] 得证。\n",
            "表格里 [[矩阵分解\\|QR分解]] 和本地 [[#Hello, World!]]。\n",
            "行内代码 `[[NotALink]]` 和转义 \\[[AlsoNot]]。\n",
            "```md\n",
            "## Not a heading\n",
            "[[FencedLink]]\n",
            "```\n",
        );

        let rec = parse_markdown_note(&path, md, md.len() as u64, 1, 2);
        assert_eq!(rec.headings.len(), 2);
        assert_eq!(rec.headings[0].text, "Hello, World!");
        assert_eq!(rec.headings[0].slug, "hello-world");
        assert_eq!(rec.headings[0].line, 5);
        assert_eq!(rec.headings[1].level, 3);
        assert_eq!(rec.headings[1].slug, "1-2-隐函数与链式法则");
        assert_eq!(rec.headings[1].line, 6);

        assert_eq!(rec.links.len(), 5);
        assert_eq!(rec.links[0].target, "泰勒定理与常用公式");
        assert_eq!(rec.links[0].line, 3);
        assert!(!rec.links[0].is_embed);

        assert_eq!(rec.links[1].target, "多元复合函数求导");
        assert_eq!(rec.links[1].heading.as_deref(), Some("偏导"));
        assert_eq!(rec.links[1].alias.as_deref(), Some("链式法则"));
        assert_eq!(rec.links[1].line, 7);

        assert_eq!(rec.links[2].target, "assets/graph.svg");
        assert_eq!(rec.links[2].alias.as_deref(), Some("320"));
        assert!(rec.links[2].is_embed);
        assert_eq!(rec.links[2].line, 7);

        assert_eq!(rec.links[3].target, "矩阵分解");
        assert_eq!(rec.links[3].alias.as_deref(), Some("QR分解"));
        assert_eq!(rec.links[3].line, 8);

        assert_eq!(rec.links[4].target, "");
        assert_eq!(rec.links[4].heading.as_deref(), Some("Hello, World!"));
        assert_eq!(rec.links[4].line, 8);
    }

    #[test]
    fn detects_draft_status_and_missing_fields_accurately() {
        let p_knowledge = VaultPath::parse("knowledge/新草稿.md").unwrap();
        let missing_both = parse_markdown_note(&p_knowledge, "内容", 6, 0, 0);
        assert!(missing_both.is_draft);
        assert_eq!(missing_both.draft_missing, vec!["human_reviewed", "tags"]);

        let missing_review = parse_markdown_note(
            &p_knowledge,
            "---\ntags: [微积分]\nhuman_reviewed: false\n---\n内容",
            40,
            0,
            0,
        );
        assert!(missing_review.is_draft);
        assert_eq!(missing_review.draft_missing, vec!["human_reviewed"]);

        let missing_tags = parse_markdown_note(
            &p_knowledge,
            "---\ntags: []\nhuman_reviewed: true\n---\n内容",
            40,
            0,
            0,
        );
        assert!(missing_tags.is_draft);
        assert_eq!(missing_tags.draft_missing, vec!["tags"]);

        let complete = parse_markdown_note(
            &p_knowledge,
            "---\ntags: [微积分]\nhuman_reviewed: true\n---\n内容",
            40,
            0,
            0,
        );
        assert!(!complete.is_draft);
        assert!(complete.draft_missing.is_empty());

        let p_book = VaultPath::parse("book/讲义.md").unwrap();
        let book_note = parse_markdown_note(&p_book, "没有属性", 12, 0, 0);
        assert!(!book_note.is_draft);
        assert!(book_note.draft_missing.is_empty());
    }

    #[test]
    fn computes_cjk_word_count_and_clean_snippet() {
        let path = VaultPath::parse("knowledge/测试.md").unwrap();
        let long_cjk = "微积分研究函数的极限导数与积分性质。".repeat(20);
        let md = format!(
            "---\ntags: [微积分]\nhuman_reviewed: true\n---\n\
%% 隐藏批注不应出现 %%\n\
%%\n多行隐藏批注\n%%\n\
## 核心定理\n\
若函数 $f$ 满足 **连续性**，参见 [[极限与连续|连续定义]] 和 Rust 2026。\n\
{long_cjk}"
        );

        let rec = parse_markdown_note(&path, &md, md.len() as u64, 0, 0);
        assert!(rec.word_count > 300);
        assert!(!rec.snippet.contains("隐藏批注"));
        assert!(!rec.snippet.contains("多行隐藏"));
        assert!(!rec.snippet.contains("human_reviewed"));
        assert!(rec.snippet.contains("核心定理"));
        assert!(rec.snippet.contains("连续定义"));
        assert!(rec.snippet.chars().count() <= SNIPPET_MAX_CHARS);
        assert!(rec.snippet.ends_with('…'));

        let short = parse_markdown_note(&path, "Rust 和 C++ 2026 极限", 20, 0, 0);
        // Rust(1) + 和(1) + C(1) + 2026(1) + 极(1) + 限(1) = 6
        assert_eq!(short.word_count, 6);
    }

    #[test]
    fn handles_triple_backtick_inline_code_without_swallowing_document() {
        let path = VaultPath::parse("knowledge/inline.md").unwrap();
        let md = "先看 ```#not_tag``` 再看 #real_tag\n## 后面标题\n";
        let rec = parse_markdown_note(&path, md, md.len() as u64, 0, 0);
        assert_eq!(rec.tags, vec!["real_tag"]);
        assert_eq!(rec.headings.len(), 1);
        assert_eq!(rec.headings[0].text, "后面标题");
    }

    #[test]
    fn handles_yaml_edge_cases_crlf_block_scalars_and_multi_inline_comments() {
        let path = VaultPath::parse("knowledge/edge.md").unwrap();
        let md = concat!(
            "---\r\n",
            "tags: [微积分, 线代] # trailing comment\r\n",
            "human_reviewed: true\r\n",
            "summary: |\r\n",
            "\t中文第一行\r\n",
            "\t中文第二行\r\n",
            "meta:\r\n",
            "  author: \"Reha #1\" # comment after quoted string\r\n",
            "  year: 2026\r\n",
            "---\r\n",
            "%% 中文注释一 %% 保留正文 %% 中文注释二 %% 结尾 #正常标签\r\n",
        );

        let rec = parse_markdown_note(&path, md, md.len() as u64, 1, 2);
        assert_eq!(rec.tags, vec!["微积分", "线代", "正常标签"]);
        assert_eq!(rec.human_reviewed, Some(true));
        assert_eq!(
            rec.properties.get("summary"),
            Some(&json!("中文第一行\n中文第二行"))
        );
        assert_eq!(
            rec.properties.get("meta"),
            Some(&json!({"author": "Reha #1", "year": 2026}))
        );
        assert!(!rec.snippet.contains("中文注释"));
        assert!(rec.snippet.contains("保留正文"));
        assert!(rec.snippet.contains("结尾"));

        // Unclosed frontmatter must not swallow document body.
        let unclosed = parse_markdown_note(&path, "---\n## 正文标题\n正文内容", 30, 0, 0);
        assert!(unclosed.properties.is_empty());
        assert_eq!(unclosed.headings.len(), 1);
        assert_eq!(unclosed.headings[0].line, 2);
        assert!(unclosed.snippet.contains("正文标题"));
    }

    #[test]
    fn extracts_adr0007_semantic_sections_and_check_question_metadata() {
        let kpath = VaultPath::parse("knowledge/洛必达法则.md").unwrap();
        let kmd = concat!(
            "---\n",
            "tags: [微积分]\n",
            "human_reviewed: true\n",
            "---\n",
            "## 解题信号\n",
            "遇到 0/0 或 ∞/∞ 未定式且分子分母易求导时触发。\n",
            "### 成立前提与反例\n",
            "要求去心邻域内分母导数不为零；反例 $x + \\sin x$ 比值极限不存在但原极限存在。\n",
            "> [!warning] 常见错因\n",
            "> 忘记检查未定式前提直接求导。\n",
            "## 本章小结\n",
            "先化简等价无穷小，再用洛必达。\n",
            "## 回查信号\n",
            "此节包含回查应忽略。\n",
        );

        let parsed_k = parse_markdown_full(&kpath, kmd, kmd.len() as u64, 10, 20);
        let kinds: Vec<&str> = parsed_k
            .semantic_sections
            .iter()
            .map(|s| s.kind.as_str())
            .collect();
        assert_eq!(
            kinds,
            vec!["signal", "precondition", "counterexample", "mistake", "summary"]
        );
        assert!(parsed_k.semantic_sections[0].text.contains("0/0"));
        assert!(parsed_k.semantic_sections[1].text.contains("分母导数不为零"));
        assert!(parsed_k.semantic_sections[3].text.contains("未定式前提"));
        assert!(parsed_k.check_meta.is_none());

        let cpath = VaultPath::parse("check/微积分信号题.md").unwrap();
        let cmd = concat!(
            "---\n",
            "knowledge:\n",
            "  - \"[[洛必达法则#成立前提|洛必达]]\"\n",
            "mistake_reasons:\n",
            "  - 条件遗漏\n",
            "---\n",
            "#flashcards/微积分/极限\n\n",
            "下列哪项满足洛必达法则条件？\n",
            "A. 仅分子趋于 0\n",
            "B. 0/0 型且导数比极限存在\n",
            "?\n",
            "B\n",
            "> 错因：切入点没想到、条件遗漏\n\n",
            "【判断】导数比不存在则原极限必不存在（ ）::错\n",
        );
        let parsed_c = parse_markdown_full(&cpath, cmd, cmd.len() as u64, 10, 20);
        let meta = parsed_c.check_meta.expect("check metadata present");
        assert!(meta.is_check_note);
        assert_eq!(meta.question_count, 2);
        assert_eq!(meta.decks, vec!["flashcards/微积分/极限"]);
        assert_eq!(meta.knowledge_links, vec!["洛必达法则"]);
        assert_eq!(meta.mistake_reasons, vec!["条件遗漏", "切入点没想到"]);
        assert_eq!(meta.question_kinds, vec!["choice", "judge"]);
    }
}
