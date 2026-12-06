mod diagnostics;
#[cfg(target_os = "linux")]
mod frames;
pub mod osd;
mod power;
mod probe;
mod recovery;
mod surface;
mod vlc;

pub use diagnostics::Diagnostic;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Manager, State, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub session_id: String,
    pub status: String,
    pub engine: String,
    pub version: Option<String>,
    pub time_ms: i64,
    pub width: u32,
    pub height: u32,
    pub error: Option<Diagnostic>,
    pub has_video: bool,
    pub reconnect_attempt: u32,
    pub retry_in_ms: u64,
    /// The runtime can apply the equalizer and loudness normalization.
    pub audio_effects: bool,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            session_id: String::new(),
            status: "idle".into(),
            engine: "libvlc".into(),
            version: None,
            time_ms: 0,
            width: 0,
            height: 0,
            error: None,
            has_video: false,
            reconnect_attempt: 0,
            retry_in_ms: 0,
            audio_effects: false,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRequest {
    pub session_id: String,
    pub url: String,
    pub user_agent: Option<String>,
    pub referer: Option<String>,
    pub volume: f64,
    pub muted: bool,
}

impl PlayRequest {
    fn validate(&self) -> Result<(), String> {
        crate::playlist::http_url(&self.url)?;
        if self.session_id.is_empty()
            || self.session_id.len() > 100
            || !self.volume.is_finite()
            || !(0.0..=1.0).contains(&self.volume)
        {
            return Err("Invalid native playback request".into());
        }
        if self
            .user_agent
            .iter()
            .chain(self.referer.iter())
            .any(|header| header.len() > 2048 || header.contains(['\r', '\n', '\0']))
        {
            return Err("Invalid stream request headers".into());
        }
        if let Some(referer) = &self.referer {
            crate::playlist::http_url(referer)?;
        }
        Ok(())
    }
}

enum Command {
    Play(PlayRequest),
    Pause(String, bool),
    Volume(String, f64, bool),
    Stop(String),
    Reconnect(String),
    Audio(vlc::AudioEffects),
    Shutdown(oneshot::Sender<()>),
}

pub struct Service {
    tx: mpsc::Sender<Command>,
    snapshot: Arc<Mutex<Snapshot>>,
    surface: Option<surface::Surface>,
    closing: AtomicBool,
}

impl Service {
    pub fn new(window: &WebviewWindow, resource_dir: PathBuf) -> Self {
        let surface = surface::create(window);
        let (tx, rx) = mpsc::channel();
        let snapshot = Arc::new(Mutex::new(Snapshot::default()));
        let shared = snapshot.clone();
        power::spawn(Arc::downgrade(&snapshot));
        let directories = runtime_directories(resource_dir);
        let handle = surface.as_ref().ok().copied();
        std::thread::Builder::new()
            .name("pmtv-libvlc".into())
            .spawn(move || {
                let engine = surface.and_then(|surface| {
                    vlc::Engine::load(&directories, surface::drawable(surface))
                });
                worker(rx, shared, engine);
            })
            .expect("Failed to start native playback worker");
        Self {
            tx,
            snapshot,
            surface: handle,
            closing: AtomicBool::new(false),
        }
    }
    pub fn shutdown(&self, window: WebviewWindow) {
        if self.closing.swap(true, Ordering::AcqRel) {
            return;
        }
        let (tx, rx) = oneshot::channel();
        let _ = self.tx.send(Command::Shutdown(tx));
        let surface = self.surface;
        tauri::async_runtime::spawn(async move {
            let _ = rx.await;
            let destroy_window = window.clone();
            let _ = window.run_on_main_thread(move || {
                if let Some(surface) = surface {
                    surface::destroy(surface);
                }
                let _ = destroy_window.destroy();
            });
        });
    }
}

fn runtime_directories(resource_dir: PathBuf) -> Vec<PathBuf> {
    let mut paths = vec![];
    if let Some(path) = std::env::var_os("PMTV_LIBVLC_DIR") {
        paths.push(path.into());
    }
    paths.push(resource_dir.join("vlc-runtime"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(directory) = exe.parent() {
            paths.push(directory.join("vlc-runtime"));
        }
    }
    if cfg!(debug_assertions) {
        paths.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("vlc-runtime"));
    }
    paths
}

fn open_attempt(
    engine: &mut vlc::Engine,
    request: &PlayRequest,
    snapshot: &mut Snapshot,
    monitor: &mut recovery::Monitor,
    now: Duration,
) {
    monitor.opened(now);
    snapshot.has_video = false;
    snapshot.width = 0;
    snapshot.height = 0;
    snapshot.error = None;
    snapshot.status = if monitor.attempts > 0 && monitor.played {
        "reconnecting"
    } else {
        "connecting"
    }
    .into();
    if let Err(error) = engine.play(
        &request.url,
        request.user_agent.as_deref(),
        request.referer.as_deref(),
        request.volume,
        request.muted,
    ) {
        schedule_recovery(engine, monitor, snapshot, now, error, false);
    }
}

