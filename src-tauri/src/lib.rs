// Oxide — floating, keyboard-first scratchpad. Tauri backend entry: wires the
// pieces together and owns the app lifecycle. The parts live next door:
//   storage.rs    notes + settings files      panel.rs      the window
//   motion.rs     drag / glide / resize       shortcuts.rs  global shortcuts
//   commands.rs   view <-> backend IPC        doubletap.rs  double-tap hook
//   settings.rs   settings model + validation
// The UI lives in src/mainview; the IPC contract is src/shared/ipc.ts.

mod commands;
mod debounce;
mod doubletap;
mod motion;
mod panel;
mod settings;
mod shortcuts;
mod storage;
mod update;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::panel::{off_main, Panel, LABEL};
use crate::settings::Settings;
use crate::shortcuts::{SaveSettingsResult, Shortcuts};
use crate::storage::{
    ensure_data_dirs, home_dir, remove_leftover_shots, resolve_data_paths, system_env, DataPaths, SettingsStore,
    StateFile,
};

/// Longest a quit waits for the view to save its pending edits.
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_millis(2500);

/// Everything the backend keeps for the whole run.
pub struct AppCtx {
    pub paths: DataPaths,
    pub settings: SettingsStore,
    pub state: StateFile,
    pub panel: Panel,
    pub shortcuts: Shortcuts,
    quitting: AtomicBool,
    last_capture: Mutex<Option<(String, Instant)>>,
    flushed: (Mutex<bool>, Condvar),
}

impl AppCtx {
    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn signal_flushed(&self) {
        let (lock, cvar) = &self.flushed;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cvar.notify_all();
    }
}

#[derive(Clone, Serialize)]
struct CapturePayload {
    text: String,
}

/// Send the current clipboard text into the panel as a new note.
pub fn capture_clipboard(app: &AppHandle) {
    let text = match app.clipboard().read_text() {
        Ok(text) => text,
        Err(_) => return, // empty clipboard or not text
    };
    if text.trim().is_empty() {
        return;
    }
    let ctx = app.state::<AppCtx>();
    // skip duplicates: 30s window when dedupe is on (spamming the capture on
    // the same selection shouldn't create twins), a tiny debounce otherwise
    let dedupe = if ctx.settings.current().dedupe_captures { Duration::from_secs(30) } else { Duration::from_millis(1200) };
    let mut last = ctx.last_capture.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((prev, at)) = last.as_ref() {
        if *prev == text && at.elapsed() < dedupe {
            return;
        }
    }
    if app.emit_to(LABEL, "oxide://capture", CapturePayload { text: text.clone() }).is_err() {
        eprintln!("[oxide] capture dropped — window not available");
        return;
    }
    *last = Some((text, Instant::now()));
}

/// Open a link in the system browser. Only web and mail links are allowed out.
pub fn open_external_safe(url: &str) {
    let allowed = ["https://", "http://", "mailto:"].iter().any(|p| url.len() > p.len() && url[..p.len()].eq_ignore_ascii_case(p));
    if !allowed {
        eprintln!("[oxide] refused to open {url}");
        return;
    }
    if let Err(err) = tauri_plugin_opener::open_url(url, None::<&str>) {
        eprintln!("[oxide] openExternal failed: {err}");
    }
}

fn apply_login_item(app: &AppHandle, enabled: bool) {
    // dev builds must not register themselves to start at login
    if cfg!(debug_assertions) {
        return;
    }
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    let result = if enabled { launcher.enable() } else { launcher.disable() };
    if let Err(err) = result {
        eprintln!("[oxide] launch-at-login update failed: {err}");
    }
}

/// Apply settings to the running app; reports shortcut registration.
pub fn apply_settings(app: &AppHandle, next: &Settings, previous: Option<&Settings>) -> SaveSettingsResult {
    let ctx = app.state::<AppCtx>();
    ctx.panel.set_theme(next.theme);
    ctx.panel.set_always_on_top(next.always_on_top);
    if previous.is_none_or_changed(|p| p.launch_at_login != next.launch_at_login) {
        apply_login_item(app, next.launch_at_login);
    }
    ctx.shortcuts.apply(app, next)
}

trait OptionExt<T> {
    fn is_none_or_changed(&self, changed: impl FnOnce(&T) -> bool) -> bool;
}

