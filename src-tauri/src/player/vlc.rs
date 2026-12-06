use super::diagnostics::{Diagnostic, LogBuffer};
use super::recovery::Sample;
use libloading::Library;
use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::{Path, PathBuf},
};

type Handle = *mut c_void;

/// Where libVLC sends video: a native window handle, or the Linux frame store.
#[cfg(not(target_os = "linux"))]
pub type Drawable = usize;
#[cfg(target_os = "linux")]
pub type Drawable = std::sync::Arc<super::frames::Store>;

// libvlc_media_stats_t from the libVLC 3 public ABI (15 fields, 60 bytes).
#[repr(C)]
#[derive(Default)]
struct MediaStats {
    read_bytes: c_int,
    input_bitrate: f32,
    demux_read_bytes: c_int,
    demux_bitrate: f32,
    demux_corrupted: c_int,
    demux_discontinuity: c_int,
    decoded_video: c_int,
    decoded_audio: c_int,
    displayed_pictures: c_int,
    lost_pictures: c_int,
    played_audio_buffers: c_int,
    lost_audio_buffers: c_int,
    sent_packets: c_int,
    sent_bytes: c_int,
    send_bitrate: f32,
}

// Leading fields of libvlc_media_track_t and libvlc_video_track_t (libVLC 3 ABI).
#[cfg(target_os = "linux")]
#[repr(C)]
struct MediaTrack {
    codec: u32,
    original_fourcc: u32,
    id: c_int,
    kind: c_int,
    profile: c_int,
    level: c_int,
    video: *const VideoTrack,
}

#[cfg(target_os = "linux")]
#[repr(C)]
struct VideoTrack {
    height: u32,
    width: u32,
    sar_num: u32,
    sar_den: u32,
}

#[cfg(target_os = "linux")]
type LockCallback = unsafe extern "C" fn(*mut c_void, *mut *mut c_void) -> *mut c_void;
#[cfg(target_os = "linux")]
type UnlockCallback = unsafe extern "C" fn(*mut c_void, *mut c_void, *const *mut c_void);
#[cfg(target_os = "linux")]
type DisplayCallback = unsafe extern "C" fn(*mut c_void, *mut c_void);
#[cfg(target_os = "linux")]
type FormatCallback = unsafe extern "C" fn(
    *mut *mut c_void,
    *mut c_char,
    *mut c_uint,
    *mut c_uint,
    *mut c_uint,
    *mut c_uint,
) -> c_uint;
#[cfg(target_os = "linux")]
type CleanupCallback = unsafe extern "C" fn(*mut c_void);
#[cfg(target_os = "linux")]
use std::ffi::c_uint;

pub struct Api {
    _library: Library,
    new: unsafe extern "C" fn(c_int, *const *const c_char) -> Handle,
    release: unsafe extern "C" fn(Handle),
    version: unsafe extern "C" fn() -> *const c_char,
    user_agent: unsafe extern "C" fn(Handle, *const c_char, *const c_char),
    log_set: unsafe extern "C" fn(Handle, *const c_void, Handle),
    log_unset: unsafe extern "C" fn(Handle),
    media_new: unsafe extern "C" fn(Handle, *const c_char) -> Handle,
    media_release: unsafe extern "C" fn(Handle),
    media_option: unsafe extern "C" fn(Handle, *const c_char),
    media_stats: unsafe extern "C" fn(Handle, *mut MediaStats) -> c_int,
    player_new: unsafe extern "C" fn(Handle) -> Handle,
    player_release: unsafe extern "C" fn(Handle),
    set_media: unsafe extern "C" fn(Handle, Handle),
    play: unsafe extern "C" fn(Handle) -> c_int,
    pause: unsafe extern "C" fn(Handle, c_int),
    stop: unsafe extern "C" fn(Handle),
    state: unsafe extern "C" fn(Handle) -> c_int,
    time: unsafe extern "C" fn(Handle) -> i64,
    volume: unsafe extern "C" fn(Handle, c_int) -> c_int,
    mute: unsafe extern "C" fn(Handle, c_int),
    video_size: unsafe extern "C" fn(Handle, u32, *mut u32, *mut u32) -> c_int,
    video_input: unsafe extern "C" fn(Handle, c_int),
    key_input: unsafe extern "C" fn(Handle, c_int),
    #[cfg(windows)]
    drawable: unsafe extern "C" fn(Handle, Handle),
    #[cfg(target_os = "macos")]
    drawable: unsafe extern "C" fn(Handle, Handle),
    #[cfg(target_os = "linux")]
    video_callbacks: unsafe extern "C" fn(
        Handle,
        Option<LockCallback>,
        Option<UnlockCallback>,
        Option<DisplayCallback>,
        *mut c_void,
    ),
    #[cfg(target_os = "linux")]
    video_format_callbacks:
        unsafe extern "C" fn(Handle, Option<FormatCallback>, Option<CleanupCallback>),
    #[cfg(target_os = "linux")]
    video_track: unsafe extern "C" fn(Handle) -> c_int,
    #[cfg(target_os = "linux")]
    tracks_get: unsafe extern "C" fn(Handle, *mut *mut *mut MediaTrack) -> c_uint,
    #[cfg(target_os = "linux")]
    tracks_release: unsafe extern "C" fn(*mut *mut MediaTrack, c_uint),
}

