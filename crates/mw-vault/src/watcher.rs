use crate::registry::InternalWriteRegistry;
use crate::store::is_atomic_tmp_name;
use mw_core::{Clock, MwError, MwResult, SystemClock, VaultChangeEvent, VaultPath};
use notify::event::{ModifyKind, RenameMode};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};

/// Recursive filesystem watcher (macOS FSEvents via `notify::RecommendedWatcher`)
/// that normalizes OS events into `VaultChangeEvent`s, filters hidden/system/temp
/// paths, and tags internal vs external mutations via `InternalWriteRegistry`.
pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
    vault_root: PathBuf,
}

impl std::fmt::Debug for VaultWatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultWatcher")
            .field("vault_root", &self.vault_root)
            .finish()
    }
}

impl VaultWatcher {
    /// Start watching `vault_root` recursively, invoking `callback` for every normalized event.
    pub fn watch<F>(
        vault_root: PathBuf,
        registry: InternalWriteRegistry,
        callback: F,
    ) -> MwResult<Self>
    where
        F: Fn(VaultChangeEvent) + Send + 'static,
    {
        Self::watch_with_clock(vault_root, registry, Arc::new(SystemClock), callback)
    }

    /// Start watching with an injected `Clock` seam for deterministic timestamps.
    pub fn watch_with_clock<F>(
        vault_root: PathBuf,
        registry: InternalWriteRegistry,
        clock: Arc<dyn Clock>,
        callback: F,
    ) -> MwResult<Self>
    where
        F: Fn(VaultChangeEvent) + Send + 'static,
    {
        let canonical_root = fs::canonicalize(&vault_root).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                MwError::NotFound(vault_root.display().to_string())
            } else {
                MwError::Io(e)
            }
        })?;
        if !canonical_root.is_dir() {
            return Err(MwError::InvalidPath(format!(
                "watcher root is not a directory: {}",
                canonical_root.display()
            )));
        }

        let root_for_cb = canonical_root.clone();
        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                if let Ok(event) = res {
                    let now_ms = clock.now_ms();
                    for normalized in
                        normalize_notify_event(&root_for_cb, &registry, &event, now_ms)
                    {
                        callback(normalized);
                    }
                }
            },
            Config::default(),
        )
        .map_err(|e| MwError::Io(std::io::Error::other(e.to_string())))?;

        watcher
            .watch(&canonical_root, RecursiveMode::Recursive)
            .map_err(|e| MwError::Io(std::io::Error::other(e.to_string())))?;

        Ok(Self {
            _watcher: watcher,
            vault_root: canonical_root,
        })
    }

    /// Convenience helper returning `(VaultWatcher, mpsc::Receiver<VaultChangeEvent>)`.
    pub fn watch_channel(
        vault_root: PathBuf,
        registry: InternalWriteRegistry,
    ) -> MwResult<(Self, mpsc::Receiver<VaultChangeEvent>)> {
        let (tx, rx) = mpsc::channel();
        let watcher = Self::watch(vault_root, registry, move |ev| {
            let _ = tx.send(ev);
        })?;
        Ok((watcher, rx))
    }

    pub fn root(&self) -> &Path {
        &self.vault_root
    }
}

