// Window motion driven from the backend: drag, the momentum glide after a
// drag, the resize grip, and the eased slide used by snap-to-position.
//
// The view only signals start/end; we track the cursor here and move the
// window, keeping the grabbed point fixed under it like a native drag. (CSS
// app-region dragging can't do just-in-time grab-anywhere and swallows
// clicks; a frameless window has no native resize edges on every platform.)
//
// Pure state machine: time and the window are injected, so `cargo test`
// covers it. panel.rs drives `tick()` from a timer thread while a motion
// runs. Everything is in physical px — cursor, frame and moves alike.

use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

pub trait MotionTarget {
    /// The window frame, or None once the window is gone.
    fn bounds(&self) -> Option<Rect>;
    fn move_to(&self, x: i32, y: i32);
    fn resize_to(&self, width: u32, height: u32);
    /// Global cursor position, or None where the platform can't tell (Wayland).
    fn cursor(&self) -> Option<Point>;
}

pub const TICK_MS: u64 = 8;

// drag release → glide
const VELOCITY_WINDOW_MS: f64 = 120.0; // release velocity comes from the last ~120ms
const MIN_SAMPLE_SPAN_MS: f64 = 20.0;
const MIN_RELEASE_SPEED: f64 = 0.08; // px/ms; a gentle release shouldn't drift
// the glide is a settle, not a throw: take only a fraction of the release
// velocity and cap it, so the window drifts a few dozen px at most
const GLIDE_VELOCITY_SCALE: f64 = 0.5;
const GLIDE_MAX_SPEED: f64 = 0.6;
const GLIDE_FRICTION: f64 = 0.85; // per 16ms
const GLIDE_STOP_SPEED: f64 = 0.02;
const MAX_SAMPLES: usize = 12;

pub const SLIDE_MS: f64 = 320.0;

/// Which edge or corner is being dragged (matches the view's IPC strings).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResizeEdge {
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}

impl ResizeEdge {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "n" => Self::North,
            "s" => Self::South,
            "e" => Self::East,
            "w" => Self::West,
            "ne" => Self::NorthEast,
            "nw" => Self::NorthWest,
            "se" => Self::SouthEast,
            "sw" => Self::SouthWest,
            _ => return None,
        })
    }

    fn grows_east(self) -> bool {
        matches!(self, Self::East | Self::NorthEast | Self::SouthEast)
    }
    fn grows_west(self) -> bool {
        matches!(self, Self::West | Self::NorthWest | Self::SouthWest)
    }
    fn grows_south(self) -> bool {
        matches!(self, Self::South | Self::SouthEast | Self::SouthWest)
    }
    fn grows_north(self) -> bool {
        matches!(self, Self::North | Self::NorthEast | Self::NorthWest)
    }
}

#[derive(Clone, Copy, Debug)]
struct Sample {
    x: f64,
    y: f64,
    t: f64,
}

#[derive(Debug)]
enum Mode {
    Idle,
    Drag { window_start: (i32, i32), cursor_start: Point, samples: VecDeque<Sample> },
    Glide { x: f64, y: f64, vx: f64, vy: f64, last: f64 },
    Resize { frame: Rect, cursor_start: Point, min: (u32, u32), edge: ResizeEdge },
    Slide { from: (i32, i32), to: (i32, i32), started: f64 },
}

/// What a call did to the motion, so the driver knows whether to keep ticking
/// or to persist the frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing changed (no motion, or nothing to do).
    None,
    /// A motion is running — keep ticking.
    Running,
    /// A motion came to rest — time to persist the frame.
    Settled,
}

#[derive(Debug)]
pub struct Motion {
    mode: Mode,
}

impl Default for Motion {
    fn default() -> Self {
        Motion { mode: Mode::Idle }
    }
}

impl Motion {
    pub fn is_active(&self) -> bool {
        !matches!(self.mode, Mode::Idle)
    }

    /// Stop whatever is running (window hidden, closed, or moved by other means).
    pub fn cancel(&mut self) -> Outcome {
        if !self.is_active() {
            return Outcome::None;
        }
        self.mode = Mode::Idle;
        Outcome::Settled
    }