extern "C" {
    fn pmtv_vlc_log_bridge();
}

impl Api {
    unsafe fn load(path: &Path) -> Result<Self, String> {
        #[cfg(windows)]
        let library: Library =
            libloading::os::windows::Library::load_with_flags(path, 0x00000100 | 0x00001000)
                .map_err(|e| e.to_string())?
                .into();
        #[cfg(not(windows))]
        let library = Library::new(path).map_err(|e| e.to_string())?;
        macro_rules! symbol {
            ($name:literal) => {
                *library
                    .get(concat!($name, "\0").as_bytes())
                    .map_err(|e| e.to_string())?
            };
        }
        Ok(Self {
            new: symbol!("libvlc_new"),
            release: symbol!("libvlc_release"),
            version: symbol!("libvlc_get_version"),
            user_agent: symbol!("libvlc_set_user_agent"),
            log_set: symbol!("libvlc_log_set"),
            log_unset: symbol!("libvlc_log_unset"),
            media_new: symbol!("libvlc_media_new_location"),
            media_release: symbol!("libvlc_media_release"),
            media_option: symbol!("libvlc_media_add_option"),
            media_stats: symbol!("libvlc_media_get_stats"),
            player_new: symbol!("libvlc_media_player_new"),
            player_release: symbol!("libvlc_media_player_release"),
            set_media: symbol!("libvlc_media_player_set_media"),
            play: symbol!("libvlc_media_player_play"),
            pause: symbol!("libvlc_media_player_set_pause"),
            stop: symbol!("libvlc_media_player_stop"),
            state: symbol!("libvlc_media_player_get_state"),
            time: symbol!("libvlc_media_player_get_time"),
            volume: symbol!("libvlc_audio_set_volume"),
            mute: symbol!("libvlc_audio_set_mute"),
            video_size: symbol!("libvlc_video_get_size"),
            video_input: symbol!("libvlc_video_set_mouse_input"),
            key_input: symbol!("libvlc_video_set_key_input"),
            #[cfg(windows)]
            drawable: symbol!("libvlc_media_player_set_hwnd"),
            #[cfg(target_os = "macos")]
            drawable: symbol!("libvlc_media_player_set_nsobject"),
            #[cfg(target_os = "linux")]
            video_callbacks: symbol!("libvlc_video_set_callbacks"),
            #[cfg(target_os = "linux")]
            video_format_callbacks: symbol!("libvlc_video_set_format_callbacks"),
            #[cfg(target_os = "linux")]
            video_track: symbol!("libvlc_video_get_track"),
            #[cfg(target_os = "linux")]
            tracks_get: symbol!("libvlc_media_tracks_get"),
            #[cfg(target_os = "linux")]
            tracks_release: symbol!("libvlc_media_tracks_release"),
            _library: library,
        })
    }
}

/// The few libvlccore functions PMTV uses for audio processing. libVLC 3 exposes only the
/// equalizer publicly and replaces the whole filter chain with it, so PMTV sets the player's
/// "audio-filter" chain and filter parameters itself, exactly as libvlc_media_player_set_equalizer
/// does internally: on the player for future audio outputs, and on the live output.
struct Core {
    _library: Library,
    var_create: unsafe extern "C" fn(Handle, *const c_char, c_int) -> c_int,
    var_type: unsafe extern "C" fn(Handle, *const c_char) -> c_int,
    var_set: unsafe extern "C" fn(Handle, *const c_char, c_int, Value) -> c_int,
    list_children: unsafe extern "C" fn(Handle) -> *mut List,
    list_release: unsafe extern "C" fn(*mut List),
}

