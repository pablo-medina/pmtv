# Testing PMTV

## Automated checks

Run the commands in the README. Unit tests are offline and deterministic; public channel availability is not used as an assertion.

## Desktop smoke test

1. Start `npm run tauri dev`, which prepares the native runtime first, on the target platform. See `native-playback.md` for prerequisites.
2. Confirm the public directory loads and the UI language follows the OS (`es` selects Spanish; any unsupported language selects English).
3. Switch between English, Spanish, and System in Settings. Restart the app and verify the selection persists.
4. Search for a channel, combine country/category filters, and clear the filters.
5. Add and remove favorites. Restart and verify favorites persist.
6. Select an available HLS H.264/AAC channel. Confirm the native playback label and video dimensions, then verify moving video, audible audio, pause/resume, volume, mute, and full screen. Try an HTTP stream as well as HTTPS. Confirm settings hide the native video surface and closing the dialog restores it. In full screen, let the OSD hide for three seconds, then move the pointer over native video and press a key to restore it.
7. Change channels while connecting. Confirm old playback and network requests are stopped.
8. Select an unavailable/unsupported stream. Confirm the error and retry UI appears and no recent history is added for failed playback.
9. Check Recently watched after successful playback, including most-recent-first ordering.
10. Load a custom M3U URL. Confirm a failed source does not replace the previous catalog or saved source. Restore the iptv-org source.
11. Check the minimum 960×680 desktop window, keyboard focus, `/` search, dialog focus containment, Escape, reduced motion, and readability at OS display scaling.
12. Test an HTTP 403/404 source and a broken variant playlist. Verify HTTP status diagnostics rather than a false missing-codec message. Try a genuinely unsupported format and inspect technical details.
13. Change channels rapidly while requests are pending. Verify delayed pause/volume/stop commands cannot affect a later selection. Close the window during playback and during a failed connection; verify the process terminates.
14. Test the packaged executable with its runtime folder independently of the developer's VLC installation and the Vite server. Verify a missing runtime produces a clear installation error.
15. Confirm startup is maximized. Restore, drag the header's empty areas (the integrated title bar), double-click them, check that header buttons and search do not start a drag, narrow the window to its minimum width in both layouts and confirm the window controls stay fully visible, move and resize the settings dialog and confirm its size does not change between sections, confirm dragging across the interface or the dialog selects no text, minimize/reactivate, resize from all edges/corners, and close. Confirm the maximize/restore icon tracks changes made through both the buttons and the operating system. Repeat at different display scales and across monitors; resizing must remain disabled in full screen.
16. Right-click a channel, playing video (including full screen with hidden controls), search/source fields, selected text, settings, and the library background. Confirm native context-specific actions, working clipboard operations, no WebView reload/inspect menu, and visible popups near all screen edges. Verify delayed playback menu commands cannot affect a replacement session.

## Linux in Docker

`npm run linux:docker` tests Linux from any computer with Docker. The image is a bare Ubuntu 24.04 with only Node.js, Git and sudo, so every run also proves that `npm install` + `npm run tauri dev` installs the Linux prerequisites by itself. The container receives a clean clone of the current working tree, including uncommitted and untracked files, with Linux line endings.

| Command                         | Result                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run linux:docker`          | Runs `npm run tauri dev` under pure Wayland (no X11 fallback). Ctrl+C stops the container.   |
| `npm run linux:docker -- check` | Installs everything and runs build, unit tests, `cargo fmt`, Clippy and `cargo test`.        |
| `npm run linux:docker -- shell` | Installs everything and opens a shell in the clone.                                          |
| `npm run linux:docker -- stop`  | Stops a container left running, for example after closing the terminal.                      |
| `npm run linux:docker -- clean` | Removes the container, the `pmtv-linux` image and the crate download cache.                  |
| `--repo <url>`                  | Clones a remote repository instead of the working tree, for example to test what was pushed. |
| `--fresh`                       | Skips the shared crate download cache.                                                       |

On Windows, Docker Desktop shares the WSLg Wayland compositor and PulseAudio server, so the window and sound appear on the Windows desktop. On Linux hosts the session's Wayland socket and PulseAudio socket are shared. The container has no GPU acceleration: EGL/Mesa warnings and slow rendering there do not indicate a PMTV defect. A container run is a Linux build and integration check, not a substitute for testing playback on real Linux hardware.

## Platform coverage

The source targets Windows, Linux, and macOS. A build passing on one operating system does not verify another system's codec support or media networking. Public streams may change between tests. Record the exact platform, webview, and observed result when reporting playback issues.

No production signing, notarization, or release publishing is configured. Linux video is painted by GTK from libVLC video callbacks on both Wayland and X11; a self-contained AppImage and macOS signed runtime distribution remain unvalidated.