    /// Start following the cursor. None when the cursor can't be read — the
    /// caller then falls back to the platform's own window drag.
    pub fn begin_drag(&mut self, target: &dyn MotionTarget) -> Option<Outcome> {
        let settled = self.cancel();
        let frame = target.bounds()?;
        let cursor_start = target.cursor()?;
        self.mode = Mode::Drag {
            window_start: (frame.x, frame.y),
            cursor_start,
            samples: VecDeque::with_capacity(MAX_SAMPLES),
        };
        Some(if settled == Outcome::Settled { Outcome::Settled } else { Outcome::Running })
    }

    /// Release the drag; a quick flick lets the window glide to a soft stop.
    pub fn end_drag(&mut self, target: &dyn MotionTarget, now: f64) -> Outcome {
        let Mode::Drag { samples, .. } = &self.mode else {
            return Outcome::None;
        };
        let velocity = release_velocity(samples, now);
        let frame = target.bounds();
        match (velocity, frame) {
            (Some((vx, vy)), Some(frame)) => {
                self.mode = Mode::Glide { x: frame.x as f64, y: frame.y as f64, vx, vy, last: now };
                Outcome::Running
            }
            _ => {
                self.mode = Mode::Idle;
                Outcome::Settled
            }
        }
    }

    /// Start resizing from an edge or corner. `min` is in physical px.
    pub fn begin_resize(
        &mut self,
        target: &dyn MotionTarget,
        min: (u32, u32),
        edge: ResizeEdge,
    ) -> Option<Outcome> {
        self.cancel();
        let frame = target.bounds()?;
        let cursor_start = target.cursor()?;
        self.mode = Mode::Resize { frame, cursor_start, min, edge };
        Some(Outcome::Running)
    }

    pub fn end_resize(&mut self) -> Outcome {
        if matches!(self.mode, Mode::Resize { .. }) {
            self.cancel()
        } else {
            Outcome::None
        }
    }

    /// Slide the window to (x, y) over ~320ms with an ease-out curve.
    pub fn slide_to(&mut self, target: &dyn MotionTarget, x: i32, y: i32, now: f64) -> Outcome {
        self.cancel();
        let Some(frame) = target.bounds() else { return Outcome::None };
        if (x - frame.x).abs() < 2 && (y - frame.y).abs() < 2 {
            return Outcome::None;
        }
        self.mode = Mode::Slide { from: (frame.x, frame.y), to: (x, y), started: now };
        Outcome::Running
    }

    /// Advance one step.
    pub fn tick(&mut self, target: &dyn MotionTarget, now: f64) -> Outcome {
        if !self.is_active() {
            return Outcome::None;
        }
        // the window can be destroyed mid-flight
        let Some(frame) = target.bounds() else {
            return self.cancel();
        };
        match &mut self.mode {
            Mode::Idle => Outcome::None,
            Mode::Drag { window_start, cursor_start, samples } => {
                let Some(cursor) = target.cursor() else { return self.cancel() };
                let x = window_start.0 as f64 + (cursor.x - cursor_start.x);
                let y = window_start.1 as f64 + (cursor.y - cursor_start.y);
                move_if_needed(target, frame, x, y);
                samples.push_back(Sample { x, y, t: now });
                if samples.len() > MAX_SAMPLES {
                    samples.pop_front();
                }
                Outcome::Running
            }
            Mode::Glide { x, y, vx, vy, last } => {
                let step = (now - *last).max(0.0);
                *last = now;
                *x += *vx * step;
                *y += *vy * step;
                let decay = GLIDE_FRICTION.powf(step / 16.0);
                *vx *= decay;
                *vy *= decay;
                move_if_needed(target, frame, *x, *y);
                if vx.hypot(*vy) < GLIDE_STOP_SPEED {
                    self.cancel()
                } else {
                    Outcome::Running
                }
            }
            Mode::Resize { frame: start, cursor_start, min, edge } => {
                let Some(cursor) = target.cursor() else { return self.cancel() };
                let dx = cursor.x - cursor_start.x;
                let dy = cursor.y - cursor_start.y;
                let (mut x, mut y) = (start.x as f64, start.y as f64);
                let (mut width, mut height) = (start.width as f64, start.height as f64);
                if edge.grows_east() {
                    width = (start.width as f64 + dx).max(min.0 as f64);
                } else if edge.grows_west() {
                    width = (start.width as f64 - dx).max(min.0 as f64);
                    x = start.x as f64 + start.width as f64 - width;
                }
                if edge.grows_south() {
                    height = (start.height as f64 + dy).max(min.1 as f64);
                } else if edge.grows_north() {
                    height = (start.height as f64 - dy).max(min.1 as f64);
                    y = start.y as f64 + start.height as f64 - height;
                }
                let (nx, ny) = (x.round() as i32, y.round() as i32);
                let (nw, nh) = (width.round() as u32, height.round() as u32);
                if frame.x != nx || frame.y != ny {
                    target.move_to(nx, ny);
                }
                if frame.width != nw || frame.height != nh {
                    target.resize_to(nw, nh);
                }
                Outcome::Running
            }
            Mode::Slide { from, to, started } => {
                let progress = ((now - *started) / SLIDE_MS).clamp(0.0, 1.0);
                let eased = 1.0 - (1.0 - progress).powi(3); // easeOutCubic
                let x = from.0 as f64 + (to.0 - from.0) as f64 * eased;
                let y = from.1 as f64 + (to.1 - from.1) as f64 * eased;
                move_if_needed(target, frame, x, y);
                if progress >= 1.0 {
                    self.cancel()
                } else {
                    Outcome::Running
                }
            }
        }
    }
}