fn schedule_recovery(
    engine: &mut vlc::Engine,
    monitor: &mut recovery::Monitor,
    snapshot: &mut Snapshot,
    now: Duration,
    error: Diagnostic,
    timed_out: bool,
) {
    // Stop a failed attempt before retrying so old audio cannot continue underneath the UI.
    engine.stop();
    snapshot.has_video = false;
    snapshot.error = Some(error);
    // A selection that never played stops with its diagnostic; the user can retry it.
    snapshot.status = match (monitor.failed(now, timed_out), monitor.played) {
        (false, _) => "error",
        (true, true) => "reconnecting",
        (true, false) => "connecting",
    }
    .into();
}

fn worker(
    rx: mpsc::Receiver<Command>,
    shared: Arc<Mutex<Snapshot>>,
    engine: Result<vlc::Engine, Diagnostic>,
) {
    let (mut engine, startup_error) = match engine {
        Ok(engine) => (Some(engine), None),
        Err(error) => (None, Some(error)),
    };
    let mut snapshot = Snapshot {
        version: engine.as_ref().map(|engine| engine.version.clone()),
        audio_effects: engine
            .as_ref()
            .is_some_and(|engine| engine.audio_effects_supported()),
        error: startup_error.clone(),
        ..Snapshot::default()
    };
    if startup_error.is_some() {
        snapshot.status = "error".into();
    }
    let clock = Instant::now();
    let mut active: Option<PlayRequest> = None;
    let mut monitor = recovery::Monitor::new(Duration::ZERO);
    loop {
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(Command::Shutdown(reply)) => {
                drop(engine);
                let _ = reply.send(());
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Ok(Command::Play(request)) => {
                snapshot.session_id = request.session_id.clone();
                snapshot.status = "connecting".into();
                snapshot.error = None;
                snapshot.time_ms = 0;
                snapshot.width = 0;
                snapshot.height = 0;
                snapshot.has_video = false;
                snapshot.reconnect_attempt = 0;
                snapshot.retry_in_ms = 0;
                if let Ok(mut current) = shared.lock() {
                    *current = snapshot.clone();
                }
                monitor = recovery::Monitor::new(clock.elapsed());
                if let Some(engine) = engine.as_mut() {
                    open_attempt(
                        engine,
                        &request,
                        &mut snapshot,
                        &mut monitor,
                        clock.elapsed(),
                    );
                } else {
                    snapshot.status = "error".into();
                    snapshot.error = startup_error.clone();
                }
                active = Some(request);
            }
            Ok(Command::Pause(session, paused)) if session == snapshot.session_id => {
                monitor.set_paused(paused, clock.elapsed());
                if monitor.retry_at.is_none() {
                    if let Some(engine) = &engine {
                        engine.set_pause(paused);
                    }
                }
            }
            Ok(Command::Volume(session, volume, muted)) if session == snapshot.session_id => {
                if let Some(request) = active.as_mut() {
                    request.volume = volume;
                    request.muted = muted;
                }
                if let Some(engine) = &engine {
                    engine.set_volume(volume, muted);
                }
            }
            Ok(Command::Stop(session)) if session == snapshot.session_id => {
                if let Some(engine) = engine.as_mut() {
                    engine.stop();
                }
                snapshot.session_id.clear();
                snapshot.status = "idle".into();
                snapshot.error = None;
                snapshot.has_video = false;
                snapshot.width = 0;
                snapshot.height = 0;
                snapshot.retry_in_ms = 0;
                active = None;
            }
            Ok(Command::Audio(effects)) => {
                if let Some(engine) = engine.as_mut() {
                    engine.set_audio(&effects);
                }
            }
            Ok(Command::Reconnect(session))
                if session == snapshot.session_id && !monitor.paused =>
            {
                monitor.retry_at = Some(clock.elapsed());
            }
            _ => {}
        }
        if !snapshot.session_id.is_empty() && snapshot.status != "error" {
            if let (Some(engine), Some(request)) = (engine.as_mut(), active.as_ref()) {
                let sample = engine.sample();
                let now = clock.elapsed();
                snapshot.time_ms = sample.time;
                if sample.width > 0 && sample.height > 0 {
                    snapshot.width = sample.width;
                    snapshot.height = sample.height;
                }
                match monitor.tick(sample, now) {
                    recovery::Decision::Status(status) => {
                        snapshot.status = status.into();
                        snapshot.has_video = monitor.has_video && monitor.retry_at.is_none();
                        if status == "playing" {
                            snapshot.error = None;
                        }
                    }
                    recovery::Decision::Recover => {
                        let mut error = engine.diagnostic();
                        let timed_out = !matches!(sample.state, 6 | 7);
                        if error.kind == "playback" && timed_out {
                            error.kind = "timeout".into();
                            error.message = if monitor.played {
                                "Playback output stopped advancing"
                            } else {
                                "The stream did not start"
                            }
                            .into();
                        }
                        schedule_recovery(
                            engine,
                            &mut monitor,
                            &mut snapshot,
                            now,
                            error,
                            timed_out,
                        );
                    }
                    recovery::Decision::Reopen => {
                        open_attempt(engine, request, &mut snapshot, &mut monitor, now);
                    }
                }
                snapshot.reconnect_attempt = monitor.attempts;
                snapshot.retry_in_ms = monitor
                    .retry_at
                    .map(|deadline| deadline.saturating_sub(now).as_millis() as u64)
                    .unwrap_or(0);
            }
        }
        if let Ok(mut current) = shared.lock() {
            *current = snapshot.clone();
        }
    }
}

