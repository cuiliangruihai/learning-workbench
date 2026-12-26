use crate::registry::InternalWriteRegistry;
use mw_core::{Clock, FileStat, FolderEntry, MwError, MwResult, SystemClock, VaultPath};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::SystemTime;
use walkdir::WalkDir;

/// Default YAML frontmatter inserted for newly created notes under `knowledge/`.
pub const KNOWLEDGE_DEFAULT_FRONTMATTER: &str = "---\ntags: []\nhuman_reviewed: false\n---\n";

/// Controls how `VaultStore::trash_path` deletes files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TrashMode {
    /// Attempt OS Trash via `trash::delete`, falling back to `<vault>/.trash/` if unavailable.
    #[default]
    SystemWithVaultFallback,
    /// Always move deleted items into `<vault>/.trash/` (never touches OS Trash; safe for tests/CI).
    VaultTrashOnly,
}

/// Deep filesystem abstraction over a local Obsidian vault with symlink-safe containment,
/// APFS case-insensitive conflict detection, atomic writes, and internal-write tracking.
pub struct VaultStore {
    vault_root: PathBuf,
    registry: InternalWriteRegistry,
    clock: Arc<dyn Clock>,
    trash_mode: TrashMode,
    tmp_seq: AtomicU64,
}

impl std::fmt::Debug for VaultStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultStore")
            .field("vault_root", &self.vault_root)
            .field("trash_mode", &self.trash_mode)
            .field("registry", &self.registry)
            .finish()
    }
}

