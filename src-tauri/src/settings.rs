// Settings model + validation — the Rust twin of src/shared/settings.ts.
//
// settings.json arrives from places we don't control (a hand-edited file, an
// older build, the view), so every field is checked against its type and
// falls back to the default. Unknown keys are dropped. The JSON shape must
// match `OxideSettings` in src/shared/types.ts exactly; the parity test below
// and tests/shared.test.ts both check tests/fixtures/default-settings.json.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Design-baseline panel size (logical px). Applied on every launch.
pub const DEFAULT_WINDOW: (f64, f64) = (380.0, 680.0);
/// Floor for the resize grip and for fitting DEFAULT_WINDOW to a small display.
pub const MIN_WINDOW: (f64, f64) = (280.0, 360.0);
/// Allowed range for shortcuts.doubleShiftWindowMs.
pub const TAP_WINDOW_MS: (u32, u32) = (150, 10_000);
// far longer than any real accelerator; keeps junk out of the shortcut parser
const MAX_ACCELERATOR_LENGTH: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DoubleTapKey {
    Shift,
    Ctrl,
    Alt,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SnapPosition {
    Left,
    Right,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    System,
    Light,
    Dark,
}

/// Which display the snap shortcut targets: "primary", "current", or a display id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapDisplay {
    Primary,
    Current,
    Id(i64),
}

impl Serialize for SnapDisplay {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            SnapDisplay::Primary => s.serialize_str("primary"),
            SnapDisplay::Current => s.serialize_str("current"),
            SnapDisplay::Id(id) => s.serialize_i64(*id),
        }
    }
}

/// Panel frame in logical px. x/y are absent until the window has been placed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct WindowFrame {
    #[serde(serialize_with = "js_number")]
    pub width: f64,
    #[serde(serialize_with = "js_number")]
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "js_opt_number")]
    pub x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "js_opt_number")]
    pub y: Option<f64>,
}

/// Whole numbers are written as integers (380, not 380.0), like JSON.stringify.
fn js_number<S: serde::Serializer>(n: &f64, s: S) -> Result<S::Ok, S::Error> {
    if n.fract() == 0.0 && n.abs() < 9.0e15 {
        s.serialize_i64(*n as i64)
    } else {
        s.serialize_f64(*n)
    }
}

fn js_opt_number<S: serde::Serializer>(n: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match n {
        Some(n) => js_number(n, s),
        None => s.serialize_none(),
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcuts {
    pub toggle_panel: String,
    pub capture_clipboard: String,
    pub double_shift_capture: bool,
    pub double_shift_window_ms: u32,
    pub double_tap_key: DoubleTapKey,
    pub snap_window: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub shortcuts: Shortcuts,
    pub snap_position: SnapPosition,
    pub snap_display: SnapDisplay,
    pub sounds: bool,
    pub dedupe_captures: bool,
    pub always_on_top: bool,
    pub theme: Theme,
    pub expand_on_capture: bool,
    pub launch_at_login: bool,
    pub window: WindowFrame,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            shortcuts: Shortcuts {
                toggle_panel: "CommandOrControl+Shift+Space".into(),
                capture_clipboard: "CommandOrControl+Shift+C".into(),
                double_shift_capture: true,
                double_shift_window_ms: 400,
                double_tap_key: DoubleTapKey::Shift,
                snap_window: "CommandOrControl+Shift+M".into(),
            },
            snap_position: SnapPosition::Left,
            snap_display: SnapDisplay::Primary,
            sounds: true,
            dedupe_captures: true,
            always_on_top: true,
            theme: Theme::System,
            expand_on_capture: false,
            launch_at_login: false,
            window: WindowFrame {
                width: DEFAULT_WINDOW.0,
                height: DEFAULT_WINDOW.1,
                x: None,
                y: None,
            },
        }
    }
}

fn bool_or(value: Option<&Value>, fallback: bool) -> bool {
    value.and_then(Value::as_bool).unwrap_or(fallback)
}

/// An enum given as a string, or the fallback.
fn one_of<T: for<'de> Deserialize<'de>>(value: Option<&Value>, fallback: T) -> T {
    match value {
        Some(v @ Value::String(_)) => serde_json::from_value(v.clone()).unwrap_or(fallback),
        _ => fallback,
    }
}

/// An empty accelerator is valid: it means "no shortcut".
fn accelerator(value: Option<&Value>, fallback: &str) -> String {
    match value.and_then(Value::as_str) {
        Some(s) if s.chars().count() <= MAX_ACCELERATOR_LENGTH => s.to_string(),
        _ => fallback.to_string(),
    }
}

