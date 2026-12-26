#[cfg(target_os = "macos")]
pub fn apply_minimal_macos_chrome(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowButton};

    if let Ok(ns_win_ptr) = window.ns_window() {
        // SAFETY: Tauri guarantees `ns_window()` returns a valid `NSWindow` pointer on the main thread.
        unsafe {
            let ns_window = &*(ns_win_ptr as *const NSWindow);
            for btn_kind in [
                NSWindowButton::CloseButton,
                NSWindowButton::MiniaturizeButton,
                NSWindowButton::ZoomButton,
            ] {
                if let Some(button) = ns_window.standardWindowButton(btn_kind) {
                    button.setHidden(true);
                }
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn apply_minimal_macos_chrome(_window: &tauri::WebviewWindow) {}
