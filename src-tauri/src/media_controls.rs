use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, PlatformConfig};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, WebviewWindow};

pub struct Service {
    controls: Mutex<Option<MediaControls>>,
    pub error: Option<String>,
}
impl Service {
    pub fn new(window: &WebviewWindow) -> Self {
        let result = Self::attach(window);
        match result {
            Ok(controls) => Self {
                controls: Mutex::new(Some(controls)),
                error: None,
            },
            Err(error) => Self {
                controls: Mutex::new(None),
                error: Some(error),
            },
        }
    }
    fn attach(window: &WebviewWindow) -> Result<MediaControls, String> {
        #[cfg(windows)]
        let hwnd = Some(window.hwnd().map_err(|e| e.to_string())?.0.cast());
        #[cfg(not(windows))]
        let hwnd = None;
        let mut controls = MediaControls::new(PlatformConfig {
            display_name: "PMTV",
            dbus_name: "pmtv",
            hwnd,
        })
        .map_err(|e| e.to_string())?;
        let app = window.app_handle().clone();
        controls
            .attach(move |event| {
                let key = match event {
                    MediaControlEvent::Play => "play",
                    MediaControlEvent::Pause => "pause",
                    MediaControlEvent::Toggle => "toggle",
                    MediaControlEvent::Next => "next",
                    MediaControlEvent::Previous => "previous",
                    MediaControlEvent::Stop => "stop",
                    _ => return,
                };
                let _ = app.emit("media-key", key);
            })
            .map_err(|e| e.to_string())?;
        controls
            .set_playback(MediaPlayback::Stopped)
            .map_err(|e| e.to_string())?;
        Ok(controls)
    }
}

#[tauri::command]
pub async fn media_update(
    title: String,
    status: String,
    window: WebviewWindow,
    state: State<'_, Service>,
) -> Result<(), String> {
    if title.len() > 1024 || !["playing", "paused", "stopped"].contains(&status.as_str()) {
        return Err("Invalid media control metadata".into());
    }
    if let Some(error) = &state.error {
        return Err(error.clone());
    }
    let (done, wait) = tokio::sync::oneshot::channel();
    let app = window.app_handle().clone();
    window
        .run_on_main_thread(move || {
            let service = app.state::<Service>();
            let result = (|| {
                let mut guard = service.controls.lock().map_err(|e| e.to_string())?;
                if let Some(controls) = guard.as_mut() {
                    controls
                        .set_metadata(MediaMetadata {
                            title: Some(&title),
                            artist: Some("PMTV"),
                            ..MediaMetadata::default()
                        })
                        .map_err(|e| e.to_string())?;
                    controls
                        .set_playback(match status.as_str() {
                            "playing" => MediaPlayback::Playing { progress: None },
                            "paused" => MediaPlayback::Paused { progress: None },
                            _ => MediaPlayback::Stopped,
                        })
                        .map_err(|e| e.to_string())?;
                }
                Ok(())
            })();
            let _ = done.send(result);
        })
        .map_err(|e| e.to_string())?;
    wait.await.map_err(|e| e.to_string())?
}
