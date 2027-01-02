#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(feature = "bundle-assets", test))]
mod bundle_assets;

fn main() {
    #[cfg(feature = "bundle-assets")]
    let context = tauri::generate_context!(assets = bundle_assets::BundleAssets::from_app());
    #[cfg(not(feature = "bundle-assets"))]
    let context = tauri::generate_context!();
    myworld_workbench_lib::run_with_context(context);
}