impl VaultStore {
    /// Open a vault at `vault_root`, canonicalizing the root path.
    pub fn new(vault_root: PathBuf) -> MwResult<Self> {
        let meta = match fs::metadata(&vault_root) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(MwError::NotFound(vault_root.display().to_string()));
            }
            Err(e) => return Err(MwError::Io(e)),
        };
        if !meta.is_dir() {
            return Err(MwError::InvalidPath(format!(
                "vault root is not a directory: {}",
                vault_root.display()
            )));
        }
        let canonical_root = fs::canonicalize(&vault_root)?;
        Ok(Self {
            vault_root: canonical_root,
            registry: InternalWriteRegistry::new(),
            clock: Arc::new(SystemClock),
            trash_mode: TrashMode::SystemWithVaultFallback,
            tmp_seq: AtomicU64::new(0),
        })
    }

    pub fn with_trash_mode(mut self, mode: TrashMode) -> Self {
        self.trash_mode = mode;
        self
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_registry(mut self, registry: InternalWriteRegistry) -> Self {
        self.registry = registry;
        self
    }

    /// Returns a handle to the shared `InternalWriteRegistry` (for passing to `VaultWatcher`).
    pub fn registry(&self) -> InternalWriteRegistry {
        self.registry.clone()
    }

    /// Canonical absolute path to the vault root.
    pub fn root(&self) -> &Path {
        &self.vault_root
    }

    /// Resolve a `VaultPath` to an absolute path guaranteed to stay contained inside `vault_root`.
    ///
    /// - Rejects any symlink (valid or dangling) at any ancestor or leaf that escapes `vault_root`.
    /// - Works even when the leaf and/or multiple intermediate directories do not exist yet.
    /// - Preserves the requested leaf case for non-symlink leaves so case-only renames work on APFS.
    pub fn resolve_contained(&self, rel: &VaultPath) -> MwResult<PathBuf> {
        let segments: Vec<&str> = rel.as_str().split('/').collect();
        let last_idx = segments.len().saturating_sub(1);

        let mut cur = self.vault_root.clone();
        let mut missing_ancestor = false;

        for (idx, seg) in segments.iter().enumerate() {
            let candidate = cur.join(seg);
            if missing_ancestor {
                cur = candidate;
                continue;
            }

            match fs::symlink_metadata(&candidate) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        cur = self.resolve_symlink_contained(&cur, &candidate, rel)?;
                    } else {
                        let real = fs::canonicalize(&candidate)?;
                        if !real.starts_with(&self.vault_root) {
                            return Err(MwError::PathEscape(rel.to_string()));
                        }
                        if idx == last_idx {
                            // Keep requested leaf case on top of canonical parent so case-only
                            // renames (e.g. `Foo.md` -> `foo.md`) work on case-insensitive APFS.
                            cur = candidate;
                        } else {
                            cur = real;
                        }
                    }
                }
                Err(e) if e.kind() == ErrorKind::NotFound => {
                    missing_ancestor = true;
                    cur = candidate;
                }
                Err(e) => {
                    // e.g. ENOTDIR when an intermediate segment is a regular file
                    if e.raw_os_error() == Some(20) {
                        return Err(MwError::InvalidPath(format!(
                            "parent component is not a directory: {rel}"
                        )));
                    }
                    return Err(MwError::Io(e));
                }
            }
        }

        if !cur.starts_with(&self.vault_root) {
            return Err(MwError::PathEscape(rel.to_string()));
        }
        Ok(cur)
    }

    /// Read a UTF-8 text file and its metadata.
    pub fn read_text(&self, rel: &VaultPath) -> MwResult<(String, FileStat)> {
        let abs = self.resolve_contained(rel)?;
        let meta = match fs::metadata(&abs) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(MwError::NotFound(rel.to_string()));
            }
            Err(e) => return Err(MwError::Io(e)),
        };
        if meta.is_dir() {
            return Err(MwError::InvalidPath(format!(
                "cannot read directory as text: {rel}"
            )));
        }
        let content = fs::read_to_string(&abs)?;
        let stat = build_file_stat(rel, &meta);
        Ok((content, stat))
    }

    /// Atomically write UTF-8 text via `<name>.mw-tmp-<pid>-<seq>` followed by `rename`,
    /// recording the exact content fingerprint in `InternalWriteRegistry` before rename.
    pub fn write_text_atomic(&self, rel: &VaultPath, content: &str) -> MwResult<FileStat> {
        let abs = self.resolve_contained(rel)?;
        let parent = abs
            .parent()
            .ok_or_else(|| MwError::InvalidPath(rel.to_string()))?;

        fs::create_dir_all(parent)?;

        // Re-verify parent containment after directory creation.
        let real_parent = fs::canonicalize(parent)?;
        if !real_parent.starts_with(&self.vault_root) {
            return Err(MwError::PathEscape(rel.to_string()));
        }

        let seq = self.tmp_seq.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let tmp_name = format!("{}.mw-tmp-{}-{}", rel.file_name(), pid, seq);
        let tmp_path = real_parent.join(tmp_name);

        let write_result = (|| -> std::io::Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            file.write_all(content.as_bytes())?;
            file.sync_data()?;
            Ok(())
        })();

        if let Err(err) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(MwError::Io(err));
        }

        let target_abs = real_parent.join(rel.file_name());
        let now_ms = self.clock.now_ms();
        self.registry.record_write(rel, content.as_bytes(), now_ms);

        if let Err(err) = fs::rename(&tmp_path, &target_abs) {
            let _ = fs::remove_file(&tmp_path);
            self.registry.remove(rel);
            return Err(MwError::Io(err));
        }

        let meta = fs::metadata(&target_abs)?;
        Ok(build_file_stat(rel, &meta))
    }

    /// Create a new note with APFS case-insensitive sibling conflict detection.
    ///
    /// When `initial_content` is `None` and `rel` is a Markdown note under `knowledge/`
    /// (excluding `knowledge/assets/`), populates default frontmatter:
    /// `---\ntags: []\nhuman_reviewed: false\n---\n`.
    pub fn create_note(
        &self,
        rel: &VaultPath,
        initial_content: Option<&str>,
    ) -> MwResult<(String, FileStat)> {
        let abs = self.resolve_contained(rel)?;
        let parent = abs
            .parent()
            .ok_or_else(|| MwError::InvalidPath(rel.to_string()))?;

        if let Some(conflict) =
            find_case_insensitive_sibling(parent, rel.file_name(), None)?
        {
            let conflict_path = match rel.parent() {
                Some(p) => format!("{p}/{conflict}"),
                None => conflict,
            };
            return Err(MwError::AlreadyExists(conflict_path));
        }

        let content = match initial_content {
            Some(c) => c,
            None if rel.is_knowledge_note() => KNOWLEDGE_DEFAULT_FRONTMATTER,
            None => "",
        };

        let stat = self.write_text_atomic(rel, content)?;
        Ok((content.to_string(), stat))
    }

    /// Rename or move a file/directory within the vault.
    ///
    /// - Enforces APFS case-insensitive conflict checks in the destination directory.
    /// - Permits case-only renames of the same file (e.g. `Note.md` -> `note.md`).
    /// - Creates missing parent directories automatically.
    pub fn rename_path(&self, old_rel: &VaultPath, new_rel: &VaultPath) -> MwResult<VaultPath> {
        let old_abs = self.resolve_contained(old_rel)?;
        let old_meta = match fs::symlink_metadata(&old_abs) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(MwError::NotFound(old_rel.to_string()));
            }
            Err(e) => return Err(MwError::Io(e)),
        };

        if old_rel == new_rel {
            return Ok(new_rel.clone());
        }

        // Prevent moving a directory inside itself.
        if old_meta.is_dir() {
            let old_prefix = format!("{}/", old_rel.case_folded());
            if new_rel.case_folded().starts_with(&old_prefix) {
                return Err(MwError::InvalidArgument(format!(
                    "cannot move directory into itself: {old_rel} -> {new_rel}"
                )));
            }
        }

        let new_abs = self.resolve_contained(new_rel)?;
        let old_parent = old_abs
            .parent()
            .ok_or_else(|| MwError::InvalidPath(old_rel.to_string()))?;
        let new_parent = new_abs
            .parent()
            .ok_or_else(|| MwError::InvalidPath(new_rel.to_string()))?;

        let same_parent = old_rel.parent().map(|s| s.to_lowercase())
            == new_rel.parent().map(|s| s.to_lowercase());
        let is_case_only =
            same_parent && old_rel.file_name().to_lowercase() == new_rel.file_name().to_lowercase();

        let allow_existing_name = if is_case_only {
            // Identify the exact on-disk name of the source item so case-only rename
            // skips itself while still rejecting a distinct sibling on case-sensitive FS.
            resolve_actual_entry_name(old_parent, old_rel.file_name())?
        } else {
            None
        };

        if let Some(conflict) = find_case_insensitive_sibling(
            new_parent,
            new_rel.file_name(),
            allow_existing_name.as_deref(),
        )? {
            let conflict_path = match new_rel.parent() {
                Some(p) => format!("{p}/{conflict}"),
                None => conflict,
            };
            return Err(MwError::AlreadyExists(conflict_path));
        }

        fs::create_dir_all(new_parent)?;
        let real_new_parent = fs::canonicalize(new_parent)?;
        if !real_new_parent.starts_with(&self.vault_root) {
            return Err(MwError::PathEscape(new_rel.to_string()));
        }
        let final_new_abs = real_new_parent.join(new_rel.file_name());

        let file_bytes = if old_meta.is_file() {
            fs::read(&old_abs).ok()
        } else {
            None
        };

        let now_ms = self.clock.now_ms();
        self.registry
            .record_rename(old_rel, new_rel, file_bytes.as_deref(), now_ms);

        if let Err(err) = fs::rename(&old_abs, &final_new_abs) {
            self.registry.remove(old_rel);
            self.registry.remove(new_rel);
            return Err(MwError::Io(err));
        }

        Ok(new_rel.clone())
    }

    /// Move `rel` into `target_folder` (preserving filename). `""` or `"/"` moves to vault root.
    pub fn move_path(&self, rel: &VaultPath, target_folder: &str) -> MwResult<VaultPath> {
        let cleaned = target_folder.trim().trim_matches('/');
        let new_rel = if cleaned.is_empty() {
            VaultPath::parse(rel.file_name())?
        } else {
            let folder_vp = VaultPath::parse(cleaned)?;
            VaultPath::parse(&format!("{}/{}", folder_vp.as_str(), rel.file_name()))?
        };
        self.rename_path(rel, &new_rel)
    }

    /// Move a file or directory to Trash (`trash::delete` with `<vault>/.trash/` fallback,
    /// or strictly `<vault>/.trash/` when `TrashMode::VaultTrashOnly` is configured).
    pub fn trash_path(&self, rel: &VaultPath) -> MwResult<()> {
        let abs = self.resolve_contained(rel)?;
        if let Err(e) = fs::symlink_metadata(&abs) {
            if e.kind() == ErrorKind::NotFound {
                return Err(MwError::NotFound(rel.to_string()));
            }
            return Err(MwError::Io(e));
        }

        let now_ms = self.clock.now_ms();
        self.registry.record_delete(rel, now_ms);

        let result = match self.trash_mode {
            TrashMode::VaultTrashOnly => self.move_to_vault_trash(&abs, rel, now_ms),
            TrashMode::SystemWithVaultFallback => match trash::delete(&abs) {
                Ok(()) => Ok(()),
                Err(_) => self.move_to_vault_trash(&abs, rel, now_ms),
            },
        };

        if result.is_err() {
            self.registry.remove(rel);
        }
        result
    }

    /// List direct children of a folder (`""` or `"/"` for vault root).
    ///
    /// - At root and inside normal folders, hides dot-entries (`.git`, `.obsidian`, `.trash`,
    ///   `.DS_Store`, etc.) and system folders (`node_modules`, `dot-scheduler-extension`).
    /// - Allows explicitly browsing into hidden folders (e.g. `".obsidian"`), still skipping
    ///   `.DS_Store` and atomic temp files (`*.mw-tmp-*`).
    /// - Sorted directories first, then case-insensitive name.
    pub fn list_folder(&self, folder: &str) -> MwResult<Vec<FolderEntry>> {
        let cleaned = folder.trim().replace('\\', "/");
        let cleaned = cleaned.trim_matches('/');
        let (dir_abs, rel_prefix, explicit_hidden) = if cleaned.is_empty() {
            (self.vault_root.clone(), String::new(), false)
        } else {
            let vp = VaultPath::parse(cleaned)?;
            let abs = self.resolve_contained(&vp)?;
            let is_hidden_browse = vp.as_str().split('/').any(|s| s.starts_with('.'));
            (abs, vp.as_str().to_string(), is_hidden_browse)
        };

        let dir_meta = match fs::metadata(&dir_abs) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(MwError::NotFound(if rel_prefix.is_empty() {
                    "/".to_string()
                } else {
                    rel_prefix
                }));
            }
            Err(e) => return Err(MwError::Io(e)),
        };
        if !dir_meta.is_dir() {
            return Err(MwError::InvalidPath(format!(
                "not a directory: {}",
                if rel_prefix.is_empty() {
                    "/"
                } else {
                    &rel_prefix
                }
            )));
        }

        let mut entries = Vec::new();
        for item in fs::read_dir(&dir_abs)? {
            let item = item?;
            let name = item.file_name().to_string_lossy().into_owned();
            if is_always_ignored_name(&name) {
                continue;
            }
            if !explicit_hidden && is_hidden_or_system_entry_name(&name) {
                continue;
            }

            let entry_path = item.path();
            // Reject broken symlinks or symlinks escaping vault root.
            let sym_meta = match fs::symlink_metadata(&entry_path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let meta = if sym_meta.file_type().is_symlink() {
                let real = match fs::canonicalize(&entry_path) {
                    Ok(p) if p.starts_with(&self.vault_root) => p,
                    _ => continue,
                };
                match fs::metadata(&real) {
                    Ok(m) => m,
                    Err(_) => continue,
                }
            } else {
                sym_meta
            };

            let is_dir = meta.is_dir();
            let rel_path = if rel_prefix.is_empty() {
                name.clone()
            } else {
                format!("{rel_prefix}/{name}")
            };
            let ext = if is_dir {
                String::new()
            } else {
                name.rsplit_once('.')
                    .map(|(_, e)| e.to_string())
                    .unwrap_or_default()
            };
            let mtime_ms = meta
                .modified()
                .map(system_time_to_ms)
                .unwrap_or(0);
            let child_count = if is_dir {
                Some(count_visible_children(&entry_path, explicit_hidden))
            } else {
                None
            };

            entries.push(FolderEntry {
                path: rel_path,
                name,
                is_dir,
                ext,
                mtime_ms,
                human_reviewed: None,
                tags: Vec::new(),
                child_count,
            });
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });

        Ok(entries)
    }

    /// List all visible vault folders (including `""` for root), skipping dot-dirs and system dirs.
    pub fn list_folders(&self) -> MwResult<Vec<String>> {
        let mut folders = vec![String::new()];
        let walker = WalkDir::new(&self.vault_root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| {
                if entry.depth() == 0 {
                    return true;
                }
                if !entry.file_type().is_dir() {
                    return false;
                }
                let name = entry.file_name().to_string_lossy();
                !is_always_ignored_name(&name) && !is_hidden_or_system_entry_name(&name)
            });

        for entry in walker {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if entry.depth() == 0 || !entry.file_type().is_dir() {
                continue;
            }
            if let Ok(rel_os) = entry.path().strip_prefix(&self.vault_root) {
                if let Ok(vp) = VaultPath::from_relative_os_path(rel_os) {
                    folders.push(vp.as_str().to_string());
                }
            }
        }

        folders.sort();
        folders.dedup();
        Ok(folders)
    }

    /// 4-step asset lookup matching `blog-publish`:
    /// 1. Relative to `from_note`'s directory (when provided)
    /// 2. Relative to `vault_root`
    /// 3. `knowledge/assets/<basename>`
    /// 4. `assets/<basename>`
    ///
    /// All resolved paths are canonicalized and strictly verified to stay within `vault_root`.
    pub fn resolve_asset_abs_path(
        &self,
        asset_ref: &str,
        from_note: Option<&VaultPath>,
    ) -> MwResult<PathBuf> {
        let cleaned = clean_asset_ref(asset_ref)?;
        if cleaned.starts_with('/') {
            return Err(MwError::PathEscape(asset_ref.to_string()));
        }

        let mut candidates: Vec<PathBuf> = Vec::with_capacity(4);
        let mut saw_escape = false;

        if let Some(note) = from_note {
            let note_abs = self.resolve_contained(note)?;
            let note_dir = note_abs.parent().unwrap_or(&self.vault_root);
            let joined = normalize_lexical_path(&note_dir.join(&cleaned));
            if joined.starts_with(&self.vault_root) {
                candidates.push(joined);
            } else {
                saw_escape = true;
            }
        }

        let from_root = normalize_lexical_path(&self.vault_root.join(&cleaned));
        if from_root.starts_with(&self.vault_root) {
            if !candidates.contains(&from_root) {
                candidates.push(from_root);
            }
        } else {
            saw_escape = true;
        }

        // Only consider basename fallback when the explicit path did not attempt to escape vault root.
        if !saw_escape {
            if let Some(base) = Path::new(&cleaned).file_name().and_then(|s| s.to_str()) {
                if !base.is_empty() && base != "." && base != ".." {
                    let k_assets = self.vault_root.join("knowledge").join("assets").join(base);
                    if !candidates.contains(&k_assets) {
                        candidates.push(k_assets);
                    }
                    let root_assets = self.vault_root.join("assets").join(base);
                    if !candidates.contains(&root_assets) {
                        candidates.push(root_assets);
                    }
                }
            }
        }

        for cand in candidates {
            let meta = match fs::metadata(&cand) {
                Ok(m) if m.is_file() => m,
                _ => {
                    // Check if candidate is a broken symlink pointing outside vault.
                    if let Ok(sym) = fs::symlink_metadata(&cand) {
                        if sym.file_type().is_symlink() {
                            if let Ok(target) = fs::read_link(&cand) {
                                let resolved = if target.is_absolute() {
                                    normalize_lexical_path(&target)
                                } else {
                                    normalize_lexical_path(
                                        &cand.parent().unwrap_or(&self.vault_root).join(target),
                                    )
                                };
                                if !resolved.starts_with(&self.vault_root) {
                                    saw_escape = true;
                                }
                            }
                        }
                    }
                    continue;
                }
            };
            let _ = meta;
            let real = match fs::canonicalize(&cand) {
                Ok(p) => p,
                Err(_) => continue,
            };
            if !real.starts_with(&self.vault_root) {
                saw_escape = true;
                continue;
            }
            return Ok(real);
        }

        if saw_escape {
            Err(MwError::PathEscape(asset_ref.to_string()))
        } else {
            Err(MwError::NotFound(asset_ref.to_string()))
        }
    }

    /// Check whether the current on-disk state at `rel` matches a fresh app-initiated write.
    pub fn is_internal_write(&self, rel: &VaultPath, now_ms: i64) -> bool {
        let Ok(abs) = self.resolve_contained(rel) else {
            return false;
        };
        self.registry.verify_on_disk(&abs, rel, now_ms)
    }

    fn resolve_symlink_contained(
        &self,
        parent_canonical: &Path,
        symlink_path: &Path,
        rel: &VaultPath,
    ) -> MwResult<PathBuf> {
        match fs::canonicalize(symlink_path) {
            Ok(real) => {
                if !real.starts_with(&self.vault_root) {
                    return Err(MwError::PathEscape(rel.to_string()));
                }
                Ok(real)
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                // Dangling symlink: resolve its link target lexically and verify its deepest
                // existing ancestor stays inside `vault_root`.
                let link_target = fs::read_link(symlink_path)?;
                let joined = if link_target.is_absolute() {
                    link_target
                } else {
                    parent_canonical.join(link_target)
                };
                let normalized = normalize_lexical_path(&joined);
                if !normalized.starts_with(&self.vault_root) {
                    return Err(MwError::PathEscape(rel.to_string()));
                }
                // Walk up to deepest existing ancestor and canonicalize it too.
                let mut probe = normalized.as_path();
                while !probe.exists() {
                    match probe.parent() {
                        Some(p) => probe = p,
                        None => return Err(MwError::PathEscape(rel.to_string())),
                    }
                }
                let real_ancestor = fs::canonicalize(probe)?;
                if !real_ancestor.starts_with(&self.vault_root) {
                    return Err(MwError::PathEscape(rel.to_string()));
                }
                Ok(normalized)
            }
            Err(e) => Err(MwError::Io(e)),
        }
    }

    fn move_to_vault_trash(&self, abs: &Path, rel: &VaultPath, now_ms: i64) -> MwResult<()> {
        let trash_root = self.vault_root.join(".trash");
        let base_dest = rel.to_os_path(&trash_root);
        if let Some(parent) = base_dest.parent() {
            fs::create_dir_all(parent)?;
        }

        let dest = if !base_dest.exists() {
            base_dest
        } else {
            unique_trash_destination(&base_dest, now_ms)
        };

        fs::rename(abs, dest)?;
        Ok(())
    }
}

