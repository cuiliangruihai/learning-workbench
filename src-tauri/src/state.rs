use mw_core::{
    vault_id_hash, CreateAttemptInput, DeckSummary, FolderEntry, Fsrs7ScheduleSnapshot,
    LearningAttemptRecord, MwError, MwResult, NoteDocument, NoteRecord, ParsedFlashcard,
    RateCardInput, RateCardResult, ReviewQueueResponse, ReviewSessionSettings, SearchHit,
    SearchQuery, VaultChangeEvent, VaultPath, VaultStats,
};
use mw_index::VaultIndex;
use mw_learn::learning_loop::ReviewSettingsPatch;
use mw_learn::sr_md_store::DEFAULT_SR_MD_PATH;
use mw_learn::LearningService;
use mw_vault::{VaultStore, VaultWatcher};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter};

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkEntry {
    pub path: String,
    pub title: String,
    pub line: usize,
    pub snippet: String,
}

pub struct ActiveVault {
    pub store: VaultStore,
    pub index: VaultIndex,
    pub learning: LearningService,
    pub _watcher: Option<VaultWatcher>,
}

#[derive(Clone)]
pub struct AppState {
    pub inner: Arc<Mutex<Option<ActiveVault>>>,
    /// Pure rebuildable SQLite FTS5 cache directory (`~/Library/Caches/myworld/`).
    pub cache_root: PathBuf,
    pub(crate) startup_pending: Arc<(Mutex<bool>, Condvar)>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        let cache_root = home.join("Library").join("Caches").join("myworld");
        Self {
            inner: Arc::new(Mutex::new(None)),
            cache_root,
            startup_pending: Arc::new((Mutex::new(false), Condvar::new())),
        }
    }

    pub fn begin_startup_open(&self) {
        if let Ok(mut pending) = self.startup_pending.0.lock() {
            *pending = true;
        }
    }

    pub fn finish_startup_open(&self) {
        if let Ok(mut pending) = self.startup_pending.0.lock() {
            *pending = false;
            self.startup_pending.1.notify_all();
        }
    }

    fn wait_for_startup_open(&self) {
        let (lock, cvar) = &*self.startup_pending;
        if let Ok(mut pending) = lock.lock() {
            while *pending {
                match cvar.wait(pending) {
                    Ok(next) => pending = next,
                    Err(_) => break,
                }
            }
        }
    }

    fn build_active_vault<R: tauri::Runtime>(
        &self,
        vault_root: PathBuf,
        app: Option<AppHandle<R>>,
    ) -> MwResult<(ActiveVault, VaultStats)> {
        let store = VaultStore::new(vault_root)?;
        let canonical_root = store.root().to_path_buf();
        let db_dir = self.cache_root.join(vault_id_hash(&canonical_root));
        fs::create_dir_all(&db_dir)?;
        let db_path = db_dir.join("index.sqlite");

        let mut index = VaultIndex::open(&db_path)?;
        let stats = index.index_vault(&canonical_root)?;
        let learning = LearningService::open(&store)?;

        let shared = Arc::clone(&self.inner);
        let root_for_watcher = canonical_root.clone();
        let app_for_watcher = app;

        let watcher = VaultWatcher::watch(
            canonical_root,
            store.registry(),
            move |event: VaultChangeEvent| {
                // Keep index in sync for markdown mutations.
                if let Ok(mut guard) = shared.lock() {
                    if let Some(active) = guard.as_mut() {
                        match event.kind.as_str() {
                            "deleted" => {
                                if let Ok(vp) = VaultPath::parse(&event.path) {
                                    let _ = active.index.remove_file(&vp);
                                }
                            }
                            "renamed" => {
                                if let Some(old_p) = &event.old_path {
                                    if let Ok(old_vp) = VaultPath::parse(old_p) {
                                        let _ = active.index.remove_file(&old_vp);
                                    }
                                }
                                if event.path.to_lowercase().ends_with(".md") {
                                    if let Ok(vp) = VaultPath::parse(&event.path) {
                                        let _ = active.index.reindex_file(&root_for_watcher, &vp);
                                    }
                                }
                            }
                            "created" | "modified" => {
                                if event.path.to_lowercase().ends_with(".md") {
                                    if let Ok(vp) = VaultPath::parse(&event.path) {
                                        let _ = active.index.reindex_file(&root_for_watcher, &vp);
                                    }
                                }
                            }
                            _ => {}
                        }
                        if !event.internal && event.path == DEFAULT_SR_MD_PATH {
                            let _ = active.learning.reload_sr_md(&active.store);
                        }
                    }
                }
                if let Some(handle) = &app_for_watcher {
                    let _ = handle.emit("vault://changed", &event);
                    if event.path == DEFAULT_SR_MD_PATH || event.path.starts_with("check/") {
                        let _ = handle.emit("review://state-changed", ());
                    }
                }
            },
        )
        .ok();

        Ok((
            ActiveVault {
                store,
                index,
                learning,
                _watcher: watcher,
            },
            stats,
        ))
    }

    pub fn open_vault<R: tauri::Runtime>(
        &self,
        vault_root: PathBuf,
        app: Option<AppHandle<R>>,
    ) -> MwResult<VaultStats> {
        let (active, stats) = self.build_active_vault(vault_root, app)?;
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| MwError::InvalidOperation("vault state lock poisoned".into()))?;
        *guard = Some(active);
        Ok(stats)
    }

    pub fn open_vault_if_unopened<R: tauri::Runtime>(
        &self,
        vault_root: PathBuf,
        app: Option<AppHandle<R>>,
    ) -> MwResult<Option<VaultStats>> {
        {
            let guard = self
                .inner
                .lock()
                .map_err(|_| MwError::InvalidOperation("vault state lock poisoned".into()))?;
            if guard.is_some() {
                return Ok(None);
            }
        }
        let (active, stats) = self.build_active_vault(vault_root, app)?;
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| MwError::InvalidOperation("vault state lock poisoned".into()))?;
        if guard.is_some() {
            return Ok(None);
        }
        *guard = Some(active);
        Ok(Some(stats))
    }

    pub fn with_vault<T>(&self, f: impl FnOnce(&mut ActiveVault) -> MwResult<T>) -> MwResult<T> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| MwError::InvalidOperation("vault state lock poisoned".into()))?;
        if guard.is_none() {
            drop(guard);
            self.wait_for_startup_open();
            guard = self
                .inner
                .lock()
                .map_err(|_| MwError::InvalidOperation("vault state lock poisoned".into()))?;
        }
        let active = guard
            .as_mut()
            .ok_or_else(|| MwError::NotFound("no vault is currently open".into()))?;
        f(active)
    }
}