/// Pure, deterministic event normalizer translating raw `notify::Event`s into
/// zero or more `VaultChangeEvent`s.
pub fn normalize_notify_event(
    vault_root: &Path,
    registry: &InternalWriteRegistry,
    event: &Event,
    now_ms: i64,
) -> Vec<VaultChangeEvent> {
    match event.kind {
        EventKind::Access(_) | EventKind::Other | EventKind::Any => return Vec::new(),
        EventKind::Modify(ModifyKind::Metadata(_)) => return Vec::new(),
        _ => {}
    }

    // Handle 2-path Rename(Both) explicitly so atomic tmp->target renames and moves to
    // `.trash/` translate into clean modified/deleted events rather than leaking ignored paths.
    if let EventKind::Modify(ModifyKind::Name(RenameMode::Both)) = event.kind {
        if event.paths.len() >= 2 {
            let old_abs = &event.paths[0];
            let new_abs = &event.paths[1];
            let old_vp = to_vault_path(vault_root, old_abs);
            let new_vp = to_vault_path(vault_root, new_abs);

            let old_visible = old_vp.as_ref().filter(|p| !is_ignored_watch_path(p));
            let new_visible = new_vp.as_ref().filter(|p| !is_ignored_watch_path(p));

            return match (old_visible, new_visible) {
                (Some(old_rel), Some(new_rel)) => {
                    let internal = registry.verify_on_disk(new_abs, new_rel, now_ms)
                        && (old_rel.case_folded() == new_rel.case_folded()
                            || registry.verify_on_disk(old_abs, old_rel, now_ms));
                    vec![VaultChangeEvent {
                        kind: "renamed".to_string(),
                        path: new_rel.as_str().to_string(),
                        old_path: Some(old_rel.as_str().to_string()),
                        internal,
                        timestamp_ms: now_ms,
                    }]
                }
                (None, Some(new_rel)) => {
                    // e.g. atomic temp file `<name>.mw-tmp-...` renamed over target
                    let internal = registry.verify_on_disk(new_abs, new_rel, now_ms);
                    vec![VaultChangeEvent {
                        kind: "modified".to_string(),
                        path: new_rel.as_str().to_string(),
                        old_path: None,
                        internal,
                        timestamp_ms: now_ms,
                    }]
                }
                (Some(old_rel), None) => {
                    // e.g. file moved into `.trash/` or outside vault
                    let internal = registry.verify_on_disk(old_abs, old_rel, now_ms);
                    vec![VaultChangeEvent {
                        kind: "deleted".to_string(),
                        path: old_rel.as_str().to_string(),
                        old_path: None,
                        internal,
                        timestamp_ms: now_ms,
                    }]
                }
                (None, None) => Vec::new(),
            };
        }
    }

    let mut out = Vec::new();
    for abs_path in &event.paths {
        let Some(rel) = to_vault_path(vault_root, abs_path) else {
            continue;
        };
        if is_ignored_watch_path(&rel) {
            continue;
        }

        let kind = match event.kind {
            EventKind::Create(_) => "created",
            EventKind::Remove(_) => "deleted",
            EventKind::Modify(ModifyKind::Name(RenameMode::From)) => "deleted",
            EventKind::Modify(ModifyKind::Name(RenameMode::To)) => "created",
            EventKind::Modify(ModifyKind::Name(RenameMode::Any | RenameMode::Other)) => {
                if fs::symlink_metadata(abs_path).is_ok() {
                    "modified"
                } else {
                    "deleted"
                }
            }
            EventKind::Modify(_) => {
                if fs::symlink_metadata(abs_path).is_ok() {
                    "modified"
                } else {
                    "deleted"
                }
            }
            _ => continue,
        };

        let internal = registry.verify_on_disk(abs_path, &rel, now_ms);
        out.push(VaultChangeEvent {
            kind: kind.to_string(),
            path: rel.as_str().to_string(),
            old_path: None,
            internal,
            timestamp_ms: now_ms,
        });
    }

    out
}

/// Returns `true` for paths that `VaultWatcher` must ignore:
/// hidden segments (`.git`, `.obsidian`, `.trash`, `.DS_Store`, etc.),
/// system directories (`node_modules`, `dot-scheduler-extension`),
/// and atomic write temp files (`*.mw-tmp-*`).
pub fn is_ignored_watch_path(rel: &VaultPath) -> bool {
    rel.is_hidden_or_system() || is_atomic_tmp_name(rel.file_name())
}

