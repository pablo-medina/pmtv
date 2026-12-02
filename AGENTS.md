# PMTV development guidelines

- PMTV is a desktop live television player by Pablo Medina, licensed under MIT.
- Use English for all code, identifiers, comments, documentation, commit messages, and technical errors. Spanish UI translations are the intentional exception.
- Keep all interface strings in `src/i18n.ts`, with complete English and Spanish dictionaries. English is the fallback. On first launch, use Spanish when the operating system locale starts with `es`; otherwise use English. Preserve explicit language choices across launches.
- Target Windows, Linux, and macOS with Tauri 2. Keep native code portable and document platform-specific playback limitations.
- Use the Rust M3U parser for desktop catalog loading. Desktop playback uses the bundled libVLC 3 runtime and a native video surface. Keep hls.js and native HTTP transport for the browser preview only.
- Keep libVLC access on the playback worker and surface manipulation on the platform UI thread. Preserve session IDs so delayed controls cannot stop the next channel. Do not transfer video frames over JavaScript IPC.
- Never claim every channel works. Codec support, broadcaster availability, stream format and geoblocking vary. Add recently watched entries only after video actually starts.
- Keep native preferences in `pmtv.config.json` in the platform app data directory. Create missing configuration on startup, preserve legacy preferences during migration, and keep generated configuration ignored by Git. Browser preview storage is independent from the desktop application.
- Treat pause as explicit user intent. Preserve native video during buffering and audio-only advertisements; use actual output progress for stall recovery, with cancellable retries and session isolation.
- Do not add accounts, telemetry, paid services, demo channels, or externally hosted application fonts without a user request.
- Validate meaningful changes with `npm run build`, `npm test`, `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`, and `cargo test --manifest-path src-tauri/Cargo.toml`. Use `npm.cmd` on Windows.
- For Linux changes made on another platform, use `npm run linux:docker -- check` (validation in a bare Ubuntu container) or `npm run linux:docker` (runs the app under Wayland); see `docs/testing.md`. Stop it afterwards with `npm run linux:docker -- stop`.
- Distinguish automated validation from actual playback and cross-platform runtime checks.
