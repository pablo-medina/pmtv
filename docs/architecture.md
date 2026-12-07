# Architecture

## Desktop boundary

The Tauri window hosts a local React/Vite application. The Rust backend exposes the catalog/preferences commands and a separate native playback service:

| Command            | Purpose                                                                  |
| ------------------ | ------------------------------------------------------------------------ |
| `bootstrap`        | Return native preferences and the operating system locale.               |
| `load_playlist`    | Fetch, validate, and parse an HTTP/HTTPS extended M3U channel directory. |
| `save_preferences` | Validate preferences and replace the local preferences file.             |
| `epg_lookup`       | Return the current and upcoming programmes for one channel, if known.    |

`src-tauri/src/playlist.rs` parses extended M3U entries. It supports quoted and unquoted metadata, commas inside quotes and channel names, UTF-8/BOM/CRLF, relative media and logo URLs, `#EXTGRP`, and URL deduplication. Channel IDs use explicit FNV-1a over the normalized stream URL so favorites remain stable between platforms and launches. Different URLs for one broadcaster remain distinct stream variants. Raw non-HTTP protocols are excluded. HLS media/master manifests are rejected as catalog sources. When the default iptv-org directory is loaded, PMTV removes the stream URLs listed in `src/excluded-streams.txt` (checked and no longer playing) and `src/supplement.m3u` adds checked channels whose stream URLs that directory lacks. Both parsers read the same bundled files, and other playlists are left unchanged. [channel-audit.md](channel-audit.md) describes how both lists were built.

Directory downloads have a 16 MiB limit, 15-second connect timeout, 60-second overall timeout, and an eight-redirect limit. HTTPS certificate validation remains enabled.

## Playback

`src/Player.tsx` chooses `NativePlayer` on the desktop and `WebPlayer` in a browser preview. The desktop uses the libVLC 3 C API, loaded dynamically by `src-tauri/src/player/vlc.rs`. The engine and its raw pointers are confined to one playback worker; no video frames cross JavaScript IPC. libVLC handles network access, demuxing, decoding, synchronization and native video/audio output. Only validated HTTP User-Agent and Referer playlist options are passed to the engine.

`player_play`, `player_pause`, `player_volume`, `player_reconnect` and `player_stop` send commands to the worker. Each playback selection gets a session ID; delayed controls cannot affect a later channel. `player_status` returns a compact snapshot every 200 ms. History updates only after native video output starts. Shutdown releases the engine and drains log callbacks before destroying the native surface and window.

The recovery monitor measures displayed video frames and played audio buffers using libVLC's media statistics. It detects frozen output even when the engine still reports playing. Recovery distinguishes a stream that never started from one that drops later:

- **First connection.** A selection that has not produced output gets 25 seconds. An engine error before that point gets one quick retry after one second, because some CDNs reject the first request of a new session. A timeout, or a second error, stops with the diagnostic and a retry action instead of looping: a server that never answered is not expected to answer on the next attempt.
- **After playback started.** End/error states and output stalls of 20 seconds reopen the original stream URL in a fresh media descriptor, renewing redirects and session URLs. Retry delays are 1, 2, 4, 8, 15, then 30 seconds, remaining capped at 30 seconds until recovery or cancellation; a reopened stream gets 40 seconds to resume. Twenty seconds of stable output resets the backoff.

Unexpected engine pauses get five seconds; only an explicit pause command produces the paused UI. Pause suspends retries; stop, channel change and shutdown cancel them. An online event can wake the current attempt early.

HLS timestamp resets, resolution changes and audio-only advertisements do not count as total output failures. Once video has started, the native surface remains visible during temporary buffering. The interface does not replace a playing advertisement with a loading overlay. Audio-only content can remain audible during video discontinuities; PMTV does not bypass advertisements.

