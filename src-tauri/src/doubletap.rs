// Double-tap global capture: tap the capture key twice and the
// current selection in any app becomes a note.
//
// Windows: a low-level keyboard hook (WH_KEYBOARD_LL) on its own thread
// watches for two clean taps of the key, then simulates Ctrl+C and checks
// GetClipboardSequenceNumber() so a capture only fires when a selection was
// actually copied. (The Electron builds ran this as a hidden PowerShell/C#
// child process; here it is native, in-process and starts instantly.)
//
// Other platforms: not available — the setting is shown as Windows-only.

use crate::settings::DoubleTapKey;

/// Tap-sequence detector, platform independent so it is unit-tested.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug)]
pub struct TapDetector {
    tap_ms: u64,
    last_up: Option<u64>,
    other_key_used: bool,
    last_trigger: Option<u64>,
}

/// A trigger is ignored when it follows the previous one this closely.
#[cfg_attr(not(windows), allow(dead_code))]
const RETRIGGER_GUARD_MS: u64 = 500;

#[cfg_attr(not(windows), allow(dead_code))]
impl TapDetector {
    pub fn new(tap_ms: u32) -> Self {
        TapDetector { tap_ms: tap_ms as u64, last_up: None, other_key_used: false, last_trigger: None }
    }

    /// Any key other than the tap key went down: the sequence is broken
    /// (the tap key was used as a modifier, or the user is typing).
    pub fn other_key_down(&mut self) {
        self.other_key_used = true;
        self.last_up = None;
    }

    /// The tap key was released at `now` (ms). True when that completes a double tap.
    pub fn tap_key_up(&mut self, now: u64) -> bool {
        let mut fire = false;
        if self.other_key_used {
            self.last_up = None;
        } else if self.last_up.is_some_and(|prev| now.saturating_sub(prev) < self.tap_ms) {
            self.last_up = None;
            if self.last_trigger.map_or(true, |t| now.saturating_sub(t) > RETRIGGER_GUARD_MS) {
                self.last_trigger = Some(now);
                fire = true;
            }
        } else {
            self.last_up = Some(now);
        }
        self.other_key_used = false;
        fire
    }
}

pub use imp::DoubleTap;

#[cfg(windows)]
mod imp {
    use super::{DoubleTapKey, TapDetector};
    use std::cell::RefCell;
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, KBDLLHOOKSTRUCT,
        LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    const VK_CONTROL: u16 = 0x11;
    const VK_C: u16 = 0x43;

    struct HookState {
        detector: TapDetector,
        vk: (u32, u32),
        clock: Instant,
        on_capture: Arc<dyn Fn() + Send + Sync>,
    }

    thread_local! {
        // the LL hook runs on the thread that installed it, inside its message loop
        static STATE: RefCell<Option<HookState>> = const { RefCell::new(None) };
    }

    pub struct DoubleTap {
        thread_id: u32,
        config: (u32, DoubleTapKey),
    }

    fn vk_pair(key: DoubleTapKey) -> (u32, u32) {
        match key {
            DoubleTapKey::Shift => (0xA0, 0xA1), // VK_LSHIFT, VK_RSHIFT
            DoubleTapKey::Ctrl => (0xA2, 0xA3),  // VK_LCONTROL, VK_RCONTROL
            DoubleTapKey::Alt => (0xA4, 0xA5),   // VK_LMENU, VK_RMENU
        }
    }

    unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let info = &*(lparam as *const KBDLLHOOKSTRUCT);
            // our own simulated Ctrl+C (and other injected input) is not the user typing
            if info.flags & LLKHF_INJECTED == 0 {
                let msg = wparam as u32;
                STATE.with(|state| {
                    let mut state = state.borrow_mut();
                    let Some(s) = state.as_mut() else { return };
                    let is_tap_key = info.vkCode == s.vk.0 || info.vkCode == s.vk.1;
                    if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) && !is_tap_key {
                        s.detector.other_key_down();
                    } else if (msg == WM_KEYUP || msg == WM_SYSKEYUP) && is_tap_key {
                        let now = s.clock.elapsed().as_millis() as u64;
                        if s.detector.tap_key_up(now) {
                            // never block inside a low-level hook: capture elsewhere
                            let on_capture = s.on_capture.clone();
                            std::thread::spawn(move || copy_selection_then(on_capture));
                        }
                    }
                });
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    fn key_input(vk: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 },
            },
        }
    }

    /// Simulate Ctrl+C in the foreground app; report only if the clipboard changed.
    fn copy_selection_then(on_capture: Arc<dyn Fn() + Send + Sync>) {
        unsafe {
            let before = GetClipboardSequenceNumber();
            let inputs = [
                key_input(VK_CONTROL, false),
                key_input(VK_C, false),
                key_input(VK_C, true),
                key_input(VK_CONTROL, true),
            ];
            SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32);
            // wait for the clipboard to actually change (up to ~600ms)
            for _ in 0..30 {
                std::thread::sleep(Duration::from_millis(20));
                if GetClipboardSequenceNumber() != before {
                    on_capture();
                    return;
                }
            }
        }
    }

    impl DoubleTap {
        pub fn start(tap_ms: u32, key: DoubleTapKey, on_capture: impl Fn() + Send + Sync + 'static) -> Option<Self> {
            let (tx, rx) = std::sync::mpsc::channel::<Option<u32>>();
            let on_capture: Arc<dyn Fn() + Send + Sync> = Arc::new(on_capture);
            std::thread::Builder::new()
                .name("oxide-doubletap".into())
                .spawn(move || unsafe {
                    STATE.with(|state| {
                        *state.borrow_mut() = Some(HookState {
                            detector: TapDetector::new(tap_ms),
                            vk: vk_pair(key),
                            clock: Instant::now(),
                            on_capture,
                        });
                    });
                    let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), GetModuleHandleW(std::ptr::null()), 0);
                    if hook.is_null() {
                        eprintln!("[oxide:doubletap] could not install the keyboard hook");
                        let _ = tx.send(None);
                        return;
                    }
                    let _ = tx.send(Some(GetCurrentThreadId()));
                    let mut msg: MSG = std::mem::zeroed();
                    while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
                    UnhookWindowsHookEx(hook);
                    STATE.with(|state| state.borrow_mut().take());
                })
                .ok()?;
            let thread_id = rx.recv_timeout(Duration::from_secs(3)).ok().flatten()?;
            eprintln!("[oxide:doubletap] ready ({key:?} x2 within {tap_ms}ms)");
            Some(DoubleTap { thread_id, config: (tap_ms, key) })
        }

        pub fn config(&self) -> (u32, DoubleTapKey) {
            self.config
        }

        pub fn stop(self) {
            unsafe {
                PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::DoubleTapKey;

    /// Double-tap capture needs a system keyboard hook; only Windows has one here.
    pub struct DoubleTap {
        config: (u32, DoubleTapKey),
    }

    impl DoubleTap {
        pub fn start(_tap_ms: u32, _key: DoubleTapKey, _on_capture: impl Fn() + Send + Sync + 'static) -> Option<Self> {
            None
        }

        pub fn config(&self) -> (u32, DoubleTapKey) {
            self.config
        }

        pub fn stop(self) {}
    }
}

/// Whether this build can do double-tap capture at all.
pub const SUPPORTED: bool = cfg!(windows);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_quick_taps_fire_once() {
        let mut d = TapDetector::new(400);
        assert!(!d.tap_key_up(1000));
        assert!(d.tap_key_up(1200));
        // a third tap right after doesn't start a new pair that fires immediately
        assert!(!d.tap_key_up(1300));
    }

    #[test]
    fn slow_taps_do_not_fire() {
        let mut d = TapDetector::new(400);
        assert!(!d.tap_key_up(1000));
        assert!(!d.tap_key_up(1500));
        assert!(d.tap_key_up(1700));
    }

    #[test]
    fn using_the_key_as_a_modifier_breaks_the_sequence() {
        let mut d = TapDetector::new(400);
        assert!(!d.tap_key_up(1000));
        d.other_key_down(); // Shift+A
        assert!(!d.tap_key_up(1100));
        assert!(!d.tap_key_up(1200)); // first clean tap again
        assert!(d.tap_key_up(1300));
    }

    #[test]
    fn retriggers_are_guarded() {
        let mut d = TapDetector::new(400);
        d.tap_key_up(0);
        assert!(d.tap_key_up(100));
        d.tap_key_up(200);
        assert!(!d.tap_key_up(300)); // within 500ms of the last trigger
        d.tap_key_up(1000);
        assert!(d.tap_key_up(1100));
    }
}