// vlc_value_t and vlc_list_t from the libVLC 3 ABI.
#[repr(C)]
#[derive(Clone, Copy)]
union Value {
    integer: i64,
    boolean: bool,
    float: f32,
    string: *const c_char,
    address: *mut c_void,
}
#[repr(C)]
struct List {
    kind: c_int,
    count: c_int,
    values: *mut Value,
}
const VAR_BOOL: c_int = 0x20;
const VAR_STRING: c_int = 0x40;
const VAR_FLOAT: c_int = 0x50;

impl Core {
    unsafe fn load(path: &Path) -> Result<Self, String> {
        let library = Library::new(path).map_err(|e| e.to_string())?;
        macro_rules! symbol {
            ($name:literal) => {
                *library
                    .get(concat!($name, "\0").as_bytes())
                    .map_err(|e| e.to_string())?
            };
        }
        Ok(Self {
            var_create: symbol!("var_Create"),
            var_type: symbol!("var_Type"),
            var_set: symbol!("var_SetChecked"),
            list_children: symbol!("vlc_list_children"),
            list_release: symbol!("vlc_list_release"),
            _library: library,
        })
    }
    unsafe fn set(&self, object: Handle, name: &CStr, kind: c_int, value: Value) {
        if (self.var_type)(object, name.as_ptr()) == 0 {
            (self.var_create)(object, name.as_ptr(), kind);
        }
        (self.var_set)(object, name.as_ptr(), kind, value);
    }
}

/// Equalizer and loudness settings for libVLC's "equalizer" and "compressor" filters.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AudioEffects {
    /// Ten ISO bands from 31 Hz to 16 kHz, in dB (-20 to 20), or None when disabled.
    pub equalizer: Option<([f32; 10], f32)>,
    pub normalize: bool,
}

// Loudness leveling with libVLC 3's compressor, measured on recorded channels (see
// docs/architecture.md): an RMS detector with a fast attack holds every channel near the
// lowest threshold libVLC allows, and the makeup gain brings the result to about -20 LUFS
// while leaving room for peaks. On eight channels from -29 to -16 LUFS the spread fell to
// about 4 LU, with peaks below -4 dBFS.
const COMPRESSOR: [(&CStr, f32); 7] = [
    (c"compressor-rms-peak", 0.0),
    (c"compressor-attack", 5.0),
    (c"compressor-release", 600.0),
    (c"compressor-threshold", -30.0),
    (c"compressor-ratio", 8.0),
    (c"compressor-knee", 8.0),
    (c"compressor-makeup-gain", 10.0),
];

pub struct Engine {
    api: Api,
    instance: Handle,
    player: Handle,
    media: Handle,
    core: Option<Core>,
    filters: String,
    logs: Box<LogBuffer>,
    #[cfg(target_os = "linux")]
    frames: std::sync::Arc<super::frames::Store>,
    pub version: String,
}

impl Engine {
    // All Engine access is confined to one worker. On Windows and macOS libVLC renders into
    // the native surface; on Linux it decodes into `frames`, which the GTK surface paints.
    pub fn load(directories: &[PathBuf], drawable: Drawable) -> Result<Self, Diagnostic> {
        #[cfg(windows)]
        let name = "libvlc.dll";
        #[cfg(target_os = "linux")]
        let name = "libvlc.so.5";
        #[cfg(target_os = "macos")]
        let name = "libvlc.dylib";
        let candidates: Vec<PathBuf> = directories
            .iter()
            .flat_map(|directory| [directory.join(name), directory.join("lib").join(name)])
            .chain({
                #[cfg(target_os = "linux")]
                {
                    Some(PathBuf::from(name))
                }
                #[cfg(not(target_os = "linux"))]
                {
                    None
                }
            })
            .collect();
        let mut failures = vec![];
        for path in candidates {
            match unsafe { Api::load(&path) } {
                Ok(api) => {
                    // libvlccore sits next to libvlc; without it only audio effects are lost.
                    let core_name = if cfg!(windows) {
                        "libvlccore.dll"
                    } else if cfg!(target_os = "macos") {
                        "libvlccore.dylib"
                    } else {
                        "libvlccore.so.9"
                    };
                    let core = [path.with_file_name(core_name), PathBuf::from(core_name)]
                        .iter()
                        .find_map(|candidate| unsafe { Core::load(candidate).ok() });
                    return unsafe { Self::create(api, core, drawable) };
                }
                Err(error) => failures.push(format!("{}: {error}", path.display())),
            }
        }
        let mut error = Diagnostic::new("runtime", "The bundled libVLC runtime could not be loaded. Run npm run native:prepare before building PMTV");
        error.details = failures;
        Err(error)
    }

