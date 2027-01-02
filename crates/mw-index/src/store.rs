use crate::parser::{parse_markdown_full, ParsedNote};
use mw_core::{
    CheckMetadata, MwError, MwResult, NoteRecord, SearchHit, SearchQuery, SemanticSection,
    VaultPath, VaultStats,
};
use rayon::prelude::*;
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension, Transaction};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use walkdir::{DirEntry, WalkDir};

const TAG_SEP: char = '\x1F';
const INDEX_BATCH_SIZE: usize = 64;
const SCHEMA_VERSION: &str = "2";
const SIGNALS_LOWER_MAX_CHARS: usize = 2048;
const SIGNAL_EXCERPT_MAX_CHARS: usize = 160;
const SIGNAL_KIND_ORDER: [&str; 5] = [
    "signal",
    "precondition",
    "counterexample",
    "mistake",
    "summary",
];

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
    path TEXT PRIMARY KEY,
    path_lower TEXT NOT NULL,
    path_no_ext_lower TEXT NOT NULL,
    title TEXT NOT NULL,
    title_lower TEXT NOT NULL,
    folder TEXT NOT NULL,
    folder_lower TEXT NOT NULL,
    ext TEXT NOT NULL,
    size INTEGER NOT NULL,
    ctime_ms INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    human_reviewed INTEGER,
    is_draft INTEGER NOT NULL,
    is_recent_excluded INTEGER NOT NULL,
    backlinks_count INTEGER NOT NULL DEFAULT 0,
    snippet TEXT NOT NULL,
    tags_packed TEXT NOT NULL,
    tags_lower TEXT NOT NULL,
    headings_lower TEXT NOT NULL,
    signals_lower TEXT NOT NULL DEFAULT '',
    signal_kinds_packed TEXT NOT NULL DEFAULT '',
    check_meta_lower TEXT NOT NULL DEFAULT '',
    record_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_folder_lower ON notes(folder_lower);
CREATE INDEX IF NOT EXISTS idx_notes_title_lower ON notes(title_lower);
CREATE INDEX IF NOT EXISTS idx_notes_recent ON notes(is_recent_excluded, ctime_ms DESC, mtime_ms DESC);
CREATE INDEX IF NOT EXISTS idx_notes_mtime ON notes(mtime_ms DESC);

