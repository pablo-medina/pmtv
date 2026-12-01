# Native playback

PMTV uses libVLC 3 for desktop playback. The engine is controlled from Rust and renders into a native surface inside the Tauri window. The React interface sends commands and reads compact status snapshots. Audio/video data is never sent through JavaScript IPC.

## On-screen controls

The video surface always fills the player viewport. A separate, transparent Tauri webview owned by the main window draws the OSD above that surface. Its gradients and controls fade independently of the video, so OSD activity cannot resize, crop or rescale the picture. The overlay follows the main window's position, size and display scaling, hides with the video or a settings dialog, and is destroyed when PMTV closes. Only control state and session-tagged actions cross IPC; media frames stay in libVLC.

The overlay has no HTTP permissions. Delayed actions from a previous channel session are ignored. It receives pointer and keyboard input directly; native cursor polling also restores the controls when a transparent area passes input through to the video. Keyboard activity in the main window is forwarded to the OSD. `F` toggles full screen, `Escape` exits it, and Space toggles playback when a button or editable control is not focused.

On Linux the OSD webview is embedded in the main window's GTK overlay above the video instead of being a separate window, so it needs no window positioning and works on Wayland and X11. macOS transparent webviews require Tauri's `macos-private-api` feature; a Mac App Store distribution would need a different native overlay implementation. macOS and Linux overlay behavior must be checked on those platforms before distributing their builds.

## Windows x64

```powershell
npm.cmd run tauri dev
```

`tauri dev` and `tauri build` run `npm run native:prepare` first. The preparation script downloads the official VLC 3.0.24 portable archive, verifies SHA-256 `fcf30850371ad10c9373cc4f0f4501e7dee49e3e9ae9f20c72fb2661a1ca6323`, caches it in `.cache/vlc`, extracts it with the Windows `tar.exe` (falling back to `Expand-Archive`), and copies the required libraries, plugins and original notices into `src-tauri/vlc-runtime`. These generated directories are ignored by Git. Later runs reuse the prepared runtime. It does not install VLC or change system codec registrations.

The runtime is included as Tauri bundle resources. For a raw executable:

```powershell
npm.cmd run native:prepare
npm.cmd run tauri -- build --no-bundle
npm.cmd run native:stage
```

Copy the executable together with `vlc-runtime/`, `LICENSE` and `THIRD_PARTY_NOTICES.md`. Stop running copies before rebuilding: Windows locks loaded native libraries.

## Linux

Install Tauri's system requirements plus the distribution packages for libVLC 3 and its plugins. Debian/Ubuntu packages:

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libdbus-1-dev   libvlc5 vlc-plugin-base vlc-plugin-video-output vlc-plugin-access-extra
npm run tauri dev
```

The `.deb` declares these native dependencies. libVLC 3 can only embed its own output into an X11 window, so on Linux PMTV uses libVLC video callbacks (the `vmem` output in `vlc-plugin-base`) instead: libVLC decodes into memory and the GTK UI thread paints the newest picture with Cairo. This works natively on Wayland and X11; no `GDK_BACKEND` or XWayland is needed. Each picture is copied through system memory and scaled on the CPU, so it uses more CPU than direct GPU output, and hardware decoding falls back to copy-back. The generated AppImage is not currently self-contained with respect to libVLC; distribution packaging needs platform validation.

## macOS

Install a matching VLC 3 application for the build machine, then:

```sh
npm run tauri dev
```

The preparation script copies libraries/plugins from `/Applications/VLC.app/Contents/MacOS`. An alternative source directory can be passed with `npm run native:prepare -- --from /path/to/runtime`. Native output is attached to an NSView above the webview. Dynamic library paths, package signing/notarization and playback must be verified on macOS before distributing a Mac build.

## Runtime replacement

Set `PMTV_LIBVLC_DIR` to an explicit directory containing a compatible libVLC 3 runtime to test a replacement library. It takes precedence over bundled resources. The normal application never searches the current directory or silently loads an installed VLC on Windows/macOS. This helps keep shipped playback reproducible. Linux can resolve `libvlc.so.5` from the system loader according to its package dependencies.

The engine retains its own license; PMTV's original code remains MIT. `PMTV-NOTICE.txt`, `COPYING.LIB`, the original runtime notices and `SOURCE.json` accompany the Windows runtime. Corresponding sources and release archives are available from https://download.videolan.org/pub/videolan/vlc/3.0.24/ . Unmodified modules keep their original licenses. A replaced libVLC distribution can have different plugin/dependency license requirements.

## Diagnostics

Stream interruptions automatically reopen the original channel URL with a fresh media descriptor. Retry delays grow from one to 30 seconds and remain capped until playback recovers. Pausing suspends recovery; changing channels or stopping playback cancels it. Temporary buffering keeps the native video surface visible, including HLS advertisement and codec transitions while audio continues. Runtime/surface initialization failures still require fixing the installation or display backend.

- `runtime`: runtime missing, wrong architecture/version, or initialization failure.
- `surface`: a native video surface cannot be created (including unsupported display backends).
- `http`: a source, variant or segment returned an HTTP error; the status code is shown.
- `connection`, `timeout`, `tls`: the source cannot be reached or a secure connection cannot be established.
- `codec`, `format`: a decoder or demuxer problem identified by the engine.
- `playback`: the cause is not specific enough to classify reliably.

Unknown failures stay unknown. A channel is never labeled as missing a codec solely because playback failed. Technical details can be expanded in the player. Logs are bounded in memory and URL query credentials are redacted; there is no external telemetry.

The HTTP probe performs at most three GETs after an error, with a 12-second timeout per request and a 128 KiB playlist read limit. It does not bypass authentication or region restrictions. Successful HTTP requests do not guarantee valid media content or working decoding.
