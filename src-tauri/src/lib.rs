mod macos;
mod service;
mod state;
mod terminal;

#[cfg(test)]
mod ipc_tests;

use mw_core::{
    CreateAttemptInput, DeckSummary, FolderEntry, Fsrs7ScheduleSnapshot, LearningAttemptRecord,
    MwResult, NoteDocument, NoteRecord, ParsedFlashcard, RateCardInput, RateCardResult,
    ReviewQueueResponse, ReviewSessionSettings, SearchHit, SearchQuery, VaultStats,
};
use mw_learn::learning_loop::ReviewSettingsPatch;
use service::{ServiceStatus, ServiceSupervisor};
use state::{
    create_learning_attempt_op, create_note_doc, default_vault_candidate, get_backlinks_enriched,
    get_review_queue_op, list_folder_enriched, list_notes, list_review_decks_op, move_vault_path,
    parse_note_cards_op, rate_flashcard_op, read_note_doc, read_review_scratch_op,
    rename_vault_path, resolve_asset_path, search_vault, trash_vault_path, undo_last_rating_op,
    update_review_settings_op, write_note_doc, write_review_scratch_op, AppState, BacklinkEntry,
};
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
fn get_default_vault_path() -> Option<String> {
    default_vault_candidate().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
async fn get_service_status(state: State<'_, ServiceSupervisor>) -> Result<ServiceStatus, String> {
    let supervisor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.status())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ensure_service_running(
    state: State<'_, ServiceSupervisor>,
) -> Result<ServiceStatus, String> {
    let supervisor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.ensure_running())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_vault<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    vault_path: String,
) -> MwResult<VaultStats> {
    state.open_vault(PathBuf::from(vault_path), Some(app))
}

#[tauri::command]
fn get_vault_stats(state: State<'_, AppState>) -> MwResult<VaultStats> {
    state.with_vault(|active| active.index.get_stats())
}

#[tauri::command]
fn list_all_notes(state: State<'_, AppState>) -> MwResult<Vec<NoteRecord>> {
    state.with_vault(list_notes)
}

#[tauri::command]
fn list_folder(state: State<'_, AppState>, folder: String) -> MwResult<Vec<FolderEntry>> {
    state.with_vault(|active| list_folder_enriched(active, &folder))
}

#[tauri::command]
fn read_note(state: State<'_, AppState>, path: String) -> MwResult<NoteDocument> {
    state.with_vault(|active| read_note_doc(active, &path))
}

#[tauri::command]
fn write_note(state: State<'_, AppState>, path: String, content: String) -> MwResult<NoteDocument> {
    state.with_vault(|active| write_note_doc(active, &path, &content))
}

#[tauri::command]
fn create_note(
    state: State<'_, AppState>,
    folder: String,
    title: String,
    content: Option<String>,
) -> MwResult<NoteDocument> {
    state.with_vault(|active| create_note_doc(active, &folder, &title, content.as_deref()))
}

#[tauri::command]
fn rename_path(state: State<'_, AppState>, old_path: String, new_path: String) -> MwResult<String> {
    state.with_vault(|active| rename_vault_path(active, &old_path, &new_path))
}

#[tauri::command]
fn move_path(state: State<'_, AppState>, path: String, target_folder: String) -> MwResult<String> {
    state.with_vault(|active| move_vault_path(active, &path, &target_folder))
}

#[tauri::command]
fn trash_path(state: State<'_, AppState>, path: String) -> MwResult<()> {
    state.with_vault(|active| trash_vault_path(active, &path))
}

#[tauri::command]
fn search_notes(state: State<'_, AppState>, query: SearchQuery) -> MwResult<Vec<SearchHit>> {
    state.with_vault(|active| search_vault(active, query))
}

#[tauri::command]
fn get_all_properties(state: State<'_, AppState>) -> MwResult<Vec<String>> {
    state.with_vault(|active| active.index.get_all_properties())
}

#[tauri::command]
fn get_backlinks(state: State<'_, AppState>, path: String) -> MwResult<Vec<BacklinkEntry>> {
    state.with_vault(|active| get_backlinks_enriched(active, &path))
}

#[tauri::command]
fn resolve_asset(
    state: State<'_, AppState>,
    target: String,
    from_note_path: Option<String>,
) -> MwResult<Option<String>> {
    state.with_vault(|active| resolve_asset_path(active, &target, from_note_path.as_deref()))
}

#[tauri::command]
fn list_review_decks(state: State<'_, AppState>) -> MwResult<Vec<DeckSummary>> {
    state.with_vault(|active| list_review_decks_op(active))
}

#[tauri::command]
fn get_review_queue(
    state: State<'_, AppState>,
    deck_path: Option<String>,
    cram: Option<bool>,
) -> MwResult<ReviewQueueResponse> {
    state.with_vault(|active| {
        get_review_queue_op(active, deck_path.as_deref(), cram.unwrap_or(false))
    })
}