CREATE TABLE IF NOT EXISTS note_search_blob (
    note_id INTEGER PRIMARY KEY,
    blob TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS note_enrichment (
    note_id INTEGER PRIMARY KEY,
    signals_json TEXT NOT NULL,
    check_meta_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS note_tags (
    path TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (path, tag),
    FOREIGN KEY (path) REFERENCES notes(path) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);

CREATE TABLE IF NOT EXISTS note_properties (
    path TEXT NOT NULL,
    prop_key_lower TEXT NOT NULL,
    prop_key TEXT NOT NULL,
    PRIMARY KEY (path, prop_key_lower),
    FOREIGN KEY (path) REFERENCES notes(path) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_note_properties_key_lower ON note_properties(prop_key_lower);

CREATE TABLE IF NOT EXISTS note_links (
    from_path TEXT NOT NULL,
    target_stem_lower TEXT NOT NULL,
    raw_target TEXT NOT NULL,
    raw_target_no_ext_lower TEXT NOT NULL,
    has_slash INTEGER NOT NULL,
    FOREIGN KEY (from_path) REFERENCES notes(path) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_stem_lower);
CREATE INDEX IF NOT EXISTS idx_note_links_from ON note_links(from_path);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    path UNINDEXED,
    title,
    path_text,
    tags,
    headings,
    signals,
    check_meta,
    body,
    tokenize = 'trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_cjk_fts USING fts5(
    content,
    tokenize = 'unicode61'
);
"#;

/// SQLite WAL + FTS5-backed full-text, property, tag, and backlink index for a vault.
pub struct VaultIndex {
    conn: Connection,
}

impl VaultIndex {
    /// Opens or creates a persistent SQLite WAL index at `db_path`.
    pub fn open(db_path: &Path) -> MwResult<Self> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(db_path).map_err(db_err)?;
        Self::init(conn)
    }

    /// Opens an ephemeral in-memory SQLite index (ideal for fast deterministic tests).
    pub fn open_in_memory() -> MwResult<Self> {
        let conn = Connection::open_in_memory().map_err(db_err)?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> MwResult<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(db_err)?;

        let has_notes_table: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(db_err)?;

        if has_notes_table {
            let cur_version: Option<String> = conn
                .query_row(
                    "SELECT value FROM index_meta WHERE key = 'schema_version'",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .unwrap_or(None);
            if cur_version.as_deref() != Some(SCHEMA_VERSION) {
                // Index DB is a rebuildable cache; cleanly recreate tables on schema upgrade.
                conn.execute_batch(
                    "DROP TABLE IF EXISTS notes_fts;
                     DROP TABLE IF EXISTS notes_cjk_fts;
                     DROP TABLE IF EXISTS note_search_blob;
                     DROP TABLE IF EXISTS note_enrichment;
                     DROP TABLE IF EXISTS note_tags;
                     DROP TABLE IF EXISTS note_properties;
                     DROP TABLE IF EXISTS note_links;
                     DROP TABLE IF EXISTS notes;",
                )
                .map_err(db_err)?;
            }
        }

        conn.execute_batch(SCHEMA_SQL).map_err(db_err)?;
        conn.execute(
            "INSERT INTO index_meta (key, value) VALUES ('schema_version', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SCHEMA_VERSION],
        )
        .map_err(db_err)?;
        Ok(Self { conn })
    }

    /// Walks `vault_root`, parses all Markdown files in parallel via Rayon, bulk-upserts inside
    /// a single SQLite transaction, computes exact backlink counts, and returns `VaultStats`.
    pub fn index_vault(&mut self, vault_root: &Path) -> MwResult<VaultStats> {
        if !vault_root.is_dir() {
            return Err(MwError::NotFound(format!(
                "vault root is not a directory: {}",
                vault_root.display()
            )));
        }

        let started = Instant::now();
        let vault_root_str = vault_root.to_string_lossy().into_owned();
        let prev_root = get_meta(&self.conn, "vault_root")?;
        let existing_stats = if prev_root.as_deref() == Some(vault_root_str.as_str()) {
            let mut map: HashMap<String, (i64, i64)> = HashMap::new();
            let mut stmt = self
                .conn
                .prepare("SELECT path, mtime_ms, size FROM notes")
                .map_err(db_err)?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(db_err)?;
            for row in rows {
                let (p, mtime, sz) = row.map_err(db_err)?;
                map.insert(p, (mtime, sz));
            }
            map
        } else {
            HashMap::new()
        };

        let mut total_files: usize = 0;
        let mut book_all_files: usize = 0;
        let mut md_entries: Vec<(VaultPath, PathBuf)> = Vec::new();
        let mut seen_md_paths: HashSet<String> = HashSet::new();
        let mut book_md_files_total: usize = 0;

        for entry in WalkDir::new(vault_root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !should_skip_entry(e))
        {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(rel_os) = entry.path().strip_prefix(vault_root) else {
                continue;
            };
            let Ok(vpath) = VaultPath::from_relative_os_path(rel_os) else {
                continue;
            };
            if vpath.is_hidden_or_system() {
                continue;
            }

            total_files += 1;
            let is_book = vpath.as_str().starts_with("book/");
            if is_book {
                book_all_files += 1;
            }
            if vpath.is_markdown() {
                if is_book {
                    book_md_files_total += 1;
                }
                seen_md_paths.insert(vpath.as_str().to_string());
                if let Some(&(prev_mtime, prev_size)) = existing_stats.get(vpath.as_str()) {
                    if let Ok(meta) = entry.metadata() {
                        let cur_mtime = system_time_to_ms(meta.modified());
                        let cur_size = meta.len() as i64;
                        if cur_mtime == prev_mtime && cur_size == prev_size {
                            continue;
                        }
                    }
                }
                md_entries.push((vpath, entry.into_path()));
            }
        }

        // Fast incremental warm-start path when vault was previously indexed:
        // parse changed/added files in parallel, then apply all deletes, upserts,
        // and one deduplicated backlink recompute inside a single SQLite transaction.
        if !existing_stats.is_empty() {
            let deleted_paths: Vec<String> = existing_stats
                .keys()
                .filter(|p| !seen_md_paths.contains(*p))
                .cloned()
                .collect();

            let non_md_total_files = total_files.saturating_sub(seen_md_paths.len());
            let non_md_book_files = book_all_files.saturating_sub(book_md_files_total);

            let tx = self.conn.transaction().map_err(db_err)?;
            let mut affected_targets: HashSet<String> = HashSet::new();

            for del in &deleted_paths {
                delete_note_in_tx(&tx, del, &mut affected_targets)?;
            }

            for row in prepare_index_rows(&md_entries) {
                upsert_prepared_row_in_tx(&tx, &row, &mut affected_targets)?;
            }

            if !affected_targets.is_empty() {
                recompute_backlinks_for_targets(&tx, &affected_targets)?;
            }

            let duration_ms = started.elapsed().as_millis() as u64;
            set_meta(&tx, "vault_root", &vault_root_str)?;
            set_meta(&tx, "non_md_total_files", &non_md_total_files.to_string())?;
            set_meta(&tx, "non_md_book_files", &non_md_book_files.to_string())?;
            set_meta(&tx, "index_duration_ms", &duration_ms.to_string())?;
            tx.commit().map_err(db_err)?;
            return self.get_stats();
        }

        let mut markdown_files = 0;
        let mut book_md_files = 0;
        let tx = self.conn.transaction().map_err(db_err)?;
        tx.execute_batch(
            "DELETE FROM notes_fts;
             DELETE FROM notes_cjk_fts;
             DELETE FROM note_search_blob;
             DELETE FROM note_enrichment;
             DELETE FROM note_tags;
             DELETE FROM note_properties;
             DELETE FROM note_links;
             DELETE FROM notes;",
        )
        .map_err(db_err)?;

        {
            let mut stmt_note = tx
                .prepare(
                    "INSERT INTO notes (
                        path, path_lower, path_no_ext_lower, title, title_lower,
                        folder, folder_lower, ext, size, ctime_ms, mtime_ms,
                        human_reviewed, is_draft, is_recent_excluded, backlinks_count,
                        snippet, tags_packed, tags_lower, headings_lower,
                        signals_lower, signal_kinds_packed, check_meta_lower, record_json
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5,
                        ?6, ?7, ?8, ?9, ?10, ?11,
                        ?12, ?13, ?14, 0,
                        ?15, ?16, ?17, ?18,
                        ?19, ?20, ?21, ?22
                    )",
                )
                .map_err(db_err)?;
            let mut stmt_blob = tx
                .prepare("INSERT INTO note_search_blob (note_id, blob) VALUES (?1, ?2)")
                .map_err(db_err)?;
            let mut stmt_enrich = tx
                .prepare(
                    "INSERT INTO note_enrichment (note_id, signals_json, check_meta_json)
                     VALUES (?1, ?2, ?3)",
                )
                .map_err(db_err)?;
            let mut stmt_fts = tx
                .prepare(
                    "INSERT INTO notes_fts (
                        rowid, path, title, path_text, tags, headings, signals, check_meta, body
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(db_err)?;
            let mut stmt_cjk_fts = tx
                .prepare("INSERT INTO notes_cjk_fts (rowid, content) VALUES (?1, ?2)")
                .map_err(db_err)?;
            let mut stmt_tag = tx
                .prepare("INSERT OR IGNORE INTO note_tags (path, tag) VALUES (?1, ?2)")
                .map_err(db_err)?;
            let mut stmt_prop = tx
                .prepare(
                    "INSERT OR IGNORE INTO note_properties (path, prop_key_lower, prop_key)
                     VALUES (?1, ?2, ?3)",
                )
                .map_err(db_err)?;
            let mut stmt_link = tx
                .prepare(
                    "INSERT INTO note_links (
                        from_path, target_stem_lower, raw_target, raw_target_no_ext_lower, has_slash
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .map_err(db_err)?;

            for row in prepare_index_rows(&md_entries) {
                markdown_files += 1;
                book_md_files += usize::from(row.is_book);
                let fields = &row.fields;
                stmt_note
                    .execute(params![
                        fields.path,
                        fields.path_lower,
                        fields.path_no_ext_lower,
                        fields.title,
                        fields.title_lower,
                        fields.folder,
                        fields.folder_lower,
                        fields.ext,
                        fields.size,
                        fields.ctime_ms,
                        fields.mtime_ms,
                        fields.human_reviewed,
                        fields.is_draft,
                        fields.is_recent_excluded,
                        fields.snippet,
                        fields.tags_packed,
                        fields.tags_lower,
                        fields.headings_lower,
                        fields.signals_lower,
                        fields.signal_kinds_packed,
                        fields.check_meta_lower,
                        fields.record_json,
                    ])
                    .map_err(db_err)?;
                let rowid = tx.last_insert_rowid();

                stmt_blob
                    .execute(params![rowid, fields.search_blob])
                    .map_err(db_err)?;

                if !fields.signals_json.is_empty() || !fields.check_meta_json.is_empty() {
                    stmt_enrich
                        .execute(params![rowid, fields.signals_json, fields.check_meta_json])
                        .map_err(db_err)?;
                }

                stmt_fts
                    .execute(params![
                        rowid,
                        fields.path,
                        fields.title_lower,
                        fields.path_lower,
                        fields.tags_lower,
                        fields.headings_lower,
                        fields.signals_lower,
                        fields.check_meta_lower,
                        fields.body_lower(),
                    ])
                    .map_err(db_err)?;

                stmt_cjk_fts
                    .execute(params![rowid, fields.cjk_fts_text])
                    .map_err(db_err)?;

                for tag in &row.tags {
                    stmt_tag.execute(params![fields.path, tag]).map_err(db_err)?;
                }

                for (key_lower, prop_key) in &row.prop_keys {
                    stmt_prop
                        .execute(params![fields.path, key_lower, prop_key])
                        .map_err(db_err)?;
                }

                for norm in &row.norm_links {
                    stmt_link
                        .execute(params![
                            fields.path,
                            norm.stem_lower,
                            norm.raw_target,
                            norm.raw_target_no_ext_lower,
                            i32::from(norm.has_slash),
                        ])
                        .map_err(db_err)?;
                }
            }
        }

        // Compute exact backlink counts for every indexed note.
        tx.execute(
            "UPDATE notes
             SET backlinks_count = (
                 SELECT COUNT(DISTINCT nl.from_path)
                 FROM note_links nl
                 WHERE nl.target_stem_lower = notes.title_lower
                   AND nl.from_path != notes.path
                   AND (nl.has_slash = 0 OR nl.raw_target_no_ext_lower = notes.path_no_ext_lower)
             )",
            [],
        )
        .map_err(db_err)?;

        let non_md_total_files = total_files.saturating_sub(markdown_files);
        let non_md_book_files = book_all_files.saturating_sub(book_md_files);
        let duration_ms = started.elapsed().as_millis() as u64;
        set_meta(&tx, "vault_root", &vault_root.to_string_lossy())?;
        set_meta(&tx, "non_md_total_files", &non_md_total_files.to_string())?;
        set_meta(&tx, "non_md_book_files", &non_md_book_files.to_string())?;
        set_meta(&tx, "index_duration_ms", &duration_ms.to_string())?;

        tx.commit().map_err(db_err)?;
        self.get_stats()
    }

    /// Incrementally re-reads and re-indexes a single Markdown file from disk (target `<= 2ms`).
    pub fn reindex_file(&mut self, vault_root: &Path, rel: &VaultPath) -> MwResult<NoteRecord> {
        if !rel.is_markdown() {
            return Err(MwError::InvalidArgument(format!(
                "cannot index non-markdown file: {rel}"
            )));
        }
        let abs_path = rel.to_os_path(vault_root);
        let meta = match std::fs::metadata(&abs_path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(MwError::NotFound(rel.to_string()));
            }
            Err(e) => return Err(MwError::Io(e)),
        };
        let raw_bytes = std::fs::read(&abs_path)?;
        let content = match String::from_utf8(raw_bytes) {
            Ok(s) => s,
            Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
        };
        let size = meta.len();
        let mtime_ms = system_time_to_ms(meta.modified());
        let ctime_ms = system_time_to_ms_opt(meta.created()).unwrap_or(mtime_ms);

        self.upsert_note(rel, &content, size, ctime_ms, mtime_ms)
    }

    /// Parses and upserts a single Markdown note directly from memory (deterministic seam for tests).
    pub fn upsert_note(
        &mut self,
        rel: &VaultPath,
        content: &str,
        size: u64,
        ctime_ms: i64,
        mtime_ms: i64,
    ) -> MwResult<NoteRecord> {
        if !rel.is_markdown() {
            return Err(MwError::InvalidArgument(format!(
                "cannot index non-markdown file: {rel}"
            )));
        }

        let mut parsed = parse_markdown_full(rel, content, size, ctime_ms, mtime_ms);
        let row = PreparedIndexRow::from_parsed(rel, &parsed)?;

        let tx = self.conn.transaction().map_err(db_err)?;
        let mut affected_targets: HashSet<String> = HashSet::new();
        let rowid = upsert_prepared_row_in_tx(&tx, &row, &mut affected_targets)?;
        recompute_backlinks_for_targets(&tx, &affected_targets)?;

        let backlinks_count: i64 = tx
            .query_row(
                "SELECT backlinks_count FROM notes WHERE rowid = ?1",
                params![rowid],
                |row| row.get(0),
            )
            .map_err(db_err)?;

        tx.commit().map_err(db_err)?;

        parsed.record.backlinks_count = backlinks_count.max(0) as usize;
        Ok(parsed.record)
    }

    /// Removes a file from the index and updates affected backlink counts. Idempotent.
    pub fn remove_file(&mut self, rel: &VaultPath) -> MwResult<()> {
        let tx = self.conn.transaction().map_err(db_err)?;
        let mut affected_targets: HashSet<String> = HashSet::new();
        delete_note_in_tx(&tx, rel.as_str(), &mut affected_targets)?;
        if !affected_targets.is_empty() {
            recompute_backlinks_for_targets(&tx, &affected_targets)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(())
    }

    /// Searches notes with hybrid CJK-safe FTS5 trigram + compact blob substring + fuzzy matching,
    /// case-insensitive multi-property intersection, folder scoping, and configurable sorting.
    pub fn search(&self, query: &SearchQuery) -> MwResult<Vec<SearchHit>> {
        if query.limit == Some(0) {
            return Ok(Vec::new());
        }

        let scope = normalize_folder_scope(query.folder_scope.as_deref());
        let prop_lowers = normalize_query_properties(&query.properties);
        let sort_mode = SortMode::from_opt(query.sort_by.as_deref());
        let signal_kind_filter = normalize_signal_kind(query.signal_kind.as_deref());

        let clean_text = query.text.replace('\0', "").trim().to_string();
        let full_query_lower = clean_text.to_lowercase();
        let tokens = tokenize_query(&full_query_lower);

        let (mut hits, mut rowids) = self.run_primary_search(
            &full_query_lower,
            &tokens,
            &prop_lowers,
            scope.as_deref(),
            signal_kind_filter.as_deref(),
            sort_mode,
            query.limit,
        )?;

        // Fallback to title/path/tag ordered-subsequence fuzzy matching only when primary search finds nothing.
        if hits.is_empty() && !tokens.is_empty() {
            let (fuzzy_hits, fuzzy_ids) = self.run_fuzzy_fallback_search(
                &tokens,
                &prop_lowers,
                scope.as_deref(),
                signal_kind_filter.as_deref(),
                sort_mode,
                query.limit,
            )?;
            hits = fuzzy_hits;
            rowids = fuzzy_ids;
        }

        if !prop_lowers.is_empty() && !hits.is_empty() {
            self.populate_matched_properties(&mut hits, &prop_lowers)?;
        }

        if !hits.is_empty() {
            self.populate_enrichment(&mut hits, &rowids, &tokens, signal_kind_filter.as_deref())?;
        }

        Ok(hits)
    }

    #[allow(clippy::too_many_arguments)]
    fn run_primary_search(
        &self,
        full_query_lower: &str,
        tokens: &[String],
        prop_lowers: &[String],
        scope_lower: Option<&str>,
        signal_kind_filter: Option<&str>,
        sort_mode: SortMode,
        limit: Option<usize>,
    ) -> MwResult<(Vec<SearchHit>, Vec<i64>)> {
        let mut long_tokens: Vec<&str> = Vec::new();
        let mut short_cjk_tokens: Vec<&str> = Vec::new();
        let mut short_blob_tokens: Vec<&str> = Vec::new();
        for tok in tokens {
            if tok.chars().count() >= 3 {
                long_tokens.push(tok.as_str());
            } else if is_pure_cjk_token(tok) {
                short_cjk_tokens.push(tok.as_str());
            } else {
                short_blob_tokens.push(tok.as_str());
            }
        }

        let mut sql = String::with_capacity(640);
        let mut bind_values: Vec<SqlValue> = Vec::new();

        let push_text = |binds: &mut Vec<SqlValue>, s: &str| -> usize {
            binds.push(SqlValue::Text(s.to_string()));
            binds.len()
        };

        // Field-weighted relevance score computed solely over compact metadata columns
        // (never touches `record_json` or `note_enrichment` overflow pages).
        let score_expr = if tokens.is_empty() {
            "1.0".to_string()
        } else {
            let mut terms: Vec<String> = Vec::new();
            let q_idx = push_text(&mut bind_values, full_query_lower);
            terms.push(format!(
                "(CASE WHEN n.title_lower = ?{q_idx} THEN 120.0 ELSE 0.0 END)"
            ));
            terms.push(format!(
                "(CASE WHEN substr(n.title_lower, 1, length(?{q_idx})) = ?{q_idx} THEN 60.0 ELSE 0.0 END)"
            ));
            terms.push(format!(
                "(CASE WHEN instr(n.title_lower, ?{q_idx}) > 0 THEN 20.0 ELSE 0.0 END)"
            ));

            for tok in tokens {
                let t_idx = push_text(&mut bind_values, tok);
                terms.push(format!(
                    "5.0 + (CASE WHEN instr(n.title_lower, ?{t_idx}) > 0 THEN 40.0 + (10.0 / (1.0 + length(n.title_lower))) ELSE 0.0 END)"
                ));
                terms.push(format!(
                    "(CASE WHEN instr(n.signals_lower, ?{t_idx}) > 0 THEN 28.0 ELSE 0.0 END)"
                ));
                terms.push(format!(
                    "(CASE WHEN instr(n.tags_lower, ?{t_idx}) > 0 THEN 24.0 ELSE 0.0 END)"
                ));
                terms.push(format!(
                    "(CASE WHEN instr(n.path_lower, ?{t_idx}) > 0 THEN 18.0 ELSE 0.0 END)"
                ));
                terms.push(format!(
                    "(CASE WHEN instr(n.check_meta_lower, ?{t_idx}) > 0 THEN 16.0 ELSE 0.0 END)"
                ));
                terms.push(format!(
                    "(CASE WHEN instr(n.headings_lower, ?{t_idx}) > 0 THEN 14.0 ELSE 0.0 END)"
                ));
            }
            terms.join(" + ")
        };

        sql.push_str("SELECT n.rowid, n.path, n.title, n.folder, (");
        sql.push_str(&score_expr);
        sql.push_str(
            ") AS score, n.snippet, n.tags_packed, n.human_reviewed, n.mtime_ms, n.ctime_ms, n.is_draft ",
        );

        let mut where_clauses: Vec<String> = Vec::new();

        match (
            !long_tokens.is_empty(),
            !short_cjk_tokens.is_empty(),
            !short_blob_tokens.is_empty(),
        ) {
            (true, false, false) => {
                // Pure >=3 char query: FTS5 trigram index drives row lookup directly.
                sql.push_str("FROM notes_fts f JOIN notes n ON n.rowid = f.rowid ");
                let fts_query = long_tokens
                    .iter()
                    .map(|t| quote_fts5_term(t))
                    .collect::<Vec<_>>()
                    .join(" ");
                let fts_idx = push_text(&mut bind_values, &fts_query);
                where_clauses.push(format!("notes_fts MATCH ?{fts_idx}"));
            }
            (false, true, false) => {
                // Pure 1-2 char CJK query: FTS5 CJK-segmented inverted index (sub-millisecond).
                sql.push_str("FROM notes_cjk_fts c JOIN notes n ON n.rowid = c.rowid ");
                let cjk_query = short_cjk_tokens
                    .iter()
                    .map(|t| quote_fts5_term(&segment_cjk_for_fts(t)))
                    .collect::<Vec<_>>()
                    .join(" ");
                let cjk_idx = push_text(&mut bind_values, &cjk_query);
                where_clauses.push(format!("notes_cjk_fts MATCH ?{cjk_idx}"));
            }
            (true, _, _) => {
                // Hybrid >=3 char + short token query: FTS5 narrows candidates first, then check compact blob by PK.
                sql.push_str(
                    "FROM notes_fts f JOIN note_search_blob b ON b.note_id = f.rowid JOIN notes n ON n.rowid = f.rowid ",
                );
                let fts_query = long_tokens
                    .iter()
                    .map(|t| quote_fts5_term(t))
                    .collect::<Vec<_>>()
                    .join(" ");
                let fts_idx = push_text(&mut bind_values, &fts_query);
                where_clauses.push(format!("notes_fts MATCH ?{fts_idx}"));
                for tok in short_cjk_tokens.iter().chain(short_blob_tokens.iter()) {
                    let t_idx = push_text(&mut bind_values, tok);
                    where_clauses.push(format!("instr(b.blob, ?{t_idx}) > 0"));
                }
            }
            (false, true, true) => {
                // Mixed 1-2 char CJK + short ASCII: CJK FTS5 narrows first, then blob confirms ASCII token.
                sql.push_str(
                    "FROM notes_cjk_fts c JOIN note_search_blob b ON b.note_id = c.rowid JOIN notes n ON n.rowid = c.rowid ",
                );
                let cjk_query = short_cjk_tokens
                    .iter()
                    .map(|t| quote_fts5_term(&segment_cjk_for_fts(t)))
                    .collect::<Vec<_>>()
                    .join(" ");
                let cjk_idx = push_text(&mut bind_values, &cjk_query);
                where_clauses.push(format!("notes_cjk_fts MATCH ?{cjk_idx}"));
                for tok in &short_blob_tokens {
                    let t_idx = push_text(&mut bind_values, tok);
                    where_clauses.push(format!("instr(b.blob, ?{t_idx}) > 0"));
                }
            }
            (false, false, true) => {
                // Pure 1-2 char non-CJK query: scan compact `note_search_blob`.
                sql.push_str("FROM note_search_blob b JOIN notes n ON n.rowid = b.note_id ");
                for tok in &short_blob_tokens {
                    let t_idx = push_text(&mut bind_values, tok);
                    where_clauses.push(format!("instr(b.blob, ?{t_idx}) > 0"));
                }
            }
            (false, false, false) => {
                sql.push_str("FROM notes n ");
            }
        }

        if let Some(scope) = scope_lower {
            let scope_idx = push_text(&mut bind_values, scope);
            let prefix = format!("{scope}/");
            let prefix_idx = push_text(&mut bind_values, &prefix);
            where_clauses.push(format!(
                "(n.folder_lower = ?{scope_idx} OR substr(n.folder_lower, 1, length(?{prefix_idx})) = ?{prefix_idx})"
            ));
        }

        for prop in prop_lowers {
            let p_idx = push_text(&mut bind_values, prop);
            where_clauses.push(format!(
                "EXISTS (SELECT 1 FROM note_properties np WHERE np.path = n.path AND np.prop_key_lower = ?{p_idx})"
            ));
        }

        if let Some(sk) = signal_kind_filter {
            if sk == "any" {
                where_clauses.push("n.signal_kinds_packed != ''".to_string());
            } else {
                let needle = format!("{TAG_SEP}{sk}{TAG_SEP}");
                let sk_idx = push_text(&mut bind_values, &needle);
                where_clauses.push(format!(
                    "instr(char(31) || n.signal_kinds_packed || char(31), ?{sk_idx}) > 0"
                ));
            }
        }

        if !where_clauses.is_empty() {
            sql.push_str("WHERE ");
            sql.push_str(&where_clauses.join(" AND "));
            sql.push(' ');
        }

        match sort_mode {
            SortMode::Relevance => sql.push_str("ORDER BY score DESC, n.mtime_ms DESC, n.path ASC "),
            SortMode::Recent => sql.push_str("ORDER BY n.ctime_ms DESC, n.mtime_ms DESC, n.path ASC "),
            SortMode::Mtime => sql.push_str("ORDER BY n.mtime_ms DESC, n.path ASC "),
            SortMode::Name => sql.push_str("ORDER BY n.title_lower ASC, n.path ASC "),
        }

        if let Some(lim) = limit {
            bind_values.push(SqlValue::Integer(lim as i64));
            sql.push_str(&format!("LIMIT ?{}", bind_values.len()));
        }

        let mut stmt = self.conn.prepare_cached(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), |row| {
                let rowid: i64 = row.get(0)?;
                let tags_packed: String = row.get(6)?;
                let tags = unpack_tags(&tags_packed);
                let hr: Option<i64> = row.get(7)?;
                let is_draft: i64 = row.get(10)?;
                Ok((
                    rowid,
                    SearchHit {
                        path: row.get(1)?,
                        title: row.get(2)?,
                        folder: row.get(3)?,
                        score: row.get(4)?,
                        snippet: row.get(5)?,
                        tags,
                        human_reviewed: hr.map(|v| v != 0),
                        mtime_ms: row.get(8)?,
                        ctime_ms: row.get(9)?,
                        is_draft: is_draft != 0,
                        matched_properties: Vec::new(),
                        matched_signals: Vec::new(),
                        signal_excerpt: None,
                        check_meta: None,
                    },
                ))
            })
            .map_err(db_err)?;

        let mut hits = Vec::new();
        let mut rowids = Vec::new();
        for item in rows {
            let (rowid, hit) = item.map_err(db_err)?;
            rowids.push(rowid);
            hits.push(hit);
        }
        Ok((hits, rowids))
    }

    fn run_fuzzy_fallback_search(
        &self,
        tokens: &[String],
        prop_lowers: &[String],
        scope_lower: Option<&str>,
        signal_kind_filter: Option<&str>,
        sort_mode: SortMode,
        limit: Option<usize>,
    ) -> MwResult<(Vec<SearchHit>, Vec<i64>)> {
        let mut sql = String::from(
            "SELECT n.rowid, n.path, n.title, n.title_lower, n.path_lower, n.tags_lower, \
                    n.folder, n.snippet, n.tags_packed, n.human_reviewed, n.mtime_ms, n.ctime_ms, n.is_draft \
             FROM notes n ",
        );
        let mut bind_values: Vec<SqlValue> = Vec::new();
        let mut where_clauses: Vec<String> = Vec::new();

        if let Some(scope) = scope_lower {
            bind_values.push(SqlValue::Text(scope.to_string()));
            let scope_idx = bind_values.len();
            bind_values.push(SqlValue::Text(format!("{scope}/")));
            let prefix_idx = bind_values.len();
            where_clauses.push(format!(
                "(n.folder_lower = ?{scope_idx} OR substr(n.folder_lower, 1, length(?{prefix_idx})) = ?{prefix_idx})"
            ));
        }
        for prop in prop_lowers {
            bind_values.push(SqlValue::Text(prop.clone()));
            let p_idx = bind_values.len();
            where_clauses.push(format!(
                "EXISTS (SELECT 1 FROM note_properties np WHERE np.path = n.path AND np.prop_key_lower = ?{p_idx})"
            ));
        }
        if let Some(sk) = signal_kind_filter {
            if sk == "any" {
                where_clauses.push("n.signal_kinds_packed != ''".to_string());
            } else {
                bind_values.push(SqlValue::Text(format!("{TAG_SEP}{sk}{TAG_SEP}")));
                let sk_idx = bind_values.len();
                where_clauses.push(format!(
                    "instr(char(31) || n.signal_kinds_packed || char(31), ?{sk_idx}) > 0"
                ));
            }
        }

        if !where_clauses.is_empty() {
            sql.push_str("WHERE ");
            sql.push_str(&where_clauses.join(" AND "));
        }

        let mut stmt = self.conn.prepare_cached(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, i64>(10)?,
                    row.get::<_, i64>(11)?,
                    row.get::<_, i64>(12)?,
                ))
            })
            .map_err(db_err)?;

        let mut hits: Vec<(i64, SearchHit)> = Vec::new();
        for row in rows {
            let (
                rowid,
                path,
                title,
                title_lower,
                path_lower,
                tags_lower,
                folder,
                snippet,
                tags_packed,
                hr,
                mtime_ms,
                ctime_ms,
                is_draft,
            ) = row.map_err(db_err)?;

            let mut total_score = 0.0_f64;
            let mut all_matched = true;
            for tok in tokens {
                let title_sc = fuzzy_subsequence_score(&title_lower, tok).map(|s| s * 2.0);
                let tag_sc = fuzzy_subsequence_score(&tags_lower, tok).map(|s| s * 1.2);
                let path_sc = fuzzy_subsequence_score(&path_lower, tok);
                match title_sc.into_iter().chain(tag_sc).chain(path_sc).reduce(f64::max) {
                    Some(best) => total_score += best,
                    None => {
                        all_matched = false;
                        break;
                    }
                }
            }
            if !all_matched {
                continue;
            }

            hits.push((
                rowid,
                SearchHit {
                    path,
                    title,
                    folder,
                    score: total_score,
                    snippet,
                    tags: unpack_tags(&tags_packed),
                    human_reviewed: hr.map(|v| v != 0),
                    mtime_ms,
                    ctime_ms,
                    is_draft: is_draft != 0,
                    matched_properties: Vec::new(),
                    matched_signals: Vec::new(),
                    signal_excerpt: None,
                    check_meta: None,
                },
            ));
        }

        match sort_mode {
            SortMode::Relevance => hits.sort_by(|(_, a), (_, b)| {
                b.score
                    .total_cmp(&a.score)
                    .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
                    .then_with(|| a.path.cmp(&b.path))
            }),
            SortMode::Recent => hits.sort_by(|(_, a), (_, b)| {
                b.ctime_ms
                    .cmp(&a.ctime_ms)
                    .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
                    .then_with(|| a.path.cmp(&b.path))
            }),
            SortMode::Mtime => hits.sort_by(|(_, a), (_, b)| {
                b.mtime_ms
                    .cmp(&a.mtime_ms)
                    .then_with(|| a.path.cmp(&b.path))
            }),
            SortMode::Name => hits.sort_by(|(_, a), (_, b)| {
                a.title
                    .to_lowercase()
                    .cmp(&b.title.to_lowercase())
                    .then_with(|| a.path.cmp(&b.path))
            }),
        }

        if let Some(lim) = limit {
            hits.truncate(lim);
        }
        let mut out_hits = Vec::with_capacity(hits.len());
        let mut out_ids = Vec::with_capacity(hits.len());
        for (rid, hit) in hits {
            out_ids.push(rid);
            out_hits.push(hit);
        }
        Ok((out_hits, out_ids))
    }

    fn populate_enrichment(
        &self,
        hits: &mut [SearchHit],
        rowids: &[i64],
        tokens: &[String],
        signal_kind_filter: Option<&str>,
    ) -> MwResult<()> {
        if rowids.is_empty() {
            return Ok(());
        }
        let mut binds: Vec<SqlValue> = Vec::with_capacity(rowids.len());
        let mut placeholders = Vec::with_capacity(rowids.len());
        for &id in rowids {
            binds.push(SqlValue::Integer(id));
            placeholders.push(format!("?{}", binds.len()));
        }

        let sql = format!(
            "SELECT note_id, signals_json, check_meta_json
             FROM note_enrichment
             WHERE note_id IN ({})",
            placeholders.join(", ")
        );
        let mut stmt = self.conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(binds.iter()), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(db_err)?;

        let mut lookup: HashMap<i64, (String, String)> = HashMap::with_capacity(rowids.len());
        for row in rows {
            let (id, sig_json, chk_json) = row.map_err(db_err)?;
            lookup.insert(id, (sig_json, chk_json));
        }

        for (hit, &rowid) in hits.iter_mut().zip(rowids.iter()) {
            let Some((sig_json, chk_json)) = lookup.get(&rowid) else {
                continue;
            };
            if !sig_json.is_empty() {
                if let Ok(sections) = serde_json::from_str::<Vec<SemanticSection>>(sig_json) {
                    let (matched_kinds, excerpt) =
                        select_matched_signals(&sections, tokens, signal_kind_filter);
                    hit.matched_signals = matched_kinds;
                    hit.signal_excerpt = excerpt;
                }
            }
            if !chk_json.is_empty() {
                if let Ok(meta) = serde_json::from_str::<CheckMetadata>(chk_json) {
                    hit.check_meta = Some(meta);
                }
            }
        }
        Ok(())
    }

    fn populate_matched_properties(
        &self,
        hits: &mut [SearchHit],
        prop_lowers: &[String],
    ) -> MwResult<()> {
        let mut binds: Vec<SqlValue> = Vec::with_capacity(hits.len() + prop_lowers.len());
        let mut path_placeholders = Vec::with_capacity(hits.len());
        for hit in hits.iter() {
            binds.push(SqlValue::Text(hit.path.clone()));
            path_placeholders.push(format!("?{}", binds.len()));
        }
        let mut prop_placeholders = Vec::with_capacity(prop_lowers.len());
        for p in prop_lowers {
            binds.push(SqlValue::Text(p.clone()));
            prop_placeholders.push(format!("?{}", binds.len()));
        }

        let sql = format!(
            "SELECT path, prop_key_lower, prop_key
             FROM note_properties
             WHERE path IN ({}) AND prop_key_lower IN ({})",
            path_placeholders.join(", "),
            prop_placeholders.join(", "),
        );

        let mut stmt = self.conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(binds.iter()), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(db_err)?;

        let mut lookup: HashMap<(String, String), String> = HashMap::with_capacity(hits.len() * prop_lowers.len());
        for row in rows {
            let (path, key_lower, key) = row.map_err(db_err)?;
            lookup.insert((path, key_lower), key);
        }

        for hit in hits {
            let mut matched = Vec::with_capacity(prop_lowers.len());
            for prop_lower in prop_lowers {
                if let Some(key) = lookup.get(&(hit.path.clone(), prop_lower.clone())) {
                    matched.push(key.clone());
                }
            }
            hit.matched_properties = matched;
        }
        Ok(())
    }

    /// Returns all indexed notes ordered deterministically by vault-relative path.
    pub fn list_notes(&self) -> MwResult<Vec<NoteRecord>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT record_json, backlinks_count FROM notes ORDER BY path ASC")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(db_err)?;

        let mut notes = Vec::new();
        for row in rows {
            let (json, bl) = row.map_err(db_err)?;
            notes.push(decode_note_record(&json, bl)?);
        }
        Ok(notes)
    }

    /// Returns recent notes excluding `VaultPath::is_recent_excluded()`, sorted by `ctime_ms DESC`.
    pub fn list_recent_notes(
        &self,
        folder_scope: Option<&str>,
        limit: usize,
    ) -> MwResult<Vec<NoteRecord>> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let scope = normalize_folder_scope(folder_scope);
        let mut notes = Vec::new();

        if let Some(scope_lower) = scope {
            let prefix = format!("{scope_lower}/");
            let mut stmt = self
                .conn
                .prepare_cached(
                    "SELECT record_json, backlinks_count
                     FROM notes
                     WHERE is_recent_excluded = 0
                       AND (folder_lower = ?1 OR substr(folder_lower, 1, length(?2)) = ?2)
                     ORDER BY ctime_ms DESC, mtime_ms DESC, path ASC
                     LIMIT ?3",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![scope_lower, prefix, limit as i64], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .map_err(db_err)?;
            for row in rows {
                let (json, bl) = row.map_err(db_err)?;
                notes.push(decode_note_record(&json, bl)?);
            }
        } else {
            let mut stmt = self
                .conn
                .prepare_cached(
                    "SELECT record_json, backlinks_count
                     FROM notes
                     WHERE is_recent_excluded = 0
                     ORDER BY ctime_ms DESC, mtime_ms DESC, path ASC
                     LIMIT ?1",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![limit as i64], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .map_err(db_err)?;
            for row in rows {
                let (json, bl) = row.map_err(db_err)?;
                notes.push(decode_note_record(&json, bl)?);
            }
        }

        Ok(notes)
    }

    /// Fetches a single indexed note by vault-relative path.
    pub fn get_note(&self, rel: &VaultPath) -> MwResult<Option<NoteRecord>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT record_json, backlinks_count FROM notes WHERE path = ?1")
            .map_err(db_err)?;
        let row: Option<(String, i64)> = stmt
            .query_row(params![rel.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(db_err)?;

        match row {
            Some((json, bl)) => Ok(Some(decode_note_record(&json, bl)?)),
            None => Ok(None),
        }
    }

    /// Returns all distinct frontmatter property keys across the indexed vault (case-insensitive deduped).
    pub fn get_all_properties(&self) -> MwResult<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT MIN(prop_key) FROM note_properties GROUP BY prop_key_lower ORDER BY prop_key_lower ASC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_err)?;

        let mut props = Vec::new();
        for row in rows {
            props.push(row.map_err(db_err)?);
        }
        Ok(props)
    }

    /// Returns distinct vault-relative paths of notes linking to `rel` (excluding self-links).
    pub fn get_backlinks(&self, rel: &VaultPath) -> MwResult<Vec<String>> {
        let stem_lower = rel.stem().to_lowercase();
        let path_no_ext_lower = strip_md_ext_lower(rel.as_str());

        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT DISTINCT from_path
                 FROM note_links
                 WHERE target_stem_lower = ?1
                   AND from_path != ?2
                   AND (has_slash = 0 OR raw_target_no_ext_lower = ?3)
                 ORDER BY from_path ASC",
            )
            .map_err(db_err)?;

        let rows = stmt
            .query_map(params![stem_lower, rel.as_str(), path_no_ext_lower], |r| {
                r.get::<_, String>(0)
            })
            .map_err(db_err)?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err)?);
        }
        Ok(out)
    }

    /// Returns live statistics for the indexed vault.
    pub fn get_stats(&self) -> MwResult<VaultStats> {
        let vault_root = get_meta(&self.conn, "vault_root")?.unwrap_or_default();
        let non_md_total_files: usize = get_meta(&self.conn, "non_md_total_files")?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let non_md_book_files: usize = get_meta(&self.conn, "non_md_book_files")?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let index_duration_ms: u64 = get_meta(&self.conn, "index_duration_ms")?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        let (
            markdown_files,
            knowledge_files,
            reviewed_knowledge_files,
            check_files,
            what_i_own_files,
            book_md_files,
        ): (i64, i64, i64, i64, i64, i64) = self
            .conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN path LIKE 'knowledge/%' AND path NOT LIKE 'knowledge/assets/%' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN path LIKE 'knowledge/%' AND path NOT LIKE 'knowledge/assets/%' AND human_reviewed = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN path LIKE 'check/%' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN path LIKE 'What I Own/%' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN path LIKE 'book/%' THEN 1 ELSE 0 END), 0)
                 FROM notes",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(db_err)?;

        let markdown_files = markdown_files.max(0) as usize;
        Ok(VaultStats {
            vault_root,
            total_files: markdown_files + non_md_total_files,
            markdown_files,
            knowledge_files: knowledge_files.max(0) as usize,
            reviewed_knowledge_files: reviewed_knowledge_files.max(0) as usize,
            check_files: check_files.max(0) as usize,
            what_i_own_files: what_i_own_files.max(0) as usize,
            book_files: (book_md_files.max(0) as usize) + non_md_book_files,
            index_duration_ms,
        })
    }
}

