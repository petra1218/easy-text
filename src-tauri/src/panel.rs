// The floating panel window: frameless, transparent, always on top.
//
// Threading rule: window getters wait on the main (event-loop) thread, and
// the motion ticker holds the motion lock while it calls them. So nothing on
// the main thread may wait for that lock — main-thread callbacks (tray,
// global shortcuts, window events) hand panel work to `off_main()`, and every
// IPC command is async (runs on the async runtime, not the main thread).

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Size,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::debounce::Debouncer;
use crate::motion::{Motion, MotionTarget, Outcome, Point, Rect, ResizeEdge, TICK_MS};
use crate::settings::{SnapDisplay, SnapPosition, Theme, WindowFrame, DEFAULT_WINDOW, MIN_WINDOW};
use crate::AppCtx;

pub const LABEL: &str = "panel";
const BOUNDS_SAVE_DELAY_MS: u64 = 250;
const SNAP_MARGIN: f64 = 12.0; // logical px of breathing room from the screen edge
const DEFAULT_OFFSET: f64 = 80.0; // where a fresh window opens, from the work area's corner
/// Floor for resizing the quick-entry strip (logical px). Below the history
/// panel's MIN_WINDOW so the SE grip can shrink toward a one-line strip.
const QUICK_MIN: (f64, f64) = (280.0, 56.0);

/// Run panel work away from the main thread (see the threading rule above).
pub fn off_main(app: &AppHandle, f: impl FnOnce(&Panel) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = app.state::<AppCtx>();
        f(&ctx.panel);
    });
}

/// Connected display, for the snap-shortcut monitor picker.
#[derive(Clone, Debug, Serialize)]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub primary: bool,
    pub internal: bool,
}

struct MotionState {
    motion: Motion,
    ticking: bool,
}

pub struct Panel {
    app: AppHandle,
    epoch: Instant,
    motion: Arc<Mutex<MotionState>>,
    /// native frame captured right before shrinking to the pill
    pre_pill: Mutex<Option<Rect>>,
    /// native frame captured right before shrinking to the quick-entry strip
    pre_quick: Mutex<Option<Rect>>,
    /// native frame before temporarily growing the window to fit a context menu
    pre_menu: Mutex<Option<Rect>>,
    /// bumped on every move/resize; a delayed save only runs if it is still current
    bounds_saver: Debouncer,
}

struct WinTarget<'a>(&'a WebviewWindow);

impl MotionTarget for WinTarget<'_> {
    fn bounds(&self) -> Option<Rect> {
        frame_of(self.0)
    }
    fn move_to(&self, x: i32, y: i32) {
        let _ = self.0.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }
    fn resize_to(&self, width: u32, height: u32) {
        let _ = self.0.set_size(Size::Physical(PhysicalSize::new(width, height)));
    }
    fn cursor(&self) -> Option<Point> {
        // Prefer the OS global cursor: Tauri's cursor_position can fail on a
        // transparent layered HWND, which would kill drag/resize mid-gesture.
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::POINT;
            use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
            unsafe {
                let mut pt = POINT { x: 0, y: 0 };
                if GetCursorPos(&mut pt) != 0 {
                    return Some(Point {
                        x: pt.x as f64,
                        y: pt.y as f64,
                    });
                }
            }
        }
        self.0.cursor_position().ok().map(|p| Point { x: p.x, y: p.y })
    }
}