fn to_vault_path(vault_root: &Path, abs_path: &Path) -> Option<VaultPath> {
    if let Ok(rel) = abs_path.strip_prefix(vault_root) {
        if rel.as_os_str().is_empty() {
            return None;
        }
        return VaultPath::from_relative_os_path(rel).ok();
    }

    // Fallback: canonicalize existing path or parent (handles macOS /var vs /private/var)
    if let Ok(canon) = fs::canonicalize(abs_path) {
        if let Ok(rel) = canon.strip_prefix(vault_root) {
            if !rel.as_os_str().is_empty() {
                return VaultPath::from_relative_os_path(rel).ok();
            }
        }
    } else if let (Some(parent), Some(name)) = (abs_path.parent(), abs_path.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            let rebuilt = canon_parent.join(name);
            if let Ok(rel) = rebuilt.strip_prefix(vault_root) {
                if !rel.as_os_str().is_empty() {
                    return VaultPath::from_relative_os_path(rel).ok();
                }
            }
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{TrashMode, VaultStore};
    use notify::event::{AccessKind, CreateKind, DataChange, MetadataKind, RemoveKind};
    use std::time::Duration;
    use tempfile::TempDir;

    #[test]
    fn normalize_ignores_hidden_system_temp_and_metadata_events() {
        let dir = TempDir::new().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        let reg = InternalWriteRegistry::new();

        for ignored in [
            ".git/HEAD",
            ".obsidian/workspace.json",
            ".trash/deleted.md",
            "node_modules/pkg/index.js",
            "knowledge/.DS_Store",
            "knowledge/a.md.mw-tmp-123-0",
        ] {
            let ev = Event {
                kind: EventKind::Create(CreateKind::File),
                paths: vec![root.join(ignored)],
                attrs: Default::default(),
            };
            assert!(
                normalize_notify_event(&root, &reg, &ev, 1000).is_empty(),
                "expected {ignored} to be ignored"
            );
        }

        let meta_ev = Event {
            kind: EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)),
            paths: vec![root.join("knowledge/note.md")],
            attrs: Default::default(),
        };
        assert!(normalize_notify_event(&root, &reg, &meta_ev, 1000).is_empty());

        let access_ev = Event {
            kind: EventKind::Access(AccessKind::Any),
            paths: vec![root.join("knowledge/note.md")],
            attrs: Default::default(),
        };
        assert!(normalize_notify_event(&root, &reg, &access_ev, 1000).is_empty());
    }

    #[test]
    fn normalize_flags_internal_vs_external_and_handles_atomic_rename_and_trash() {
        let dir = TempDir::new().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("knowledge")).unwrap();
        let reg = InternalWriteRegistry::with_ttl_ms(2_000);

        let note_rel = VaultPath::parse("knowledge/note.md").unwrap();
        let note_abs = root.join("knowledge/note.md");
        fs::write(&note_abs, "# internal").unwrap();
        reg.record_write(&note_rel, b"# internal", 10_000);

        // Atomic tmp -> target rename translates to clean "modified" with internal=true
        let atomic_ev = Event {
            kind: EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            paths: vec![
                root.join("knowledge/note.md.mw-tmp-99-0"),
                note_abs.clone(),
            ],
            attrs: Default::default(),
        };
        let events = normalize_notify_event(&root, &reg, &atomic_ev, 10_200);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "modified");
        assert_eq!(events[0].path, "knowledge/note.md");
        assert_eq!(events[0].old_path, None);
        assert!(events[0].internal);

        // External AI overwrites note.md within TTL -> internal=false (zero false positives)
        fs::write(&note_abs, "# ai edit").unwrap();
        let ext_ev = Event {
            kind: EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            paths: vec![note_abs.clone()],
            attrs: Default::default(),
        };
        let events = normalize_notify_event(&root, &reg, &ext_ev, 10_300);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "modified");
        assert!(!events[0].internal);

        // Move to .trash/ translates to "deleted" with internal=true when registered
        fs::remove_file(&note_abs).unwrap();
        reg.record_delete(&note_rel, 11_000);
        let trash_ev = Event {
            kind: EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            paths: vec![note_abs.clone(), root.join(".trash/knowledge/note.md")],
            attrs: Default::default(),
        };
        let events = normalize_notify_event(&root, &reg, &trash_ev, 11_100);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "deleted");
        assert_eq!(events[0].path, "knowledge/note.md");
        assert!(events[0].internal);

        // Normal rename produces "renamed" with old_path
        let renamed_rel = VaultPath::parse("knowledge/renamed.md").unwrap();
        let renamed_abs = root.join("knowledge/renamed.md");
        fs::write(&renamed_abs, "body").unwrap();
        reg.record_rename(&note_rel, &renamed_rel, Some(b"body"), 12_000);
        let rename_ev = Event {
            kind: EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            paths: vec![note_abs, renamed_abs],
            attrs: Default::default(),
        };
        let events = normalize_notify_event(&root, &reg, &rename_ev, 12_100);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "renamed");
        assert_eq!(events[0].path, "knowledge/renamed.md");
        assert_eq!(events[0].old_path.as_deref(), Some("knowledge/note.md"));
        assert!(events[0].internal);

        // Unregistered external delete
        let ext_del = Event {
            kind: EventKind::Remove(RemoveKind::File),
            paths: vec![root.join("knowledge/other.md")],
            attrs: Default::default(),
        };
        let events = normalize_notify_event(&root, &reg, &ext_del, 12_200);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "deleted");
        assert!(!events[0].internal);
    }

    #[test]
    fn live_watcher_distinguishes_internal_store_write_from_external_write() {
        let dir = TempDir::new().unwrap();
        let store = VaultStore::new(dir.path().to_path_buf())
            .unwrap()
            .with_trash_mode(TrashMode::VaultTrashOnly);

        fs::create_dir_all(store.root().join("knowledge")).unwrap();
        fs::create_dir_all(store.root().join(".git")).unwrap();

        let (_watcher, rx) =
            VaultWatcher::watch_channel(store.root().to_path_buf(), store.registry()).unwrap();

        // Wait deterministically for the OS watcher (e.g. macOS FSEvents) to become active
        // by pulsing a sentinel file until its change event is delivered.
        let ready_path = store.root().join("knowledge/__watcher_ready__.md");
        let ready_deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut ready = false;
        let mut attempt = 0u32;
        while std::time::Instant::now() < ready_deadline && !ready {
            attempt += 1;
            fs::write(&ready_path, format!("probe-{attempt}")).unwrap();
            let step_deadline = std::time::Instant::now() + Duration::from_millis(200);
            while std::time::Instant::now() < step_deadline {
                let wait = step_deadline.saturating_duration_since(std::time::Instant::now());
                match rx.recv_timeout(wait) {
                    Ok(ev) => {
                        assert!(
                            !ev.path.starts_with(".git/"),
                            "hidden dir event leaked: {ev:?}"
                        );
                        if ev.path == "knowledge/__watcher_ready__.md" {
                            ready = true;
                            break;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        }
        assert!(ready, "watcher did not become active before deadline");
        while rx.try_recv().is_ok() {}

        // 1. Ignored hidden dir write
        fs::write(store.root().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();

        // 2. Internal VaultStore write
        let internal_rel = VaultPath::parse("knowledge/internal_note.md").unwrap();
        store
            .write_text_atomic(&internal_rel, "# Written by app")
            .unwrap();

        // 3. External write (simulating AI agent)
        let external_abs = store.root().join("knowledge/external_note.md");
        fs::write(&external_abs, "# Written by external AI").unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut saw_internal = false;
        let mut saw_external = false;

        while std::time::Instant::now() < deadline && !(saw_internal && saw_external) {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(remaining.min(Duration::from_millis(300))) {
                Ok(ev) => {
                    assert!(
                        !ev.path.starts_with(".git/"),
                        "hidden dir event leaked: {ev:?}"
                    );
                    assert!(
                        !ev.path.contains(".mw-tmp-"),
                        "atomic temp file event leaked: {ev:?}"
                    );
                    if ev.path == "knowledge/internal_note.md" && ev.internal {
                        saw_internal = true;
                    }
                    if ev.path == "knowledge/external_note.md" && !ev.internal {
                        saw_external = true;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }

        assert!(saw_internal, "expected internal VaultChangeEvent for internal_note.md");
        assert!(saw_external, "expected external VaultChangeEvent for external_note.md");
    }
}