#[derive(Debug, Clone, Copy)]
enum SortMode {
    Relevance,
    Recent,
    Mtime,
    Name,
}

impl SortMode {
    fn from_opt(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("recent") => Self::Recent,
            Some("mtime") => Self::Mtime,
            Some("name") => Self::Name,
            _ => Self::Relevance,
        }
    }
}

struct PreparedIndexRow {
    fields: IndexedNoteFields,
    tags: Vec<String>,
    prop_keys: Vec<(String, String)>,
    norm_links: Vec<NormalizedLinkTarget>,
    is_book: bool,
}

impl PreparedIndexRow {
    fn from_parsed(vpath: &VaultPath, parsed: &ParsedNote) -> MwResult<Self> {
        let fields = IndexedNoteFields::from_parsed(vpath, parsed)?;
        let prop_keys: Vec<(String, String)> = parsed
            .record
            .properties
            .keys()
            .map(|k| (k.to_lowercase(), k.clone()))
            .collect();
        let norm_links: Vec<NormalizedLinkTarget> = parsed
            .record
            .links
            .iter()
            .filter_map(|l| normalize_link_target(&l.target))
            .collect();
        let is_book = vpath.as_str().starts_with("book/");
        Ok(Self {
            fields,
            tags: parsed.record.tags.clone(),
            prop_keys,
            norm_links,
            is_book,
        })
    }
}

