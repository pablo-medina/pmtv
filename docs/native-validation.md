# Native playback validation — 2026-10-19

## Automated checks on Windows

- TypeScript production build passed.
- 13 TypeScript tests passed.
- 17 Rust tests passed, including header scoping, decoder/HTTP classification, redaction, bounds validation, session isolation, live-stream end states, and local HTTP source/variant failures.
- Rust formatting and Clippy with warnings denied passed.

## Observed native runtime behavior

The Windows x64 runtime was prepared from the official VLC 3.0.24 portable archive, verified against its pinned SHA-256, and loaded from PMTV's own runtime directory. No separate VLC process was started for playback.

- Telefe Buenos Aires (1080p) produced changing video inside the PMTV window at 1920×1080.
- CNN (720p) produced changing video at 1280×720 after switching from Telefe.
- Pause showed the paused state while retaining the frame. Native full screen filled the window with video and retained accessible controls. Escape restored the normal layout.
- Opening Settings hid the native video surface so the modal remained visible. Closing Settings restored the native surface.
- The window closed through its normal close request, and the playback process terminated before subsequent builds.

An unavailable source initially reached libVLC's end state without delivering frames. This exposed a black paused-screen regression. Ended live streams are now treated as errors and can trigger the HTTP diagnostic probe; a regression test protects this mapping.

## Optimized portable build

The optimized Windows executable was packaged in `artifacts/PMTV-windows-x64.zip` (68.8 MiB), including the libVLC runtime, plugins, and license notices. The extracted portable executable was launched directly, independently of the Vite development server.

- Process module inspection confirmed that `libvlc.dll` and `libvlccore.dll` were loaded from the portable application's own `vlc-runtime` directory.
- Telefe Buenos Aires (1080p) played at 1920×1080 in this production build.
- Telefe Interior (720p) displayed the translated HTTP 400 error, a retry action, and expandable technical details identifying the source endpoint. It no longer remained on a black paused screen.
- The Vite development server was stopped while the portable application continued playing.

Runtime screenshots are saved as `artifacts/pmtv-telefe-native.png`, `artifacts/pmtv-cnn-native.png`, `artifacts/pmtv-telefe-native-release.png`, and `artifacts/pmtv-native-http-error.png`.

## Platform limits

Linux and macOS native surface implementations are present but were not compiled or run on their target systems in this local Windows session. The CI matrix is configured for them but has not been executed remotely. Linux renders through libVLC video callbacks and no longer requires X11/XWayland. AppImage media dependency bundling and macOS runtime signing/notarization require platform-specific validation.

Audible output was not independently verified by the automation. Channel availability can change, and working Telefe/CNN entries do not establish that every variant or codec works. HTTP errors, geoblocking and offline sources remain outside codec compatibility.
