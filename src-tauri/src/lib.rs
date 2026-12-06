mod config;
mod epg;
#[cfg(desktop)]
mod media_controls;
#[cfg(desktop)]
mod player;
mod playlist;
#[cfg(desktop)]
mod window_ui;

use config::Preferences;
use playlist::{curate_directory, http_url, parse_playlist, Channel};
use serde::Serialize;
use std::{path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_http::reqwest;

const MAX_PLAYLIST_BYTES: usize = 16 * 1024 * 1024;

struct AppState {
    client: reqwest::Client,
    guide: epg::Service,
    preferences: Mutex<Preferences>,
    path: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    system_locale: String,
    preferences: Preferences,
    config_path: String,
    media_controls_error: Option<String>,
}

#[tauri::command]
fn bootstrap(app: AppHandle, state: State<'_, AppState>) -> Result<Bootstrap, String> {
    #[cfg(desktop)]
    let media_controls_error = app
        .try_state::<media_controls::Service>()
        .and_then(|media| media.error.clone());
    #[cfg(mobile)]
    let media_controls_error = {
        let _ = app;
        None
    };
    Ok(Bootstrap {
        system_locale: sys_locale::get_locale().unwrap_or_else(|| "en".into()),
        preferences: state.preferences.lock().map_err(|e| e.to_string())?.clone(),
        config_path: state.path.to_string_lossy().into_owned(),
        media_controls_error,
    })
}

#[tauri::command]
fn save_preferences(preferences: Preferences, state: State<'_, AppState>) -> Result<(), String> {
    preferences.validate()?;
    let mut current = state.preferences.lock().map_err(|e| e.to_string())?;
    config::save(&state.path, &preferences)?;
    *current = preferences;
    Ok(())
}

#[tauri::command]
async fn load_playlist(url: String, state: State<'_, AppState>) -> Result<Vec<Channel>, String> {
    let default_directory = url == config::DEFAULT_PLAYLIST;
    let url = http_url(&url)?;
    let mut response = state
        .client
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let base = response.url().clone();
    http_url(base.as_str())?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_PLAYLIST_BYTES as u64)
    {
        return Err("The playlist exceeds the 16 MiB limit".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_PLAYLIST_BYTES {
            return Err("The playlist exceeds the 16 MiB limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let text =
        String::from_utf8(bytes).map_err(|_| "The playlist must use UTF-8 encoding".to_string())?;
    let channels = parse_playlist(&text, &base)?;
    state.guide.set_header_guides(epg::header_guides(&text));
    Ok(if default_directory {
        curate_directory(channels, &base)
    } else {
        channels
    })
}

/// The current and upcoming programmes of a channel, or nothing when no guide matches it.
#[tauri::command]
async fn epg_lookup(
    tvg_id: Option<String>,
    url: String,
    state: State<'_, AppState>,
) -> Result<Option<epg::Listing>, String> {
    http_url(&url)?;
    Ok(state
        .guide
        .lookup(&state.client, tvg_id.as_deref(), &url)
        .await)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            let path = directory.join(config::CONFIG_FILE);
            let preferences = config::load(&directory).map_err(std::io::Error::other)?;
            let client = reqwest::Client::builder()
                .user_agent("PMTV/0.1.0")
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(60))
                .redirect(reqwest::redirect::Policy::limited(8))
                .build()?;
            let guide =
                epg::Service::new(app.path().app_cache_dir().ok().map(|dir| dir.join("epg")));
            app.manage(AppState {
                client,
                guide,
                preferences: Mutex::new(preferences),
                path,
            });
            #[cfg(desktop)]
            desktop::setup(app)?;
            Ok(())
        });
    #[cfg(desktop)]
    let builder = desktop::configure(builder);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        bootstrap,
        save_preferences,
        load_playlist,
        epg_lookup
    ]);
    builder
        .run(tauri::generate_context!())
        .expect("Failed to run PMTV");
}

/// Native playback, the overlay window and system media controls.
#[cfg(desktop)]
mod desktop {
    use super::*;

    pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
        let window = app
            .get_webview_window("main")
            .ok_or("The main window is missing")?;
        app.manage(player::Service::new(&window, app.path().resource_dir()?));
        app.manage(media_controls::Service::new(&window));
        app.manage(player::osd::Service::new(&window)?);
        Ok(())
    }

    pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
        builder
            .on_window_event(|window, event| {
                if window.label() == player::osd::LABEL {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if let Some(main) = window.get_webview_window("main") {
                            let _ = main.close();
                        }
                    }
                }
                if window.label() == "main" {
                    if matches!(
                        event,
                        tauri::WindowEvent::Moved(_)
                            | tauri::WindowEvent::Resized(_)
                            | tauri::WindowEvent::ScaleFactorChanged { .. }
                    ) {
                        if let (Some(osd), Some(main)) = (
                            window.try_state::<player::osd::Service>(),
                            window.get_webview_window("main"),
                        ) {
                            let _ = osd.place(&main, None);
                        }
                    }
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if let Some(osd) = window.try_state::<player::osd::Service>() {
                            osd.destroy();
                        }
                        if let (Some(player), Some(webview)) = (
                            window.try_state::<player::Service>(),
                            window.get_webview_window("main"),
                        ) {
                            player.shutdown(webview);
                        } else {
                            let _ = window.destroy();
                        }
                    }
                }
            })
            .invoke_handler(tauri::generate_handler![
                bootstrap,
                window_ui::window_system_menu,
                save_preferences,
                load_playlist,
                epg_lookup,
                player::player_status,
                player::player_play,
                player::player_pause,
                player::player_volume,
                player::player_audio,
                player::player_stop,
                player::player_reconnect,
                player::player_cursor,
                player::player_surface,
                player::player_fullscreen,
                player::player_diagnose,
                player::osd::player_osd_update,
                player::osd::player_osd_ready,
                player::osd::player_osd_action,
                media_controls::media_update
            ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use config::{LanguagePreference, DEFAULT_PLAYLIST};

    #[test]
    fn restores_missing_preferences_with_english_fallback_policy() {
        let preferences: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(preferences.language, LanguagePreference::System);
        assert_eq!(preferences.playlist_url, DEFAULT_PLAYLIST);
        assert!(preferences.validate().is_ok());
    }

    #[test]
    fn rejects_invalid_preference_values() {
        let preferences = Preferences {
            volume: 2.0,
            ..Preferences::default()
        };
        assert!(preferences.validate().is_err());
        let preferences = Preferences {
            recent: vec!["invalid".into()],
            ..Preferences::default()
        };
        assert!(preferences.validate().is_err());
        assert!(serde_json::from_str::<Preferences>(r#"{"language":"fr"}"#).is_err());
    }
}
