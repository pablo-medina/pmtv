// Starts an Android emulator for testing PMTV, installing the emulator, system image and
// virtual device on first use:
//
//   npm run android:emulator            Android TV (1080p, D-pad remote)
//   npm run android:emulator -- phone   Phone (portrait, touch)
//
// Install a built APK with `adb install -r <apk>` (see docs/android.md). The emulator needs
// hardware virtualization (Windows Hypervisor Platform, KVM on Linux, or Apple silicon/HVF).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { applyAndroidEnvironment, ensureAndroidToolchain } from './android-toolchain.mjs';
import { run } from './preflight.mjs';

const windows = process.platform === 'win32';
const arm = process.arch === 'arm64';
const devices = {
  tv: {
    name: 'PMTV_TV',
    image: `system-images;android-34;android-tv;${arm ? 'arm64-v8a' : 'x86'}`,
    device: 'tv_1080p',
  },
  phone: {
    name: 'PMTV_Phone',
    image: `system-images;android-34;google_apis;${arm ? 'arm64-v8a' : 'x86_64'}`,
    device: 'pixel_7',
  },
};
const kind = process.argv[2] ?? 'tv';
const target = devices[kind];
if (!target) {
  console.error(`Unknown device "${kind}". Use tv or phone.`);
  process.exit(1);
}

await ensureAndroidToolchain({ install: true });
const env = applyAndroidEnvironment();
const sdk = env.ANDROID_HOME;
const tools = path.join(sdk, 'cmdline-tools', 'latest', 'bin');

function tool(name, args, options = {}) {
  const file = path.join(tools, windows ? `${name}.bat` : name);
  if (windows) {
    const line = [file, ...args].map((value) => `"${value}"`).join(' ');
    return run(line, [], { shell: true, ...options });
  }
  return run(file, args, options);
}

const imageDirectory = path.join(sdk, ...target.image.split(';'));
const emulator = path.join(sdk, 'emulator', windows ? 'emulator.exe' : 'emulator');
if (!existsSync(emulator) || !existsSync(imageDirectory)) {
  console.log(`Installing the Android emulator and ${target.image}…`);
  const result = tool('sdkmanager', [`--sdk_root=${sdk}`, 'emulator', target.image], {
    stdio: 'inherit',
  });
  if (result?.status !== 0) process.exit(1);
}

const avds = run(emulator, ['-list-avds'])?.stdout ?? '';
if (!avds.split(/\r?\n/).includes(target.name)) {
  console.log(`Creating the ${target.name} virtual device…`);
  const result = tool(
    'avdmanager',
    ['create', 'avd', '--name', target.name, '--package', target.image, '--device', target.device],
    { input: 'no\n', stdio: ['pipe', 'inherit', 'inherit'] },
  );
  if (result?.status !== 0) process.exit(1);
}

console.log(`Starting ${target.name}. Close the emulator window to stop it.`);
const child = spawn(emulator, ['-avd', target.name, '-netdelay', 'none', '-netspeed', 'full'], {
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