fn finite(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn tap_window(value: Option<&Value>, fallback: u32) -> u32 {
    match finite(value) {
        Some(n) => n.round().clamp(TAP_WINDOW_MS.0 as f64, TAP_WINDOW_MS.1 as f64) as u32,
        None => fallback,
    }
}

fn snap_display(value: Option<&Value>) -> SnapDisplay {
    match value {
        Some(Value::String(s)) if s == "primary" => SnapDisplay::Primary,
        Some(Value::String(s)) if s == "current" => SnapDisplay::Current,
        Some(Value::Number(n)) => match n.as_i64() {
            Some(id) => SnapDisplay::Id(id),
            // integral floats (e.g. 2.0) still count as an id
            None => match n.as_f64() {
                Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => SnapDisplay::Id(f as i64),
                _ => SnapDisplay::Primary,
            },
        },
        _ => SnapDisplay::Primary,
    }
}

fn window_frame(value: Option<&Value>) -> WindowFrame {
    let fallback = Settings::default().window;
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    let (Some(width), Some(height)) = (finite(obj.get("width")), finite(obj.get("height"))) else {
        return fallback;
    };
    let mut frame = WindowFrame { width, height, x: None, y: None };
    if let (Some(x), Some(y)) = (finite(obj.get("x")), finite(obj.get("y"))) {
        frame.x = Some(x);
        frame.y = Some(y);
    }
    frame
}

/// Merge a settings blob over the defaults. Always returns a fresh value.
pub fn merge_settings(raw: &Value) -> Settings {
    let empty = Map::new();
    let src = raw.as_object().unwrap_or(&empty);
    let sc = src.get("shortcuts").and_then(Value::as_object).unwrap_or(&empty);
    let d = Settings::default();
    Settings {
        shortcuts: Shortcuts {
            toggle_panel: accelerator(sc.get("togglePanel"), &d.shortcuts.toggle_panel),
            capture_clipboard: accelerator(sc.get("captureClipboard"), &d.shortcuts.capture_clipboard),
            double_shift_capture: bool_or(sc.get("doubleShiftCapture"), d.shortcuts.double_shift_capture),
            double_shift_window_ms: tap_window(
                sc.get("doubleShiftWindowMs"),
                d.shortcuts.double_shift_window_ms,
            ),
            double_tap_key: one_of(sc.get("doubleTapKey"), d.shortcuts.double_tap_key),
            snap_window: accelerator(sc.get("snapWindow"), &d.shortcuts.snap_window),
        },
        snap_position: one_of(src.get("snapPosition"), d.snap_position),
        snap_display: snap_display(src.get("snapDisplay")),
        sounds: bool_or(src.get("sounds"), d.sounds),
        dedupe_captures: bool_or(src.get("dedupeCaptures"), d.dedupe_captures),
        always_on_top: bool_or(src.get("alwaysOnTop"), d.always_on_top),
        theme: one_of(src.get("theme"), d.theme),
        expand_on_capture: bool_or(src.get("expandOnCapture"), d.expand_on_capture),
        launch_at_login: bool_or(src.get("launchAtLogin"), d.launch_at_login),
        window: window_frame(src.get("window")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_match_the_shared_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/default-settings.json"
        ))
        .unwrap();
        assert_eq!(serde_json::to_value(Settings::default()).unwrap(), fixture);
        // and merging the fixture is the identity
        assert_eq!(merge_settings(&fixture), Settings::default());
    }

    #[test]
    fn junk_falls_back_to_defaults() {
        assert_eq!(merge_settings(&Value::Null), Settings::default());
        assert_eq!(merge_settings(&json!([1, 2])), Settings::default());
        assert_eq!(merge_settings(&json!("nope")), Settings::default());
    }

    #[test]
    fn fields_are_validated_one_by_one() {
        let s = merge_settings(&json!({
            "shortcuts": {
                "togglePanel": "",
                "captureClipboard": 5,
                "doubleShiftWindowMs": 99999,
                "doubleTapKey": "meta",
                "snapWindow": "x".repeat(65)
            },
            "snapPosition": "top-right",
            "snapDisplay": 7,
            "sounds": "yes",
            "theme": "dark",
            "alwaysOnTop": false,
            "unknown": 1
        }));
        assert_eq!(s.shortcuts.toggle_panel, "");
        assert_eq!(s.shortcuts.capture_clipboard, "CommandOrControl+Shift+C");
        assert_eq!(s.shortcuts.double_shift_window_ms, 10_000);
        assert_eq!(s.shortcuts.double_tap_key, DoubleTapKey::Shift);
        assert_eq!(s.shortcuts.snap_window, "CommandOrControl+Shift+M");
        assert_eq!(s.snap_position, SnapPosition::TopRight);
        assert_eq!(s.snap_display, SnapDisplay::Id(7));
        assert!(s.sounds);
        assert_eq!(s.theme, Theme::Dark);
        assert!(!s.always_on_top);
        let out = serde_json::to_value(&s).unwrap();
        assert!(out.get("unknown").is_none());
    }

    #[test]
    fn tap_window_is_clamped_and_rounded() {
        let s = merge_settings(&json!({ "shortcuts": { "doubleShiftWindowMs": 10.4 } }));
        assert_eq!(s.shortcuts.double_shift_window_ms, 150);
        let s = merge_settings(&json!({ "shortcuts": { "doubleShiftWindowMs": 512.6 } }));
        assert_eq!(s.shortcuts.double_shift_window_ms, 513);
    }

    #[test]
    fn window_frame_needs_a_size_and_keeps_position_only_in_pairs() {
        let s = merge_settings(&json!({ "window": { "width": 400, "height": 500, "x": 10 } }));
        assert_eq!(s.window, WindowFrame { width: 400.0, height: 500.0, x: None, y: None });
        let s = merge_settings(&json!({ "window": { "width": 400, "height": 500, "x": 10, "y": -20 } }));
        assert_eq!(s.window.x, Some(10.0));
        assert_eq!(s.window.y, Some(-20.0));
        let s = merge_settings(&json!({ "window": { "width": "wide", "height": 500 } }));
        assert_eq!(s.window, Settings::default().window);
    }

    #[test]
    fn snap_display_accepts_keywords_and_integers_only() {
        assert_eq!(snap_display(Some(&json!("current"))), SnapDisplay::Current);
        assert_eq!(snap_display(Some(&json!(3.0))), SnapDisplay::Id(3));
        assert_eq!(snap_display(Some(&json!(3.5))), SnapDisplay::Primary);
        assert_eq!(snap_display(Some(&json!("left"))), SnapDisplay::Primary);
    }
}