#[tauri::command]
fn parse_note_cards(
    state: State<'_, AppState>,
    path: String,
    content_override: Option<String>,
) -> MwResult<Vec<ParsedFlashcard>> {
    state.with_vault(|active| parse_note_cards_op(active, &path, content_override.as_deref()))
}

#[tauri::command]
fn rate_flashcard<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    input: RateCardInput,
) -> MwResult<RateCardResult> {
    let res = state.with_vault(|active| rate_flashcard_op(active, input))?;
    let _ = app.emit("review://state-changed", ());
    Ok(res)
}

#[tauri::command]
fn undo_last_rating<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> MwResult<Option<Fsrs7ScheduleSnapshot>> {
    let res = state.with_vault(undo_last_rating_op)?;
    let _ = app.emit("review://state-changed", ());
    Ok(res)
}

#[tauri::command]
fn update_review_settings<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    patch: ReviewSettingsPatch,
) -> MwResult<ReviewSessionSettings> {
    let res = state.with_vault(|active| update_review_settings_op(active, patch))?;
    let _ = app.emit("review://state-changed", ());
    Ok(res)
}

#[tauri::command]
fn read_review_scratch(state: State<'_, AppState>) -> MwResult<String> {
    state.with_vault(|active| read_review_scratch_op(active))
}

#[tauri::command]
fn write_review_scratch(state: State<'_, AppState>, content: String) -> MwResult<()> {
    state.with_vault(|active| write_review_scratch_op(active, &content))
}

#[tauri::command]
fn create_learning_attempt<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    input: CreateAttemptInput,
) -> MwResult<LearningAttemptRecord> {
    let res = state.with_vault(|active| create_learning_attempt_op(active, input))?;
    let _ = app.emit("review://state-changed", ());
    Ok(res)
}

#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::App) -> tauri::Result<Menu<tauri::Wry>> {
    let app_menu = Submenu::with_items(
        app,
        "MyWorld Editor",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu])
}

fn with_commands<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    supervisor: ServiceSupervisor,
) -> tauri::Builder<R> {
    builder
        .manage(terminal::Terminals::default())
        .manage(supervisor)
        .on_page_load(|view, load| {
            if load.event() == tauri::webview::PageLoadEvent::Started {
                match view.label() {
                    "terminal" => view.state::<terminal::Terminals>().clear(),
                    "main" => {
                        if let Some(panel) = view.get_webview("terminal") {
                            let _ = panel.hide();
                        }
                    }
                    _ => {}
                }
            }
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<terminal::Terminals>().clear();
            }
        })
        .invoke_handler(tauri::generate_handler![
            terminal::terminal_panel,
            terminal::terminal_directory,
            terminal::terminal_start,
            terminal::terminal_read,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            get_service_status,
            ensure_service_running,
            get_default_vault_path,
            open_vault,
            get_vault_stats,
            list_all_notes,
            list_folder,
            read_note,
            write_note,
            create_note,
            rename_path,
            move_path,
            trash_path,
            search_notes,
            get_all_properties,
            get_backlinks,
            resolve_asset,
            list_review_decks,
            get_review_queue,
            parse_note_cards,
            rate_flashcard,
            undo_last_rating,
            update_review_settings,
            read_review_scratch,
            write_review_scratch,
            create_learning_attempt,
        ])
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run() {
    run_with_context(tauri::generate_context!());
}

pub fn run_with_context(context: tauri::Context<tauri::Wry>) {
    let app_state = AppState::new();
    let supervisor = ServiceSupervisor::default();
    let startup_supervisor = supervisor.clone();
    let exit_supervisor = supervisor.clone();

    let app = with_commands(tauri::Builder::default(), supervisor)
        .manage(app_state)
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                if let Ok(menu) = build_macos_menu(app) {
                    let _ = app.set_menu(menu);
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                macos::apply_minimal_macos_chrome(&window);
            }
            let service_app_handle = app.handle().clone();
            let _ = std::thread::Builder::new()
                .name("service-supervisor-startup".into())
                .spawn(move || {
                    let status = startup_supervisor.ensure_running();
                    let _ = service_app_handle.emit("service://status", &status);
                });
            let app_handle = app.handle().clone();
            let startup_state = app.state::<AppState>().inner().clone();
            let worker_state = startup_state.clone();
            startup_state.begin_startup_open();
            if std::thread::Builder::new()
                .name("vault-startup".into())
                .spawn(move || {
                    struct StartupGuard(AppState);
                    impl Drop for StartupGuard {
                        fn drop(&mut self) {
                            self.0.finish_startup_open();
                        }
                    }
                    let _guard = StartupGuard(worker_state.clone());
                    if let Some(vault_path) = default_vault_candidate() {
                        if let Ok(Some(_)) = worker_state
                            .open_vault_if_unopened(vault_path, Some(app_handle.clone()))
                        {
                            let _ = app_handle.emit("vault://ready", ());
                        }
                    }
                })
                .is_err()
            {
                startup_state.finish_startup_open();
            }
            Ok(())
        })
        .build(context)
        .expect("error while building MyWorld Editor");

    app.run(move |_app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            exit_supervisor.shutdown();
        }
    });
}
