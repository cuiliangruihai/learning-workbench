#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Keep embedded Web assets out of the library's compilation inputs.
    myworld_workbench_lib::run_with_context(tauri::generate_context!());
}