#[tauri::command]
pub fn player_status(state: State<'_, Service>) -> Result<Snapshot, String> {
    Ok(state.snapshot.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn player_play(request: PlayRequest, state: State<'_, Service>) -> Result<(), String> {
    request.validate()?;
    state
        .tx
        .send(Command::Play(request))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_pause(
    session_id: String,
    paused: bool,
    state: State<'_, Service>,
) -> Result<(), String> {
    state
        .tx
        .send(Command::Pause(session_id, paused))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_volume(
    session_id: String,
    volume: f64,
    muted: bool,
    state: State<'_, Service>,
) -> Result<(), String> {
    if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
        return Err("Invalid volume".into());
    }
    state
        .tx
        .send(Command::Volume(session_id, volume, muted))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_audio(
    settings: crate::config::AudioSettings,
    state: State<'_, Service>,
) -> Result<(), String> {
    settings.validate()?;
    let mut bands = [0.0; 10];
    bands.copy_from_slice(&settings.bands);
    let effects = vlc::AudioEffects {
        equalizer: settings.equalizer.then_some((bands, settings.preamp)),
        normalize: settings.normalize,
    };
    state
        .tx
        .send(Command::Audio(effects))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_stop(session_id: String, state: State<'_, Service>) -> Result<(), String> {
    state
        .tx
        .send(Command::Stop(session_id))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_reconnect(session_id: String, state: State<'_, Service>) -> Result<(), String> {
    state
        .tx
        .send(Command::Reconnect(session_id))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_cursor(window: WebviewWindow) -> Result<(f64, f64), String> {
    let position = window.cursor_position().map_err(|e| e.to_string())?;
    Ok((position.x, position.y))
}

#[tauri::command]
pub fn player_surface(
    bounds: surface::Bounds,
    window: WebviewWindow,
    state: State<'_, Service>,
) -> Result<(), String> {
    bounds.validate()?;
    if let Some(surface) = state.surface {
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                surface::update(surface, bounds, &owner);
                if let Some(osd) = owner.try_state::<osd::Service>() {
                    let _ = osd.place(&owner, Some(bounds));
                }
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Windows keeps `WS_MAXIMIZE` on a full-screen window, and tao clamps the client area of an
/// undecorated maximized window to the monitor work area. Full screen from the maximized
/// startup window therefore left the taskbar strip uncovered at the bottom.
#[cfg(windows)]
static RESTORE_MAXIMIZED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub async fn player_fullscreen(fullscreen: bool, window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    if fullscreen
        && !window.is_fullscreen().map_err(|e| e.to_string())?
        && window.is_maximized().map_err(|e| e.to_string())?
    {
        // Window operations run in order on the UI thread, so tao saves the restored
        // placement before it sizes the window to the monitor.
        window.unmaximize().map_err(|e| e.to_string())?;
        RESTORE_MAXIMIZED.store(true, Ordering::SeqCst);
    }
    window
        .set_fullscreen(fullscreen)
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if !fullscreen && RESTORE_MAXIMIZED.swap(false, Ordering::SeqCst) {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn player_diagnose(
    request: PlayRequest,
    state: State<'_, crate::AppState>,
) -> Result<Option<Diagnostic>, String> {
    request.validate()?;
    Ok(probe::diagnose(&state.client, &request).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_media_urls_volume_and_header_options() {
        let mut request = PlayRequest {
            session_id: "test".into(),
            url: "https://example.com/live.m3u8".into(),
            user_agent: None,
            referer: None,
            volume: 0.8,
            muted: true,
        };
        assert!(request.validate().is_ok());
        request.user_agent = Some("Agent\r\nInjected: true".into());
        assert!(request.validate().is_err());
        request.user_agent = None;
        request.url = "file:///private/file".into();
        assert!(request.validate().is_err());
    }
    #[test]
    fn ignores_controls_for_a_stale_playback_session() {
        let (tx, rx) = mpsc::channel();
        let shared = Arc::new(Mutex::new(Snapshot::default()));
        let copy = shared.clone();
        let thread = std::thread::spawn(move || {
            worker(
                rx,
                copy,
                Err(Diagnostic::new("runtime", "Test runtime absent")),
            )
        });
        tx.send(Command::Play(PlayRequest {
            session_id: "new".into(),
            url: "https://example.com".into(),
            user_agent: None,
            referer: None,
            volume: 0.5,
            muted: true,
        }))
        .unwrap();
        tx.send(Command::Stop("old".into())).unwrap();
        let (done, wait) = oneshot::channel();
        tx.send(Command::Shutdown(done)).unwrap();
        let _ = wait.blocking_recv();
        thread.join().unwrap();
        assert_eq!(shared.lock().unwrap().session_id, "new");
    }
}
