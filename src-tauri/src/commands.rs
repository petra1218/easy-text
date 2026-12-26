// IPC commands (contract: src/shared/ipc.ts; the view's side is
// src/mainview/desktop.ts).
//
// Every command is async so it runs on the async runtime, never on the main
// thread (see the threading rule in panel.rs). Payloads are checked here: a
// malformed message must never crash a handler or reach the shell.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

use crate::panel::LABEL;
use crate::settings::Settings;
use crate::shortcuts::SaveSettingsResult;
use crate::storage::{describe_data_dir, ensure_data_dirs, home_dir, system_env, write_atomic};
use crate::AppCtx;

// generous ceiling for a window dimension in logical px; anything beyond is a bug
const MAX_DIMENSION: f64 = 16_384.0;

fn is_dimension(value: f64) -> bool {
    value.is_finite() && value > 0.0 && value <= MAX_DIMENSION
}

/// Only the panel's own page may drive the app.
fn from_panel(window: &WebviewWindow) -> bool {
    window.label() == LABEL
}

fn ctx(app: &AppHandle) -> tauri::State<'_, AppCtx> {
    app.state::<AppCtx>()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// Where notes and settings live, shortened for display.
    data_dir: String,
    /// "windows" | "macos" | "linux"
    os: &'static str,
    /// Whether double-tap capture works on this platform.
    double_tap: bool,
}

#[tauri::command]
pub async fn load_state(app: AppHandle, window: WebviewWindow) -> Option<String> {
    if !from_panel(&window) {
        return None;
    }
    ctx(&app).state.load()
}

#[tauri::command]
pub async fn save_state(app: AppHandle, window: WebviewWindow, json: String) -> bool {
    if !from_panel(&window) || json.is_empty() {
        return false;
    }
    ctx(&app).state.save(&json)
}

#[tauri::command]
pub async fn copy_text(app: AppHandle, text: String) -> bool {
    match app.clipboard().write_text(text) {
        Ok(()) => true,
        Err(err) => {
            eprintln!("[oxide] copy failed: {err}");
            false
        }
    }
}

#[tauri::command]
pub async fn load_settings(app: AppHandle) -> Settings {
    ctx(&app).settings.current()
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, window: WebviewWindow, settings: Value) -> SaveSettingsResult {
    if !from_panel(&window) {
        return SaveSettingsResult::default();
    }
    let ctx = ctx(&app);
    let (previous, next) = ctx.settings.replace(&settings);
    crate::apply_settings(&app, &next, Some(&previous))
}

#[tauri::command]
pub async fn export_notes(app: AppHandle, window: WebviewWindow, json: String) -> bool {
    let stamp = crate::storage::timestamp();
    let date = stamp.get(..10).unwrap_or("notes").to_string();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .set_title("导出笔记")
            .set_file_name(format!("etext-notes-{date}.json"))
            .add_filter("JSON", &["json"])
            .blocking_save_file()
    })
    .await
    .ok()
    .flatten();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return false };
    match write_atomic(&path, &json) {
        Ok(()) => true,
        Err(err) => {
            eprintln!("[oxide] export failed: {err}");
            false
        }
    }
}

#[tauri::command]
pub async fn import_notes(app: AppHandle, window: WebviewWindow) -> Option<String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .set_title("导入笔记")
            .add_filter("JSON", &["json"])
            .blocking_pick_file()
    })
    .await
    .ok()
    .flatten()?;
    let path = picked.into_path().ok()?;
    std::fs::read_to_string(path).ok()
}

#[tauri::command]
pub async fn list_displays(app: AppHandle) -> Vec<crate::panel::DisplayInfo> {
    ctx(&app).panel.list_displays()
}

#[tauri::command]
pub async fn app_info(app: AppHandle) -> AppInfo {
    let ctx = ctx(&app);
    AppInfo {
        data_dir: describe_data_dir(&ctx.paths, system_env, &home_dir()),
        os: std::env::consts::OS,
        double_tap: crate::doubletap::SUPPORTED,
    }
}

#[tauri::command]
pub async fn hide_window(app: AppHandle) {
    ctx(&app).panel.hide();
}

#[tauri::command]
pub async fn quit_app(app: AppHandle) {
    crate::request_quit(&app);
}

/// The view has saved everything it had pending (answer to oxide://flush).
#[tauri::command]
pub async fn flush_done(app: AppHandle) {
    ctx(&app).signal_flushed();
}

#[tauri::command]
pub async fn open_external(url: String) {
    crate::open_external_safe(&url);
}

#[tauri::command]
pub async fn open_data_dir(app: AppHandle) {
    let ctx = ctx(&app);
    let _ = ensure_data_dirs(&ctx.paths);
    if let Err(err) = tauri_plugin_opener::open_path(&ctx.paths.base_dir, None::<&str>) {
        eprintln!("[oxide] openDataDir failed: {err}");
    }
}

#[tauri::command]
pub async fn pill_shrink(app: AppHandle, width: f64, height: f64) {
    if is_dimension(width) && is_dimension(height) {
        ctx(&app).panel.pill_shrink(width, height);
    }
}

#[tauri::command]
pub async fn pill_restore(app: AppHandle) {
    ctx(&app).panel.pill_restore();
}

#[tauri::command]
pub async fn quick_enter(app: AppHandle, width: f64, height: f64) {
    if is_dimension(width) && is_dimension(height) {
        ctx(&app).panel.quick_enter(width, height);
    }
}

#[tauri::command]
pub async fn quick_exit(app: AppHandle) {
    ctx(&app).panel.quick_exit();
}

#[tauri::command]
pub async fn window_drag_start(app: AppHandle) {
    ctx(&app).panel.begin_drag();
}

#[tauri::command]
pub async fn window_drag_end(app: AppHandle) {
    ctx(&app).panel.end_drag();
}

#[tauri::command]
pub async fn window_resize_start(app: AppHandle, direction: String) {
    ctx(&app).panel.begin_resize(&direction);
}

#[tauri::command]
pub async fn window_resize_end(app: AppHandle) {
    ctx(&app).panel.end_resize();
}

#[tauri::command]
pub async fn fit_menu(app: AppHandle, window: WebviewWindow, width: f64, height: f64) {
    if !from_panel(&window) {
        return;
    }
    if is_dimension(width) && is_dimension(height) {
        ctx(&app).panel.fit_menu(width, height);
    }
}

#[tauri::command]
pub async fn restore_menu(app: AppHandle, window: WebviewWindow) {
    if !from_panel(&window) {
        return;
    }
    ctx(&app).panel.restore_menu();
}

#[tauri::command]
pub async fn debug_log(text: String) {
    let text: String = text.chars().take(2000).collect();
    eprintln!("[oxide:view] {text}");
}

#[tauri::command]
pub async fn check_update(current: String) -> crate::update::UpdateCheck {
    let current = current.chars().take(32).collect::<String>();
    match tauri::async_runtime::spawn_blocking(move || crate::update::check_for_update(&current)).await {
        Ok(result) => result,
        Err(e) => crate::update::UpdateCheck {
            status: "error",
            current: String::new(),
            latest: None,
            can_install: false,
            release_url: None,
            message: Some(e.to_string()),
        },
    }
}

/// Re-resolve the latest Windows setup.exe, silent-install, then quit.
#[tauri::command]
pub async fn apply_update(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if !from_panel(&window) {
        return Err("unauthorized".into());
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::update::download_and_install(&app2))
        .await
        .map_err(|e| e.to_string())?
}
