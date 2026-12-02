// Builds the Android APK on this computer and copies it to `artifacts/`, ready to share or
// install. There is no CI build for Android; run this manually:
//
//   npm run package:android                Build and package the universal release APK
//   npm run package:android -- --install   Also install it on every connected device (adb)
//   npm run package:android -- --no-build  Package (and optionally install) the last build
//
// The first run installs the Android toolchain (see docs/android.md). Without
// `src-tauri/gen/android/keystore.properties` the APK is signed with this computer's debug key.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAndroidEnvironment, ensureAndroidToolchain } from './android-toolchain.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const known = ['--install', '--no-build'];
const unknown = args.filter((arg) => !known.includes(arg));
if (unknown.length) {
  console.error(`Unknown option ${unknown.join(', ')}. Use ${known.join(' or ')}.`);
  process.exit(1);
}
const install = args.includes('--install');
const build = !args.includes('--no-build');

const android = path.join(root, 'src-tauri', 'gen', 'android');
const apk = path.join(
  android,
  'app',
  'build',
  'outputs',
  'apk',
  'universal',
  'release',
  'app-universal-release.apk',
);

if (build) {
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts', 'tauri.mjs'), 'android', 'build', '--apk'],
    { stdio: 'inherit', env: process.env },
  );
  if (result.status !== 0) {
    console.error('The Android build failed.');
    process.exit(result.status ?? 1);
  }
}
if (!existsSync(apk)) {
  console.error(`No APK at ${apk}. Run without --no-build first.`);
  process.exit(1);
}

const { version } = JSON.parse(await readFile(path.join(root, 'src-tauri', 'tauri.conf.json')));
const artifacts = path.join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
const name = `PMTV-android-${version}.apk`;
const destination = path.join(artifacts, name);
await copyFile(apk, destination);
const contents = await readFile(destination);
const sha256 = createHash('sha256').update(contents).digest('hex');
await writeFile(`${destination}.sha256`, `${sha256}  ${name}\n`);
const { size } = await stat(destination);
const signing = existsSync(path.join(android, 'keystore.properties'))
  ? 'release key from keystore.properties'
  : "this computer's debug key (other computers' builds cannot update it; see docs/android.md)";

console.log(`
Android package created: ${destination}
  Size:    ${(size / 1024 / 1024).toFixed(1)} MB
  SHA-256: ${sha256}
  Signed:  ${signing}`);

if (install) {
  await ensureAndroidToolchain({ install: true });
  const sdk = applyAndroidEnvironment().ANDROID_HOME;
  const adb = path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  const listing = spawnSync(adb, ['devices'], { encoding: 'utf8' });
  const devices = (listing.stdout ?? '')
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);
  if (!devices.length) {
    console.error(
      '\nNo Android device is connected. Enable USB or network debugging, then connect it with a cable or `adb connect <address>:5555`, or start `npm run android:emulator`.',
    );
    process.exit(1);
  }
  let failed = false;
  for (const serial of devices) {
    console.log(`\nInstalling on ${serial}…`);
    const result = spawnSync(adb, ['-s', serial, 'install', '-r', destination], {
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      failed = true;
      console.error(
        `Installation on ${serial} failed. If an APK signed with another key is installed, uninstall it first: adb -s ${serial} uninstall com.pablomedina.pmtv`,
      );
    }
  }
  if (failed) process.exit(1);
}
