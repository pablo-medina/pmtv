use super::surface::Bounds;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const LABEL: &str = "player-osd";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    session_id: String,
    channel_name: String,
    #[serde(default)]
    programme: String,
    language: String,
    /// The main window's layout, so the controls use the same stylesheet.
    #[serde(default = "classic_layout")]
    layout: String,
    volume: f64,
    muted: bool,
    fullscreen: bool,
    paused: bool,
    playing: bool,
    buffering: bool,
    width: u32,
    height: u32,
}

fn classic_layout() -> String {
    "classic".into()
}

impl View {
    fn validate(&self) -> Result<(), String> {
        if self.session_id.is_empty()
            || self.session_id.len() > 100
            || self.channel_name.len() > 2048
            || self.programme.len() > 2048
            || !matches!(self.language.as_str(), "en" | "es")
            || !matches!(self.layout.as_str(), "classic" | "streaming")
            || !self.volume.is_finite()
            || !(0.0..=1.0).contains(&self.volume)
        {
            return Err("Invalid player overlay state".into());
        }
        Ok(())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionKind {
    Toggle,
    Previous,
    Next,
    Volume,
    Fullscreen,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    session_id: String,
    kind: ActionKind,
    volume: Option<f64>,
    muted: Option<bool>,
    fullscreen: Option<bool>,
}

impl Action {
    fn validate(&self, current: Option<&View>) -> Result<bool, String> {
        if matches!(self.kind, ActionKind::Volume)
            && (self
                .volume
                .is_none_or(|value| !value.is_finite() || !(0.0..=1.0).contains(&value))
                || self.muted.is_none())
            || matches!(self.kind, ActionKind::Fullscreen) && self.fullscreen.is_none()
        {
            return Err("Invalid player overlay action".into());
        }
        Ok(current.is_some_and(|view| view.session_id == self.session_id))
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Packet {
    revision: u64,
    view: Option<View>,
}

#[derive(Default)]
struct Layout {
    bounds: Bounds,
    ready: bool,
    rect: Option<(i32, i32, u32, u32)>,
    visible: bool,
}

pub struct Service {
    window: WebviewWindow,
    packet: Mutex<Packet>,
    layout: Mutex<Layout>,
    // Linux: the OSD webview lives inside the main window above the video surface.
    #[cfg(target_os = "linux")]
    embedded: Option<super::surface::Surface>,
}

impl Service {
    pub fn new(main: &WebviewWindow) -> tauri::Result<Self> {
        let window = WebviewWindowBuilder::new(
            main.app_handle(),
            LABEL,
            WebviewUrl::App("index.html#player-osd".into()),
        )
        .title("PMTV")
        .parent(main)?
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .inner_size(1.0, 1.0)
        .build()?;
        #[cfg(target_os = "linux")]
        let embedded = main
            .try_state::<super::Service>()
            .and_then(|player| player.surface)
            .filter(|surface| super::surface::adopt_overlay(*surface, &window).is_ok());
        Ok(Self {
            window,
            packet: Mutex::new(Packet::default()),
            layout: Mutex::new(Layout::default()),
            #[cfg(target_os = "linux")]
            embedded,
        })
    }

    // All geometry and visibility changes run on the platform UI thread.
    pub fn place(&self, main: &WebviewWindow, bounds: Option<Bounds>) -> Result<(), String> {
        let mut layout = self.layout.lock().map_err(|e| e.to_string())?;
        if let Some(bounds) = bounds {
            layout.bounds = bounds;
        }
        let bounds = layout.bounds;
        let show = layout.ready
            && bounds.visible
            && bounds.width >= 1.0
            && bounds.height >= 1.0
            && main.is_visible().unwrap_or(false)
            && !main.is_minimized().unwrap_or(true);
        #[cfg(target_os = "linux")]
        if let Some(surface) = self.embedded {
            let rect = (
                bounds.x.round() as i32,
                bounds.y.round() as i32,
                bounds.width.round() as u32,
                bounds.height.round() as u32,
            );
            if layout.visible != show || (show && layout.rect != Some(rect)) {
                super::surface::place_overlay(surface, bounds, show, main);
                layout.rect = show.then_some(rect);
                layout.visible = show;
            }
            return Ok(());
        }
        if show {
            let origin = main.inner_position().map_err(|e| e.to_string())?;
            let rect = (
                origin.x + bounds.x.round() as i32,
                origin.y + bounds.y.round() as i32,
                bounds.width.round() as u32,
                bounds.height.round() as u32,
            );
            if layout.rect != Some(rect) {
                self.window
                    .set_position(PhysicalPosition::new(rect.0, rect.1))
                    .map_err(|e| e.to_string())?;
                self.window
                    .set_size(PhysicalSize::new(rect.2, rect.3))
                    .map_err(|e| e.to_string())?;
                layout.rect = Some(rect);
            }
        }
        if layout.visible != show {
            if show {
                self.window.show()
            } else {
                self.window.hide()
            }
            .map_err(|e| e.to_string())?;
            layout.visible = show;
        }
        Ok(())
    }

    pub fn destroy(&self) {
        let _ = self.window.destroy();
    }
}

#[tauri::command]
pub fn player_osd_update(
    view: View,
    window: WebviewWindow,
    state: State<'_, Service>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the player can update its overlay".into());
    }
    view.validate()?;
    let mut packet = state.packet.lock().map_err(|e| e.to_string())?;
    packet.revision += 1;
    packet.view = Some(view);
    state
        .window
        .emit("player-osd-state", &*packet)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_osd_ready(
    window: WebviewWindow,
    state: State<'_, Service>,
) -> Result<Packet, String> {
    if window.label() != LABEL {
        return Err("Only the overlay can announce readiness".into());
    }
    state.layout.lock().map_err(|e| e.to_string())?.ready = true;
    let app = window.app_handle().clone();
    window
        .run_on_main_thread(move || {
            if let Some(main) = app.get_webview_window("main") {
                let _ = app.state::<Service>().place(&main, None);
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(state.packet.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn player_osd_action(
    action: Action,
    window: WebviewWindow,
    state: State<'_, Service>,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Only the overlay can relay control actions".into());
    }
    if action.validate(
        state
            .packet
            .lock()
            .map_err(|e| e.to_string())?
            .view
            .as_ref(),
    )? {
        window
            .emit_to("main", "player-osd-action", action)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn view() -> View {
        View {
            session_id: "current".into(),
            channel_name: "Channel".into(),
            programme: String::new(),
            language: "en".into(),
            layout: classic_layout(),
            volume: 0.8,
            muted: false,
            fullscreen: true,
            paused: false,
            playing: true,
            buffering: false,
            width: 1920,
            height: 1080,
        }
    }
    #[test]
    fn overlay_controls_ignore_a_previous_playback_session() {
        let mut action = Action {
            session_id: "previous".into(),
            kind: ActionKind::Toggle,
            volume: None,
            muted: None,
            fullscreen: None,
        };
        assert!(!action.validate(Some(&view())).unwrap());
        action.session_id = "current".into();
        assert!(action.validate(Some(&view())).unwrap());
        assert!(!action.validate(None).unwrap());
    }
    #[test]
    fn validates_overlay_language_volume_and_actions() {
        let mut state = view();
        assert!(state.validate().is_ok());
        state.volume = f64::NAN;
        assert!(state.validate().is_err());
        state.volume = 0.8;
        state.language = "unknown".into();
        assert!(state.validate().is_err());
        state.language = "es".into();
        state.layout = "grid".into();
        assert!(state.validate().is_err());
        let mut action = Action {
            session_id: "current".into(),
            kind: ActionKind::Volume,
            volume: Some(2.0),
            muted: Some(false),
            fullscreen: None,
        };
        assert!(action.validate(Some(&view())).is_err());
        action.volume = Some(0.5);
        assert!(action.validate(Some(&view())).unwrap());
        action.kind = ActionKind::Fullscreen;
        assert!(action.validate(Some(&view())).is_err());
    }
}
