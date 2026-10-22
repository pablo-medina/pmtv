import './stage-native.mjs';
import { cp, mkdir, writeFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('This portable package targets Windows x64.');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const release = path.join(root, 'src-tauri', 'target', 'release');
await stat(path.join(release, 'pmtv.exe'));
const destination = path.join(root, 'artifacts', 'PMTV-windows-x64');
await mkdir(destination, { recursive: true });
await cp(path.join(release, 'pmtv.exe'), path.join(destination, 'PMTV.exe'));
await cp(path.join(release, 'vlc-runtime'), path.join(destination, 'vlc-runtime'), {
  recursive: true,
  force: true,
});
for (const filename of ['LICENSE', 'THIRD_PARTY_NOTICES.md'])
  await cp(path.join(root, filename), path.join(destination, filename));
await writeFile(
  path.join(destination, 'README.txt'),
  'PMTV — Pablo Medina\n\nExtract the entire archive and run PMTV.exe. Keep the vlc-runtime folder beside the executable.\nThe VLC 3.0.24 decoding runtime is included; a separate VLC installation is not required.\nThe interface requires Microsoft Edge WebView2.\nPMTV code: MIT. Third-party components retain their original licenses.\n',
);
const archive = path.join(root, 'artifacts', 'PMTV-windows-x64.zip');
const result = spawnSync('tar.exe', ['-a', '-cf', archive, '-C', destination, '.'], {
  stdio: 'inherit',
  windowsHide: true,
});
if (result.status !== 0) throw new Error('Cannot create the portable ZIP archive');
console.log(`Portable package created: ${archive}`);
