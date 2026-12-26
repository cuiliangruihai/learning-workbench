use std::path::PathBuf;

pub fn real_vault() -> PathBuf {
    let path = std::env::var_os("WORKBENCH_TEST_VAULT")
        .map(PathBuf::from)
        .expect("Set WORKBENCH_TEST_VAULT to the absolute path of the reference vault");
    assert!(
        path.is_absolute() && path.is_dir(),
        "WORKBENCH_TEST_VAULT must be an existing absolute directory: {}",
        path.display()
    );
    path
}
