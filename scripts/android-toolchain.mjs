// Finds or installs everything `tauri android` needs, so a new computer only needs Node.js:
//   - JDK 17 (an existing JAVA_HOME or Android Studio runtime is reused; otherwise Eclipse
//     Temurin 17 is installed in ~/.pmtv-dev/jdk-17),
//   - the Android SDK command-line tools, platform tools and NDK in the standard SDK location
//     (shared with Android Studio, or ANDROID_HOME when set); Gradle then downloads the
//     platform and build tools the Android project asks for,
//   - the Rust standard libraries for the Android targets,
//   - on Windows, Developer Mode: the Tauri CLI links the native libraries into the Android
//     project with symbolic links, which Windows only allows in Developer Mode (an
//     administrator prompt appears).
// The Android SDK license is shown by Google's sdkmanager and must be accepted by the user in
// the terminal; PMTV_ACCEPT_ANDROID_LICENSES=1 accepts it non-interactively (for CI).
//
//   node scripts/android-toolchain.mjs            Reports what is missing
//   node scripts/android-toolchain.mjs --install  Installs what is missing
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addCargoToPath,
  download,
  installLinuxPackages,
  linuxManager,
  run,
  runElevated,
} from './preflight.mjs';

const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
// Pinned for reproducible native builds; any NDK r26 or newer works with Tauri.
export const NDK_VERSION = '30.0.16248370';
const RUST_TARGETS = [
  'aarch64-linux-android',
  'armv7-linux-androideabi',
  'i686-linux-android',
  'x86_64-linux-android',
];
const toolsDirectory = path.join(os.homedir(), '.pmtv-dev');

function sdkRoot() {
  const configured = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (configured) return configured;
  if (windows) return path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'Android', 'Sdk');
  if (mac) return path.join(os.homedir(), 'Library', 'Android', 'sdk');
  return path.join(os.homedir(), 'Android', 'Sdk');
}

