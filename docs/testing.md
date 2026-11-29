# Testing PMTV

## Automated checks

Run the commands in the README. Unit tests are offline and deterministic; public channel availability is not used as an assertion.

## Desktop smoke test

1. Prepare the native runtime with `npm run native:prepare`, then start `npm run tauri dev` on the target platform. See `native-playback.md` for prerequisites.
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
15. Confirm startup is maximized. Restore, drag the custom title bar, double-click it, minimize/reactivate, resize from all edges/corners, and close. Confirm the maximize/restore icon tracks changes made through both the buttons and the operating system. Repeat at different display scales and across monitors; resizing must remain disabled in full screen.
16. Right-click a channel, playing video (including full screen with hidden controls), search/source fields, selected text, settings, and the library background. Confirm native context-specific actions, working clipboard operations, no WebView reload/inspect menu, and visible popups near all screen edges. Verify delayed playback menu commands cannot affect a replacement session.

## Platform coverage

The source and CI target Windows, Linux, and macOS. A build passing on one operating system does not verify another system's codec support or media networking. Public streams may change between tests. Record the exact platform, webview, and observed result when reporting playback issues.

No production signing, notarization, or release publishing is configured. CI prepares the runtime and builds executables with `--no-bundle`. Linux video is painted by GTK from libVLC video callbacks on both Wayland and X11; a self-contained AppImage and macOS signed runtime distribution remain unvalidated.