pub fn default_vault_candidate() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let direct = home.join("my_world");
    if direct.is_dir() {
        return Some(direct);
    }
    let gdrive = home.join("Library").join("CloudStorage");
    if let Ok(entries) = fs::read_dir(gdrive) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Ok(subs) = fs::read_dir(&p) {
                for sub in subs.flatten() {
                    let cand = sub.path().join("my_world");
                    if cand.is_dir() {
                        return Some(cand);
                    }
                }
            }
        }
    }
    None
}

pub fn read_note_doc(active: &mut ActiveVault, path: &str) -> MwResult<NoteDocument> {
    let rel = VaultPath::parse(path)?;
    let (content, stat) = active.store.read_text(&rel)?;
    let meta = match active.index.get_note(&rel)? {
        Some(record) => record,
        None => active.index.reindex_file(active.store.root(), &rel)?,
    };
    Ok(NoteDocument {
        path: rel.as_str().to_string(),
        content,
        mtime_ms: stat.mtime_ms,
        size: stat.size,
        meta,
    })
}

pub fn write_note_doc(
    active: &mut ActiveVault,
    path: &str,
    content: &str,
) -> MwResult<NoteDocument> {
    let rel = VaultPath::parse(path)?;
    let stat = active.store.write_text_atomic(&rel, content)?;
    let meta = active.index.reindex_file(active.store.root(), &rel)?;
    Ok(NoteDocument {
        path: rel.as_str().to_string(),
        content: content.to_string(),
        mtime_ms: stat.mtime_ms,
        size: stat.size,
        meta,
    })
}