fn move_if_needed(target: &dyn MotionTarget, frame: Rect, x: f64, y: f64) {
    let (nx, ny) = (x.round() as i32, y.round() as i32);
    if frame.x != nx || frame.y != ny {
        target.move_to(nx, ny);
    }
}

/// Glide velocity (px/ms) from the recent drag samples, or None for "just stop".
fn release_velocity(samples: &VecDeque<Sample>, now: f64) -> Option<(f64, f64)> {
    let recent: Vec<&Sample> = samples.iter().filter(|s| now - s.t < VELOCITY_WINDOW_MS).collect();
    if recent.len() < 2 {
        return None;
    }
    let (first, last) = (recent[0], recent[recent.len() - 1]);
    let span = last.t - first.t;
    if span < MIN_SAMPLE_SPAN_MS {
        return None;
    }
    let mut vx = (last.x - first.x) / span;
    let mut vy = (last.y - first.y) / span;
    let mut speed = vx.hypot(vy);
    if speed < MIN_RELEASE_SPEED {
        return None;
    }
    vx *= GLIDE_VELOCITY_SCALE;
    vy *= GLIDE_VELOCITY_SCALE;
    speed *= GLIDE_VELOCITY_SCALE;
    if speed > GLIDE_MAX_SPEED {
        vx *= GLIDE_MAX_SPEED / speed;
        vy *= GLIDE_MAX_SPEED / speed;
    }
    Some((vx, vy))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Fake {
        frame: RefCell<Option<Rect>>,
        cursor: Cell<Option<Point>>,
        moves: Cell<u32>,
    }

    impl Fake {
        fn new() -> Self {
            Fake {
                frame: RefCell::new(Some(Rect { x: 100, y: 100, width: 380, height: 680 })),
                cursor: Cell::new(Some(Point { x: 200.0, y: 200.0 })),
                moves: Cell::new(0),
            }
        }
        fn frame(&self) -> Rect {
            self.frame.borrow().unwrap()
        }
    }

    impl MotionTarget for Fake {
        fn bounds(&self) -> Option<Rect> {
            *self.frame.borrow()
        }
        fn move_to(&self, x: i32, y: i32) {
            self.moves.set(self.moves.get() + 1);
            if let Some(f) = self.frame.borrow_mut().as_mut() {
                f.x = x;
                f.y = y;
            }
        }
        fn resize_to(&self, width: u32, height: u32) {
            if let Some(f) = self.frame.borrow_mut().as_mut() {
                f.width = width;
                f.height = height;
            }
        }
        fn cursor(&self) -> Option<Point> {
            self.cursor.get()
        }
    }

    #[test]
    fn drag_keeps_the_grabbed_point_under_the_cursor() {
        let fake = Fake::new();
        let mut m = Motion::default();
        assert_eq!(m.begin_drag(&fake), Some(Outcome::Running));
        fake.cursor.set(Some(Point { x: 250.0, y: 180.0 }));
        assert_eq!(m.tick(&fake, 0.0), Outcome::Running);
        assert_eq!((fake.frame().x, fake.frame().y), (150, 80));
        // size never changes during a drag
        assert_eq!((fake.frame().width, fake.frame().height), (380, 680));
    }

    #[test]
    fn slow_release_settles_immediately() {
        let fake = Fake::new();
        let mut m = Motion::default();
        m.begin_drag(&fake);
        for i in 0..10 {
            fake.cursor.set(Some(Point { x: 200.0 + i as f64 * 0.1, y: 200.0 }));
            m.tick(&fake, i as f64 * 8.0);
        }
        assert_eq!(m.end_drag(&fake, 80.0), Outcome::Settled);
        assert!(!m.is_active());
    }

    #[test]
    fn a_flick_glides_a_bounded_distance_and_stops() {
        let fake = Fake::new();
        let mut m = Motion::default();
        m.begin_drag(&fake);
        let mut t = 0.0;
        for i in 0..12 {
            fake.cursor.set(Some(Point { x: 200.0 + i as f64 * 16.0, y: 200.0 }));
            m.tick(&fake, t);
            t += 8.0;
        }
        let released_at = fake.frame().x;
        assert_eq!(m.end_drag(&fake, t), Outcome::Running);
        let mut ticks = 0;
        loop {
            t += 8.0;
            ticks += 1;
            if m.tick(&fake, t) == Outcome::Settled {
                break;
            }
            assert!(ticks < 1000, "glide never stopped");
        }
        let drift = fake.frame().x - released_at;
        assert!(drift > 0 && drift < 80, "drift {drift}");
    }

    #[test]
    fn resize_respects_the_minimum() {
        let fake = Fake::new();
        let mut m = Motion::default();
        m.begin_resize(&fake, (280, 360), ResizeEdge::SouthEast);
        fake.cursor.set(Some(Point { x: 260.0, y: 230.0 }));
        m.tick(&fake, 0.0);
        assert_eq!((fake.frame().width, fake.frame().height), (440, 710));
        fake.cursor.set(Some(Point { x: -1000.0, y: -1000.0 }));
        m.tick(&fake, 8.0);
        assert_eq!((fake.frame().width, fake.frame().height), (280, 360));
        assert_eq!((fake.frame().x, fake.frame().y), (100, 100));
        assert_eq!(m.end_resize(), Outcome::Settled);
    }

    #[test]
    fn resize_from_the_west_moves_the_origin() {
        let fake = Fake::new();
        let mut m = Motion::default();
        m.begin_resize(&fake, (280, 360), ResizeEdge::West);
        // drag 40px left → wider by 40, x moves left by 40
        fake.cursor.set(Some(Point { x: 160.0, y: 200.0 }));
        m.tick(&fake, 0.0);
        assert_eq!((fake.frame().x, fake.frame().width), (60, 420));
        assert_eq!((fake.frame().y, fake.frame().height), (100, 680));
        // drag far right → clamps at min width, right edge stays put
        fake.cursor.set(Some(Point { x: 2000.0, y: 200.0 }));
        m.tick(&fake, 8.0);
        assert_eq!(fake.frame().width, 280);
        assert_eq!(fake.frame().x, 100 + 380 - 280);
    }

    #[test]
    fn slide_eases_to_the_target() {
        let fake = Fake::new();
        let mut m = Motion::default();
        assert_eq!(m.slide_to(&fake, 12, 40, 0.0), Outcome::Running);
        m.tick(&fake, 160.0);
        let mid = fake.frame().x;
        assert!(mid < 100 && mid > 12);
        assert_eq!(m.tick(&fake, SLIDE_MS + 1.0), Outcome::Settled);
        assert_eq!((fake.frame().x, fake.frame().y), (12, 40));
        // already there: nothing to do
        assert_eq!(m.slide_to(&fake, 13, 40, 0.0), Outcome::None);
    }

    #[test]
    fn no_cursor_means_no_drag() {
        let fake = Fake::new();
        fake.cursor.set(None);
        let mut m = Motion::default();
        assert_eq!(m.begin_drag(&fake), None);
        assert!(!m.is_active());
    }

    #[test]
    fn a_vanished_window_cancels_the_motion() {
        let fake = Fake::new();
        let mut m = Motion::default();
        m.begin_drag(&fake);
        *fake.frame.borrow_mut() = None;
        assert_eq!(m.tick(&fake, 0.0), Outcome::Settled);
        assert!(!m.is_active());
        assert_eq!(fake.moves.get(), 0);
    }
}
