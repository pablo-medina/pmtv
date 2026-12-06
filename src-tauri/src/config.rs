use crate::playlist::http_url;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub const DEFAULT_PLAYLIST: &str = "https://iptv-org.github.io/iptv/index.m3u";
pub const CONFIG_FILE: &str = "pmtv.config.json";

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum LanguagePreference {
    #[default]
    System,
    En,
    Es,
}

/// How the main window arranges the directory and the player. Configurations written before
/// layouts existed keep the classic side-by-side arrangement.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    #[default]
    Classic,
    Streaming,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MediaAction {
    Toggle,
    Next,
    Previous,
    Stop,
    Mute,
    None,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaKeys {
    pub play_pause: MediaAction,
    pub next: MediaAction,
    pub previous: MediaAction,
    pub stop: MediaAction,
}
impl Default for MediaKeys {
    fn default() -> Self {
        Self {
            play_pause: MediaAction::Toggle,
            next: MediaAction::Next,
            previous: MediaAction::Previous,
            stop: MediaAction::Stop,
        }
    }
}

/// Equalizer and loudness normalization. `bands` are ten ISO octave bands from 31 Hz to
/// 16 kHz in dB; `preset` names the frontend preset the bands came from ("custom" otherwise).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioSettings {
    pub normalize: bool,
    pub equalizer: bool,
    pub preset: String,
    pub bands: Vec<f32>,
    pub preamp: f32,
}
impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            normalize: false,
            equalizer: false,
            preset: "flat".into(),
            bands: vec![0.0; 10],
            preamp: 0.0,
        }
    }
}
impl AudioSettings {
    pub fn validate(&self) -> Result<(), String> {
        let gain = |value: &f32| value.is_finite() && (-20.0..=20.0).contains(value);
        if self.bands.len() != 10
            || !self.bands.iter().all(gain)
            || !gain(&self.preamp)
            || self.preset.is_empty()
            || self.preset.len() > 32
            || !self
                .preset
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err("Invalid audio settings".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub language: LanguagePreference,
    pub layout: Layout,
    pub playlist_url: String,
    pub favorites: Vec<String>,
    pub recent: Vec<String>,
    pub volume: f64,
    pub muted: bool,
    pub media_keys: MediaKeys,
    pub audio: AudioSettings,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            language: LanguagePreference::System,
            layout: Layout::Classic,
            playlist_url: DEFAULT_PLAYLIST.into(),
            favorites: vec![],
            recent: vec![],
            volume: 0.8,
            muted: false,
            media_keys: MediaKeys::default(),
            audio: AudioSettings::default(),
        }
    }
}
impl Preferences {
    pub fn validate(&self) -> Result<(), String> {
        http_url(&self.playlist_url)?;
        self.audio.validate()?;
        if !self.volume.is_finite()
            || !(0.0..=1.0).contains(&self.volume)
            || self.favorites.len() > 10000
            || self.recent.len() > 50
            || self
                .favorites
                .iter()
                .chain(&self.recent)
                .any(|id| id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("Invalid preferences".into());
        }
        Ok(())
    }
}

pub fn save(path: &Path, preferences: &Preferences) -> Result<(), String> {
    preferences.validate()?;
    let temporary = path.with_extension("json.tmp");
    let contents = serde_json::to_vec_pretty(preferences).map_err(|e| e.to_string())?;
    fs::write(&temporary, contents).map_err(|e| e.to_string())?;
    fs::rename(&temporary, path).map_err(|e| e.to_string())
}

pub fn load(directory: &Path) -> Result<Preferences, String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let path = directory.join(CONFIG_FILE);
    match fs::read(&path) {
        Ok(bytes) => {
            if let Some(preferences) = parse(&bytes) {
                return Ok(preferences);
            }
            // Preserve malformed user data for repair instead of silently overwriting it.
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            fs::rename(
                &path,
                directory.join(format!("pmtv.config.invalid-{timestamp}.json")),
            )
            .map_err(|e| e.to_string())?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    // Preserve preferences from releases predating the dedicated configuration file.
    let preferences = fs::read(directory.join("preferences.json"))
        .ok()
        .and_then(|bytes| parse(&bytes))
        .unwrap_or_default();
    save(&path, &preferences)?;
    Ok(preferences)
}
fn parse(bytes: &[u8]) -> Option<Preferences> {
    serde_json::from_slice::<Preferences>(bytes)
        .ok()
        .filter(|preferences| preferences.validate().is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn directory() -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "pmtv-config-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }
    #[test]
    fn creates_defaults_on_first_launch_and_preserves_custom_mapping() {
        let directory = directory();
        let mut config = load(&directory).unwrap();
        assert!(directory.join(CONFIG_FILE).is_file());
        config.media_keys.next = MediaAction::Mute;
        config.volume = 0.42;
        save(&directory.join(CONFIG_FILE), &config).unwrap();
        let loaded = load(&directory).unwrap();
        assert_eq!(loaded.volume, 0.42);
        assert_eq!(loaded.media_keys.next, MediaAction::Mute);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn migrates_legacy_preferences_without_losing_user_choices() {
        let directory = directory();
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("preferences.json"),
            br#"{"language":"es","volume":0.3}"#,
        )
        .unwrap();
        let config = load(&directory).unwrap();
        assert_eq!(config.language, LanguagePreference::Es);
        assert_eq!(config.volume, 0.3);
        assert_eq!(config.layout, Layout::Classic);
        assert!(directory.join(CONFIG_FILE).is_file());
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn preserves_invalid_configuration_and_rejects_unknown_actions() {
        let directory = directory();
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join(CONFIG_FILE), "broken user data").unwrap();
        load(&directory).unwrap();
        assert!(fs::read_dir(&directory)
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("pmtv.config.invalid-")));
        assert!(parse(br#"{"mediaKeys":{"next":"execute"}}"#).is_none());
        assert!(parse(br#"{"audio":{"bands":[1,2,3]}}"#).is_none());
        assert!(parse(br#"{"audio":{"preamp":99}}"#).is_none());
        assert!(parse(br#"{"layout":"grid"}"#).is_none());
        assert_eq!(
            parse(br#"{"layout":"streaming"}"#).unwrap().layout,
            Layout::Streaming
        );
        let audio = parse(br#"{"audio":{"equalizer":true,"preset":"voice"}}"#)
            .unwrap()
            .audio;
        assert!(audio.equalizer && !audio.normalize && audio.bands.len() == 10);
        fs::remove_dir_all(directory).unwrap();
    }
}
