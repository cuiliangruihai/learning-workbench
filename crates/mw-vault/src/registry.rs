use mw_core::VaultPath;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Default TTL (5 seconds) during which an app-initiated write can still match
/// delayed macOS FSEvents callbacks, gated by content hash verification.
pub const DEFAULT_INTERNAL_WRITE_TTL_MS: i64 = 5_000;

/// Maximum tracked path records before oldest entries are evicted.
pub const MAX_INTERNAL_WRITE_ENTRIES: usize = 512;

/// Deterministic 128-bit FNV-1a content fingerprint paired with byte length.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ContentFingerprint {
    hash: u128,
    len: usize,
}

impl ContentFingerprint {
    pub fn compute(bytes: &[u8]) -> Self {
        const FNV_OFFSET_BASIS_128: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
        const FNV_PRIME_128: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

        let mut hash = FNV_OFFSET_BASIS_128;
        for &b in bytes {
            hash ^= b as u128;
            hash = hash.wrapping_mul(FNV_PRIME_128);
        }
        Self {
            hash,
            len: bytes.len(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WriteExpectation {
    /// File was written/created/renamed-to with exact content fingerprint.
    Content(ContentFingerprint),
    /// Path was deleted or renamed away (expected not to exist on disk).
    Absent,
    /// Directory-level path operation (e.g. directory rename) without file bytes.
    PathOp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WriteRecord {
    expectation: WriteExpectation,
    recorded_at_ms: i64,
    seq: u64,
}

#[derive(Debug)]
struct RegistryInner {
    ttl_ms: i64,
    max_entries: usize,
    next_seq: u64,
    entries: HashMap<String, WriteRecord>,
}

/// Thread-safe registry tracking recent app-initiated vault mutations with
/// content fingerprints and TTL so external AI/editor writes can be distinguished
/// without false positives.
#[derive(Debug, Clone)]
pub struct InternalWriteRegistry {
    inner: Arc<Mutex<RegistryInner>>,
}

impl Default for InternalWriteRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl InternalWriteRegistry {
    pub fn new() -> Self {
        Self::with_ttl_ms(DEFAULT_INTERNAL_WRITE_TTL_MS)
    }

    pub fn with_ttl_ms(ttl_ms: i64) -> Self {
        Self {
            inner: Arc::new(Mutex::new(RegistryInner {
                ttl_ms: ttl_ms.max(0),
                max_entries: MAX_INTERNAL_WRITE_ENTRIES,
                next_seq: 0,
                entries: HashMap::new(),
            })),
        }
    }

    pub fn ttl_ms(&self) -> i64 {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.ttl_ms
    }

    /// Record an app-initiated write/create with its exact bytes.
    pub fn record_write(&self, rel: &VaultPath, content: &[u8], now_ms: i64) {
        self.insert(
            rel.case_folded(),
            WriteExpectation::Content(ContentFingerprint::compute(content)),
            now_ms,
        );
    }

    /// Record an app-initiated delete/trash.
    pub fn record_delete(&self, rel: &VaultPath, now_ms: i64) {
        self.insert(rel.case_folded(), WriteExpectation::Absent, now_ms);
    }

    /// Record an app-initiated rename/move (source becomes absent, destination gets
    /// exact content fingerprint if regular file or `PathOp` for directory).
    pub fn record_rename(
        &self,
        old_rel: &VaultPath,
        new_rel: &VaultPath,
        file_content: Option<&[u8]>,
        now_ms: i64,
    ) {
        let old_key = old_rel.case_folded();
        let new_key = new_rel.case_folded();
        if old_key != new_key {
            self.insert(old_key, WriteExpectation::Absent, now_ms);
        }
        let dest_expectation = match file_content {
            Some(bytes) => WriteExpectation::Content(ContentFingerprint::compute(bytes)),
            None => WriteExpectation::PathOp,
        };
        self.insert(new_key, dest_expectation, now_ms);
    }

    /// Remove a path entry (used to roll back if a filesystem operation fails).
    pub fn remove(&self, rel: &VaultPath) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.entries.remove(&rel.case_folded());
    }

    /// Evict expired records as of `now_ms`.
    pub fn prune(&self, now_ms: i64) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let ttl_ms = guard.ttl_ms;
        guard
            .entries
            .retain(|_, rec| is_within_ttl(rec.recorded_at_ms, now_ms, ttl_ms));
    }

    /// Verify whether `rel` matches a fresh internal write given optional current on-disk bytes.
    ///
    /// - If the recorded op was a content write: `disk_content` MUST be `Some(bytes)` whose
    ///   fingerprint matches the recorded fingerprint. Any external modification produces a
    ///   different fingerprint and returns `false` (zero false positives).
    /// - If the recorded op was a delete: `disk_content` MUST be `None` (file absent).
    /// - If the recorded op was a directory `PathOp`: returns `true` while within TTL.
    pub fn matches_disk_state(
        &self,
        rel: &VaultPath,
        disk_content: Option<&[u8]>,
        now_ms: i64,
    ) -> bool {
        let key = rel.case_folded();
        let record = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let ttl_ms = guard.ttl_ms;
            match guard.entries.get(&key).copied() {
                Some(rec) if is_within_ttl(rec.recorded_at_ms, now_ms, ttl_ms) => rec,
                Some(_) => {
                    guard.entries.remove(&key);
                    return false;
                }
                None => return false,
            }
        };

        match record.expectation {
            WriteExpectation::Content(expected) => match disk_content {
                Some(bytes) => ContentFingerprint::compute(bytes) == expected,
                None => false,
            },
            WriteExpectation::Absent => disk_content.is_none(),
            WriteExpectation::PathOp => true,
        }
    }

    /// Inspect the filesystem at `abs_path` and verify whether the current state at `rel`
    /// matches a fresh app-initiated operation.
    pub fn verify_on_disk(&self, abs_path: &Path, rel: &VaultPath, now_ms: i64) -> bool {
        let key = rel.case_folded();
        let record = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let ttl_ms = guard.ttl_ms;
            match guard.entries.get(&key).copied() {
                Some(rec) if is_within_ttl(rec.recorded_at_ms, now_ms, ttl_ms) => rec,
                Some(_) => {
                    guard.entries.remove(&key);
                    return false;
                }
                None => return false,
            }
        };

        match record.expectation {
            WriteExpectation::Content(expected) => match std::fs::read(abs_path) {
                Ok(bytes) => ContentFingerprint::compute(&bytes) == expected,
                Err(_) => false,
            },
            WriteExpectation::Absent => std::fs::symlink_metadata(abs_path).is_err(),
            WriteExpectation::PathOp => true,
        }
    }

    fn insert(&self, key: String, expectation: WriteExpectation, now_ms: i64) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let ttl_ms = guard.ttl_ms;
        guard
            .entries
            .retain(|_, rec| is_within_ttl(rec.recorded_at_ms, now_ms, ttl_ms));

        guard.next_seq = guard.next_seq.wrapping_add(1);
        let seq = guard.next_seq;
        guard.entries.insert(
            key,
            WriteRecord {
                expectation,
                recorded_at_ms: now_ms,
                seq,
            },
        );

        while guard.entries.len() > guard.max_entries {
            if let Some(oldest_key) = guard
                .entries
                .iter()
                .min_by_key(|(_, rec)| (rec.recorded_at_ms, rec.seq))
                .map(|(k, _)| k.clone())
            {
                guard.entries.remove(&oldest_key);
            } else {
                break;
            }
        }
    }
}

