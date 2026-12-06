# Android and Android TV

PMTV builds an Android app (phones, tablets and Android TV / Google TV) from the same React interface and Rust backend as the desktop app, using Tauri 2's mobile target. The Android project lives in `src-tauri/gen/android` and is versioned because it carries PMTV-specific changes: the TV launcher entry, the JavaScript bridge in `MainActivity.kt`, the dark theme and release signing.

## Build

The only manual prerequisite is Node.js. The first Android command installs the rest:

```sh
npm install
npm run android:build
```

`npm run android:setup` installs the toolchain without building. It installs:

- **JDK 17:** an existing `JAVA_HOME` or Android Studio runtime is reused. Otherwise Eclipse Temurin 17 is downloaded, verified against its published SHA-256 and installed in `~/.pmtv-dev/jdk-17`.
- **Android SDK:** the command-line tools (SHA-1 verified from Google's repository index), platform tools and the pinned NDK, in the standard SDK location shared with Android Studio: `%LOCALAPPDATA%\Android\Sdk`, `~/Library/Android/sdk` or `~/Android/Sdk`, or `ANDROID_HOME` when set. Gradle downloads the compile SDK platform and build tools on the first build.
- **Rust targets:** `aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android` and `x86_64-linux-android`.
- **Windows Developer Mode:** the Tauri CLI links the compiled libraries into the Android project with symbolic links, which Windows only allows in Developer Mode. When it is off, an administrator prompt asks to enable it (Settings → System → For developers).

Google's `sdkmanager` shows the Android SDK license the first time; answer `y` in the terminal to accept it. Non-interactive runs (CI) need `PMTV_ACCEPT_ANDROID_LICENSES=1`, which accepts it on your behalf.

The universal APK is written to `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`. It contains 64-bit and 32-bit ARM code (phones and most TV devices) and x86 code (emulators).

### Packaging

Android is built manually (the repository has no CI). To produce an APK to share or install:

```sh
npm run package:android                 # build, then copy to artifacts/
npm run package:android -- --install    # also install it on every connected device
npm run package:android -- --no-build   # package (and optionally install) the last build
```

The result is `artifacts/PMTV-android-<version>.apk` with a `.sha256` checksum beside it. The script reports which key signed it.

### Signing

Without configuration, release APKs are signed with the local Android debug key (`~/.android/debug.keystore`), so they install directly but an APK built on another computer cannot update them: uninstall first. For a stable key, create one and point `src-tauri/gen/android/keystore.properties` at it (the file is ignored by Git):

```properties
storeFile=/absolute/path/to/pmtv-release.jks
storePassword=…
keyAlias=pmtv
keyPassword=…
```

```sh
keytool -genkeypair -v -keystore pmtv-release.jks -alias pmtv -keyalg RSA -keysize 4096 -validity 10000
```

Keep the keystore and its passwords outside the repository and back them up: losing them means future versions cannot update installed copies.

## Install

Enable installation from unknown sources (phones) or developer options with USB/network debugging (TV), then:

```sh
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

`adb` is in the SDK's `platform-tools`. For a TV on the network: `adb connect <tv-address>:5555` first. Copying the APK with a USB stick and a file manager also works.

## Emulator

```sh
npm run android:emulator          # Android TV, 1080p, D-pad remote
npm run android:emulator -- phone # Pixel phone, touch
```

The first run downloads the emulator and an Android 14 system image and creates the virtual device. The emulator needs hardware virtualization: Windows Hypervisor Platform, KVM on Linux, or Apple silicon. In the TV emulator, the extended controls window provides a D-pad, and the arrow keys and Enter on the computer keyboard act as the remote.

`npm run android:dev` runs the app with hot reload on a connected device or running emulator.

## How the Android app differs from desktop

| Area           | Desktop                                                      | Android                                                                      |
| -------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Playback       | libVLC 3 on a native video surface                           | hls.js with Media Source Extensions in the system WebView (hardware decoded) |
| Stream formats | HLS, MPEG-TS, RTMP, RTSP and most codecs libVLC supports     | HLS with codecs the device's WebView can decode (normally H.264/AAC)         |
| Networking     | Native HTTP (Rust)                                           | Native HTTP (Rust) for playlists and media, so CORS does not apply           |
| Full screen    | Native window full screen with an overlay window for the OSD | The player covers the interface and the system bars are hidden               |
| Controls       | Mouse, keyboard, system media keys                           | Touch, TV remote D-pad, media and channel keys, Back button                  |
| Screen sleep   | Blocked through the operating system while playing           | `FLAG_KEEP_SCREEN_ON` while video plays                                      |
| Audio effects  | libVLC equalizer; compressor set as a leveler                | Web Audio equalizer; measured loudness drives a leveling gain                |

Channels that only work on desktop (non-HLS formats or codecs the WebView cannot decode) report an unsupported stream on Android. Android WebView cancels the HTML Fullscreen API, so `MainActivity.kt` exposes `window.PmtvAndroid` (`isTelevision`, `setKeepScreenOn`, `setImmersive`) to the interface instead.

## Using it on a TV

- Arrow keys move focus to the nearest control in that direction; OK selects it.
- Channel rows scroll horizontally as focus moves along them; the audio equalizer's sliders change with left/right.
- Selecting a channel plays it in the preview. Selecting the playing channel again opens it in full screen.
- In full screen, any key shows the controls, which fade out after a few seconds. Channel up/down keys change channels.
- Back closes settings, then leaves full screen, then leaves the app.

## Validation status

Automated checks cover the TypeScript and Rust code shared with desktop. Android builds and emulator runs prove the app installs, starts and navigates. They do not prove playback on every device: WebView versions, hardware decoders, broadcaster availability and geoblocking vary. Record the device, Android version and WebView version when reporting playback issues.