// Keep one batch of expanded search text in memory while SQLite consumes rows.
// Both cold and incremental scans still commit all batches in one transaction.
fn prepare_index_rows(
    entries: &[(VaultPath, PathBuf)],
) -> impl Iterator<Item = PreparedIndexRow> + '_ {
    entries.chunks(INDEX_BATCH_SIZE).flat_map(|batch| {
        batch
            .par_iter()
            .filter_map(|(vpath, abs_path)| {
                let meta = std::fs::metadata(abs_path).ok()?;
                let raw_bytes = std::fs::read(abs_path).ok()?;
                let content = String::from_utf8_lossy(&raw_bytes);
                let mtime_ms = system_time_to_ms(meta.modified());
                let ctime_ms = system_time_to_ms_opt(meta.created()).unwrap_or(mtime_ms);
                let parsed = parse_markdown_full(vpath, &content, meta.len(), ctime_ms, mtime_ms);
                PreparedIndexRow::from_parsed(vpath, &parsed).ok()
            })
            .collect::<Vec<_>>()
    })
}

fn upsert_prepared_row_in_tx(
    tx: &Transaction<'_>,
    row: &PreparedIndexRow,
    affected_targets: &mut HashSet<String>,
) -> MwResult<i64> {
    let fields = &row.fields;
    let existing_rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM notes WHERE path = ?1")
        .map_err(db_err)?
        .query_row(params![fields.path], |r| r.get(0))
        .optional()
        .map_err(db_err)?;

    affected_targets.insert(fields.title_lower.clone());

    if existing_rowid.is_some() {
        let mut stmt = tx
            .prepare_cached("SELECT target_stem_lower FROM note_links WHERE from_path = ?1")
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![fields.path], |r| r.get::<_, String>(0))
            .map_err(db_err)?;
        for t in rows {
            affected_targets.insert(t.map_err(db_err)?);
        }
    }

    let rowid = if let Some(rid) = existing_rowid {
        tx.prepare_cached("DELETE FROM notes_fts WHERE rowid = ?1")
            .map_err(db_err)?
            .execute(params![rid])
            .map_err(db_err)?;
        tx.prepare_cached("DELETE FROM notes_cjk_fts WHERE rowid = ?1")
            .map_err(db_err)?
            .execute(params![rid])
            .map_err(db_err)?;
        tx.prepare_cached(
            "UPDATE notes SET
                path_lower = ?2,
                path_no_ext_lower = ?3,
                title = ?4,
                title_lower = ?5,
                folder = ?6,
                folder_lower = ?7,
                ext = ?8,
                size = ?9,
                ctime_ms = ?10,
                mtime_ms = ?11,
                human_reviewed = ?12,
                is_draft = ?13,
                is_recent_excluded = ?14,
                snippet = ?15,
                tags_packed = ?16,
                tags_lower = ?17,
                headings_lower = ?18,
                signals_lower = ?19,
                signal_kinds_packed = ?20,
                check_meta_lower = ?21,
                record_json = ?22
             WHERE rowid = ?1",
        )
        .map_err(db_err)?
        .execute(params![
            rid,
            fields.path_lower,
            fields.path_no_ext_lower,
            fields.title,
            fields.title_lower,
            fields.folder,
            fields.folder_lower,
            fields.ext,
            fields.size,
            fields.ctime_ms,
            fields.mtime_ms,
            fields.human_reviewed,
            fields.is_draft,
            fields.is_recent_excluded,
            fields.snippet,
            fields.tags_packed,
            fields.tags_lower,
            fields.headings_lower,
            fields.signals_lower,
            fields.signal_kinds_packed,
            fields.check_meta_lower,
            fields.record_json,
        ])
        .map_err(db_err)?;
        tx.prepare_cached(
            "INSERT INTO note_search_blob (note_id, blob) VALUES (?1, ?2)
             ON CONFLICT(note_id) DO UPDATE SET blob = excluded.blob",
        )
        .map_err(db_err)?
        .execute(params![rid, fields.search_blob])
        .map_err(db_err)?;
        if fields.signals_json.is_empty() && fields.check_meta_json.is_empty() {
            tx.prepare_cached("DELETE FROM note_enrichment WHERE note_id = ?1")
                .map_err(db_err)?
                .execute(params![rid])
                .map_err(db_err)?;
        } else {
            tx.prepare_cached(
                "INSERT INTO note_enrichment (note_id, signals_json, check_meta_json)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(note_id) DO UPDATE SET
                    signals_json = excluded.signals_json,
                    check_meta_json = excluded.check_meta_json",
            )
            .map_err(db_err)?
            .execute(params![rid, fields.signals_json, fields.check_meta_json])
            .map_err(db_err)?;
        }
        tx.prepare_cached("DELETE FROM note_tags WHERE path = ?1")
            .map_err(db_err)?
            .execute(params![fields.path])
            .map_err(db_err)?;
        tx.prepare_cached("DELETE FROM note_properties WHERE path = ?1")
            .map_err(db_err)?
            .execute(params![fields.path])
            .map_err(db_err)?;
        tx.prepare_cached("DELETE FROM note_links WHERE from_path = ?1")
            .map_err(db_err)?
            .execute(params![fields.path])
            .map_err(db_err)?;
        rid
    } else {
        tx.prepare_cached(
            "INSERT INTO notes (
                path, path_lower, path_no_ext_lower, title, title_lower,
                folder, folder_lower, ext, size, ctime_ms, mtime_ms,
                human_reviewed, is_draft, is_recent_excluded, backlinks_count,
                snippet, tags_packed, tags_lower, headings_lower,
                signals_lower, signal_kinds_packed, check_meta_lower, record_json
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10, ?11,
                ?12, ?13, ?14, 0,
                ?15, ?16, ?17, ?18,
                ?19, ?20, ?21, ?22
            )",
        )
        .map_err(db_err)?
        .execute(params![
            fields.path,
            fields.path_lower,
            fields.path_no_ext_lower,
            fields.title,
            fields.title_lower,
            fields.folder,
            fields.folder_lower,
            fields.ext,
            fields.size,
            fields.ctime_ms,
            fields.mtime_ms,
            fields.human_reviewed,
            fields.is_draft,
            fields.is_recent_excluded,
            fields.snippet,
            fields.tags_packed,
            fields.tags_lower,
            fields.headings_lower,
            fields.signals_lower,
            fields.signal_kinds_packed,
            fields.check_meta_lower,
            fields.record_json,
        ])
        .map_err(db_err)?;
        let rid = tx.last_insert_rowid();
        tx.prepare_cached("INSERT INTO note_search_blob (note_id, blob) VALUES (?1, ?2)")
            .map_err(db_err)?
            .execute(params![rid, fields.search_blob])
            .map_err(db_err)?;
        if !fields.signals_json.is_empty() || !fields.check_meta_json.is_empty() {
            tx.prepare_cached(
                "INSERT INTO note_enrichment (note_id, signals_json, check_meta_json)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(db_err)?
            .execute(params![rid, fields.signals_json, fields.check_meta_json])
            .map_err(db_err)?;
        }
        rid
    };

    tx.prepare_cached(
        "INSERT INTO notes_fts (
            rowid, path, title, path_text, tags, headings, signals, check_meta, body
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )
    .map_err(db_err)?
    .execute(params![
        rowid,
        fields.path,
        fields.title_lower,
        fields.path_lower,
        fields.tags_lower,
        fields.headings_lower,
        fields.signals_lower,
        fields.check_meta_lower,
        fields.body_lower(),
    ])
    .map_err(db_err)?;

    tx.prepare_cached("INSERT INTO notes_cjk_fts (rowid, content) VALUES (?1, ?2)")
        .map_err(db_err)?
        .execute(params![rowid, fields.cjk_fts_text])
        .map_err(db_err)?;

    {
        let mut stmt_tag = tx
            .prepare_cached("INSERT OR IGNORE INTO note_tags (path, tag) VALUES (?1, ?2)")
            .map_err(db_err)?;
        for tag in &row.tags {
            stmt_tag.execute(params![fields.path, tag]).map_err(db_err)?;
        }

        let mut stmt_prop = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO note_properties (path, prop_key_lower, prop_key)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(db_err)?;
        for (key_lower, prop_key) in &row.prop_keys {
            stmt_prop
                .execute(params![fields.path, key_lower, prop_key])
                .map_err(db_err)?;
        }

        let mut stmt_link = tx
            .prepare_cached(
                "INSERT INTO note_links (
                    from_path, target_stem_lower, raw_target, raw_target_no_ext_lower, has_slash
                 ) VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .map_err(db_err)?;
        for norm in &row.norm_links {
            affected_targets.insert(norm.stem_lower.clone());
            stmt_link
                .execute(params![
                    fields.path,
                    norm.stem_lower,
                    norm.raw_target,
                    norm.raw_target_no_ext_lower,
                    i32::from(norm.has_slash),
                ])
                .map_err(db_err)?;
        }
    }

    Ok(rowid)
}