fn is_within_ttl(recorded_at_ms: i64, now_ms: i64, ttl_ms: i64) -> bool {
    now_ms >= recorded_at_ms && now_ms.saturating_sub(recorded_at_ms) <= ttl_ms
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_fingerprint_distinguishes_edits() {
        let a = ContentFingerprint::compute(b"hello world");
        let b = ContentFingerprint::compute(b"hello world!");
        let c = ContentFingerprint::compute(b"hello world");
        assert_eq!(a, c);
        assert_ne!(a, b);
    }

    #[test]
    fn registry_verifies_content_hash_and_ttl_without_false_positives() {
        let reg = InternalWriteRegistry::with_ttl_ms(2_000);
        let path = VaultPath::parse("knowledge/积分理解.md").unwrap();

        reg.record_write(&path, b"# v1", 10_000);

        // Exact content within TTL -> true
        assert!(reg.matches_disk_state(&path, Some(b"# v1"), 10_000));
        assert!(reg.matches_disk_state(&path, Some(b"# v1"), 12_000));

        // Case-insensitive match (APFS) -> true
        let upper = VaultPath::parse("KNOWLEDGE/积分理解.MD").unwrap();
        assert!(reg.matches_disk_state(&upper, Some(b"# v1"), 11_000));

        // External AI overwrites with different content within TTL -> false (zero false positives)
        assert!(!reg.matches_disk_state(&path, Some(b"# AI edited"), 10_500));

        // File disappeared after write -> false
        assert!(!reg.matches_disk_state(&path, None, 10_500));

        // Expired after TTL -> false
        assert!(!reg.matches_disk_state(&path, Some(b"# v1"), 12_001));
    }

    #[test]
    fn registry_tracks_delete_and_rename() {
        let reg = InternalWriteRegistry::with_ttl_ms(1_000);
        let old = VaultPath::parse("tmp/a.md").unwrap();
        let new = VaultPath::parse("knowledge/b.md").unwrap();

        reg.record_rename(&old, &new, Some(b"body"), 5_000);
        assert!(reg.matches_disk_state(&old, None, 5_500));
        assert!(!reg.matches_disk_state(&old, Some(b"recreated"), 5_500));
        assert!(reg.matches_disk_state(&new, Some(b"body"), 5_500));
        assert!(!reg.matches_disk_state(&new, Some(b"mutated"), 5_500));

        reg.record_delete(&new, 6_000);
        assert!(reg.matches_disk_state(&new, None, 6_500));
        assert!(!reg.matches_disk_state(&new, Some(b"body"), 6_500));
    }

    #[test]
    fn registry_prunes_expired_and_evicts_oldest_over_capacity() {
        let reg = InternalWriteRegistry::with_ttl_ms(1_000);
        for i in 0..(MAX_INTERNAL_WRITE_ENTRIES + 10) {
            let p = VaultPath::parse(&format!("knowledge/n_{i}.md")).unwrap();
            reg.record_write(&p, format!("body-{i}").as_bytes(), 10_000 + i as i64);
        }
        // Oldest entries (0..10) were evicted
        let oldest = VaultPath::parse("knowledge/n_0.md").unwrap();
        assert!(!reg.matches_disk_state(&oldest, Some(b"body-0"), 10_500));

        // Newest entry is retained
        let last_idx = MAX_INTERNAL_WRITE_ENTRIES + 9;
        let newest = VaultPath::parse(&format!("knowledge/n_{last_idx}.md")).unwrap();
        assert!(reg.matches_disk_state(
            &newest,
            Some(format!("body-{last_idx}").as_bytes()),
            10_000 + last_idx as i64 + 100
        ));

        // Explicit prune clears everything past TTL
        reg.prune(10_000 + last_idx as i64 + 2_000);
        assert!(!reg.matches_disk_state(
            &newest,
            Some(format!("body-{last_idx}").as_bytes()),
            10_000 + last_idx as i64 + 100
        ));
    }
}
