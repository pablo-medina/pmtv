# Architecture

## Desktop boundary

The Tauri window hosts a local React/Vite application. The Rust backend exposes the catalog/preferences commands and a separate native playback service:

| Command            | Purpose                                                                  |
| ------------------ | ------------------------------------------------------------------------ |
| `bootstrap`        | Return native preferences and the operating system locale.               |
| `load_playlist`    | Fetch, validate, and parse an HTTP/HTTPS extended M3U channel directory. |
| `save_preferences` | Validate preferences and replace the local preferences file.             |

`src-tauri/src/playlist.rs` parses extended M3U entries. It supports quoted and unquoted metadata, commas inside quotes and channel names, UTF-8/BOM/CRLF, relative media and logo URLs, `#EXTGRP`, and URL deduplication. Channel IDs use explicit FNV-1a over the normalized stream URL so favorites remain stable between platforms and launches. Different URLs for one broadcaster remain distinct stream variants. Raw non-HTTP protocols are excluded. HLS media/master manifests are rejected as catalog sources. When the default iptv-org directory is loaded, PMTV removes the stream URLs listed in `src/excluded-streams.txt` (checked and no longer playing) and `src/supplement.m3u` adds checked channels whose stream URLs that directory lacks. Both parsers read the same bundled files, and other playlists are left unchanged.

Directory downloads have a 16 MiB limit, 15-second connect timeout, 60-second overall timeout, and an eight-redirect limit. HTTPS certificate validation remains enabled.

## Playback

`src/Player.tsx` chooses `NativePlayer` on the desktop and `WebPlayer` in a browser preview. The desktop uses the libVLC 3 C API, loaded dynamically by `src-tauri/src/player/vlc.rs`. The engine and its raw pointers are confined to one playback worker; no video frames cross JavaScript IPC. libVLC handles network access, demuxing, decoding, synchronization and native video/audio output. Only validated HTTP User-Agent and Referer playlist options are passed to the engine.

`player_play`, `player_pause`, `player_volume`, `player_reconnect` and `player_stop` send commands to the worker. Each playback selection gets a session ID; delayed controls cannot affect a later channel. `player_status` returns a compact snapshot every 200 ms. History updates only after native video output starts. Shutdown releases the engine and drains log callbacks before destroying the native surface and window.

The recovery monitor measures displayed video frames and played audio buffers using libVLC's media statistics. It detects frozen output even when the engine still reports playing. Initial connection has a 40-second grace period; complete output stalls after playback get 20 seconds. Unexpected engine pauses get five seconds; only an explicit pause command produces the paused UI. End/error states and sustained stalls reopen the original stream URL in a fresh media descriptor, renewing redirects and session URLs. Retry delays are 1, 2, 4, 8, 15, then 30 seconds, remaining capped at 30 seconds until recovery or cancellation. Twenty seconds of stable output resets the backoff. Pause suspends retries; stop, channel change and shutdown cancel them. An online event can wake the current attempt early.

HLS timestamp resets, resolution changes and audio-only advertisements do not count as total output failures. Once video has started, the native surface remains visible during temporary buffering. The interface does not replace a playing advertisement with a loading overlay. Audio-only content can remain audible during video discontinuities; PMTV does not bypass advertisements.

Native surfaces are created, resized and destroyed on the UI thread: a child HWND on Windows, an NSView on macOS, and a GTK DrawingArea on Linux. On Linux libVLC 3 cannot embed into Wayland, so it decodes `RV32` pictures through `libvlc_video_set_callbacks` into a double-buffered frame store; the UI thread paints the newest picture with Cairo, letterboxed by the track's sample aspect ratio. Frames stay in native memory. `player_surface` receives validated physical pixel bounds derived from the viewport. Resize/scroll/modal observers keep the native surface aligned and hide it while settings are open. An owned transparent webview draws controls above native video without reserving layout space. On Linux that webview is moved into the main window's GTK overlay above the video, because Wayland does not let applications position their own windows. Full screen uses the native Tauri window and a full-window player layout; Escape restores the window. Its OSD fades out after 3.2 seconds of inactivity and returns on pointer or keyboard activity. Native cursor polling also detects movement above the native surface when DOM pointer events are unavailable.

libVLC warning/error messages are formatted by a small C `va_list` bridge, bounded in memory, stripped of URL credentials/query tokens, and classified by category. `player_diagnose` performs a bounded HTTP probe of the source, variant and segment when playback fails. A positive HTTP result does not prove decodability; it leaves the original decoder diagnostic intact.

The preview uses hls.js with `src/media-loader.ts` and HTML video. Its transport handles text/binary responses, byte ranges, HTTP errors, cancellation and timeouts. It remains dependent on browser networking and codecs.