function javaVersion(home) {
  const java = path.join(home, 'bin', windows ? 'java.exe' : 'java');
  if (!existsSync(java)) return 0;
  const result = run(java, ['-version']);
  const text = `${result?.stderr ?? ''}${result?.stdout ?? ''}`;
  const match = text.match(/version "(\d+)(?:\.(\d+))?/);
  if (!match) return 0;
  return match[1] === '1' ? Number(match[2]) : Number(match[1]);
}

function javaCandidates() {
  const studio = windows
    ? [
        path.join(
          process.env.ProgramFiles ?? 'C:\\Program Files',
          'Android',
          'Android Studio',
          'jbr',
        ),
      ]
    : mac
      ? ['/Applications/Android Studio.app/Contents/jbr/Contents/Home']
      : ['/opt/android-studio/jbr', path.join(os.homedir(), 'android-studio', 'jbr')];
  const own = path.join(toolsDirectory, 'jdk-17');
  return [process.env.JAVA_HOME, ...studio, mac ? path.join(own, 'Contents', 'Home') : own].filter(
    Boolean,
  );
}

function findJava() {
  return javaCandidates().find((home) => javaVersion(home) >= 17);
}

function sdkManager(sdk) {
  const bin = path.join(sdk, 'cmdline-tools', 'latest', 'bin');
  return path.join(bin, windows ? 'sdkmanager.bat' : 'sdkmanager');
}

function installedRustTargets() {
  const result = run('rustup', ['target', 'list', '--installed']);
  return result?.status === 0 ? result.stdout.split(/\r?\n/).filter(Boolean) : null;
}

/** Paths and environment variables for the Tauri CLI and Gradle. */
export function androidEnvironment() {
  const sdk = sdkRoot();
  const java = findJava();
  const ndk = process.env.NDK_HOME || path.join(sdk, 'ndk', NDK_VERSION);
  const env = { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, NDK_HOME: ndk };
  if (java) env.JAVA_HOME = java;
  return env;
}

export function applyAndroidEnvironment() {
  const env = androidEnvironment();
  Object.assign(process.env, env);
  const additions = [
    env.JAVA_HOME && path.join(env.JAVA_HOME, 'bin'),
    path.join(env.ANDROID_HOME, 'platform-tools'),
  ].filter(Boolean);
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const entries = (process.env[key] ?? '').split(path.delimiter);
  process.env[key] = [...additions.filter((entry) => !entries.includes(entry)), ...entries].join(
    path.delimiter,
  );
  addCargoToPath();
  return env;
}

/** Whether this process may create file symbolic links (Windows needs Developer Mode). */
function canSymlink() {
  if (!windows) return true;
  const directory = mkdtempSync(path.join(os.tmpdir(), 'pmtv-symlink-'));
  try {
    const target = path.join(directory, 'target');
    writeFileSync(target, '');
    symlinkSync(target, path.join(directory, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function enableDeveloperMode() {
  console.log(
    'Enabling Windows Developer Mode so the Android build can create symbolic links (approve the administrator prompt)…',
  );
  const status = runElevated(
    'reg.exe',
    'add HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock /t REG_DWORD /f /v AllowDevelopmentWithoutDevLicense /d 1',
  );
  return status === 0 && canSymlink();
}

function inspect() {
  const env = androidEnvironment();
  const missing = [];
  if (!canSymlink()) missing.push('developer-mode');
  if (!env.JAVA_HOME) missing.push('jdk');
  if (!existsSync(sdkManager(env.ANDROID_HOME))) missing.push('cmdline-tools');
  if (!existsSync(path.join(env.ANDROID_HOME, 'licenses', 'android-sdk-license')))
    missing.push('licenses');
  if (!existsSync(path.join(env.ANDROID_HOME, 'platform-tools'))) missing.push('platform-tools');
  if (!existsSync(path.join(env.NDK_HOME, 'source.properties'))) missing.push('ndk');
  const targets = installedRustTargets();
  if (!targets) missing.push('rust');
  else if (RUST_TARGETS.some((target) => !targets.includes(target))) missing.push('rust-targets');
  return { env, missing };
}

const descriptions = {
  'developer-mode':
    'Windows Developer Mode (Settings → System → For developers), needed for symbolic links',
  jdk: 'JDK 17 or newer',
  'cmdline-tools': 'Android SDK command-line tools',
  licenses: 'Android SDK license acceptance',
  'platform-tools': 'Android SDK platform tools',
  ndk: `Android NDK ${NDK_VERSION}`,
  rust: 'Rust (run `npm run setup` first)',
  'rust-targets': `Rust Android targets (${RUST_TARGETS.join(', ')})`,
};

async function extract(archive, destination) {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  const zip = archive.endsWith('.zip');
  let result;
  if (windows) {
    const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    result = run(tar, ['-xf', archive, '-C', destination], { stdio: 'inherit' });
  } else if (zip && !mac) {
    if (!run('unzip', ['-v'])) {
      const manager = linuxManager();
      if (!manager || !installLinuxPackages(manager, ['unzip']))
        throw new Error('Install `unzip` to extract the Android SDK tools.');
    }
    result = run('unzip', ['-q', archive, '-d', destination], { stdio: 'inherit' });
  } else {
    result = run('tar', ['-xf', archive, '-C', destination], { stdio: 'inherit' });
  }
  if (result?.status !== 0) throw new Error(`Cannot extract ${archive}`);
  const entries = readdirSync(destination);
  if (entries.length !== 1 || !statSync(path.join(destination, entries[0])).isDirectory())
    throw new Error(`Unexpected archive layout in ${archive}`);
  return path.join(destination, entries[0]);
}

async function installJava() {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const platform = windows ? 'windows' : mac ? 'mac' : 'linux';
  const api = `https://api.adoptium.net/v3/assets/latest/17/hotspot?architecture=${arch}&image_type=jdk&os=${platform}&vendor=eclipse`;
  const response = await fetch(api);
  if (!response.ok) throw new Error(`Cannot query Eclipse Temurin: HTTP ${response.status}`);
  const [release] = await response.json();
  const binary = release?.binary?.package;
  if (!binary?.link || !binary.checksum) throw new Error('No Temurin 17 build for this platform');
  const file = await download(binary.link, binary.name);
  const digest = createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
  if (digest !== binary.checksum) throw new Error('Temurin SHA-256 verification failed');
  const scratch = path.join(toolsDirectory, `extract-${process.pid}`);
  const extracted = await extract(file, scratch);
  const target = path.join(toolsDirectory, 'jdk-17');
  await rm(target, { recursive: true, force: true });
  await rename(extracted, target);
  await rm(scratch, { recursive: true, force: true });
}

async function installCommandLineTools(sdk) {
  const base = 'https://dl.google.com/android/repository/';
  const response = await fetch(`${base}repository2-3.xml`);
  if (!response.ok) throw new Error(`Cannot read the Android repository: HTTP ${response.status}`);
  const xml = await response.text();
  const block = xml.match(/<remotePackage path="cmdline-tools;latest">([\s\S]*?)<\/remotePackage>/);
  const host = windows ? 'win' : mac ? 'mac' : 'linux';
  const candidates = [...(block?.[1] ?? '').matchAll(/<archive>([\s\S]*?)<\/archive>/g)]
    .map(([, body]) => ({
      url: body.match(/<url>([^<]+)<\/url>/)?.[1] ?? '',
      sha1: body.match(/<checksum type="sha1">([^<]+)<\/checksum>/)?.[1],
    }))
    .filter(({ url }) => url.startsWith(`commandlinetools-${host}`));
  // macOS publishes per-architecture archives next to a universal one.
  const archive =
    candidates.find(({ url }) => url.includes(process.arch === 'arm64' ? 'arm64' : 'x86_64')) ??
    candidates[0];
  if (!archive?.url || !archive.sha1) throw new Error('Cannot find the Android command-line tools');
  const file = await download(`${base}${archive.url}`, archive.url);
  const digest = createHash('sha1')
    .update(await readFile(file))
    .digest('hex');
  if (digest !== archive.sha1) throw new Error('Android command-line tools checksum mismatch');
  const scratch = path.join(sdk, 'cmdline-tools', `extract-${process.pid}`);
  const extracted = await extract(file, scratch);
  const target = path.join(sdk, 'cmdline-tools', 'latest');
  await rm(target, { recursive: true, force: true });
  await rename(extracted, target);
  await rm(scratch, { recursive: true, force: true });
}

function sdkManagerRun(sdk, args, options = {}) {
  const env = { ...process.env, ...androidEnvironment() };
  const all = [`--sdk_root=${sdk}`, ...args];
  if (windows) {
    // Batch files need a shell; quote every argument so `;` in package names survives.
    const line = [sdkManager(sdk), ...all].map((value) => `"${value}"`).join(' ');
    return run(line, [], { shell: true, env, ...options });
  }
  return run(sdkManager(sdk), all, { env, ...options });
}

function acceptLicenses(sdk) {
  if (process.env.PMTV_ACCEPT_ANDROID_LICENSES === '1') {
    return sdkManagerRun(sdk, ['--licenses'], { input: 'y\n'.repeat(50) })?.status === 0;
  }
  if (!process.stdin.isTTY)
    throw new Error(
      'The Android SDK license must be accepted. Run `npm run android:setup` in a terminal, or set PMTV_ACCEPT_ANDROID_LICENSES=1 to accept it.',
    );
  console.log('\nReview the Android SDK license below and answer "y" to accept it.\n');
  return sdkManagerRun(sdk, ['--licenses'], { stdio: 'inherit' })?.status === 0;
}

async function installSdkPackages(sdk) {
  // Gradle downloads the compile SDK platform and build tools the project asks for.
  const packages = ['platform-tools', `ndk;${NDK_VERSION}`];
  const list = path.join(os.tmpdir(), 'pmtv-setup', 'android-packages.txt');
  await mkdir(path.dirname(list), { recursive: true });
  await writeFile(list, `${packages.join('\n')}\n`);
  console.log(`Installing ${packages.join(', ')}…`);
  return sdkManagerRun(sdk, [`--package_file=${list}`], { stdio: 'inherit' })?.status === 0;
}

/** Checks the Android toolchain and, when `install` is true, installs what is missing. */
export async function ensureAndroidToolchain({ install = false } = {}) {
  addCargoToPath();
  let { env, missing } = inspect();
  const allowed = install && process.env.PMTV_NO_AUTO_INSTALL !== '1';
  if (allowed && missing.length) {
    console.log('PMTV is installing the Android toolchain…\n');
    if (missing.includes('developer-mode') && !enableDeveloperMode())
      console.warn('Developer Mode could not be enabled.');
    if (missing.includes('jdk')) await installJava();
    env = androidEnvironment();
    if (!env.JAVA_HOME) throw new Error('JDK 17 installation failed');
    const sdk = env.ANDROID_HOME;
    await mkdir(sdk, { recursive: true });
    if (missing.includes('cmdline-tools')) await installCommandLineTools(sdk);
    if (missing.includes('licenses') && !acceptLicenses(sdk))
      throw new Error('The Android SDK license was not accepted');
    if (['platform-tools', 'ndk'].some((item) => missing.includes(item)))
      if (!(await installSdkPackages(sdk)))
        throw new Error('Android SDK package installation failed');
    if (missing.includes('rust-targets')) {
      const result = run('rustup', ['target', 'add', ...RUST_TARGETS], { stdio: 'inherit' });
      if (result?.status !== 0) throw new Error('Cannot install the Rust Android targets');
    }
    ({ env, missing } = inspect());
  }
  if (missing.length) {
    console.error(
      `The Android toolchain is incomplete:\n${missing.map((item) => `- ${descriptions[item]}`).join('\n')}\n\nRun \`npm run android:setup\` to install it.`,
    );
    process.exit(1);
  }
  return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = await ensureAndroidToolchain({ install: process.argv.includes('--install') });
  console.log(
    `Android toolchain ready:\n  JAVA_HOME=${env.JAVA_HOME}\n  ANDROID_HOME=${env.ANDROID_HOME}\n  NDK_HOME=${env.NDK_HOME}`,
  );
}