fn frame_of(win: &WebviewWindow) -> Option<Rect> {
    let pos = win.outer_position().ok()?;
    let size = win.outer_size().ok()?;
    Some(Rect { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

fn work_area(m: &Monitor) -> Rect {
    let wa = m.work_area();
    if wa.size.width == 0 || wa.size.height == 0 {
        let (p, s) = (m.position(), m.size());
        return Rect { x: p.x, y: p.y, width: s.width, height: s.height };
    }
    Rect { x: wa.position.x, y: wa.position.y, width: wa.size.width, height: wa.size.height }
}

/// True when enough of the frame is on some display to grab it.
fn is_reachable(frame: Rect, monitors: &[Monitor]) -> bool {
    reachable_in(frame, &screens(monitors))
}

/// Each display's work area with its scale factor (the pure input of the checks below).
fn screens(monitors: &[Monitor]) -> Vec<(Rect, f64)> {
    monitors.iter().map(|m| (work_area(m), m.scale_factor())).collect()
}

fn reachable_in(frame: Rect, screens: &[(Rect, f64)]) -> bool {
    screens.iter().any(|&(r, scale)| {
        let grab = (40.0 * scale) as i32;
        frame.x + grab < r.x + r.width as i32
            && frame.x + frame.width as i32 > r.x
            && frame.y + grab < r.y + r.height as i32
            && frame.y + frame.height as i32 > r.y
    })
}

/// Whether showing the window must first move it back onto a display. Only a
/// real frame counts: a hidden window on Linux/GTK reports an empty 0x0 frame,
/// and treating that as "off-screen" threw away the restored position.
fn needs_rescue(frame: Option<Rect>, screens: &[(Rect, f64)]) -> bool {
    match frame {
        Some(f) if f.width > 0 && f.height > 0 => !screens.is_empty() && !reachable_in(f, screens),
        _ => false,
    }
}

/// Shift a frame so it sits fully inside the work area (top-left wins if it can't fit).
pub fn fit_into(frame: Rect, wa: Rect) -> Rect {
    let max_x = wa.x + wa.width as i32 - frame.width as i32;
    let max_y = wa.y + wa.height as i32 - frame.height as i32;
    Rect { x: frame.x.min(max_x).max(wa.x), y: frame.y.min(max_y).max(wa.y), ..frame }
}

/// A display id that survives restarts: a hash of the monitor's name.
fn display_id(monitor: &Monitor, index: usize) -> i64 {
    let name = monitor.name().cloned().unwrap_or_else(|| format!("display-{index}"));
    let mut hash: u32 = 0x811c_9dc5;
    for byte in name.bytes() {
        hash ^= byte as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    (hash & 0x7fff_ffff) as i64
}

fn display_label(monitor: &Monitor, index: usize) -> String {
    let raw = monitor.name().map(|n| n.trim().trim_start_matches(r"\\.\").to_string()).unwrap_or_default();
    let base = match raw.strip_prefix("DISPLAY").and_then(|n| n.parse::<u32>().ok()) {
        Some(n) => format!("Display {n}"),
        None if raw.is_empty() => format!("Display {}", index + 1),
        None => raw,
    };
    let size = monitor.size();
    format!("{base} — {}×{}", size.width, size.height)
}

fn same_monitor(a: &Monitor, b: &Monitor) -> bool {
    a.position() == b.position() && a.size() == b.size()
}

impl Panel {
    pub fn new(app: AppHandle) -> Self {
        Panel {
            app,
            epoch: Instant::now(),
            motion: Arc::new(Mutex::new(MotionState { motion: Motion::default(), ticking: false })),
            pre_pill: Mutex::new(None),
            pre_quick: Mutex::new(None),
            pre_menu: Mutex::new(None),
            bounds_saver: Debouncer::new(Duration::from_millis(BOUNDS_SAVE_DELAY_MS)),
        }
    }

    fn now(&self) -> f64 {
        self.epoch.elapsed().as_secs_f64() * 1000.0
    }

    pub fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(LABEL)
    }

    fn ctx(&self) -> tauri::State<'_, AppCtx> {
        self.app.state::<AppCtx>()
    }

    fn monitors(&self) -> Vec<Monitor> {
        self.app.available_monitors().unwrap_or_default()
    }

    fn primary(&self) -> Option<Monitor> {
        self.app.primary_monitor().ok().flatten().or_else(|| self.monitors().into_iter().next())
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    /// Build the window (hidden; it shows once the page has loaded).
    pub fn create(&self) -> tauri::Result<WebviewWindow> {
        let settings = self.ctx().settings.current();
        let (width, height) = self.default_launch_size();
        let dev_url = self.app.config().build.dev_url.clone();
        let builder = WebviewWindowBuilder::new(&self.app, LABEL, WebviewUrl::App("index.html".into()))
            .title("EText")
            .inner_size(width, height)
            .min_inner_size(MIN_WINDOW.0, MIN_WINDOW.1)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(true)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .always_on_top(settings.always_on_top)
            .accept_first_mouse(true)
            .visible(false)
            .theme(native_theme(settings.theme))
            .on_navigation(move |url| {
                let host = url.host_str().unwrap_or_default();
                let local = url.scheme() == "tauri"
                    || host == "tauri.localhost"
                    || dev_url.as_ref().is_some_and(|dev| dev.origin() == url.origin());
                if !local {
                    // links never navigate the panel — they open in the browser
                    crate::open_external_safe(url.as_str());
                }
                local
            })
            .on_page_load(|win, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Finished {
                    let app = win.app_handle().clone();
                    // a (re)loaded view always starts expanded — drop any pill frame
                    off_main(&app, |panel| {
                        panel.pill_restore();
                        panel.quick_exit();
                        panel.show();
                    });
                }
            });
        let win = builder.build()?;
        harden_skip_taskbar(&win);
        self.place_initially(&win, width, height);

        let app = self.app.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // the tray keeps the app alive: closing the panel just tucks it away
                if !app.state::<AppCtx>().is_quitting() {
                    api.prevent_close();
                    off_main(&app, |panel| panel.hide());
                }
            }
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                // one save once the window has been still for a moment; the
                // waiter is off the main thread, as persist_bounds requires
                let handle = app.clone();
                app.state::<AppCtx>().panel.bounds_saver.call(move || {
                    handle.state::<AppCtx>().panel.persist_bounds();
                });
            }
            _ => {}
        });
        Ok(win)
    }

    /// Design size (logical), shrunk to the primary work area so it fits a small display.
    fn default_launch_size(&self) -> (f64, f64) {
        let Some(primary) = self.primary() else { return DEFAULT_WINDOW };
        let wa = work_area(&primary);
        let scale = primary.scale_factor();
        let margin = 24.0;
        let avail_w = wa.width as f64 / scale - margin;
        let avail_h = wa.height as f64 / scale - margin;
        (DEFAULT_WINDOW.0.min(avail_w.max(MIN_WINDOW.0)), DEFAULT_WINDOW.1.min(avail_h.max(MIN_WINDOW.1)))
    }

    /// Default size on every launch; restore the last x/y if it is still on a display.
    fn place_initially(&self, win: &WebviewWindow, width: f64, height: f64) {
        let saved = self.ctx().settings.current().window;
        let monitors = self.monitors();
        let target = match (saved.x, saved.y) {
            (Some(x), Some(y)) => {
                // saved coordinates are logical: find the display they belong to
                monitors.iter().find_map(|m| {
                    let s = m.scale_factor();
                    let frame = Rect {
                        x: (x * s).round() as i32,
                        y: (y * s).round() as i32,
                        width: (width * s) as u32,
                        height: (height * s) as u32,
                    };
                    let (p, size) = (m.position(), m.size());
                    let inside = frame.x >= p.x
                        && frame.x < p.x + size.width as i32
                        && frame.y >= p.y
                        && frame.y < p.y + size.height as i32;
                    (inside && is_reachable(frame, &monitors)).then_some(frame)
                })
            }
            _ => None,
        };
        let frame = target.or_else(|| {
            let primary = self.primary()?;
            let wa = work_area(&primary);
            let s = primary.scale_factor();
            Some(Rect {
                x: wa.x + (DEFAULT_OFFSET * s) as i32,
                y: wa.y + (DEFAULT_OFFSET * s) as i32,
                width: (width * s) as u32,
                height: (height * s) as u32,
            })
        });
        if let Some(frame) = frame {
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(frame.x, frame.y)));
        }
        // set the logical size after moving, so it is scaled for the right display
        let _ = win.set_size(Size::Logical(LogicalSize::new(width, height)));
    }

    // -----------------------------------------------------------------------
    // Visibility
    // -----------------------------------------------------------------------

    pub fn is_visible(&self) -> bool {
        self.window().and_then(|w| w.is_visible().ok()).unwrap_or(false)
    }

    pub fn show(&self) {
        let win = match self.window() {
            Some(win) => win,
            None => match self.create() {
                Ok(win) => win,
                Err(err) => {
                    eprintln!("[oxide] failed to create the panel: {err}");
                    return;
                }
            },
        };
        // a display may have been unplugged while the panel was hidden
        if needs_rescue(frame_of(&win), &screens(&self.monitors())) {
            if let Some(primary) = self.primary() {
                let wa = work_area(&primary);
                let offset = (DEFAULT_OFFSET * primary.scale_factor()) as i32;
                let _ = win.set_position(Position::Physical(PhysicalPosition::new(wa.x + offset, wa.y + offset)));
            }
        }
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        // some platforms drop the topmost flag across hide/show — re-assert it
        let _ = win.set_always_on_top(self.ctx().settings.current().always_on_top);
        // skip_taskbar can also fall off across hide/show on Windows
        harden_skip_taskbar(&win);
        let _ = win.emit("oxide://shown", ());
    }

    pub fn hide(&self) {
        self.cancel_motion();
        if let Some(win) = self.window() {
            let _ = win.emit("oxide://hiding", ());
            let _ = win.hide();
        }
    }

    pub fn toggle(&self) {
        let focused = self.window().and_then(|w| w.is_focused().ok()).unwrap_or(false);
        // visible but buried behind other windows: bring it forward instead of hiding
        if self.is_visible() && (focused || self.ctx().settings.current().always_on_top) {
            self.hide();
        } else {
            self.show();
        }
    }

    pub fn set_always_on_top(&self, value: bool) {
        if let Some(win) = self.window() {
            let _ = win.set_always_on_top(value);
        }
    }

    pub fn set_theme(&self, theme: Theme) {
        if let Some(win) = self.window() {
            let _ = win.set_theme(native_theme(theme));
        }
    }

    // -----------------------------------------------------------------------
    // Frame persistence
    // -----------------------------------------------------------------------

    pub fn persist_bounds(&self) {
        // pill / quick frames are temporary — never remember them as the panel
        if self.in_pill() || self.in_quick() {
            return;
        }
        let Some(win) = self.window() else { return };
        if !win.is_visible().unwrap_or(false) {
            return;
        }
        let (Some(frame), Ok(scale)) = (frame_of(&win), win.scale_factor()) else { return };
        let round = |v: f64| (v * 100.0).round() / 100.0;
        self.ctx().settings.set_window(WindowFrame {
            width: round(frame.width as f64 / scale),
            height: round(frame.height as f64 / scale),
            x: Some(round(frame.x as f64 / scale)),
            y: Some(round(frame.y as f64 / scale)),
        });
    }

    // -----------------------------------------------------------------------
    // Pill (minimized) frame
    // -----------------------------------------------------------------------

    /// Shrink the native window around the pill. Sizes are logical px.
    pub fn pill_shrink(&self, width: f64, height: f64) {
        let Some(win) = self.window() else { return };
        self.cancel_motion();
        let Some(frame) = frame_of(&win) else { return };
        {
            let mut pre = self.pre_pill.lock().unwrap_or_else(|e| e.into_inner());
            // a second shrink must not replace the snapshot with the pill's own frame
            if pre.is_none() {
                *pre = Some(frame);
            }
        }
        let _ = win.set_resizable(false);
        let _ = win.set_min_size(None::<Size>);
        let _ = win.set_size(Size::Logical(LogicalSize::new(width.round(), height.round())));
    }

    pub fn pill_restore(&self) {
        let before = self.pre_pill.lock().unwrap_or_else(|e| e.into_inner()).take();
        let (Some(before), Some(win)) = (before, self.window()) else { return };
        self.cancel_motion();
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(MIN_WINDOW.0, MIN_WINDOW.1))));
        let _ = win.set_resizable(true);
        let now = frame_of(&win).unwrap_or(before);
        let mut frame = Rect { x: now.x, y: now.y, width: before.width, height: before.height };
        // the pill was dragged somewhere: make sure the panel grows back on-screen
        if now.x != before.x || now.y != before.y {
            if let Ok(Some(m)) = win.current_monitor() {
                frame = fit_into(frame, work_area(&m));
            }
        }
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(frame.x, frame.y)));
        let _ = win.set_size(Size::Physical(PhysicalSize::new(frame.width, frame.height)));
    }

    /// Shrink the native window to the quick-entry strip. Sizes are logical px.
    /// Unlike the pill this keeps the frame in the saved bounds (the position is
    /// still remembered) and never touches the pill snapshot.
    pub fn quick_enter(&self, width: f64, height: f64) {
        let Some(win) = self.window() else { return };
        self.cancel_motion();
        // coming out of the pill: restore its frame first so the snapshot below
        // is a real panel frame, not the pill's own tiny one
        if self.in_pill() && !self.in_quick() {
            self.pill_restore();
        }
        {
            let mut pre = self.pre_quick.lock().unwrap_or_else(|e| e.into_inner());
            if pre.is_none() {
                *pre = frame_of(&win);
            }
        }
        // leaving the pill for good: its snapshot is no longer needed
        let _ = self.pre_pill.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _ = self.pre_menu.lock().unwrap_or_else(|e| e.into_inner()).take();
        // resizable so the SE grip can call start_resize_dragging; floor is the
        // strip minimum, not the history panel's 360px height
        let _ = win.set_resizable(true);
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(QUICK_MIN.0, QUICK_MIN.1))));
        let _ = win.set_size(Size::Logical(LogicalSize::new(width.round(), height.round())));
    }

    /// Grow the window back to the frame it had before the quick strip.
    pub fn quick_exit(&self) {
        let before = self.pre_quick.lock().unwrap_or_else(|e| e.into_inner()).take();
        let (Some(before), Some(win)) = (before, self.window()) else { return };
        self.cancel_motion();
        let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(MIN_WINDOW.0, MIN_WINDOW.1))));
        let _ = win.set_resizable(true);
        let now = frame_of(&win).unwrap_or(before);
        let mut frame = Rect { x: now.x, y: now.y, width: before.width, height: before.height };
        // the strip was dragged somewhere: make sure the panel grows back on-screen
        if now.x != before.x || now.y != before.y {
            if let Ok(Some(m)) = win.current_monitor() {
                frame = fit_into(frame, work_area(&m));
            }
        }
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(frame.x, frame.y)));
        let _ = win.set_size(Size::Physical(PhysicalSize::new(frame.width, frame.height)));
    }

    fn in_quick(&self) -> bool {
        self.pre_quick.lock().map(|p| p.is_some()).unwrap_or(false)
    }

    fn in_pill(&self) -> bool {
        self.pre_pill.lock().map(|p| p.is_some()).unwrap_or(false)
    }

    // -----------------------------------------------------------------------
    // Motion (see motion.rs)
    // -----------------------------------------------------------------------

    fn with_motion(&self, f: impl FnOnce(&mut Motion, &WinTarget, f64) -> Option<Outcome>) -> Option<Outcome> {
        let win = self.window()?;
        let target = WinTarget(&win);
        let mut state = self.motion.lock().unwrap_or_else(|e| e.into_inner());
        let outcome = f(&mut state.motion, &target, self.now());
        if outcome == Some(Outcome::Running) && !state.ticking {
            state.ticking = true;
            self.spawn_ticker();
        }
        outcome
    }

    fn spawn_ticker(&self) {
        let motion = self.motion.clone();
        let app = self.app.clone();
        let epoch = self.epoch;
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(TICK_MS));
            let Some(win) = app.get_webview_window(LABEL) else {
                let mut state = motion.lock().unwrap_or_else(|e| e.into_inner());
                state.motion.cancel();
                state.ticking = false;
                return;
            };
            let mut state = motion.lock().unwrap_or_else(|e| e.into_inner());
            let now = epoch.elapsed().as_secs_f64() * 1000.0;
            if state.motion.tick(&WinTarget(&win), now) != Outcome::Running {
                state.ticking = false;
                return;
            }
        });
    }

    pub fn cancel_motion(&self) {
        let mut state = self.motion.lock().unwrap_or_else(|e| e.into_inner());
        state.motion.cancel();
    }

    pub fn begin_drag(&self) {
        let started = self.with_motion(|m, t, _| m.begin_drag(t).or(Some(Outcome::None)));
        if started == Some(Outcome::None) {
            // no global cursor (e.g. Wayland): let the platform move the window
            if let Some(win) = self.window() {
                let _ = win.start_dragging();
            }
        }
    }

    pub fn end_drag(&self) {
        self.with_motion(|m, t, now| Some(m.end_drag(t, now)));
    }

    pub fn begin_resize(&self, direction: &str) {
        if self.in_pill() {
            return;
        }
        let Some(edge) = ResizeEdge::parse(direction) else { return };
        // Quick strip: only SE / E / S so the top-left anchor stays put.
        if self.in_quick()
            && !matches!(
                edge,
                ResizeEdge::SouthEast | ResizeEdge::East | ResizeEdge::South
            )
        {
            return;
        }
        let Some(win) = self.window() else { return };
        let native = match edge {
            ResizeEdge::East => tauri_runtime::ResizeDirection::East,
            ResizeEdge::North => tauri_runtime::ResizeDirection::North,
            ResizeEdge::NorthEast => tauri_runtime::ResizeDirection::NorthEast,
            ResizeEdge::NorthWest => tauri_runtime::ResizeDirection::NorthWest,
            ResizeEdge::South => tauri_runtime::ResizeDirection::South,
            ResizeEdge::SouthEast => tauri_runtime::ResizeDirection::SouthEast,
            ResizeEdge::SouthWest => tauri_runtime::ResizeDirection::SouthWest,
            ResizeEdge::West => tauri_runtime::ResizeDirection::West,
        };
        // Prefer the platform resize loop when it works.
        if win.as_ref().window().start_resize_dragging(native).is_ok() {
            return;
        }
        // Fallback: track the global cursor ourselves (needs a working cursor).
        let scale = win.scale_factor().unwrap_or(1.0);
        let (min_w, min_h) = if self.in_quick() {
            (QUICK_MIN.0, QUICK_MIN.1)
        } else {
            (MIN_WINDOW.0, MIN_WINDOW.1)
        };
        let min = ((min_w * scale) as u32, (min_h * scale) as u32);
        let _ = self.with_motion(|m, t, _| m.begin_resize(t, min, edge));
    }

    /// Grow the window just enough for a context menu (logical CSS px).
    /// Restored by `restore_menu` when the menu closes.
    pub fn fit_menu(&self, width: f64, height: f64) {
        if !(width.is_finite() && height.is_finite()) || width <= 0.0 || height <= 0.0 {
            return;
        }
        let Some(win) = self.window() else { return };
        let Some(frame) = frame_of(&win) else { return };
        let scale = win.scale_factor().unwrap_or(1.0);
        let need_w = (width * scale).ceil().max(1.0) as u32;
        let need_h = (height * scale).ceil().max(1.0) as u32;
        if frame.width >= need_w && frame.height >= need_h {
            return;
        }
        {
            let mut pre = self.pre_menu.lock().unwrap_or_else(|e| e.into_inner());
            if pre.is_none() {
                *pre = Some(frame);
            }
        }
        let new_w = frame.width.max(need_w);
        let new_h = frame.height.max(need_h);
        // allow shrinking back later even while quick/pill cleared the floor
        let _ = win.set_min_size(None::<Size>);
        let _ = win.set_size(Size::Physical(PhysicalSize::new(new_w, new_h)));
    }

    pub fn restore_menu(&self) {
        let before = self.pre_menu.lock().unwrap_or_else(|e| e.into_inner()).take();
        let (Some(before), Some(win)) = (before, self.window()) else { return };
        self.cancel_motion();
        let now = frame_of(&win).unwrap_or(before);
        let frame = Rect {
            x: now.x,
            y: now.y,
            width: before.width,
            height: before.height,
        };
        if self.in_pill() {
            let _ = win.set_resizable(false);
            let _ = win.set_min_size(None::<Size>);
        } else if self.in_quick() {
            let _ = win.set_resizable(true);
            let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(QUICK_MIN.0, QUICK_MIN.1))));
        } else {
            let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(MIN_WINDOW.0, MIN_WINDOW.1))));
            let _ = win.set_resizable(true);
        }
        let _ = win.set_size(Size::Physical(PhysicalSize::new(frame.width, frame.height)));
    }

    pub fn end_resize(&self) {
        self.with_motion(|m, _, _| Some(m.end_resize()));
    }

    /// Snap-to-position: send the window to a preset spot on the chosen
    /// display with a short eased slide.
    pub fn snap_to(&self, position: SnapPosition, display: SnapDisplay) {
        if !self.is_visible() {
            self.show(); // snapping a hidden panel should reveal it
        }
        let Some(win) = self.window() else { return };
        let Some(frame) = frame_of(&win) else { return };
        let Some(monitor) = self.snap_monitor(&win, display) else { return };
        let wa = work_area(&monitor);
        let margin = (SNAP_MARGIN * monitor.scale_factor()).round() as i32;
        let (w, h) = (frame.width as i32, frame.height as i32);
        let left = wa.x + margin;
        let right = wa.x + wa.width as i32 - w - margin;
        let top = wa.y + margin;
        let bottom = wa.y + wa.height as i32 - h - margin;
        let middle = wa.y + (wa.height as i32 - h) / 2;
        let (x, y) = match position {
            SnapPosition::Left => (left, middle),
            SnapPosition::Right => (right, middle),
            SnapPosition::TopLeft => (left, top),
            SnapPosition::TopRight => (right, top),
            SnapPosition::BottomLeft => (left, bottom),
            SnapPosition::BottomRight => (right, bottom),
        };
        let outcome = self.with_motion(|m, t, now| Some(m.slide_to(t, x, y, now)));
        if outcome == Some(Outcome::None) {
            // no slide needed (already there)
        }
    }

    fn snap_monitor(&self, win: &WebviewWindow, display: SnapDisplay) -> Option<Monitor> {
        match display {
            SnapDisplay::Primary => self.primary(),
            SnapDisplay::Current => win.current_monitor().ok().flatten().or_else(|| self.primary()),
            SnapDisplay::Id(id) => self
                .monitors()
                .into_iter()
                .enumerate()
                .find(|(i, m)| display_id(m, *i) == id)
                .map(|(_, m)| m)
                .or_else(|| self.primary()),
        }
    }

    pub fn list_displays(&self) -> Vec<DisplayInfo> {
        let primary = self.primary();
        let mut monitors = self.monitors();
        monitors.sort_by_key(|m| (m.position().x, m.position().y));
        monitors
            .iter()
            .enumerate()
            .map(|(i, m)| DisplayInfo {
                id: display_id(m, i),
                label: display_label(m, i),
                primary: primary.as_ref().is_some_and(|p| same_monitor(p, m)),
                internal: false,
            })
            .collect()
    }
}

