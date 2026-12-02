// `npm run tauri …` entry point. Before `tauri dev`/`tauri build` it installs any missing
// native prerequisites (see preflight.mjs) and puts a fresh rustup installation on PATH, so
// a new machine only needs `npm install` and `npm run tauri dev`.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addCargoToPath, preflight } from './preflight.mjs';
import { applyAndroidEnvironment, ensureAndroidToolchain } from './android-toolchain.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const command = args.find((arg) => !arg.startsWith('-'));

addCargoToPath();
const android = command === 'android';
const action = android ? args.filter((arg) => !arg.startsWith('-'))[1] : command;
if (['dev', 'build', 'init', 'run'].includes(action)) {
  await preflight({ install: true });
  process.env.PMTV_PREFLIGHT_DONE = '1';
  if (android) {
    // Gradle, the NDK and the Tauri CLI read JAVA_HOME, ANDROID_HOME and NDK_HOME.
    await ensureAndroidToolchain({ install: true });
    applyAndroidEnvironment();
  }
}

const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const child = spawn(process.execPath, [cli, ...args], { stdio: 'inherit', env: process.env });
// Ctrl+C reaches the Tauri CLI directly; wait for it to shut down the app and dev server.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on('error', (error) => {
  console.error(`Cannot start the Tauri CLI: ${error.message}. Run \`npm install\` first.`);
  process.exit(1);
});