pub fn create_note_doc(
    active: &mut ActiveVault,
    folder: &str,
    title: &str,
    content: Option<&str>,
) -> MwResult<NoteDocument> {
    let clean_title = title.trim().trim_end_matches(".md");
    let raw = if folder.trim().is_empty() {
        format!("{clean_title}.md")
    } else {
        format!("{}/{clean_title}.md", folder.trim().trim_matches('/'))
    };
    let rel = VaultPath::parse(&raw)?;
    let (saved_content, stat) = active.store.create_note(&rel, content)?;
    let meta = active.index.reindex_file(active.store.root(), &rel)?;
    Ok(NoteDocument {
        path: rel.as_str().to_string(),
        content: saved_content,
        mtime_ms: stat.mtime_ms,
        size: stat.size,
        meta,
    })
}

pub fn rename_vault_path(
    active: &mut ActiveVault,
    old_path: &str,
    new_path: &str,
) -> MwResult<String> {
    let old_rel = VaultPath::parse(old_path)?;
    let new_rel = VaultPath::parse(new_path)?;
    let renamed = active.store.rename_path(&old_rel, &new_rel)?;
    // Pure file operation (v1 explicitly does NOT rewrite wikilinks in other notes).
    let _ = active.index.remove_file(&old_rel);
    if renamed.as_str().to_lowercase().ends_with(".md") {
        let _ = active.index.reindex_file(active.store.root(), &renamed);
    } else {
        let _ = active.index.index_vault(active.store.root());
    }
    Ok(renamed.as_str().to_string())
}

pub fn move_vault_path(
    active: &mut ActiveVault,
    path: &str,
    target_folder: &str,
) -> MwResult<String> {
    let rel = VaultPath::parse(path)?;
    let moved = active.store.move_path(&rel, target_folder)?;
    let _ = active.index.remove_file(&rel);
    if moved.as_str().to_lowercase().ends_with(".md") {
        let _ = active.index.reindex_file(active.store.root(), &moved);
    } else {
        let _ = active.index.index_vault(active.store.root());
    }
    Ok(moved.as_str().to_string())
}

pub fn trash_vault_path(active: &mut ActiveVault, path: &str) -> MwResult<()> {
    let rel = VaultPath::parse(path)?;
    active.store.trash_path(&rel)?;
    let _ = active.index.remove_file(&rel);
    if !rel.as_str().to_lowercase().ends_with(".md") {
        let _ = active.index.index_vault(active.store.root());
    }
    Ok(())
}

pub fn list_folder_enriched(active: &mut ActiveVault, folder: &str) -> MwResult<Vec<FolderEntry>> {
    let mut entries = active.store.list_folder(folder)?;
    for entry in &mut entries {
        if !entry.is_dir && entry.ext == "md" {
            if let Ok(vp) = VaultPath::parse(&entry.path) {
                if let Ok(Some(rec)) = active.index.get_note(&vp) {
                    entry.human_reviewed = rec.human_reviewed;
                    entry.tags = rec.tags;
                }
            }
        }
    }
    Ok(entries)
}

pub fn search_vault(active: &mut ActiveVault, query: SearchQuery) -> MwResult<Vec<SearchHit>> {
    active.index.search(&query)
}

pub fn get_backlinks_enriched(active: &mut ActiveVault, path: &str) -> MwResult<Vec<BacklinkEntry>> {
    let rel = VaultPath::parse(path)?;
    let target_stem = rel
        .as_str()
        .rsplit('/')
        .next()
        .unwrap_or(rel.as_str())
        .trim_end_matches(".md")
        .to_lowercase();
    let target_no_ext = rel
        .as_str()
        .trim_end_matches(".md")
        .to_lowercase();

    let source_paths = active.index.get_backlinks(&rel)?;
    let mut entries = Vec::new();
    for src_path in source_paths {
        let Ok(src_rel) = VaultPath::parse(&src_path) else {
            continue;
        };
        let title = active
            .index
            .get_note(&src_rel)
            .ok()
            .flatten()
            .map(|r| r.title)
            .unwrap_or_else(|| src_path.clone());
        let Ok((text, _)) = active.store.read_text(&src_rel) else {
            continue;
        };
        let mut matched_any = false;
        for (idx, line) in text.lines().enumerate() {
            let lower = line.to_lowercase();
            if lower.contains("[[")
                && (lower.contains(&format!("[[{target_stem}"))
                    || lower.contains(&format!("[[{target_no_ext}")))
            {
                matched_any = true;
                entries.push(BacklinkEntry {
                    path: src_path.clone(),
                    title: title.clone(),
                    line: idx + 1,
                    snippet: line.trim().chars().take(180).collect(),
                });
            }
        }
        if !matched_any {
            entries.push(BacklinkEntry {
                path: src_path,
                title,
                line: 1,
                snippet: String::new(),
            });
        }
    }
    Ok(entries)
}