fn delete_note_in_tx(
    tx: &Transaction<'_>,
    path: &str,
    affected_targets: &mut HashSet<String>,
) -> MwResult<()> {
    let existing_rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM notes WHERE path = ?1")
        .map_err(db_err)?
        .query_row(params![path], |r| r.get(0))
        .optional()
        .map_err(db_err)?;

    let Some(rid) = existing_rowid else {
        return Ok(());
    };

    {
        let mut stmt = tx
            .prepare_cached("SELECT target_stem_lower FROM note_links WHERE from_path = ?1")
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![path], |r| r.get::<_, String>(0))
            .map_err(db_err)?;
        for t in rows {
            affected_targets.insert(t.map_err(db_err)?);
        }
    }

    tx.prepare_cached("DELETE FROM notes_fts WHERE rowid = ?1")
        .map_err(db_err)?
        .execute(params![rid])
        .map_err(db_err)?;
    tx.prepare_cached("DELETE FROM notes_cjk_fts WHERE rowid = ?1")
        .map_err(db_err)?
        .execute(params![rid])
        .map_err(db_err)?;
    tx.prepare_cached("DELETE FROM note_search_blob WHERE note_id = ?1")
        .map_err(db_err)?
        .execute(params![rid])
        .map_err(db_err)?;
    tx.prepare_cached("DELETE FROM note_enrichment WHERE note_id = ?1")
        .map_err(db_err)?
        .execute(params![rid])
        .map_err(db_err)?;
    tx.prepare_cached("DELETE FROM notes WHERE rowid = ?1")
        .map_err(db_err)?
        .execute(params![rid])
        .map_err(db_err)?;

    Ok(())
}

struct IndexedNoteFields {
    path: String,
    path_lower: String,
    path_no_ext_lower: String,
    title: String,
    title_lower: String,
    folder: String,
    folder_lower: String,
    ext: String,
    size: i64,
    ctime_ms: i64,
    mtime_ms: i64,
    human_reviewed: Option<i32>,
    is_draft: i32,
    is_recent_excluded: i32,
    snippet: String,
    tags_packed: String,
    tags_lower: String,
    headings_lower: String,
    signals_lower: String,
    signal_kinds_packed: String,
    check_meta_lower: String,
    signals_json: String,
    check_meta_json: String,
    body_offset: usize,
    search_blob: String,
    cjk_fts_text: String,
    record_json: String,
}

impl IndexedNoteFields {
    fn body_lower(&self) -> &str {
        &self.search_blob[self.body_offset..]
    }

    fn from_parsed(vpath: &VaultPath, parsed: &ParsedNote) -> MwResult<Self> {
        let rec = &parsed.record;
        let tags_packed = pack_tags(&rec.tags);
        let record_json = serde_json::to_string(rec)?;
        let path_lower = rec.path.to_lowercase();
        let title_lower = rec.title.to_lowercase();
        let tags_lower = rec
            .tags
            .iter()
            .map(|t| t.to_lowercase())
            .collect::<Vec<_>>()
            .join(" ");
        let headings_lower = rec
            .headings
            .iter()
            .map(|h| h.text.to_lowercase())
            .collect::<Vec<_>>()
            .join(" ");

        let (signals_lower, signal_kinds_packed, signals_json) =
            if parsed.semantic_sections.is_empty() {
                (String::new(), String::new(), String::new())
            } else {
                let mut combined = String::new();
                let mut seen_kinds: HashSet<&str> = HashSet::new();
                for sec in &parsed.semantic_sections {
                    seen_kinds.insert(sec.kind.as_str());
                    if !combined.is_empty() {
                        combined.push(' ');
                    }
                    combined.push_str(&sec.heading.to_lowercase());
                    if !sec.text.is_empty() {
                        combined.push(' ');
                        combined.push_str(&sec.text.to_lowercase());
                    }
                }
                let capped: String = combined.chars().take(SIGNALS_LOWER_MAX_CHARS).collect();
                let ordered_kinds: Vec<String> = SIGNAL_KIND_ORDER
                    .iter()
                    .filter(|&&k| seen_kinds.contains(k))
                    .map(|&k| k.to_string())
                    .collect();
                (
                    capped,
                    pack_tags(&ordered_kinds),
                    serde_json::to_string(&parsed.semantic_sections)?,
                )
            };

        let (check_meta_lower, check_meta_json) = match &parsed.check_meta {
            Some(meta) => {
                let mut parts: Vec<String> = Vec::new();
                for deck in &meta.decks {
                    parts.push(deck.to_lowercase());
                }
                for link in &meta.knowledge_links {
                    parts.push(link.to_lowercase());
                }
                for reason in &meta.mistake_reasons {
                    parts.push(reason.to_lowercase());
                }
                for kind in &meta.question_kinds {
                    parts.push(kind.to_lowercase());
                }
                (parts.join(" "), serde_json::to_string(meta)?)
            }
            None => (String::new(), String::new()),
        };

        let body_lower = parsed.body_text.to_lowercase();

        let mut search_blob = String::with_capacity(
            title_lower.len()
                + path_lower.len()
                + tags_lower.len()
                + headings_lower.len()
                + signals_lower.len()
                + check_meta_lower.len()
                + body_lower.len()
                + 6,
        );
        search_blob.push_str(&title_lower);
        search_blob.push('\n');
        search_blob.push_str(&path_lower);
        search_blob.push('\n');
        search_blob.push_str(&tags_lower);
        search_blob.push('\n');
        search_blob.push_str(&headings_lower);
        search_blob.push('\n');
        search_blob.push_str(&signals_lower);
        search_blob.push('\n');
        search_blob.push_str(&check_meta_lower);
        search_blob.push('\n');
        let body_offset = search_blob.len();
        search_blob.push_str(&body_lower);

        let cjk_fts_text = segment_cjk_for_fts(&search_blob);

        Ok(Self {
            path: rec.path.clone(),
            path_lower,
            path_no_ext_lower: strip_md_ext_lower(&rec.path),
            title: rec.title.clone(),
            title_lower,
            folder: rec.folder.clone(),
            folder_lower: rec.folder.to_lowercase(),
            ext: rec.ext.clone(),
            size: rec.size as i64,
            ctime_ms: rec.ctime_ms,
            mtime_ms: rec.mtime_ms,
            human_reviewed: rec.human_reviewed.map(i32::from),
            is_draft: i32::from(rec.is_draft),
            is_recent_excluded: i32::from(vpath.is_recent_excluded()),
            snippet: rec.snippet.clone(),
            tags_packed,
            tags_lower,
            headings_lower,
            signals_lower,
            signal_kinds_packed,
            check_meta_lower,
            signals_json,
            check_meta_json,
            body_offset,
            search_blob,
            cjk_fts_text,
            record_json,
        })
    }
}

fn is_cjk_ideograph(c: char) -> bool {
    matches!(
        c as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2A6DF
            | 0x2A700..=0x2B73F
            | 0x2B740..=0x2B81F
            | 0x2B820..=0x2CEAF
            | 0x2CEB0..=0x2EBEF
    )
}

fn is_pure_cjk_token(token: &str) -> bool {
    !token.is_empty() && token.chars().all(is_cjk_ideograph)
}

/// Inserts space boundaries around CJK ideographs so SQLite FTS5 `unicode61` indexes
/// individual CJK characters and matches 2+ char sequences via exact phrase queries.
fn segment_cjk_for_fts(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 2);
    let mut prev_cjk = false;
    for ch in text.chars() {
        if is_cjk_ideograph(ch) {
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
            out.push(ch);
            out.push(' ');
            prev_cjk = true;
        } else {
            if prev_cjk && ch == ' ' {
                prev_cjk = false;
                continue;
            }
            out.push(ch);
            prev_cjk = false;
        }
    }
    out
}

fn pack_tags(tags: &[String]) -> String {
    let mut out = String::new();
    for (idx, tag) in tags.iter().enumerate() {
        if idx > 0 {
            out.push(TAG_SEP);
        }
        out.push_str(tag);
    }
    out
}

fn unpack_tags(packed: &str) -> Vec<String> {
    if packed.is_empty() {
        Vec::new()
    } else {
        packed.split(TAG_SEP).map(str::to_string).collect()
    }
}

struct NormalizedLinkTarget {
    stem_lower: String,
    raw_target: String,
    raw_target_no_ext_lower: String,
    has_slash: bool,
}