pub(crate) fn is_atomic_tmp_name(name: &str) -> bool {
    name.contains(".mw-tmp-")
}

fn is_always_ignored_name(name: &str) -> bool {
    name == ".DS_Store" || is_atomic_tmp_name(name)
}

fn is_hidden_or_system_entry_name(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "dot-scheduler-extension"
}

fn count_visible_children(dir: &Path, explicit_hidden: bool) -> usize {
    let Ok(rd) = fs::read_dir(dir) else {
        return 0;
    };
    rd.filter_map(|e| e.ok())
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_always_ignored_name(&name) {
                return false;
            }
            if !explicit_hidden && is_hidden_or_system_entry_name(&name) {
                return false;
            }
            true
        })
        .count()
}

fn resolve_actual_entry_name(parent_dir: &Path, target_name: &str) -> MwResult<Option<String>> {
    if !parent_dir.exists() {
        return Ok(None);
    }
    let lower = target_name.to_lowercase();
    let mut folded_match = None;
    for entry in fs::read_dir(parent_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == target_name {
            return Ok(Some(name));
        }
        if folded_match.is_none() && name.to_lowercase() == lower {
            folded_match = Some(name);
        }
    }
    Ok(folded_match)
}

fn find_case_insensitive_sibling(
    parent_dir: &Path,
    target_name: &str,
    allow_existing_exact_name: Option<&str>,
) -> MwResult<Option<String>> {
    if !parent_dir.exists() {
        return Ok(None);
    }
    let lower = target_name.to_lowercase();
    for entry in fs::read_dir(parent_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.to_lowercase() == lower {
            if allow_existing_exact_name == Some(name.as_str()) {
                continue;
            }
            return Ok(Some(name));
        }
    }
    Ok(None)
}