impl<T> OptionExt<T> for Option<&T> {
    fn is_none_or_changed(&self, changed: impl FnOnce(&T) -> bool) -> bool {
        self.map_or(true, changed)
    }
}

/// Quit, but give the view a moment to save the edit it is still debouncing.
pub fn request_quit(app: &AppHandle) {
    let ctx = app.state::<AppCtx>();
    if ctx.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    ctx.panel.persist_bounds();
    *ctx.flushed.0.lock().unwrap_or_else(|e| e.into_inner()) = false;
    let asked = app.emit_to(LABEL, "oxide://flush", ()).is_ok();
    let app = app.clone();
    std::thread::spawn(move || {
        let ctx = app.state::<AppCtx>();
        if asked {
            let (lock, cvar) = &ctx.flushed;
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let _ = cvar.wait_timeout_while(guard, QUIT_FLUSH_TIMEOUT, |done| !*done);
        }
        ctx.shortcuts.dispose(&app);
        app.exit(0);
    });
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 EText", true, None::<&str>)?;
    let new_note = MenuItem::with_id(app, "new-note", "新建笔记…", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "capture", "捕获剪贴板", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide", "隐藏", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 EText", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&show, &new_note, &capture, &sep()?, &settings, &hide, &sep()?, &quit])?;

    let mut tray = TrayIconBuilder::with_id("oxide")
        .tooltip("EText")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => off_main(app, |panel| panel.show()),
            "hide" => off_main(app, |panel| panel.hide()),
            "new-note" | "settings" => {
                let event_name = if event.id.as_ref() == "settings" { "oxide://open-settings" } else { "oxide://new-note" };
                let app2 = app.clone();
                off_main(app, move |panel| {
                    panel.show();
                    let _ = app2.emit_to(LABEL, event_name, ());
                });
            }
            "capture" => {
                let app = app.clone();
                std::thread::spawn(move || capture_clipboard(&app));
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                off_main(tray.app_handle(), |panel| panel.toggle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Two instances would fight over the notes file, the shortcuts and the
    // keyboard hook. Release builds only, so `bun run dev` still works next
    // to an installed copy.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        off_main(app, |panel| panel.show());
    }));

    let app = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            let paths = resolve_data_paths(system_env, &home_dir());
            if let Err(err) = ensure_data_dirs(&paths) {
                eprintln!("[oxide] could not prepare the data directory: {err}");
            }
            remove_leftover_shots(&paths);
            let ctx = AppCtx {
                settings: SettingsStore::open(paths.settings_file.clone()),
                state: StateFile::new(paths.state_file.clone(), Some(paths.legacy_state_file.clone())),
                panel: Panel::new(app.handle().clone()),
                shortcuts: Shortcuts::default(),
                quitting: AtomicBool::new(false),
                last_capture: Mutex::new(None),
                flushed: (Mutex::new(false), Condvar::new()),
                paths,
            };
            eprintln!("[oxide] running. data dir: {}", ctx.paths.base_dir.display());
            app.manage(ctx);

            let ctx = app.state::<AppCtx>();
            ctx.panel.create()?;
            if let Err(err) = setup_tray(app.handle()) {
                eprintln!("[oxide] tray failed: {err}");
            }
            // shortcut registration waits on the main thread — do it from another one
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let settings = handle.state::<AppCtx>().settings.current();
                let result = apply_settings(&handle, &settings, None);
                eprintln!("[oxide] shortcuts: {result:?}");
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_state,
            commands::save_state,
            commands::copy_text,
            commands::load_settings,
            commands::save_settings,
            commands::export_notes,
            commands::import_notes,
            commands::list_displays,
            commands::app_info,
            commands::hide_window,
            commands::quit_app,
            commands::flush_done,
            commands::open_external,
            commands::open_data_dir,
            commands::pill_shrink,
            commands::pill_restore,
            commands::quick_enter,
            commands::quick_exit,
            commands::window_drag_start,
            commands::window_drag_end,
            commands::window_resize_start,
            commands::window_resize_end,
            commands::fit_menu,
            commands::restore_menu,
            commands::debug_log,
            commands::check_update,
            commands::apply_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building EText");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            // Cmd+Q, logout, …: save first, then quit for real
            if !app.state::<AppCtx>().is_quitting() {
                api.prevent_exit();
                request_quit(app);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => off_main(app, |panel| panel.show()),
        _ => {}
    });
}