Native surfaces are created, resized and destroyed on the UI thread: a child HWND on Windows, an NSView on macOS, and a GTK DrawingArea on Linux. On Linux libVLC 3 cannot embed into Wayland, so it decodes `RV32` pictures through `libvlc_video_set_callbacks` into a double-buffered frame store; the UI thread paints the newest picture with Cairo, letterboxed by the track's sample aspect ratio. Frames stay in native memory. `player_surface` receives validated physical pixel bounds derived from the viewport. Resize/scroll/modal observers keep the native surface aligned and hide it while settings are open. An owned transparent webview draws controls above native video without reserving layout space. On Linux that webview is moved into the main window's GTK overlay above the video, because Wayland does not let applications position their own windows. Full screen uses the native Tauri window and a full-window player layout; Escape restores the window. Its OSD fades out after 3.2 seconds of inactivity and returns on pointer or keyboard activity. Native cursor polling also detects movement above the native surface when DOM pointer events are unavailable.

libVLC warning/error messages are formatted by a small C `va_list` bridge, bounded in memory, stripped of URL credentials/query tokens, and classified by category. `player_diagnose` performs a bounded HTTP probe of the source, variant and segment when playback fails. A positive HTTP result does not prove decodability; it leaves the original decoder diagnostic intact.

The preview uses hls.js with `src/media-loader.ts` and HTML video. Its transport handles text/binary responses, byte ranges, HTTP errors, cancellation and timeouts. It remains dependent on browser networking and codecs.

Native HTTP access allows HTTP and HTTPS hosts because channel playlists can reference arbitrary broadcaster/CDN domains. The capability applies only to the local main window; remote pages do not receive it. The CSP prevents remote scripts and frames while permitting external logos/media. Requests from ordinary native HLS/direct video elements and images still use webview networking.

The browser preview and Android player follow the same rule as the desktop. hls.js retries a manifest request once; a stream that produces no picture within 25 seconds, or fails fatally before playing, shows the error and a retry action. Once a stream has played, fatal errors and 20-second stalls reconnect with the 1–30 second backoff, and media errors get at most two in-place recoveries per selection. Changing channels cleans up media and aborts active HLS requests.

## Program guide

`src-tauri/src/epg.rs` looks up XMLTV schedules silently. The interface asks for a guide only for the selected channel and shows nothing when no source matches, a download fails, or the guide has no current programme. Candidate sources are tried in this order:

1. Pluto TV channels, identified by the provider ID in their `jmp2.uk/plu-<id>` stream URL, use the [i.mjh.nz](https://i.mjh.nz/PlutoTV/) Pluto guide.
2. A short list of reviewed aliases maps Argentine broadcast channels to [EPGShare AR1](https://epgshare01.online/epgshare01/).
3. Guides declared by the playlist (`x-tvg-url`/`url-tvg` on `#EXTM3U`, at most three) are matched by `tvg-id`, with and without its feed suffix.
4. [iptv-epg.org](https://iptv-epg.org/)'s per-country file for the `tvg-id` country.

Downloads are limited to 48 MiB compressed and 512 MiB of XML, with a 90-second timeout. Parsed guides are cached in memory; the raw files are cached for six hours in the platform cache directory and stale copies are used for up to 48 hours when a refresh fails. A failed source is not requested again for 30 minutes. Only programmes from one hour ago to 24 hours ahead are kept; overlapping entries, entries longer than 12 hours and placeholder titles such as `No Data` are dropped. The browser preview has no guide.

## Audio processing

Preferences store loudness normalization and a ten-band ISO equalizer (31 Hz–16 kHz, ±12 dB per band, with a preamplifier and presets). They apply to every channel.

- **Desktop.** libVLC 3 has an equalizer API but no public way to enable its compressor. `vlc.rs` loads `libvlccore` from the same runtime directory and sets the player's `audio-filter` variable to `equalizer`, `compressor` or both, together with the band and compressor variables. The values are also set on the live audio output, so changes apply to the current channel without reopening it; the filter chain is rebuilt only when a filter is turned on or off. If `libvlccore` cannot be loaded, playback continues without audio effects.
- **Android and the browser preview.** The video element feeds a Web Audio graph: preamplifier, ten peaking filters, a leveling gain, a dynamics compressor and a −1 dB limiter. The graph is created the first time an effect is turned on and is kept for the element's lifetime, because a media element can be connected to Web Audio only once.

Normalization brings channels to about −20 LUFS, because broadcasters deliver very different levels: eight channels recorded on 2026-12-06 measured from −29 to −16 LUFS (a 13 LU spread).

- **Desktop.** libVLC 3 has no loudness meter, so normalization is its compressor set as a leveler: an RMS detector with a 5 ms attack and 600 ms release, the lowest threshold libVLC accepts (−30 dB), an 8:1 ratio and 10 dB of makeup gain. Running those recordings through VLC 3's own compressor reduced the spread to 4.2 LU with peaks below −4 dBFS. The previous gentler setting (−20 dB, 4:1) left 9.2 LU and pushed peaks above 0 dBFS. Channels quieter than the threshold, such as one at −29 LUFS, stay a few decibels below the rest.
- **Android and the browser preview.** An analyser measures loudness before the leveling gain, through an approximate K-weighting (60 Hz high-pass, +4 dB shelf above 1.5 kHz), every 100 ms. Windows below −50 dB are ignored as silence. A new stream is averaged from its first seconds; afterwards the average follows about four seconds of program. The leveling gain moves toward the target with a 0.6-second time constant and stays between −12 and +15 dB. The compressor (−14 dB, 4:1) catches sudden jumps before the leveler adapts. With the same recordings, the output level spread fell from 10.0 to 2.0 dB (RMS after settling) in Chromium.

Both measurements used recorded audio, not live listening tests, and the sample is small. Programs with a very wide dynamic range sound more compressed with normalization on.

## Preferences and language

Preferences include language mode (`system`, `en`, `es`), layout (`classic` or `streaming`), playlist URL, favorite stream IDs, up to 50 recent IDs, volume, mute state and media-key mappings. They are stored as `pmtv.config.json` in Tauri's application data directory for `com.pablomedina.pmtv`:

- Windows: the application's directory below `%APPDATA%`.
- Linux: the application's directory below `$XDG_DATA_HOME` or `~/.local/share`.
- macOS: the application's directory below `~/Library/Application Support`.

Rust validates loaded and saved values and creates the configuration file on first launch. Existing `preferences.json` values migrate when the new file is absent. Malformed configuration is preserved in a timestamped `pmtv.config.invalid-*.json` backup before recreating defaults. Writes use a temporary file and rename, guarded by a mutex. Frontend saves are debounced and serialized. A failed save is visible in the UI. The app does not persist channel manifests, playback buffers, or the selected channel. Configuration files and backups are ignored by Git. Desktop configuration never uses localStorage.

The two layouts restyle the same class names, so `layout-styles.ts` applies one stylesheet at a time: `src/classic.css` (the channel list beside the player) or `src/styles.css` (the streaming layout). `src/common.css` is always applied: it styles the settings dialog and the toolbar's layout switch from the active layout's color variables. The layout is chosen with that switch (hidden on phone-width screens) or in Settings → Appearance. The main window draws nothing until preferences load, so it opens in the chosen layout. The native player's controls window receives the layout with the rest of its state. Configurations written before layouts existed open in the classic layout. While the player is full screen the document carries a `player-fullscreen` class, which the streaming layout uses to lift its top section above the toolbar.

## Media controls

`souvlaki` connects native OS media controls to a single `media-key` event: Windows SMTC, Linux MPRIS/D-Bus, and macOS MPRemoteCommandCenter. The Settings dialog maps play/pause, next track, previous track and stop to playback, channel navigation, mute or no action. Explicit OS play and pause commands retain their direction with the default mapping. Native media state and channel metadata are updated on the UI thread. Volume keys keep their normal operating-system behavior. The active channel guide determines previous/next navigation. The browser preview accepts focused multimedia key events as a separate path.

A `pmtv-power` thread reads the playback snapshot once per second and keeps the display awake while a session is `playing` or `buffering`. It acquires the request immediately and releases it after 10 seconds without playback, so channel changes and short stalls do not flap it. Windows uses `SetThreadExecutionState` on that thread, macOS an IOKit `PreventUserIdleDisplaySleep` assertion, and Linux the `org.freedesktop.portal.Inhibit` D-Bus portal (idle and suspend) with `org.freedesktop.ScreenSaver.Inhibit` as a fallback. Desktops that provide neither keep their normal power behavior. The browser preview does not request a wake lock.

The Rust `sys-locale` crate detects the OS locale. `resolveLanguage` uses Spanish when system mode receives an `es` locale, with English as the fallback. Explicit overrides win. Both dictionaries have the same TypeScript key set, preventing missing Spanish keys at compile time. Country labels use `Intl.DisplayNames`; unknown custom category labels retain the source text.

## Desktop window and context menus

The main window starts maximized, undecorated, and resizable. The application header doubles as the title bar (`WindowChrome.tsx`): its empty areas start native window dragging, double-click toggles maximize, and right-click opens the system menu, while its buttons, links and search keep their own behavior. Window controls sit at the header's right edge and share one window-state store that reads native maximize/full-screen/focus state on resize and focus changes. Because the controls take part of the header, desktop layouts hide the clock date and then the navigation labels at wider breakpoints than the browser preview. Thin edge/corner hit areas start native resize operations when restored. The modal settings dialog includes a transparent title bar in its top layer, aligned with the header's, keeping window controls and dragging available while the surrounding document is inert. The dialog itself is a movable, resizable panel (`DialogFrame.tsx`): it opens centered below the title bar, keeps an explicit size and position (remembered while the app runs, kept inside the viewport) so sections adapt to it rather than resizing it, moves from its sidebar and section header, resets on double-click there, and closes on a backdrop click but not on a drag that ends over the backdrop. Interface text is not selectable; fields, paths, errors and diagnostics are. Window close still follows the existing playback shutdown path.

Local desktop webviews suppress the browser context menu. `native-menus.ts` creates native Tauri popup menus, retains their resources while displayed, serializes replacement, and discards superseded asynchronous requests. Logical client coordinates are bounded to the viewport; native popup managers handle monitor work-area placement without DOM clipping. The guide exposes play/favorite actions, the player exposes playback controls, text fields use native clipboard/select commands, and library/settings backgrounds expose their relevant actions. Windows title-bar right-click uses `GetSystemMenu` and `WM_SYSCOMMAND` on the UI thread; Linux/macOS use a native popup of portable Tauri window actions.

Playback menus also run in the owned transparent OSD window and retain its session validation. The OSD background uses one alpha step to remain hit-testable over native video after the controls fade, without changing video bounds. The overlay has only menu creation, listing, popup, and resource-release permissions in addition to its existing event permissions.

## Browser preview

The preview deliberately uses regular browser fetch, an equivalent TypeScript parser, and a separate localStorage key. It is useful for interface work, but cannot establish that native transport or platform codecs work. Desktop playback must be tested in the Tauri executable.

## Scope

Guide data beyond what public XMLTV sources provide, recording, casting, DRM, arbitrary VLC options, non-HTTP stream URLs, local playlist file imports, installation signing, and automatic updates are not implemented. See [native-playback.md](native-playback.md) for packaging and platform limitations.

## Native API references

- [libVLC 3 media statistics ABI](https://github.com/videolan/vlc/blob/3.0.24/include/vlc/libvlc_media.h).
- [Souvlaki 0.8.3 OS media control API](https://docs.rs/souvlaki/0.8.3/souvlaki/struct.MediaControls.html).
