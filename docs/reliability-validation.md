# Playback reliability validation — 2026-10-19

## Automated checks

- 15 TypeScript tests passed, including default/remapped/disabled media actions and explicit play/pause semantics.
- 24 Rust tests passed, including recovery from ended streams, capped retry delays, frozen output despite advancing timestamps, intentional versus unexpected pauses, audio-only advertisement transitions, timestamp resets, and stable-output backoff reset.
- Configuration tests cover automatic creation, migration, persistence of customized media mappings, malformed-data preservation and rejection of unknown actions.
- TypeScript production build and Rust Clippy with warnings denied passed.
- The optimized Windows release build completed successfully. The portable ZIP includes the updated executable, libVLC runtime/plugins and license notices; user configuration is stored outside the package.
- Package inspection confirmed that the portable executable matches the optimized build, includes libVLC, and contains no user configuration. The packaged application started successfully, loaded its public catalog, and loaded both VLC libraries from its own portable runtime directory.

## Observed Windows behavior

The native debug build used the production frontend assets and the bundled VLC 3.0.24 runtime.

A temporary localhost HLS proxy forwarded a live 1920×1080 source. Its manifest and segment endpoints were switched to HTTP 503 while video was playing, without changing Windows network settings. PMTV entered automatic reconnection and displayed the attempt count and retry countdown. After restoring the proxy endpoints, moving 1920×1080 video resumed without pressing retry or changing channels. The original channel selection remained active. The proxy was a local test fixture and is not included in the application directory.

Full-screen video expanded to fill the player when its header and controls hid after inactivity. Activating the window restored the controls; Escape restored the normal layout. An intentional pause remained paused beyond the recovery timeout.

The configuration file was created as `%APPDATA%\com.pablomedina.pmtv\pmtv.config.json`. Existing language, favorites, history, volume and mute preferences migrated from the previous file. The new media-key selectors rendered in Settings without an initialization error from the Windows media service. The next-track mapping was changed to toggle mute using the native UI; the resulting file contained `"next": "mute"`. Original user configuration was restored after the test and the local proxy was stopped.

The public-directory entry **Pluto TV Documentales** (`PlutoTVDocumentales.us@LatAm`) also produced changing native video at 426×240 during a short live observation. No source URL modifications or region workarounds were used. This observation did not establish long-session stability or capture a complete advertisement break.

## Limits

The automation tool could not inject `XF86AudioPlay` (`unsupported key`), so physical multimedia-key delivery has not been verified. Mapping behavior is covered by tests and the native media session initialized successfully. Audible output was not independently listened to.

Long-duration Pluto TV sessions and actual broadcaster advertisement breaks require additional observation. Simulated audio-only advertisements, buffering states and timestamp resets are covered by deterministic recovery tests; these do not establish that every Pluto feed or server-side session works indefinitely. A new media descriptor on reconnect renews the original URL's redirect/session chain but cannot repair an offline or expired URL embedded in a third-party channel directory.

Linux/MPRIS and macOS media controls and playback were not compiled or exercised on their target systems in this Windows session.