    unsafe fn create(api: Api, core: Option<Core>, drawable: Drawable) -> Result<Self, Diagnostic> {
        let version = CStr::from_ptr((api.version)())
            .to_string_lossy()
            .into_owned();
        if !version.starts_with("3.") {
            return Err(Diagnostic::new(
                "runtime",
                format!("Unsupported libVLC version: {version}. PMTV requires libVLC 3.x"),
            ));
        }
        let arguments = [
            "--ignore-config",
            "--no-video-title-show",
            "--no-snapshot-preview",
            "--no-osd",
            "--stats",
            "--no-media-library",
            "--network-caching=2000",
            "--http-reconnect",
        ];
        let strings: Vec<CString> = arguments
            .iter()
            .map(|arg| CString::new(*arg).unwrap())
            .collect();
        let pointers: Vec<_> = strings.iter().map(|arg| arg.as_ptr()).collect();
        let instance = (api.new)(pointers.len() as c_int, pointers.as_ptr());
        if instance.is_null() {
            return Err(Diagnostic::new("runtime", "libVLC initialization failed"));
        }
        (api.user_agent)(instance, c"PMTV".as_ptr(), c"PMTV/0.1.0".as_ptr());
        let mut logs = Box::new(LogBuffer::new());
        (api.log_set)(
            instance,
            pmtv_vlc_log_bridge as *const c_void,
            (&mut *logs as *mut LogBuffer).cast(),
        );
        let player = (api.player_new)(instance);
        if player.is_null() {
            (api.log_unset)(instance);
            (api.release)(instance);
            return Err(Diagnostic::new(
                "runtime",
                "libVLC could not create the media player",
            ));
        }
        #[cfg(any(windows, target_os = "macos"))]
        (api.drawable)(player, drawable as Handle);
        #[cfg(target_os = "linux")]
        {
            use super::frames;
            let opaque = std::sync::Arc::as_ptr(&drawable) as *mut c_void;
            (api.video_callbacks)(
                player,
                Some(frames::lock),
                Some(frames::unlock),
                Some(frames::display),
                opaque,
            );
            (api.video_format_callbacks)(player, Some(frames::setup), Some(frames::cleanup));
        }
        (api.video_input)(player, 0);
        (api.key_input)(player, 0);
        Ok(Self {
            api,
            instance,
            player,
            media: std::ptr::null_mut(),
            core,
            filters: String::new(),
            logs,
            #[cfg(target_os = "linux")]
            frames: drawable,
            version,
        })
    }