const NON_MD_ASSET_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "heic", "avif", "pdf", "mp4",
    "webm", "mov", "mkv", "mp3", "wav", "m4a", "ogg", "flac", "zip", "tar", "gz", "7z", "csv",
    "xlsx", "xls", "pptx", "ppt", "docx", "doc", "canvas", "base", "html", "htm", "css", "js",
    "ts", "json", "yaml", "yml", "xml",
];

fn normalize_link_target(raw: &str) -> Option<NormalizedLinkTarget> {
    let normalized = raw
        .trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string();
    if normalized.is_empty() {
        return None;
    }

    let file_name = normalized
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(&normalized);
    if file_name.is_empty() {
        return None;
    }

    let stem = if let Some((s, ext)) = file_name.rsplit_once('.') {
        let ext_lower = ext.to_ascii_lowercase();
        if ext_lower == "md" {
            s
        } else if NON_MD_ASSET_EXTS.contains(&ext_lower.as_str()) {
            return None;
        } else {
            file_name
        }
    } else {
        file_name
    };

    if stem.is_empty() {
        return None;
    }

    let has_slash = normalized.contains('/');
    let raw_target_no_ext_lower = strip_md_ext_lower(&normalized);
    Some(NormalizedLinkTarget {
        stem_lower: stem.to_lowercase(),
        raw_target: normalized,
        raw_target_no_ext_lower,
        has_slash,
    })
}

fn strip_md_ext_lower(path: &str) -> String {
    let lower = path.to_lowercase();
    lower.strip_suffix(".md").unwrap_or(&lower).to_string()
}