fn native_theme(theme: Theme) -> Option<tauri::Theme> {
    match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    }
}

/// Keep the panel off the taskbar. Tauri's skip_taskbar alone is flaky on
/// Windows across hide/show, so also flip WS_EX_TOOLWINDOW there.
fn harden_skip_taskbar(win: &WebviewWindow) {
    let _ = win.set_skip_taskbar(true);
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
        };
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                let style = GetWindowLongPtrW(hwnd.0, GWL_EXSTYLE);
                let style = (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
                SetWindowLongPtrW(hwnd.0, GWL_EXSTYLE, style);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rescue_only_frames_that_are_really_off_screen() {
        let screen = [(Rect { x: 0, y: 0, width: 1280, height: 800 }, 1.0)];
        let on = Rect { x: 12, y: 60, width: 380, height: 680 };
        assert!(!needs_rescue(Some(on), &screen));
        assert!(needs_rescue(Some(Rect { x: 5000, y: 60, width: 380, height: 680 }), &screen));
        // a hidden GTK window reports an empty frame at 0,0: that says nothing
        // about where it will appear, so the restored position must stand
        assert!(!needs_rescue(Some(Rect { x: 0, y: 0, width: 0, height: 0 }), &screen));
        assert!(!needs_rescue(None, &screen));
        // no displays reported: nowhere better to go
        assert!(!needs_rescue(Some(Rect { x: 5000, y: 0, width: 380, height: 680 }), &[]));
    }

    #[test]
    fn fit_into_keeps_frames_on_screen() {
        let wa = Rect { x: 0, y: 0, width: 1000, height: 800 };
        let f = fit_into(Rect { x: 900, y: 700, width: 380, height: 680 }, wa);
        assert_eq!((f.x, f.y), (620, 120));
        let f = fit_into(Rect { x: -50, y: -10, width: 380, height: 680 }, wa);
        assert_eq!((f.x, f.y), (0, 0));
        // too big: top-left wins
        let f = fit_into(Rect { x: 10, y: 10, width: 2000, height: 2000 }, wa);
        assert_eq!((f.x, f.y), (0, 0));
    }
}
