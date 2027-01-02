use std::{borrow::Cow, collections::BTreeMap, fs, io, path::Path};
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};

// Snapshot the signed app's files once. A --keep-running session must still
// be able to import its old lazy chunks after the bundle has been replaced.
pub struct BundleAssets(BTreeMap<String, Vec<u8>>);

impl BundleAssets {
    #[cfg(feature = "bundle-assets")]
    pub fn from_app() -> Self {
        let exe = std::env::current_exe().expect("无法定位 MyWorld 主程序");
        let contents = exe.parent().and_then(Path::parent).expect("无法定位应用包");
        Self::load(&contents.join("Resources/web")).expect("无法加载 MyWorld 前端资源")
    }

    fn load(root: &Path) -> io::Result<Self> {
        let mut assets = Self(BTreeMap::new());
        assets.read_dir(root, "")?;
        if !assets.0.contains_key("/index.html") {
            return Err(io::Error::new(io::ErrorKind::NotFound, "缺少 index.html"));
        }
        Ok(assets)
    }

    fn read_dir(&mut self, dir: &Path, prefix: &str) -> io::Result<()> {
        if !dir.symlink_metadata()?.is_dir() {
            return Err(io::Error::other("无效的前端资源目录"));
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let key = format!("{prefix}/{}", entry.file_name().to_string_lossy());
            let kind = entry.file_type()?;
            if kind.is_dir() {
                self.read_dir(&entry.path(), &key)?;
            } else if kind.is_file() {
                self.0.insert(key, fs::read(entry.path())?);
            } else {
                return Err(io::Error::other(format!("无效的前端资源 {key}")));
            }
        }
        Ok(())
    }
}

impl tauri::Assets<tauri::Wry> for BundleAssets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        self.0
            .get(key.as_ref())
            .map(|bytes| Cow::Borrowed(bytes.as_slice()))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(
            self.0
                .iter()
                .map(|(key, bytes)| (Cow::Borrowed(key.as_str()), Cow::Borrowed(bytes.as_slice()))),
        )
    }

    fn csp_hashes(&self, _path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        // Vite emits external scripts and styles. Tauri still sets the configured CSP.
        Box::new(std::iter::empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Assets;

    #[test]
    fn serves_only_bundled_files_and_survives_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(BundleAssets::load(root).is_err());
        fs::write(root.join("index.html"), "page").unwrap();
        fs::create_dir(root.join("assets")).unwrap();
        fs::write(root.join("assets/lazy.js"), "old").unwrap();
        let assets = BundleAssets::load(root).unwrap();
        dir.close().unwrap();
        assert_eq!(assets.iter().count(), 2);
        assert_eq!(
            assets.get(&"assets/lazy.js".into()).unwrap().as_ref(),
            b"old"
        );
        assert!(assets.get(&"/../index.html".into()).is_none());
        assert!(assets.get(&"/missing".into()).is_none());
        assert_eq!(assets.csp_hashes(&"/index.html".into()).count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links_outside_the_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("index.html"), "page").unwrap();
        std::os::unix::fs::symlink("..", root.join("assets")).unwrap();
        assert!(BundleAssets::load(root).is_err());
    }
}