pub fn resolve_asset_path(
    active: &mut ActiveVault,
    target: &str,
    from_note_path: Option<&str>,
) -> MwResult<Option<String>> {
    let from = match from_note_path {
        Some(p) if !p.trim().is_empty() => Some(VaultPath::parse(p)?),
        _ => None,
    };
    let abs = active
        .store
        .resolve_asset_abs_path(target, from.as_ref())?;
    Ok(Some(abs.to_string_lossy().to_string()))
}

pub fn list_notes(active: &mut ActiveVault) -> MwResult<Vec<NoteRecord>> {
    active.index.list_notes()
}

pub fn list_review_decks_op(active: &ActiveVault) -> MwResult<Vec<DeckSummary>> {
    active.learning.list_decks(&active.store, now_ms())
}

pub fn get_review_queue_op(
    active: &ActiveVault,
    deck_path: Option<&str>,
    cram: bool,
) -> MwResult<ReviewQueueResponse> {
    active
        .learning
        .get_review_queue(&active.store, deck_path, cram, now_ms())
}

pub fn parse_note_cards_op(
    active: &ActiveVault,
    path: &str,
    content_override: Option<&str>,
) -> MwResult<Vec<ParsedFlashcard>> {
    active
        .learning
        .parse_note_cards(&active.store, path, content_override, now_ms())
}

pub fn rate_flashcard_op(
    active: &mut ActiveVault,
    input: RateCardInput,
) -> MwResult<RateCardResult> {
    let result = active.learning.rate_flashcard(&active.store, input)?;
    if result.wrote_block_id {
        if let Ok(vp) = VaultPath::parse(&result.note_path) {
            let root = active.store.root().to_path_buf();
            let _ = active.index.reindex_file(&root, &vp);
        }
    }
    Ok(result)
}

pub fn undo_last_rating_op(active: &mut ActiveVault) -> MwResult<Option<Fsrs7ScheduleSnapshot>> {
    active.learning.undo_last_rating(&active.store, now_ms())
}

pub fn update_review_settings_op(
    active: &mut ActiveVault,
    patch: ReviewSettingsPatch,
) -> MwResult<ReviewSessionSettings> {
    active.learning.update_settings(patch)
}

pub fn read_review_scratch_op(active: &ActiveVault) -> MwResult<String> {
    active.learning.read_review_scratch()
}

pub fn write_review_scratch_op(active: &ActiveVault, content: &str) -> MwResult<()> {
    active.learning.write_review_scratch(content)
}

pub fn create_learning_attempt_op(
    active: &mut ActiveVault,
    input: CreateAttemptInput,
) -> MwResult<LearningAttemptRecord> {
    active.learning.create_attempt(input, now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_vault_waits_for_background_startup_and_respects_explicit_open() {
        let tmp = tempfile::tempdir().unwrap();
        let default_vault = tmp.path().join("default-vault");
        let explicit_vault = tmp.path().join("explicit-vault");
        fs::create_dir_all(&default_vault).unwrap();
        fs::create_dir_all(&explicit_vault).unwrap();
        fs::write(default_vault.join("a.md"), "# Default").unwrap();
        fs::write(explicit_vault.join("b.md"), "# Explicit").unwrap();

        let state = AppState {
            cache_root: tmp.path().join("cache"),
            ..AppState::new()
        };
        state.begin_startup_open();

        let bg_state = state.clone();
        let bg_vault = default_vault.clone();
        let handle = std::thread::spawn(move || {
            let opened = bg_state
                .open_vault_if_unopened::<tauri::test::MockRuntime>(bg_vault, None)
                .unwrap();
            assert!(opened.is_some());
            bg_state.finish_startup_open();
        });

        let stats = state
            .with_vault(|active| active.index.get_stats())
            .unwrap();
        handle.join().unwrap();
        assert_eq!(stats.markdown_files, 1);

        // Once a vault is open, background startup must not overwrite it.
        let skipped = state
            .open_vault_if_unopened::<tauri::test::MockRuntime>(explicit_vault, None)
            .unwrap();
        assert!(skipped.is_none());
        let active = state.inner.lock().unwrap().take();
        drop(active);
    }
}
