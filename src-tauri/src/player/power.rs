//! Keeps the display awake and the computer out of idle sleep while video plays.
//!
//! A dedicated thread polls the playback snapshot, so slow platform services
//! (such as D-Bus portals) never delay the libVLC worker. Pausing, stopping or a
//! failed stream releases the request after a short grace period, which avoids
//! flapping during channel changes and brief buffering.

use super::Snapshot;
use std::{
    sync::{Mutex, Weak},
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_secs(1);
const RELEASE_AFTER: Duration = Duration::from_secs(10);
#[cfg(any(target_os = "macos", target_os = "linux"))]
const REASON: &str = "Playing live television";

fn wants_awake(snapshot: &Snapshot) -> bool {
    !snapshot.session_id.is_empty() && matches!(snapshot.status.as_str(), "playing" | "buffering")
}

/// Decides when to hold or release the platform request.
#[derive(Default)]
struct Policy {
    held: bool,
    idle_since: Option<Duration>,
}

impl Policy {
    /// Returns `Some(hold)` when the platform request should change.
    fn update(&mut self, wanted: bool, now: Duration) -> Option<bool> {
        if wanted {
            self.idle_since = None;
            if !self.held {
                self.held = true;
                return Some(true);
            }
            return None;
        }
        if !self.held {
            return None;
        }
        let since = *self.idle_since.get_or_insert(now);
        if now.saturating_sub(since) >= RELEASE_AFTER {
            self.held = false;
            self.idle_since = None;
            return Some(false);
        }
        None
    }
}

/// Starts the keep-awake thread. It ends when the player snapshot is dropped.
pub fn spawn(snapshot: Weak<Mutex<Snapshot>>) {
    let _ = std::thread::Builder::new()
        .name("pmtv-power".into())
        .spawn(move || {
            let clock = Instant::now();
            let mut policy = Policy::default();
            // The Windows inhibitor is a unit struct; the others carry state.
            #[allow(clippy::default_constructed_unit_structs)]
            let mut inhibitor = platform::Inhibitor::default();
            while let Some(shared) = snapshot.upgrade() {
                let wanted = shared.lock().map(|s| wants_awake(&s)).unwrap_or(false);
                drop(shared);
                match policy.update(wanted, clock.elapsed()) {
                    Some(true) => inhibitor.hold(),
                    Some(false) => inhibitor.release(),
                    None => {}
                }
                std::thread::sleep(POLL);
            }
            inhibitor.release();
        });
}

#[cfg(windows)]
mod platform {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };

    // The execution state belongs to the calling thread, which lives as long as the player.
    #[derive(Default)]
    pub struct Inhibitor;

    impl Inhibitor {
        pub fn hold(&mut self) {
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
            }
        }
        pub fn release(&mut self) {
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, c_void, CString};

    type CFStringRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;
    const LEVEL_ON: u32 = 255;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            text: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFRelease(object: *const c_void);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            kind: CFStringRef,
            level: u32,
            name: CFStringRef,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }

    fn string(text: &str) -> Option<CFStringRef> {
        let text = CString::new(text).ok()?;
        let value = unsafe { CFStringCreateWithCString(std::ptr::null(), text.as_ptr(), UTF8) };
        (!value.is_null()).then_some(value)
    }

    // Preventing idle display sleep also prevents idle system sleep.
    #[derive(Default)]
    pub struct Inhibitor {
        assertion: Option<u32>,
    }

    impl Inhibitor {
        pub fn hold(&mut self) {
            if self.assertion.is_some() {
                return;
            }
            let (Some(kind), Some(name)) =
                (string("PreventUserIdleDisplaySleep"), string(super::REASON))
            else {
                return;
            };
            let mut id = 0;
            unsafe {
                if IOPMAssertionCreateWithName(kind, LEVEL_ON, name, &mut id) == 0 {
                    self.assertion = Some(id);
                }
                CFRelease(kind);
                CFRelease(name);
            }
        }
        pub fn release(&mut self) {
            if let Some(id) = self.assertion.take() {
                unsafe {
                    IOPMAssertionRelease(id);
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use dbus::{
        arg::{PropMap, Variant},
        blocking::Connection,
        Path,
    };
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_secs(5);
    // org.freedesktop.portal.Inhibit flags: suspend (4) | idle (8).
    const SUSPEND_AND_IDLE: u32 = 4 | 8;

    enum Held {
        Portal(Path<'static>),
        ScreenSaver(u32),
    }

    // Requests last as long as this session bus connection, so it stays open while held.
    #[derive(Default)]
    pub struct Inhibitor {
        connection: Option<Connection>,
        held: Option<Held>,
    }

    impl Inhibitor {
        pub fn hold(&mut self) {
            if self.held.is_some() {
                return;
            }
            if self.connection.is_none() {
                self.connection = Connection::new_session().ok();
            }
            let Some(connection) = &self.connection else {
                return;
            };
            self.held = portal(connection).or_else(|| screensaver(connection));
        }
        pub fn release(&mut self) {
            let (Some(connection), Some(held)) = (&self.connection, self.held.take()) else {
                return;
            };
            let _: Result<(), _> = match held {
                Held::Portal(handle) => connection
                    .with_proxy("org.freedesktop.portal.Desktop", handle, TIMEOUT)
                    .method_call("org.freedesktop.portal.Request", "Close", ()),
                Held::ScreenSaver(cookie) => connection
                    .with_proxy(
                        "org.freedesktop.ScreenSaver",
                        "/org/freedesktop/ScreenSaver",
                        TIMEOUT,
                    )
                    .method_call("org.freedesktop.ScreenSaver", "UnInhibit", (cookie,)),
            };
        }
    }

    // xdg-desktop-portal works on GNOME, KDE and most Wayland and X11 desktops.
    fn portal(connection: &Connection) -> Option<Held> {
        let mut options = PropMap::new();
        options.insert(
            "reason".into(),
            Variant(Box::new(super::REASON.to_string())),
        );
        let (handle,): (Path<'static>,) = connection
            .with_proxy(
                "org.freedesktop.portal.Desktop",
                "/org/freedesktop/portal/desktop",
                TIMEOUT,
            )
            .method_call(
                "org.freedesktop.portal.Inhibit",
                "Inhibit",
                ("", SUSPEND_AND_IDLE, options),
            )
            .ok()?;
        Some(Held::Portal(handle))
    }

    // Fallback for desktops without the portal Inhibit backend.
    fn screensaver(connection: &Connection) -> Option<Held> {
        let (cookie,): (u32,) = connection
            .with_proxy(
                "org.freedesktop.ScreenSaver",
                "/org/freedesktop/ScreenSaver",
                TIMEOUT,
            )
            .method_call(
                "org.freedesktop.ScreenSaver",
                "Inhibit",
                ("PMTV", super::REASON),
            )
            .ok()?;
        Some(Held::ScreenSaver(cookie))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(seconds: u64) -> Duration {
        Duration::from_secs(seconds)
    }

    #[test]
    fn keeps_awake_only_for_an_active_playing_session() {
        let mut snapshot = Snapshot {
            session_id: "current".into(),
            status: "playing".into(),
            ..Snapshot::default()
        };
        assert!(wants_awake(&snapshot));
        snapshot.status = "buffering".into();
        assert!(wants_awake(&snapshot));
        for status in ["paused", "connecting", "reconnecting", "error", "idle"] {
            snapshot.status = status.into();
            assert!(!wants_awake(&snapshot), "{status}");
        }
        snapshot.status = "playing".into();
        snapshot.session_id.clear();
        assert!(!wants_awake(&snapshot));
    }

    #[test]
    fn holds_immediately_and_releases_after_a_grace_period() {
        let mut policy = Policy::default();
        assert_eq!(policy.update(false, at(0)), None);
        assert_eq!(policy.update(true, at(1)), Some(true));
        assert_eq!(policy.update(true, at(2)), None);
        // A channel change shorter than the grace period keeps the request.
        assert_eq!(policy.update(false, at(3)), None);
        assert_eq!(policy.update(true, at(8)), None);
        assert_eq!(policy.update(false, at(9)), None);
        assert_eq!(policy.update(false, at(18)), None);
        assert_eq!(policy.update(false, at(19)), Some(false));
        assert_eq!(policy.update(false, at(40)), None);
    }
}
