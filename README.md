# PMTV

**A world worth watching.**

PMTV is an open-source player for publicly available television streams around the world. Built with **Rust, Tauri 2, React, and TypeScript** for Windows, Linux, macOS, and Android (phones and Android TV).

Created by **Pablo Medina**. Licensed under **MIT**.

## Features

- Two layouts, switched from the toolbar or in Settings. **Classic** (the default) lists channels beside the player. **Streaming** puts the player and the current channel's details at the top, with channel rows below (continue watching, favorites, channels from your country, then categories) that become a searchable grid when filtering. Channel cards use the playlist's logos; PMTV does not invent thumbnails. Full-screen video is the same in both.
- A desktop title bar integrated into the application header, with native dragging, edge/corner resizing, minimize, maximize/restore, and close controls. The window starts maximized. Right-clicking the title bar opens the Windows system menu or a native window-action popup on Linux/macOS.
- Native context menus for channels, playback, text editing, and the library, replacing the embedded browser's menus. Native popup placement follows the monitor work area and avoids webview clipping.
- The [iptv-org public playlist](https://github.com/iptv-org/iptv) as the default directory, loaded from `https://iptv-org.github.io/iptv/index.m3u`.
- Custom HTTP/HTTPS extended M3U channel playlists.
- Accent-insensitive search, country and category filters, favorites, and recently watched channels.
- Native desktop decoding and rendering through **libVLC 3**, controlled by Rust. Android and the browser preview play HLS through hls.js and HTML video.
- An Android app for phones and Android TV, with TV remote (D-pad) navigation, channel keys, and immersive full screen. See [docs/android.md](docs/android.md).
- Distinct diagnostics for connection failures, HTTP errors, TLS, timeouts, missing decoders and unrecognized formats, with technical details available on demand.
- Support for playlist-provided HTTP User-Agent and Referer metadata.
- Play/pause, volume, mute, previous/next channel, full screen, retry, and explicit loading/error states.
- Automatic stream recovery with bounded backoff, output-stall detection and advertisement-tolerant buffering once a channel has played. A channel that never starts gets one quick retry and then reports why, instead of retrying indefinitely.
- A silent program guide: current and upcoming programmes for channels covered by public XMLTV guides (Pluto TV, some Argentine broadcasters, playlist-declared guides and per-country guides). Channels without guide data show no guide.
- Loudness normalization toward about −20 LUFS, so channels play at a similar volume, and a ten-band equalizer with presets, applied to every channel on desktop (libVLC) and Android (Web Audio). Desktop normalization uses libVLC's compressor and leaves very quiet channels a few decibels below the rest.
- Full-screen controls that fade and slide away smoothly after 3.2 seconds without pointer movement, clicks, scrolling or key presses, together with the mouse cursor, even when the pointer rests over them. They return on any activity and stay visible while paused, while a control is being pressed or dragged, and during keyboard (Tab) navigation. A transparent native overlay draws the OSD above the video; showing or hiding it never resizes the picture. Reduced-motion preferences keep a short fade and remove the slide.
- Native operating-system media keys with customizable actions in Settings.
- The screen stays on and the computer stays out of idle sleep while a channel is playing or buffering. Pausing, stopping or a failed stream releases the request after 10 seconds.
- Complete English and Spanish UI translations, including country and known category names.
- Operating system language detection on first launch: Spanish for `es` locales, English for all other languages. Manual language overrides persist.
- A dedicated `pmtv.config.json` in the operating system application data directory, created automatically and excluded from Git. No account or telemetry.
- Bundled fonts, app icons, reduced-motion support, keyboard focus indicators, and a `/` search shortcut.

The application does not bundle a channel database or redistribute television content. It downloads the configured directory when launched or refreshed. A network connection is required.

## Development

The only manual prerequisite is **Node.js 22.12+** (or a compatible newer LTS). Then:

```sh
npm install
npm run tauri dev
```

On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`:

```powershell
npm.cmd install
npm.cmd run tauri dev
```

Before Cargo runs, `npm run tauri dev`, `npm run tauri build` and `npm run desktop:dev` check the native toolchain and install whatever is missing:

- **Windows:** the Microsoft C++ Build Tools with a Windows SDK (an administrator prompt appears; the download is several GB), the WebView2 runtime when absent, and Rust through rustup.
- **Linux:** a C toolchain, pkg-config, the WebKitGTK 4.1, GTK 3, libsoup 3 and D-Bus development packages, and libVLC 3 with its plugins, through `apt`, `dnf`, `pacman` or `zypper` (`sudo` asks for your password). Then Rust through rustup.
- **macOS:** VLC 3 through Homebrew when available, and Rust through rustup. The Xcode Command Line Tools must be installed with `xcode-select --install`.

A fresh rustup installation is used immediately, without reopening the terminal. `npm run doctor` only reports, `npm run setup` installs everything without starting the app, `PMTV_NO_AUTO_INSTALL=1` turns installation off (it is also off when `CI` is set), and `PMTV_SKIP_PREFLIGHT=1` skips the checks. With Docker installed, `npm run linux:docker` runs the app in a bare Linux container under Wayland from any operating system (see [docs/testing.md](docs/testing.md#linux-in-docker)). Plain `cargo build`/`cargo test` in `src-tauri` also work on a prepared machine without the npm scripts, but playback then needs `npm run native:prepare` on Windows and macOS.

Windows x64 downloads the official VLC 3.0.24 portable archive once, verifies its pinned SHA-256 and extracts it with the Windows `tar.exe` (Git's GNU tar cannot read zip files). A separate VLC installation is not required. macOS development requires a VLC 3 installation as the runtime source; Linux uses distribution libVLC packages. See [native playback](docs/native-playback.md).

The dev server uses `http://127.0.0.1:1420`. The Tauri configuration and Vite port must stay synchronized. Stop PMTV before rebuilding on Windows: loaded native DLLs are locked by the operating system.

### Android and Android TV

```sh
npm run android:build
```

The first Android build installs JDK 17, the Android SDK and NDK, and the Rust Android targets; Google's SDK license is shown in the terminal for you to accept. On Windows it also asks, through an administrator prompt, to enable Developer Mode, which the Tauri CLI needs for symbolic links. `npm run package:android` builds and copies the APK to `artifacts/PMTV-android-<version>.apk` (`-- --install` also installs it on connected devices). `npm run android:emulator` starts an Android TV emulator (`-- phone` for a phone). Android plays HLS streams through the system WebView instead of libVLC, so fewer formats work than on desktop. See [docs/android.md](docs/android.md) for signing, installation on a TV and platform differences.

For a browser-only UI preview:

```sh
npm run dev
```

The preview reads the same public playlist using browser networking and a matching TypeScript M3U parser. Browser CORS and mixed-content restrictions still apply. Its preferences use a separate localStorage namespace. The desktop app uses the Rust parser, operating system locale, native networking, and file-backed preferences.

## Build

```sh
npm run desktop:build
```

Installers are written under `src-tauri/target/release/bundle/`. Build each platform on its matching operating system. Production distribution also requires platform signing/notarization as appropriate; certificates are not configured in this repository.

For an executable without an installer, run `npm run native:prepare`, `npm run tauri -- build --no-bundle`, then `npm run native:stage`. Keep `vlc-runtime/` and the license notices beside the executable when copying it. The executable alone does not contain the media engine.

After the Windows x64 release build, `npm run package:portable` creates `artifacts/PMTV-windows-x64.zip`, including the engine, plugins, and license notices.

There is no CI: every platform is built and validated locally (see [Validation](#validation)). Build Android with `npm run package:android` and Linux in Docker with `npm run linux:docker -- check`.

## Validation

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

Tests cover M3U parsing and request metadata, URL validation, stable channel IDs, preferences, language fallback and overrides, filtering, recent order, preview HLS transport, diagnostic classification/redaction, native surface bounds, playback session isolation, and HTTP source/variant probes against a local fixture server.

See [docs/architecture.md](docs/architecture.md) for implementation details and [docs/testing.md](docs/testing.md) for runtime verification and current limitations.

The initial local results are recorded in [docs/validation.md](docs/validation.md), including observed Windows playback and the checks still pending on other platforms.

The native engine results are recorded in [docs/native-validation.md](docs/native-validation.md).

Recovery, media-control and configuration validation is recorded in [docs/reliability-validation.md](docs/reliability-validation.md).

Custom window chrome and native context-menu validation is recorded in [docs/window-ui-validation.md](docs/window-ui-validation.md).

The default directory's stream audit, the exclusion list and the added channels are described in [docs/channel-audit.md](docs/channel-audit.md).

## Playback and platform support

Desktop audio/video decoding runs in libVLC and is independent of browser codec availability. Format support depends on the packaged VLC build and its plugins. Public channels can still fail because of offline servers, HTTP errors, region restrictions, encryption or DRM. Only HTTP/HTTPS playlist sources and stream URLs are currently accepted. The application forwards only the explicitly supported HTTP User-Agent and Referer directives; arbitrary VLC options are ignored.

- **Windows x64:** WebView2 for the interface and the bundled VLC runtime for decoding and native video output. No separate VLC installation or browser codec pack is needed for the implemented media path.
- **Linux:** WebKitGTK 4.1 for the interface; distribution libVLC packages for decoding. libVLC decodes into memory and PMTV paints the picture in a GTK widget, so the same build runs natively on Wayland and on X11 without `GDK_BACKEND` or XWayland. This path uses more CPU than direct GPU output on Windows/macOS. Debian packages declare their VLC dependencies; the AppImage is not yet a self-contained VLC distribution.
- **macOS 12+:** WKWebView for the interface and an embedded NSView for libVLC output. The runtime is copied from VLC.app during preparation. macOS packaging, signing and actual playback still require validation on a Mac.

Channels may be offline, time-limited, geoblocked, or changed by their broadcaster. Country filters use `tvg-country` where supplied, otherwise a two-letter country suffix inferred from the channel identifier; this is directory metadata, not a guarantee of coverage or access. Counts represent stream entries, which may include variants of the same channel.

## Sources and licensing

PMTV source code is MIT licensed. The iptv-org directory is a separate project under its own [license](https://github.com/iptv-org/iptv/blob/master/LICENSE). Channel logos, broadcasts, and other third-party content belong to their respective owners. PMTV is not affiliated with iptv-org or any broadcaster.

libVLC, VLC plugins, native dependencies and fonts retain their own licenses. Runtime notices and the original VLC notices are included with the packaged native runtime. Corresponding VLC sources are available from the matching version at [VideoLAN](https://download.videolan.org/pub/videolan/vlc/). PMTV's dynamic library boundary and `PMTV_LIBVLC_DIR` override permit replacement of the media runtime with a compatible libVLC 3 build.

## Language convention

All source code, identifiers, comments, technical documentation, and contributions use **English**. User-facing Spanish strings belong in the Spanish translation dictionary in `src/i18n.ts`. English is always the fallback.