Native HTTP access allows HTTP and HTTPS hosts because channel playlists can reference arbitrary broadcaster/CDN domains. The capability applies only to the local main window; remote pages do not receive it. The CSP prevents remote scripts and frames while permitting external logos/media. Requests from ordinary native HLS/direct video elements and images still use webview networking.

The browser preview cleans up media and aborts active HLS requests when changing channels. It can attempt at most two media error recoveries per selection. Fatal failures show a retry action.

## Preferences and language

Preferences include language mode (`system`, `en`, `es`), playlist URL, favorite stream IDs, up to 50 recent IDs, volume, mute state and media-key mappings. They are stored as `pmtv.config.json` in Tauri's application data directory for `com.pablomedina.pmtv`:

- Windows: the application's directory below `%APPDATA%`.
- Linux: the application's directory below `$XDG_DATA_HOME` or `~/.local/share`.
- macOS: the application's directory below `~/Library/Application Support`.

Rust validates loaded and saved values and creates the configuration file on first launch. Existing `preferences.json` values migrate when the new file is absent. Malformed configuration is preserved in a timestamped `pmtv.config.invalid-*.json` backup before recreating defaults. Writes use a temporary file and rename, guarded by a mutex. Frontend saves are debounced and serialized. A failed save is visible in the UI. The app does not persist channel manifests, playback buffers, or the selected channel. Configuration files and backups are ignored by Git. Desktop configuration never uses localStorage.

## Media controls

`souvlaki` connects native OS media controls to a single `media-key` event: Windows SMTC, Linux MPRIS/D-Bus, and macOS MPRemoteCommandCenter. The Settings dialog maps play/pause, next track, previous track and stop to playback, channel navigation, mute or no action. Explicit OS play and pause commands retain their direction with the default mapping. Native media state and channel metadata are updated on the UI thread. Volume keys keep their normal operating-system behavior. The active channel guide determines previous/next navigation. The browser preview accepts focused multimedia key events as a separate path.

A `pmtv-power` thread reads the playback snapshot once per second and keeps the display awake while a session is `playing` or `buffering`. It acquires the request immediately and releases it after 10 seconds without playback, so channel changes and short stalls do not flap it. Windows uses `SetThreadExecutionState` on that thread, macOS an IOKit `PreventUserIdleDisplaySleep` assertion, and Linux the `org.freedesktop.portal.Inhibit` D-Bus portal (idle and suspend) with `org.freedesktop.ScreenSaver.Inhibit` as a fallback. Desktops that provide neither keep their normal power behavior. The browser preview does not request a wake lock.

The Rust `sys-locale` crate detects the OS locale. `resolveLanguage` uses Spanish when system mode receives an `es` locale, with English as the fallback. Explicit overrides win. Both dictionaries have the same TypeScript key set, preventing missing Spanish keys at compile time. Country labels use `Intl.DisplayNames`; unknown custom category labels retain the source text.

## Desktop window and context menus

The main window starts maximized, undecorated, and resizable. `TitleBar` uses Tauri window operations and reads native maximize/full-screen state on resize and focus changes. Thin edge/corner hit areas start native resize operations when restored. The modal settings dialog includes window chrome in its top layer, keeping window controls available while the surrounding document is inert. Window close still follows the existing playback shutdown path.

Local desktop webviews suppress the browser context menu. `native-menus.ts` creates native Tauri popup menus, retains their resources while displayed, serializes replacement, and discards superseded asynchronous requests. Logical client coordinates are bounded to the viewport; native popup managers handle monitor work-area placement without DOM clipping. The guide exposes play/favorite actions, the player exposes playback controls, text fields use native clipboard/select commands, and library/settings backgrounds expose their relevant actions. Windows title-bar right-click uses `GetSystemMenu` and `WM_SYSCOMMAND` on the UI thread; Linux/macOS use a native popup of portable Tauri window actions.

Playback menus also run in the owned transparent OSD window and retain its session validation. The OSD background uses one alpha step to remain hit-testable over native video after the controls fade, without changing video bounds. The overlay has only menu creation, listing, popup, and resource-release permissions in addition to its existing event permissions.

## Browser preview

The preview deliberately uses regular browser fetch, an equivalent TypeScript parser, and a separate localStorage key. It is useful for interface work, but cannot establish that native transport or platform codecs work. Desktop playback must be tested in the Tauri executable.

## Scope

EPG/program schedules, recording, casting, DRM, arbitrary VLC options, non-HTTP stream URLs, local playlist file imports, installation signing, and automatic updates are not implemented. See [native-playback.md](native-playback.md) for packaging and platform limitations.

## Native API references

- [libVLC 3 media statistics ABI](https://github.com/videolan/vlc/blob/3.0.24/include/vlc/libvlc_media.h).
- [Souvlaki 0.8.3 OS media control API](https://docs.rs/souvlaki/0.8.3/souvlaki/struct.MediaControls.html).
