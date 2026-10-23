# Desktop window and context-menu validation

Date: 2026-10-22. Local runtime: Windows x64, WebView2, bundled libVLC 3.0.24.

## Automated checks

- `npm.cmd run build`: passed.
- `npm.cmd test`: 18 tests passed, including native-menu resource lifetime, logical coordinates, viewport anchor bounds, and superseded async requests.
- `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`: passed.
- `cargo test --manifest-path src-tauri/Cargo.toml`: 26 tests passed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`: passed.

## Observed Windows behavior

- Startup filled the monitor work area, with the custom title bar showing Restore.
- Restore changed the layout and the control to Maximize. Title-bar dragging moved the window, edge dragging changed its size, and title-bar double-click maximized it again.
- Minimize hid the window during playback; activating it restored visible playback. Custom Close terminated the app during playback.
- Right-clicking the title bar displayed the actual Windows system menu, including state-dependent Restore/Maximize and the standard Move, Size, Minimize, and Close commands.
- Channel right-click displayed a native Play/Favorite popup. Choosing Play started France 24 English at 1920 x 1080; successive captures showed changing video.
- Search right-click displayed native Cut, Copy, Paste, and Select all entries. Selecting all selected the search text and allowed replacement through normal typing.
- A library popup opened near the lower-right window edge without clipping at the webview boundary. Native popups may extend outside the application window, as standard OS menus do.
- Settings retained visible, active window controls in the modal top layer. Restore worked while the settings dialog remained open.
- The final portable executable was launched with the Vite server stopped. It started maximized and loaded the directory. Its native popup at the screen's lower-right corner moved left/up to remain visible. The packaged executable's SHA-256 matched the release executable: `3e51f675502a83f002f628e874a555b840bff99386d1d070d38d8b97e32b22e9`.

## Remaining runtime coverage

The automation helper cannot target the separate owned OSD webview: it rejects video-area input as belonging to another WebView2 window. Playback-menu actions, including right-click with hidden full-screen controls, still need direct manual runtime confirmation. The implementation adds a minimally nontransparent hit-test background for that surface and preserves playback session validation.

Linux/macOS builds and runtime behavior, multiple monitors, additional display scales, and all resize edges/corners were not independently verified in this Windows session. Native popup placement delegates monitor work-area fitting to the OS; unit checks cover logical anchor coordinates, not platform menu geometry.
