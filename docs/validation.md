# Initial validation — 2026-10-19

## Automated verification on Windows

- `npm test`: 13 TypeScript tests passed.
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`: 8 Rust tests passed.
- `npm run build`: TypeScript and production Vite build passed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings`: passed.
- Rust formatting and Prettier checks passed.
- `npm run tauri -- build --no-bundle`: produced the Windows release executable.
- npm dependency audit reported no known vulnerabilities at installation time.

## Observed runtime behavior

- The native Windows application loaded 11,352 stream entries from the public directory. Counts are a point-in-time result and can change.
- The optimized Windows release executable also launched successfully from its embedded production assets (`tauri.localhost`), independently of the Vite development server.
- France 24 Spanish also played in that production executable, verifying HLS under the production content security policy. The running release was left muted after verification.
- The native OS locale was `es-MX`; System mode selected the Spanish interface.
- Searching for `France 24` narrowed the guide to five entries.
- France 24 Spanish (1080p) played in the native Tauri window. Separate captures showed changing video frames, and the player exposed Pause after the `playing` event.
- Adding the channel to favorites updated the interface and native preferences file. The same stream appeared in recent history after playback.
- Selecting English changed the interface, saved `en` in native preferences, and restored English after restarting the desktop executable.
- Test-created favorite/history entries were removed and automatic system language selection restored after testing.
- In the browser preview, English/Spanish switching updated the settings labels. A `file:` playlist URL displayed the expected validation error without replacing the source.
- At the preview viewport tested, document width did not exceed viewport width.

During development, Vite dependency re-optimization produced stale React module references and a blank view. Restarting Vite with `npm run dev -- --force` and reloading cleared the stale module graph. Development CSP is configured separately for Vite's inline React preamble and local HMR websocket; production keeps its stricter script policy.

## Not established by these checks

- Audible audio output, full-screen behavior, every control, and every public stream were not independently verified.
- Linux and macOS runtime behavior and codec availability were not tested on this Windows host. The CI matrix is configured but has not been run on a remote repository.
- Installers, code signing, and macOS notarization were not produced or tested.

See [testing.md](testing.md) for the platform smoke-test checklist and [architecture.md](architecture.md) for playback limitations.