fn unique_trash_destination(base: &Path, now_ms: i64) -> PathBuf {
    let parent = base.parent().unwrap_or_else(|| Path::new(""));
    let file_name = base
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "trashed".to_string());
    let (stem, ext) = match file_name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), Some(e.to_string())),
        _ => (file_name, None),
    };

    let make_path = |suffix: &str| match &ext {
        Some(e) => parent.join(format!("{stem}-{suffix}.{e}")),
        None => parent.join(format!("{stem}-{suffix}")),
    };

    let first = make_path(&now_ms.to_string());
    if !first.exists() {
        return first;
    }
    for n in 2..10_000u32 {
        let candidate = make_path(&format!("{now_ms}-{n}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    make_path(&format!("{now_ms}-overflow"))
}

fn clean_asset_ref(raw: &str) -> MwResult<String> {
    let mut s = raw.trim();
    if s.starts_with('<') && s.ends_with('>') && s.len() >= 2 {
        s = &s[1..s.len() - 1];
    }
    if let Some((before_hash, _)) = s.split_once('#') {
        s = before_hash;
    }
    if let Some((before_query, _)) = s.split_once('?') {
        s = before_query;
    }
    s = s.trim();
    if s.is_empty() || s.contains('\0') {
        return Err(MwError::InvalidPath(raw.to_string()));
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
    {
        return Err(MwError::InvalidPath(raw.to_string()));
    }
    let decoded = percent_decode_utf8(s);
    if decoded.contains('\0') {
        return Err(MwError::InvalidPath(raw.to_string()));
    }
    Ok(decoded.replace('\\', "/"))
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            Component::Normal(seg) => out.push(seg),
        }
    }
    out
}

fn build_file_stat(rel: &VaultPath, meta: &fs::Metadata) -> FileStat {
    let is_dir = meta.is_dir();
    let mtime_ms = meta.modified().map(system_time_to_ms).unwrap_or(0);
    let ctime_ms = meta
        .created()
        .map(system_time_to_ms)
        .unwrap_or(mtime_ms);
    FileStat {
        path: rel.as_str().to_string(),
        name: rel.file_name().to_string(),
        folder: rel.parent().unwrap_or_default(),
        ext: if is_dir {
            String::new()
        } else {
            rel.extension().unwrap_or("").to_string()
        },
        size: meta.len(),
        ctime_ms,
        mtime_ms,
        is_dir,
    }
}

fn system_time_to_ms(time: SystemTime) -> i64 {
    match time.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mw_core::FixedClock;
    use tempfile::TempDir;

    fn make_store() -> (TempDir, VaultStore) {
        let dir = TempDir::new().unwrap();
        let store = VaultStore::new(dir.path().to_path_buf())
            .unwrap()
            .with_trash_mode(TrashMode::VaultTrashOnly)
            .with_clock(Arc::new(FixedClock(100_000)));
        (dir, store)
    }

    #[test]
    fn atomic_write_read_and_internal_write_verification() {
        let (_dir, store) = make_store();
        let path = VaultPath::parse("knowledge/微积分.md").unwrap();

        let stat = store.write_text_atomic(&path, "# 微积分\n正文").unwrap();
        assert_eq!(stat.path, "knowledge/微积分.md");
        assert_eq!(stat.name, "微积分.md");
        assert_eq!(stat.folder, "knowledge");
        assert_eq!(stat.ext, "md");
        assert!(!stat.is_dir);

        let (text, read_stat) = store.read_text(&path).unwrap();
        assert_eq!(text, "# 微积分\n正文");
        assert_eq!(read_stat.size, text.len() as u64);

        // No leftover temp files in knowledge/
        let leftovers: Vec<_> = fs::read_dir(store.root().join("knowledge"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".mw-tmp-"))
            .collect();
        assert!(leftovers.is_empty());

        // Internal write matches within TTL
        assert!(store.is_internal_write(&path, 100_500));

        // External AI edits same file within TTL -> immediately false!
        fs::write(store.resolve_contained(&path).unwrap(), "# AI 改写").unwrap();
        assert!(!store.is_internal_write(&path, 100_600));

        // Rewrite internally -> matches again, then expires after TTL
        store.write_text_atomic(&path, "# 新内容").unwrap();
        assert!(store.is_internal_write(&path, 104_999));
        assert!(!store.is_internal_write(&path, 105_001));
    }

    #[test]
    fn create_note_applies_knowledge_frontmatter_and_blocks_case_conflicts() {
        let (_dir, store) = make_store();

        let k_path = VaultPath::parse("knowledge/Fourier.md").unwrap();
        let (content, _) = store.create_note(&k_path, None).unwrap();
        assert_eq!(content, KNOWLEDGE_DEFAULT_FRONTMATTER);

        // Case-insensitive sibling conflict blocked
        let k_lower = VaultPath::parse("knowledge/fourier.md").unwrap();
        let err = store.create_note(&k_lower, None).unwrap_err();
        assert!(matches!(err, MwError::AlreadyExists(_)));

        // Non-knowledge note gets empty content by default
        let t_path = VaultPath::parse("think/idea.md").unwrap();
        let (t_content, _) = store.create_note(&t_path, None).unwrap();
        assert_eq!(t_content, "");

        // Explicit content overrides default frontmatter even under knowledge/
        let custom = VaultPath::parse("knowledge/Custom.md").unwrap();
        let (c_content, _) = store.create_note(&custom, Some("# Direct")).unwrap();
        assert_eq!(c_content, "# Direct");

        // knowledge/assets/ is excluded from knowledge frontmatter
        let asset_note = VaultPath::parse("knowledge/assets/readme.md").unwrap();
        let (a_content, _) = store.create_note(&asset_note, None).unwrap();
        assert_eq!(a_content, "");
    }

    #[test]
    fn rename_and_move_handle_case_only_conflicts_and_parent_creation() {
        let (_dir, store) = make_store();

        let orig = VaultPath::parse("knowledge/Alpha.md").unwrap();
        store.create_note(&orig, Some("alpha body")).unwrap();

        // Case-only rename of same file succeeds and updates directory entry case
        let lower = VaultPath::parse("knowledge/alpha.md").unwrap();
        let renamed = store.rename_path(&orig, &lower).unwrap();
        assert_eq!(renamed, lower);

        let names: Vec<String> = fs::read_dir(store.root().join("knowledge"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["alpha.md".to_string()]);

        // Creating Beta.md then trying to rename alpha.md -> BETA.md conflicts!
        let beta = VaultPath::parse("knowledge/Beta.md").unwrap();
        store.create_note(&beta, Some("beta")).unwrap();
        let conflict = store
            .rename_path(&lower, &VaultPath::parse("knowledge/BETA.md").unwrap())
            .unwrap_err();
        assert!(matches!(conflict, MwError::AlreadyExists(_)));

        // Move into a new nested folder creates parents automatically
        let moved = store.move_path(&lower, "think/archive").unwrap();
        assert_eq!(moved.as_str(), "think/archive/alpha.md");
        assert_eq!(store.read_text(&moved).unwrap().0, "alpha body");
        assert!(store.read_text(&lower).is_err());

        // Move to root folder
        let at_root = store.move_path(&moved, "/").unwrap();
        assert_eq!(at_root.as_str(), "alpha.md");
        assert_eq!(store.read_text(&at_root).unwrap().0, "alpha body");
    }

    #[test]
    fn trash_path_moves_to_vault_trash_and_handles_collisions() {
        let (_dir, store) = make_store();
        let p = VaultPath::parse("think/scratch.md").unwrap();

        store.create_note(&p, Some("first")).unwrap();
        store.trash_path(&p).unwrap();
        assert!(store.read_text(&p).is_err());
        assert!(store.is_internal_write(&p, 100_100));
        assert!(store.root().join(".trash/think/scratch.md").exists());

        // Re-create and trash again -> collision-safe rename inside .trash/
        store.create_note(&p, Some("second")).unwrap();
        store.trash_path(&p).unwrap();
        let trash_files: Vec<_> = fs::read_dir(store.root().join(".trash/think"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(trash_files.len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_contained_blocks_valid_and_broken_symlink_escapes() {
        use std::os::unix::fs::symlink;

        let (_dir, store) = make_store();
        let outside_dir = TempDir::new().unwrap();
        let outside_file = outside_dir.path().join("secret.md");
        fs::write(&outside_file, "top secret").unwrap();

        // 1. Direct symlink to external file
        symlink(&outside_file, store.root().join("leak.md")).unwrap();
        let err = store
            .resolve_contained(&VaultPath::parse("leak.md").unwrap())
            .unwrap_err();
        assert!(matches!(err, MwError::PathEscape(_)));

        // 2. Directory symlink escaping vault, even when leaf doesn't exist yet!
        symlink(outside_dir.path(), store.root().join("escape_dir")).unwrap();
        let err = store
            .resolve_contained(&VaultPath::parse("escape_dir/new_leaf.md").unwrap())
            .unwrap_err();
        assert!(matches!(err, MwError::PathEscape(_)));

        // 3. Broken symlink pointing outside vault
        symlink(
            outside_dir.path().join("does_not_exist.md"),
            store.root().join("broken_escape.md"),
        )
        .unwrap();
        let err = store
            .resolve_contained(&VaultPath::parse("broken_escape.md").unwrap())
            .unwrap_err();
        assert!(matches!(err, MwError::PathEscape(_)));

        // 4. Internal symlink pointing inside vault is allowed
        fs::create_dir_all(store.root().join("knowledge")).unwrap();
        symlink(
            store.root().join("knowledge"),
            store.root().join("k_link"),
        )
        .unwrap();
        let ok_path = store
            .resolve_contained(&VaultPath::parse("k_link/future.md").unwrap())
            .unwrap();
        assert!(ok_path.starts_with(store.root()));
    }

    #[test]
    fn list_folder_and_list_folders_respect_hiding_and_sorting() {
        let (_dir, store) = make_store();
        fs::create_dir_all(store.root().join(".git")).unwrap();
        fs::create_dir_all(store.root().join(".obsidian/plugins")).unwrap();
        fs::create_dir_all(store.root().join("node_modules/pkg")).unwrap();
        fs::create_dir_all(store.root().join("knowledge/assets")).unwrap();
        fs::create_dir_all(store.root().join("book")).unwrap();
        fs::write(store.root().join(".DS_Store"), b"junk").unwrap();
        fs::write(store.root().join(".obsidian/app.json"), "{}").unwrap();
        fs::write(store.root().join("zebra.md"), "z").unwrap();
        fs::write(store.root().join("alpha.md"), "a").unwrap();
        fs::write(store.root().join("knowledge/note.md"), "n").unwrap();

        let root_entries = store.list_folder("").unwrap();
        let names: Vec<(&str, bool)> = root_entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_dir))
            .collect();
        // Dirs first, sorted alphabetically, dot-dirs and node_modules hidden
        assert_eq!(
            names,
            vec![
                ("book", true),
                ("knowledge", true),
                ("alpha.md", false),
                ("zebra.md", false),
            ]
        );
        let k_entry = root_entries.iter().find(|e| e.name == "knowledge").unwrap();
        assert_eq!(k_entry.child_count, Some(2)); // assets + note.md

        // Explicit browse into .obsidian works!
        let obs_entries = store.list_folder(".obsidian").unwrap();
        let obs_names: Vec<&str> = obs_entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(obs_names, vec!["plugins", "app.json"]);

        // list_folders skips hidden & system dirs, includes root ""
        let folders = store.list_folders().unwrap();
        assert_eq!(
            folders,
            vec!["", "book", "knowledge", "knowledge/assets"]
        );
    }

    #[test]
    fn resolve_asset_abs_path_follows_four_step_priority_and_containment() {
        let (_dir, store) = make_store();
        fs::create_dir_all(store.root().join("knowledge/sub")).unwrap();
        fs::create_dir_all(store.root().join("knowledge/assets")).unwrap();
        fs::create_dir_all(store.root().join("assets")).unwrap();

        fs::write(store.root().join("knowledge/sub/local.svg"), "<svg/>").unwrap();
        fs::write(store.root().join("root_img.png"), "png").unwrap();
        fs::write(store.root().join("knowledge/assets/diagram.svg"), "<svg/>").unwrap();
        fs::write(store.root().join("assets/shared.png"), "png").unwrap();
        fs::write(store.root().join("knowledge/assets/图 1.svg"), "<svg/>").unwrap();

        let note = VaultPath::parse("knowledge/sub/note.md").unwrap();

        // Step 1: relative to note dir
        let p1 = store.resolve_asset_abs_path("local.svg", Some(&note)).unwrap();
        assert_eq!(p1, store.root().join("knowledge/sub/local.svg"));

        // Step 1 with valid internal `..` traversal
        let p1_up = store
            .resolve_asset_abs_path("../assets/diagram.svg", Some(&note))
            .unwrap();
        assert_eq!(p1_up, store.root().join("knowledge/assets/diagram.svg"));

        // Step 2: vault root
        let p2 = store
            .resolve_asset_abs_path("root_img.png", Some(&note))
            .unwrap();
        assert_eq!(p2, store.root().join("root_img.png"));

        // Step 3: knowledge/assets/<basename> (with percent-encoded UTF-8 & query/hash)
        let p3 = store
            .resolve_asset_abs_path("nested/%E5%9B%BE%201.svg#view=1", Some(&note))
            .unwrap();
        assert_eq!(p3, store.root().join("knowledge/assets/图 1.svg"));

        // Step 4: assets/<basename>
        let p4 = store
            .resolve_asset_abs_path("anything/shared.png", Some(&note))
            .unwrap();
        assert_eq!(p4, store.root().join("assets/shared.png"));

        // Rejects external URLs, absolute paths, and traversal escapes
        assert!(matches!(
            store.resolve_asset_abs_path("https://example.com/a.png", Some(&note)),
            Err(MwError::InvalidPath(_))
        ));
        assert!(matches!(
            store.resolve_asset_abs_path("/etc/passwd", Some(&note)),
            Err(MwError::PathEscape(_))
        ));
        assert!(matches!(
            store.resolve_asset_abs_path("../../../../etc/passwd", Some(&note)),
            Err(MwError::PathEscape(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_asset_blocks_symlink_escape() {
        use std::os::unix::fs::symlink;

        let (_dir, store) = make_store();
        let outside = TempDir::new().unwrap();
        let secret = outside.path().join("secret.svg");
        fs::write(&secret, "<svg>secret</svg>").unwrap();

        fs::create_dir_all(store.root().join("knowledge/assets")).unwrap();
        symlink(&secret, store.root().join("knowledge/assets/evil.svg")).unwrap();

        let err = store
            .resolve_asset_abs_path("evil.svg", None)
            .unwrap_err();
        assert!(matches!(err, MwError::PathEscape(_)));
    }

    #[test]
    fn vault_store_error_paths_root_case_rename_dir_guards_and_asset_cascade() {
        let dir = TempDir::new().unwrap();
        let missing = dir.path().join("does_not_exist");
        assert!(matches!(VaultStore::new(missing), Err(MwError::NotFound(_))));

        let file_root = dir.path().join("not_a_dir.txt");
        fs::write(&file_root, "x").unwrap();
        assert!(matches!(
            VaultStore::new(file_root),
            Err(MwError::InvalidPath(_))
        ));

        let (_vdir, store) = make_store();
        assert!(matches!(
            store.read_text(&VaultPath::parse("missing.md").unwrap()),
            Err(MwError::NotFound(_))
        ));

        // Create in nested nonexistent folder + read directory error
        let nested = VaultPath::parse("knowledge/sub/Deep.md").unwrap();
        let (content, _) = store.create_note(&nested, None).unwrap();
        assert_eq!(content, KNOWLEDGE_DEFAULT_FRONTMATTER);
        assert!(matches!(
            store.read_text(&VaultPath::parse("knowledge/sub").unwrap()),
            Err(MwError::InvalidPath(_))
        ));

        // Root-level case-only rename
        let readme = VaultPath::parse("README.md").unwrap();
        store.create_note(&readme, Some("# hi")).unwrap();
        let readme_lower = VaultPath::parse("readme.md").unwrap();
        store.rename_path(&readme, &readme_lower).unwrap();
        let root_names: Vec<String> = store
            .list_folder("/")
            .unwrap()
            .into_iter()
            .filter(|e| !e.is_dir)
            .map(|e| e.name)
            .collect();
        assert_eq!(root_names, vec!["readme.md".to_string()]);

        // Directory cannot be moved inside itself, but can be trashed
        assert!(matches!(
            store.rename_path(
                &VaultPath::parse("knowledge").unwrap(),
                &VaultPath::parse("knowledge/inside").unwrap(),
            ),
            Err(MwError::InvalidArgument(_))
        ));
        store
            .trash_path(&VaultPath::parse("knowledge/sub").unwrap())
            .unwrap();
        assert!(!store.root().join("knowledge/sub").exists());
        assert!(store.root().join(".trash/knowledge/sub/Deep.md").exists());

        // Strict 4-step cascading asset resolution priority when same filename exists everywhere
        fs::create_dir_all(store.root().join("knowledge/ch1")).unwrap();
        fs::create_dir_all(store.root().join("knowledge/assets")).unwrap();
        fs::create_dir_all(store.root().join("assets")).unwrap();

        let p1 = store.root().join("knowledge/ch1/fig.svg");
        let p2 = store.root().join("fig.svg");
        let p3 = store.root().join("knowledge/assets/fig.svg");
        let p4 = store.root().join("assets/fig.svg");
        for p in [&p1, &p2, &p3, &p4] {
            fs::write(p, "<svg/>").unwrap();
        }
        let note = VaultPath::parse("knowledge/ch1/lesson.md").unwrap();

        assert_eq!(store.resolve_asset_abs_path("fig.svg", Some(&note)).unwrap(), p1);
        fs::remove_file(&p1).unwrap();
        assert_eq!(store.resolve_asset_abs_path("fig.svg", Some(&note)).unwrap(), p2);
        fs::remove_file(&p2).unwrap();
        assert_eq!(store.resolve_asset_abs_path("fig.svg", Some(&note)).unwrap(), p3);
        fs::remove_file(&p3).unwrap();
        assert_eq!(store.resolve_asset_abs_path("fig.svg", Some(&note)).unwrap(), p4);
        fs::remove_file(&p4).unwrap();
        assert!(matches!(
            store.resolve_asset_abs_path("fig.svg", Some(&note)),
            Err(MwError::NotFound(_))
        ));
    }
}
