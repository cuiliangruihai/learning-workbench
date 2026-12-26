//! Filesystem vault store, internal-write discrimination, and FSEvents watcher.

pub mod registry;
pub mod store;
pub mod watcher;

pub use mw_core::{FileStat, FolderEntry, MwError, MwResult, VaultChangeEvent, VaultPath};
pub use registry::{
    ContentFingerprint, InternalWriteRegistry, DEFAULT_INTERNAL_WRITE_TTL_MS,
    MAX_INTERNAL_WRITE_ENTRIES,
};
pub use store::{TrashMode, VaultStore, KNOWLEDGE_DEFAULT_FRONTMATTER};
pub use watcher::{is_ignored_watch_path, normalize_notify_event, VaultWatcher};