fn should_skip_entry(entry: &DirEntry) -> bool {
    if entry.depth() == 0 {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    if name.starts_with('.') {
        return true;
    }
    if entry.file_type().is_dir() {
        return matches!(
            name.as_ref(),
            ".git"
                | ".obsidian"
                | ".trash"
                | ".stversions"
                | "node_modules"
                | "dot-scheduler-extension"
        );
    }
    false
}

fn recompute_backlinks_for_targets(
    tx: &Transaction<'_>,
    targets: &HashSet<String>,
) -> MwResult<()> {
    if targets.is_empty() {
        return Ok(());
    }
    let mut stmt = tx
        .prepare_cached(
            "UPDATE notes
             SET backlinks_count = (
                 SELECT COUNT(DISTINCT nl.from_path)
                 FROM note_links nl
                 WHERE nl.target_stem_lower = notes.title_lower
                   AND nl.from_path != notes.path
                   AND (nl.has_slash = 0 OR nl.raw_target_no_ext_lower = notes.path_no_ext_lower)
             )
             WHERE notes.title_lower = ?1",
        )
        .map_err(db_err)?;

    for target in targets {
        stmt.execute(params![target]).map_err(db_err)?;
    }
    Ok(())
}

fn set_meta(tx: &Transaction<'_>, key: &str, value: &str) -> MwResult<()> {
    tx.execute(
        "INSERT INTO index_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(db_err)?;
    Ok(())
}

fn get_meta(conn: &Connection, key: &str) -> MwResult<Option<String>> {
    conn.query_row(
        "SELECT value FROM index_meta WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_err)
}

fn decode_note_record(json: &str, backlinks_count: i64) -> MwResult<NoteRecord> {
    let mut rec: NoteRecord = serde_json::from_str(json)?;
    rec.backlinks_count = backlinks_count.max(0) as usize;
    Ok(rec)
}

fn normalize_signal_kind(raw: Option<&str>) -> Option<String> {
    let cleaned = raw?.trim().to_ascii_lowercase();
    match cleaned.as_str() {
        "signal" | "precondition" | "counterexample" | "mistake" | "summary" | "any" => {
            Some(cleaned)
        }
        "解题信号" | "信号" => Some("signal".to_string()),
        "成立前提" | "前提" => Some("precondition".to_string()),
        "反例" => Some("counterexample".to_string()),
        "错因" => Some("mistake".to_string()),
        "总结" | "小结" => Some("summary".to_string()),
        _ => None,
    }
}

fn select_matched_signals(
    sections: &[SemanticSection],
    tokens: &[String],
    signal_kind_filter: Option<&str>,
) -> (Vec<String>, Option<String>) {
    let mut matched: Vec<&SemanticSection> = Vec::new();
    for sec in sections {
        if let Some(filter) = signal_kind_filter {
            if filter != "any" && sec.kind != filter {
                continue;
            }
        }
        if tokens.is_empty() {
            matched.push(sec);
        } else {
            let h_lower = sec.heading.to_lowercase();
            let t_lower = sec.text.to_lowercase();
            if tokens
                .iter()
                .any(|tok| h_lower.contains(tok.as_str()) || t_lower.contains(tok.as_str()))
            {
                matched.push(sec);
            }
        }
    }

    if matched.is_empty() {
        return (Vec::new(), None);
    }

    let kind_priority = |k: &str| -> usize {
        SIGNAL_KIND_ORDER
            .iter()
            .position(|&item| item == k)
            .unwrap_or(SIGNAL_KIND_ORDER.len())
    };
    matched.sort_by_key(|sec| (kind_priority(&sec.kind), sec.line));

    let mut kinds = Vec::new();
    for sec in &matched {
        if !kinds.iter().any(|k| k == &sec.kind) {
            kinds.push(sec.kind.clone());
        }
    }

    let best = matched[0];
    let raw_excerpt = if best.text.is_empty() {
        best.heading.clone()
    } else {
        format!("{}：{}", best.heading, best.text)
    };
    let excerpt = if raw_excerpt.chars().count() > SIGNAL_EXCERPT_MAX_CHARS {
        let mut s: String = raw_excerpt
            .chars()
            .take(SIGNAL_EXCERPT_MAX_CHARS.saturating_sub(1))
            .collect();
        s.push('…');
        s
    } else {
        raw_excerpt
    };

    (kinds, Some(excerpt))
}

fn normalize_folder_scope(scope: Option<&str>) -> Option<String> {
    let raw = scope?.trim();
    if raw.is_empty() {
        return None;
    }
    let normalized = raw
        .replace('\\', "/")
        .trim_matches('/')
        .trim()
        .to_string();
    if normalized.is_empty() || normalized == "." {
        None
    } else {
        Some(normalized.to_lowercase())
    }
}

fn normalize_query_properties(props: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in props {
        let cleaned = raw
            .trim()
            .trim_start_matches('#')
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_lowercase();
        if !cleaned.is_empty() && seen.insert(cleaned.clone()) {
            out.push(cleaned);
        }
    }
    out
}

fn tokenize_query(lower_query: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tok in lower_query.split_whitespace() {
        if !tok.is_empty() && seen.insert(tok.to_string()) {
            out.push(tok.to_string());
        }
    }
    out
}

fn quote_fts5_term(term: &str) -> String {
    format!("\"{}\"", term.replace('"', "\"\""))
}

/// Ordered-subsequence fuzzy match score rewarding contiguous runs and word boundaries.
fn fuzzy_subsequence_score(haystack: &str, needle: &str) -> Option<f64> {
    let h_chars: Vec<char> = haystack.chars().collect();
    let n_chars: Vec<char> = needle.chars().collect();
    if n_chars.is_empty() || n_chars.len() > h_chars.len() {
        return None;
    }

    let mut score = 0.0_f64;
    let mut h_idx = 0usize;
    let mut prev_match: Option<usize> = None;

    for &nc in &n_chars {
        let mut found = None;
        while h_idx < h_chars.len() {
            if h_chars[h_idx] == nc {
                found = Some(h_idx);
                h_idx += 1;
                break;
            }
            h_idx += 1;
        }
        let pos = found?;
        score += 4.0;
        if pos == 0 || !h_chars[pos - 1].is_alphanumeric() {
            score += 3.0;
        }
        if let Some(prev) = prev_match {
            if pos == prev + 1 {
                score += 5.0;
            } else {
                score -= ((pos - prev - 1) as f64 * 0.25).min(3.0);
            }
        }
        prev_match = Some(pos);
    }

    let length_bonus = 5.0 / (1.0 + h_chars.len() as f64);
    Some((score + length_bonus).max(0.5))
}

fn system_time_to_ms_opt(t: std::io::Result<SystemTime>) -> Option<i64> {
    t.ok()
        .and_then(|st| st.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

fn system_time_to_ms(t: std::io::Result<SystemTime>) -> i64 {
    system_time_to_ms_opt(t).unwrap_or(0)
}

fn db_err(err: rusqlite::Error) -> MwError {
    MwError::CorruptData(format!("sqlite error: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn write_note(root: &Path, rel: &str, content: &str) {
        let abs = root.join(rel);
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(abs, content).unwrap();
    }

    #[test]
    fn indexes_vault_skips_ignored_dirs_and_persists_wal_db() {
        let tmp = TempDir::new().unwrap();
        let vault = tmp.path().join("vault");
        let db_path = tmp.path().join("state/index.db");

        write_note(
            &vault,
            "knowledge/极限与连续.md",
            "---\ntags:\n  - 微积分\n  - 极限\nhuman_reviewed: true\n---\n## 连续性定义\n参见 [[导数与微分]]。\n",
        );
        write_note(
            &vault,
            "knowledge/导数与微分.md",
            "---\ntags: [微积分]\nhuman_reviewed: false\n---\n参见 [[极限与连续]] 和 [[knowledge/极限与连续|连续]]。\n",
        );
        write_note(
            &vault,
            "check/极限检测.md",
            "---\nknowledge:\n  - \"[[极限与连续]]\"\n---\n求极限题目。\n",
        );
        write_note(
            &vault,
            "What I Own/Computers/主机.md",
            "---\n类型: 电脑配件\n位置: 实验室\n---\n![[What I Own/Computers/assets/主机.png]]\n",
        );
        write_note(&vault, "book/讲义.md", "# 讲义\n微积分讲义。\n");
        write_note(&vault, "book/真题.pdf", "%PDF-1.4 dummy");
        // Ignored directories & files
        write_note(&vault, ".git/ignored.md", "# ignored");
        write_note(&vault, ".obsidian/config.md", "# ignored");
        write_note(&vault, ".trash/deleted.md", "# ignored");
        write_note(&vault, ".stversions/old.md", "# ignored");
        write_note(&vault, "node_modules/pkg/readme.md", "# ignored");
        write_note(&vault, "dot-scheduler-extension/doc.md", "# ignored");

        let mut idx = VaultIndex::open(&db_path).unwrap();
        let stats = idx.index_vault(&vault).unwrap();

        assert_eq!(stats.markdown_files, 5);
        assert_eq!(stats.total_files, 6);
        assert_eq!(stats.knowledge_files, 2);
        assert_eq!(stats.reviewed_knowledge_files, 1);
        assert_eq!(stats.check_files, 1);
        assert_eq!(stats.what_i_own_files, 1);
        assert_eq!(stats.book_files, 2);

        // Reopen persisted DB and verify everything survived intact.
        drop(idx);
        let reopened = VaultIndex::open(&db_path).unwrap();
        assert_eq!(reopened.list_notes().unwrap().len(), 5);
        let p_limit = VaultPath::parse("knowledge/极限与连续.md").unwrap();
        let backlinks = reopened.get_backlinks(&p_limit).unwrap();
        assert_eq!(
            backlinks,
            vec!["check/极限检测.md", "knowledge/导数与微分.md"]
        );
        let note = reopened.get_note(&p_limit).unwrap().unwrap();
        assert_eq!(note.backlinks_count, 2);
        assert!(!note.is_draft);

        // Image embed `![[.../主机.png]]` must NOT falsely create a backlink to `主机.md`.
        let p_pc = VaultPath::parse("What I Own/Computers/主机.md").unwrap();
        assert!(reopened.get_backlinks(&p_pc).unwrap().is_empty());
    }

    #[test]
    fn searches_cjk_1_2_3_chars_properties_folder_scope_and_sorting() {
        let mut idx = VaultIndex::open_in_memory().unwrap();

        idx.upsert_note(
            &VaultPath::parse("knowledge/微积分.md").unwrap(),
            "---\ntags: [微积分]\nhuman_reviewed: true\n---\n微积分核心思想：极限、导数与积分。",
            100,
            1000,
            3000,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("knowledge/微积分应用.md").unwrap(),
            "---\ntags: [微积分, 物理]\nhuman_reviewed: false\n---\n曲线连续性与定积分面积计算。",
            100,
            3000,
            2000,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("knowledge/线性代数.md").unwrap(),
            "---\ntags: [线代]\nhuman_reviewed: true\n---\n矩阵分解、特征值与 C++ 数值实现，偶提微分方程。",
            100,
            2000,
            5000,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("knowledge_extra/微积分扩展.md").unwrap(),
            "---\ntags: [微积分]\n---\n扩展目录里的微积分笔记。",
            100,
            4000,
            4000,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("What I Own/Computers/主机.md").unwrap(),
            "---\n类型: 电脑配件\n位置: 实验室\n---\n我的电脑主机。",
            100,
            5000,
            1000,
        )
        .unwrap();

        // 1-char Chinese query `"微"`
        let hits_1 = idx
            .search(&SearchQuery {
                text: "微".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_1.len(), 4);
        assert_eq!(hits_1[0].title, "微积分");
        assert_eq!(hits_1.last().unwrap().title, "线性代数");

        // 2-char Chinese query `"积分"`
        let hits_2 = idx
            .search(&SearchQuery {
                text: "积分".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_2.len(), 3);
        assert_eq!(hits_2[0].title, "微积分");

        // 2-char Chinese query `"连续"`
        let hits_cont = idx
            .search(&SearchQuery {
                text: "连续".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_cont.len(), 1);
        assert_eq!(hits_cont[0].path, "knowledge/微积分应用.md");

        // 3+ char Chinese query `"微积分"` via FTS5 trigram
        let hits_3 = idx
            .search(&SearchQuery {
                text: "微积分".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_3.len(), 3);
        assert_eq!(hits_3[0].title, "微积分");

        // Mixed 3+ char and 2-char tokens `"微积分 连续"`
        let hits_mixed = idx
            .search(&SearchQuery {
                text: "微积分 连续".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_mixed.len(), 1);
        assert_eq!(hits_mixed[0].path, "knowledge/微积分应用.md");

        // Special characters in 3-char FTS5 query (`"C++"`)
        let hits_cpp = idx
            .search(&SearchQuery {
                text: "c++".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_cpp.len(), 1);
        assert_eq!(hits_cpp[0].title, "线性代数");

        // Fuzzy title fallback (`"微用"` matches `"微积分应用"`)
        let hits_fuzzy = idx
            .search(&SearchQuery {
                text: "微用".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_fuzzy.len(), 1);
        assert_eq!(hits_fuzzy[0].title, "微积分应用");

        // Multi-property intersection (case-insensitive) + folder_scope excluding `knowledge_extra`
        let hits_prop = idx
            .search(&SearchQuery {
                text: "".into(),
                properties: vec!["HUMAN_REVIEWED".into(), "#tags".into()],
                folder_scope: Some("knowledge".into()),
                sort_by: Some("name".into()),
                limit: None,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_prop.len(), 3);
        for h in &hits_prop {
            assert_eq!(h.folder, "knowledge");
            assert_eq!(h.matched_properties, vec!["human_reviewed", "tags"]);
        }

        // Chinese properties filter
        let hits_cn_prop = idx
            .search(&SearchQuery {
                text: "主机".into(),
                properties: vec!["类型".into(), "位置".into()],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_cn_prop.len(), 1);
        assert_eq!(hits_cn_prop[0].matched_properties, vec!["类型", "位置"]);

        // Sort by recent (`ctime_ms DESC`) & mtime (`mtime_ms DESC`)
        let hits_recent = idx
            .search(&SearchQuery {
                text: "".into(),
                folder_scope: Some("knowledge".into()),
                sort_by: Some("recent".into()),
                limit: Some(2),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_recent.len(), 2);
        assert_eq!(hits_recent[0].title, "微积分应用");
        assert_eq!(hits_recent[1].title, "线性代数");

        let hits_mtime = idx
            .search(&SearchQuery {
                text: "".into(),
                folder_scope: Some("knowledge".into()),
                sort_by: Some("mtime".into()),
                limit: Some(2),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits_mtime[0].title, "线性代数");
        assert_eq!(hits_mtime[1].title, "微积分");

        // All properties list
        let all_props = idx.get_all_properties().unwrap();
        assert!(all_props.contains(&"human_reviewed".to_string()));
        assert!(all_props.contains(&"tags".to_string()));
        assert!(all_props.contains(&"类型".to_string()));
        assert!(all_props.contains(&"位置".to_string()));
    }

    #[test]
    fn handles_fts5_special_operators_and_backlink_edge_cases() {
        let mut idx = VaultIndex::open_in_memory().unwrap();
        idx.upsert_note(
            &VaultPath::parse("a/同名.md").unwrap(),
            "包含 f(x)=100% 和 foo_bar 与 \"quoted\" 以及 NOT AND OR 与 [[a/同名]] 自链。",
            100,
            1,
            1,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("b/同名.md").unwrap(),
            "另一目录下的同名笔记。",
            100,
            2,
            2,
        )
        .unwrap();
        idx.upsert_note(
            &VaultPath::parse("c/引用.md").unwrap(),
            "只指向 [[a/同名]] 和 [[a/同名#节]]，不指向 b/同名。",
            100,
            3,
            3,
        )
        .unwrap();

        // FTS5 special chars & keywords must never fail with SQLite syntax error.
        for special in [
            "NOT",
            "AND",
            "OR",
            "\"quoted\"",
            "f(x)",
            "100%",
            "foo_bar",
            "a:b",
            "x*y",
            "^start",
        ] {
            let res = idx.search(&SearchQuery {
                text: special.into(),
                ..Default::default()
            });
            assert!(res.is_ok(), "query {special:?} errored: {res:?}");
        }
        assert_eq!(
            idx.search(&SearchQuery {
                text: "100%".into(),
                ..Default::default()
            })
            .unwrap()
            .len(),
            1
        );

        // Path-qualified link only increments a/同名, deduplicated, and self-link excluded.
        let pa = VaultPath::parse("a/同名.md").unwrap();
        let pb = VaultPath::parse("b/同名.md").unwrap();
        assert_eq!(idx.get_backlinks(&pa).unwrap(), vec!["c/引用.md"]);
        assert_eq!(idx.get_note(&pa).unwrap().unwrap().backlinks_count, 1);
        assert!(idx.get_backlinks(&pb).unwrap().is_empty());
        assert_eq!(idx.get_note(&pb).unwrap().unwrap().backlinks_count, 0);
    }

    #[test]
    fn handles_empty_vault_and_error_paths() {
        let tmp = TempDir::new().unwrap();
        let empty_dir = tmp.path().join("empty");
        fs::create_dir_all(&empty_dir).unwrap();

        let mut idx = VaultIndex::open_in_memory().unwrap();
        let stats = idx.index_vault(&empty_dir).unwrap();
        assert_eq!(stats.markdown_files, 0);
        assert_eq!(stats.total_files, 0);
        assert!(idx.list_notes().unwrap().is_empty());
        assert!(idx.get_all_properties().unwrap().is_empty());

        let missing_dir = tmp.path().join("does-not-exist");
        assert!(matches!(
            idx.index_vault(&missing_dir),
            Err(MwError::NotFound(_))
        ));

        let non_md = VaultPath::parse("knowledge/assets/a.png").unwrap();
        assert!(matches!(
            idx.reindex_file(&empty_dir, &non_md),
            Err(MwError::InvalidArgument(_))
        ));

        let missing_md = VaultPath::parse("knowledge/missing.md").unwrap();
        assert!(matches!(
            idx.reindex_file(&empty_dir, &missing_md),
            Err(MwError::NotFound(_))
        ));
    }

    #[test]
    fn list_recent_notes_respects_exclusions_folder_scope_and_ctime_order() {
        let mut idx = VaultIndex::open_in_memory().unwrap();
        let samples = [
            ("knowledge/旧笔记.md", 1000),
            ("knowledge/新笔记.md", 5000),
            ("think/想法.md", 4000),
            ("每日待办/2026-12-25.md", 9000),
            ("What I Own/item.md", 9100),
            ("SetNote/rules.md", 9200),
            ("Spaced Repetition/cards.md", 9300),
            ("knowledge/assets/diagram.md", 9400),
            ("AGENTS.md", 9500),
            ("知识库改造共识.md", 9600),
        ];
        for (p, ctime) in samples {
            idx.upsert_note(&VaultPath::parse(p).unwrap(), "内容", 6, ctime, ctime)
                .unwrap();
        }

        let recent = idx.list_recent_notes(None, 10).unwrap();
        let paths: Vec<&str> = recent.iter().map(|n| n.path.as_str()).collect();
        assert_eq!(
            paths,
            vec!["knowledge/新笔记.md", "think/想法.md", "knowledge/旧笔记.md"]
        );

        let scoped = idx.list_recent_notes(Some("knowledge"), 1).unwrap();
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].path, "knowledge/新笔记.md");
    }

    #[test]
    fn incremental_reindex_and_remove_keep_fts_and_backlinks_consistent() {
        let tmp = TempDir::new().unwrap();
        let vault = tmp.path();

        write_note(vault, "knowledge/目标A.md", "---\ntags: [数学]\n---\n目标A正文");
        write_note(vault, "knowledge/目标B.md", "---\ntags: [数学]\n---\n目标B正文");
        write_note(
            vault,
            "knowledge/引用者.md",
            "---\ntags: [数学]\n---\n引用 [[目标A]]。",
        );

        let mut idx = VaultIndex::open_in_memory().unwrap();
        idx.index_vault(vault).unwrap();

        let pa = VaultPath::parse("knowledge/目标A.md").unwrap();
        let pb = VaultPath::parse("knowledge/目标B.md").unwrap();
        let pref = VaultPath::parse("knowledge/引用者.md").unwrap();

        assert_eq!(idx.get_note(&pa).unwrap().unwrap().backlinks_count, 1);
        assert_eq!(idx.get_note(&pb).unwrap().unwrap().backlinks_count, 0);

        // Update 引用者 to point to 目标B instead of 目标A and change body text.
        write_note(
            vault,
            "knowledge/引用者.md",
            "---\ntags: [物理]\nhuman_reviewed: true\n---\n改引 [[目标B]]，新增量子力学内容。",
        );
        let updated = idx.reindex_file(vault, &pref).unwrap();
        assert_eq!(updated.tags, vec!["物理"]);
        assert_eq!(updated.human_reviewed, Some(true));
        assert_eq!(idx.get_note(&pa).unwrap().unwrap().backlinks_count, 0);
        assert!(idx.get_backlinks(&pa).unwrap().is_empty());
        assert_eq!(idx.get_note(&pb).unwrap().unwrap().backlinks_count, 1);
        assert_eq!(idx.get_backlinks(&pb).unwrap(), vec!["knowledge/引用者.md"]);

        // FTS5 reflects updated text and no longer matches removed text.
        let q_new = idx
            .search(&SearchQuery {
                text: "量子力学".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(q_new.len(), 1);
        assert_eq!(q_new[0].path, "knowledge/引用者.md");

        // Remove 引用者 and verify backlink on 目标B returns to 0 and FTS is cleaned.
        idx.remove_file(&pref).unwrap();
        idx.remove_file(&pref).unwrap(); // idempotent
        assert!(idx.get_note(&pref).unwrap().is_none());
        assert_eq!(idx.get_note(&pb).unwrap().unwrap().backlinks_count, 0);
        assert!(idx
            .search(&SearchQuery {
                text: "量子力学".into(),
                ..Default::default()
            })
            .unwrap()
            .is_empty());
    }

    #[test]
    fn benchmark_300_note_synthetic_vault_indexing_and_sub_5ms_p99_search() {
        let tmp = TempDir::new().unwrap();
        let vault = tmp.path();

        let math_topics = [
            ("微积分", "极限与连续", "讨论函数在一点连续的充要条件、介值定理与一致连续性。"),
            ("微积分", "一元微分", "研究导数定义、求导法则、高阶导数与隐函数求导方法。"),
            ("微积分", "泰勒展开", "通过皮亚诺余项与拉格朗日余项进行局部多项式逼近与极限化简。"),
            ("微积分", "定积分计算", "涵盖换元积分法、分部积分法、牛顿莱布尼茨公式与反常积分收敛性。"),
            ("线性代数", "矩阵分解", "介绍LU分解、QR正交分解、特征值对角化与奇异值分解SVD。"),
            ("概率论", "条件期望", "分析随机变量联合分布、贝叶斯公式与大数定律及中心极限定理。"),
            ("操作系统", "进程调度", "对比先来先服务、短作业优先、时间片轮转与多级反馈队列算法。"),
            ("计算机网络", "拥塞控制", "详解TCP慢开始、拥塞避免、快重传与快恢复机制以及滑动窗口。"),
            ("数据结构", "平衡二叉树", "分析AVL树旋转平衡因子、红黑树性质与B+树在数据库索引中的作用。"),
            ("机器学习", "梯度下降", "比较批量梯度下降、随机梯度下降、Adam优化器与正则化防过拟合。"),
        ];

        for i in 0..300usize {
            let (major, minor, desc) = math_topics[i % math_topics.len()];
            let folder = match i % 5 {
                0..=2 => "knowledge",
                3 => "check",
                _ => "think",
            };
            let reviewed = i % 2 == 0;
            let next_title = format!(
                "{}_{:03}",
                math_topics[(i + 1) % math_topics.len()].1,
                (i + 1) % 300
            );
            let prev_title = format!(
                "{}_{:03}",
                math_topics[(i + 299) % math_topics.len()].1,
                (i + 299) % 300
            );
            let rel = format!("{folder}/{minor}_{i:03}.md");
            let content = format!(
                "---\n\
tags:\n\
  - {major}\n\
  - {minor}\n\
human_reviewed: {reviewed}\n\
created: 2026-01-{:02}\n\
---\n\
# {minor} 第{i}讲\n\
\n\
{desc}\n\
\n\
## 核心推导\n\
结合 [[{prev_title}]] 与 [[{next_title}|延伸阅读]]，当 $x \\to 0$ 时满足 $f(x) = f(0) + f'(0)x + o(x)$。\n\
在工程与考研408场景中，Rust、SQLite FTS5 和算法复杂度 $O(n \\log n)$ 同样依赖严谨的数学分析。\n\
\n\
## 练习与反思\n\
复习要点 #{major}/专题{i}：注意边界条件、连续性假设与矩阵秩的变化。\n",
                (i % 28) + 1
            );
            write_note(vault, &rel, &content);
        }

        let db_path = tmp.path().join("bench.db");
        let mut idx = VaultIndex::open(&db_path).unwrap();

        let stats = idx.index_vault(vault).unwrap();
        assert_eq!(stats.markdown_files, 300);
        assert_eq!(stats.knowledge_files, 180);
        assert_eq!(stats.check_files, 60);

        // Verify incremental single-file reindex speed.
        let sample_rel = VaultPath::parse("knowledge/极限与连续_000.md").unwrap();
        let t_reindex = Instant::now();
        let rec = idx.reindex_file(vault, &sample_rel).unwrap();
        let reindex_ms = t_reindex.elapsed().as_secs_f64() * 1000.0;
        assert!(rec.backlinks_count >= 1);

        let queries = vec![
            SearchQuery { text: "微".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "积分".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "连续".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "微积分".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "泰勒展开".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "拥塞控制".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "矩阵 连续".into(), limit: Some(30), ..Default::default() },
            SearchQuery { text: "SQLite".into(), limit: Some(30), ..Default::default() },
            SearchQuery {
                text: "导数".into(),
                properties: vec!["human_reviewed".into(), "tags".into()],
                folder_scope: Some("knowledge".into()),
                limit: Some(30),
                sort_by: Some("relevance".into()),
                ..Default::default()
            },
            SearchQuery {
                text: "".into(),
                properties: vec!["created".into()],
                folder_scope: Some("check".into()),
                limit: Some(30),
                sort_by: Some("recent".into()),
                ..Default::default()
            },
        ];

        // Warmup SQLite page cache & prepared statements
        for q in &queries {
            let hits = idx.search(q).unwrap();
            assert!(!hits.is_empty(), "query {:?} should return hits", q.text);
        }

        let mut latencies_ms: Vec<f64> = Vec::with_capacity(100);
        for round in 0..10 {
            for q in &queries {
                let t0 = Instant::now();
                let hits = idx.search(q).unwrap();
                let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
                assert!(!hits.is_empty(), "round {round} query {:?} empty", q.text);
                latencies_ms.push(elapsed_ms);
            }
        }

        latencies_ms.sort_by(|a, b| a.total_cmp(b));
        let last = latencies_ms.len() - 1;
        let p50 = latencies_ms[last * 50 / 100];
        let p95 = latencies_ms[last * 95 / 100];
        let p99 = latencies_ms[last * 99 / 100];
        let max = latencies_ms[last];

        eprintln!(
            "[mw-index bench 300 notes] full_index={}ms reindex={:.2}ms search P50={:.2}ms P95={:.2}ms P99={:.2}ms max={:.2}ms",
            stats.index_duration_ms, reindex_ms, p50, p95, p99, max
        );

        // Debug/coverage runs share CI runners where a single OS preemption can spike max/P99;
        // enforce P95 in debug builds while keeping strict P99 < 5ms in release builds.
        if cfg!(debug_assertions) {
            let budget_ms = 25.0;
            assert!(
                p95 < budget_ms,
                "expected debug P95 search latency < {budget_ms}ms, got P95={p95:.2}ms (P50={p50:.2}ms, P99={p99:.2}ms, max={max:.2}ms)"
            );
        } else {
            let budget_ms = 5.0;
            assert!(
                p99 < budget_ms,
                "expected release P99 search latency < {budget_ms}ms, got P99={p99:.2}ms (P50={p50:.2}ms, P95={p95:.2}ms, max={max:.2}ms)"
            );
        }
    }

    #[test]
    fn prepares_one_batch_at_a_time_and_counts_links_across_batches() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        let entries: Vec<_> = (0..=INDEX_BATCH_SIZE)
            .map(|i| {
                let path = format!("book/note-{i}.md");
                write_note(root, &path, "[[目标]]");
                (VaultPath::parse(&path).unwrap(), root.join(path))
            })
            .collect();
        let mut rows = prepare_index_rows(&entries);
        assert_eq!(rows.next().unwrap().fields.body_lower(), "[[目标]]");
        // A note in the next batch has not been read into memory yet.
        fs::write(&entries[INDEX_BATCH_SIZE].1, "新内容 [[目标]]").unwrap();
        assert_eq!(rows.last().unwrap().fields.body_lower(), "新内容 [[目标]]");

        write_note(root, "目标.md", "正文");
        write_note(root, "book/cover.png", "asset");
        let mut index = VaultIndex::open_in_memory().unwrap();
        let stats = index.index_vault(root).unwrap();
        assert_eq!(stats.markdown_files, INDEX_BATCH_SIZE + 2);
        assert_eq!(stats.book_files, INDEX_BATCH_SIZE + 2);
        let target = VaultPath::parse("目标.md").unwrap();
        assert_eq!(
            index.get_note(&target).unwrap().unwrap().backlinks_count,
            INDEX_BATCH_SIZE + 1
        );
        for (_, path) in entries {
            fs::write(path, "更新正文，移除引用").unwrap();
        }
        index.index_vault(root).unwrap();
        assert_eq!(index.get_note(&target).unwrap().unwrap().backlinks_count, 0);
    }

    #[test]
    fn batched_warm_start_index_vault_handles_adds_edits_and_deletes_atomically() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("knowledge")).unwrap();
        std::fs::write(root.join("knowledge/目标.md"), "# 目标\n基础定义。").unwrap();
        std::fs::write(root.join("knowledge/保留引用.md"), "引用 [[目标]]。").unwrap();
        std::fs::write(root.join("knowledge/待删引用.md"), "旧引用 [[目标]]。").unwrap();

        let db_path = root.join(".cache/index.db");
        let mut idx = VaultIndex::open(&db_path).unwrap();
        let initial = idx.index_vault(root).unwrap();
        assert_eq!(initial.markdown_files, 3);
        let target_vp = VaultPath::parse("knowledge/目标.md").unwrap();
        assert_eq!(idx.get_note(&target_vp).unwrap().unwrap().backlinks_count, 2);

        // Simultaneously delete one note, edit another, and add a new note between warm starts.
        std::fs::remove_file(root.join("knowledge/待删引用.md")).unwrap();
        std::fs::write(
            root.join("knowledge/保留引用.md"),
            "已更新内容，不再指向旧目标，包含独特关键词 batchwarm。",
        )
        .unwrap();
        std::fs::write(
            root.join("knowledge/新增引用.md"),
            "新增笔记指向 [[目标]] 与 [[保留引用]]。",
        )
        .unwrap();

        let warm = idx.index_vault(root).unwrap();
        assert_eq!(warm.markdown_files, 3);
        assert_eq!(idx.get_note(&target_vp).unwrap().unwrap().backlinks_count, 1);
        assert_eq!(
            idx.get_backlinks(&target_vp).unwrap(),
            vec!["knowledge/新增引用.md".to_string()]
        );
        let keep_vp = VaultPath::parse("knowledge/保留引用.md").unwrap();
        assert_eq!(idx.get_note(&keep_vp).unwrap().unwrap().backlinks_count, 1);
        let hits = idx
            .search(&SearchQuery {
                text: "batchwarm".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "knowledge/保留引用.md");
    }

    #[test]
    fn ranks_adr0007_signal_and_precondition_hits_and_returns_check_metadata() {
        let mut idx = VaultIndex::open_in_memory().unwrap();

        // Plain body mention of "列空间投影"
        idx.upsert_note(
            &VaultPath::parse("knowledge/线性代数杂记.md").unwrap(),
            "---\ntags: [线性代数]\n---\n随笔里提到一次列空间投影的概念。",
            80,
            1000,
            2000,
        )
        .unwrap();

        // Structured ADR-0007 signal & precondition note mentioning "列空间投影"
        idx.upsert_note(
            &VaultPath::parse("knowledge/最小二乘法.md").unwrap(),
            "---\ntags: [线性代数]\nhuman_reviewed: true\n---\n## 解题信号\nAx=b 无解时立刻转向列空间投影与正规方程。\n## 成立前提与反例\n要求列满秩才能保证 $A^T A$ 可逆；反例：共线列向量导致解不唯一。\n## 总结\n最小二乘等价于误差正交于列空间。\n",
            220,
            1000,
            1500,
        )
        .unwrap();

        // check/ question card linked to 最小二乘法 with mistake reasons
        idx.upsert_note(
            &VaultPath::parse("check/线代投影题.md").unwrap(),
            "---\nknowledge:\n  - \"[[最小二乘法]]\"\nmistake_reasons:\n  - 条件遗漏\n---\n#flashcards/线性代数\n\n当矩阵列不满秩时能否直接求逆？::不能，需检查列满秩前提。\n> 错因：条件遗漏、切入点没想到\n",
            200,
            1000,
            1800,
        )
        .unwrap();

        // Signal hit must outrank plain body mention even with older mtime.
        let hits = idx
            .search(&SearchQuery {
                text: "列空间投影".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].path, "knowledge/最小二乘法.md");
        assert!(hits[0].score > hits[1].score);
        assert!(hits[0].matched_signals.contains(&"signal".to_string()));
        assert!(hits[0]
            .signal_excerpt
            .as_deref()
            .unwrap_or("")
            .contains("列空间投影"));
        assert!(hits[1].matched_signals.is_empty());

        // Filter strictly by `signal_kind: Some("precondition")`
        let precond = idx
            .search(&SearchQuery {
                text: "列满秩".into(),
                signal_kind: Some("precondition".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(precond.len(), 1);
        assert_eq!(precond[0].path, "knowledge/最小二乘法.md");
        assert!(precond[0]
            .matched_signals
            .contains(&"precondition".to_string()));

        // Searching by mistake reason finds the `check/` note and returns structured `check_meta`.
        let chk_hits = idx
            .search(&SearchQuery {
                text: "条件遗漏".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(chk_hits.len(), 1);
        assert_eq!(chk_hits[0].path, "check/线代投影题.md");
        let meta = chk_hits[0].check_meta.as_ref().expect("check_meta present");
        assert!(meta.is_check_note);
        assert_eq!(meta.question_count, 1);
        assert_eq!(meta.knowledge_links, vec!["最小二乘法"]);
        assert!(meta.mistake_reasons.contains(&"条件遗漏".to_string()));
        assert_eq!(meta.decks, vec!["flashcards/线性代数"]);
    }

    #[test]
    fn migrates_legacy_v1_cache_db_cleanly_to_v2_schema() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("legacy.sqlite");
        // Simulate an older v1 cache DB lacking `signals_lower` and `schema_version`.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE notes (path TEXT PRIMARY KEY, title TEXT NOT NULL);
                 INSERT INTO notes (path, title) VALUES ('knowledge/old.md', 'old');",
            )
            .unwrap();
        }
        let mut idx = VaultIndex::open(&db_path).unwrap();
        assert!(idx.list_notes().unwrap().is_empty());
        idx.upsert_note(
            &VaultPath::parse("knowledge/new.md").unwrap(),
            "## 解题信号\n看到对称矩阵立刻想正交对角化。\n",
            80,
            100,
            100,
        )
        .unwrap();
        let hits = idx
            .search(&SearchQuery {
                text: "正交对角化".into(),
                signal_kind: Some("signal".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "knowledge/new.md");
    }
}