    pub fn play(
        &mut self,
        url: &str,
        user_agent: Option<&str>,
        referer: Option<&str>,
        volume: f64,
        muted: bool,
    ) -> Result<(), Diagnostic> {
        self.stop();
        self.logs.clear();
        let location = CString::new(url)
            .map_err(|_| Diagnostic::new("format", "The stream URL contains a null byte"))?;
        unsafe {
            let media = (self.api.media_new)(self.instance, location.as_ptr());
            if media.is_null() {
                return Err(Diagnostic::new("format", "libVLC rejected the stream URL"));
            }
            for option in [
                user_agent.map(|value| format!(":http-user-agent={value}")),
                referer.map(|value| format!(":http-referrer={value}")),
            ]
            .into_iter()
            .flatten()
            {
                if let Ok(value) = CString::new(option) {
                    (self.api.media_option)(media, value.as_ptr());
                }
            }
            (self.api.set_media)(self.player, media);
            self.media = media;
            self.set_volume(volume, muted);
            if (self.api.play)(self.player) < 0 {
                return Err(self.logs.diagnostic());
            }
        }
        Ok(())
    }
    pub fn stop(&mut self) {
        unsafe {
            (self.api.stop)(self.player);
            (self.api.set_media)(self.player, std::ptr::null_mut());
            if !self.media.is_null() {
                (self.api.media_release)(self.media);
                self.media = std::ptr::null_mut();
            }
        }
    }
    pub fn set_pause(&self, paused: bool) {
        unsafe {
            (self.api.pause)(self.player, i32::from(paused));
        }
    }
    pub fn set_volume(&self, volume: f64, muted: bool) {
        unsafe {
            (self.api.volume)(self.player, (volume * 100.0).round() as c_int);
            (self.api.mute)(self.player, i32::from(muted));
        }
    }
    /// Whether equalizer and normalization can be applied with this libVLC runtime.
    pub fn audio_effects_supported(&self) -> bool {
        self.core.is_some()
    }
    /// Applies equalizer and loudness normalization to the player and its live audio output.
    /// Band changes apply immediately; enabling or disabling a filter restarts only the
    /// audio filter chain.
    pub fn set_audio(&mut self, effects: &AudioEffects) {
        let Some(core) = &self.core else { return };
        let filters = [
            effects.equalizer.is_some().then_some("equalizer"),
            effects.normalize.then_some("compressor"),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(":");
        let (bands, preamp) = effects.equalizer.unwrap_or(([0.0; 10], 0.0));
        let bands = CString::new(
            bands
                .iter()
                .map(|band| format!("{:.1}", band.clamp(-20.0, 20.0)))
                .collect::<Vec<_>>()
                .join(" "),
        )
        .unwrap_or_default();
        let chain = CString::new(filters.clone()).unwrap_or_default();
        let filters_changed = filters != self.filters;
        unsafe {
            let apply = |object: Handle, live: bool| {
                // ISO octave bands (31 Hz to 16 kHz) instead of VLC's legacy frequencies.
                core.set(
                    object,
                    c"equalizer-vlcfreqs",
                    VAR_BOOL,
                    Value { boolean: false },
                );
                core.set(
                    object,
                    c"equalizer-preamp",
                    VAR_FLOAT,
                    Value {
                        float: preamp.clamp(-20.0, 20.0),
                    },
                );
                core.set(
                    object,
                    c"equalizer-bands",
                    VAR_STRING,
                    Value {
                        string: bands.as_ptr(),
                    },
                );
                for (name, value) in COMPRESSOR {
                    core.set(object, name, VAR_FLOAT, Value { float: value });
                }
                if !live || filters_changed {
                    core.set(
                        object,
                        c"audio-filter",
                        VAR_STRING,
                        Value {
                            string: chain.as_ptr(),
                        },
                    );
                }
            };
            apply(self.player, false);
            // The live audio output is the player's child object that owns "audio-filter".
            let children = (core.list_children)(self.player);
            if !children.is_null() {
                let list = &*children;
                for index in 0..list.count.max(0) as usize {
                    let child = (*list.values.add(index)).address;
                    if !child.is_null() && (core.var_type)(child, c"audio-filter".as_ptr()) != 0 {
                        apply(child, true);
                    }
                }
                (core.list_release)(children);
            }
        }
        self.filters = filters;
    }
    // Publishes the selected video track's sample aspect ratio for the Linux painter.
    #[cfg(target_os = "linux")]
    fn update_aspect(&self) {
        if self.media.is_null() || self.frames.sar_known() {
            return;
        }
        unsafe {
            let selected = (self.api.video_track)(self.player);
            let mut tracks = std::ptr::null_mut();
            let count = (self.api.tracks_get)(self.media, &mut tracks);
            if tracks.is_null() {
                return;
            }
            for index in 0..count as usize {
                let track = &**tracks.add(index);
                // libvlc_track_video == 1
                if track.kind == 1
                    && !track.video.is_null()
                    && (selected < 0 || track.id == selected)
                {
                    let video = &*track.video;
                    self.frames.set_sar(video.sar_num, video.sar_den);
                    break;
                }
            }
            (self.api.tracks_release)(tracks, count);
        }
    }
    pub fn sample(&self) -> Sample {
        let (mut width, mut height) = (0, 0);
        #[cfg(target_os = "linux")]
        self.update_aspect();
        unsafe {
            (self.api.video_size)(self.player, 0, &mut width, &mut height);
            let mut stats = MediaStats::default();
            let available =
                !self.media.is_null() && (self.api.media_stats)(self.media, &mut stats) != 0;
            Sample {
                state: (self.api.state)(self.player),
                time: (self.api.time)(self.player),
                width,
                height,
                video_frames: available.then_some(stats.displayed_pictures),
                audio_buffers: available.then_some(stats.played_audio_buffers),
            }
        }
    }
    pub fn diagnostic(&self) -> Diagnostic {
        self.logs.diagnostic()
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
        unsafe {
            (self.api.player_release)(self.player);
            (self.api.log_unset)(self.instance);
            (self.api.release)(self.instance);
        }
    }
}
