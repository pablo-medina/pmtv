import { cp, mkdir, readdir, readFile, rename, rm, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflight } from './preflight.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'src-tauri', 'vlc-runtime');
const explicit = process.argv.indexOf('--from');
let source = explicit >= 0 ? process.argv[explicit + 1] : process.env.PMTV_LIBVLC_DIR;
// Written last, so an interrupted copy is never mistaken for a prepared runtime.
let sourceRecord;

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

// Extracts a zip with the archivers that ship with Windows. A bare `tar.exe` lookup can
// resolve to Git's GNU tar, which cannot read zip archives or `C:\` paths.
function extractZip(archive, destination) {
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  const attempts = [
    [path.join(systemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', destination]],
    [
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${archive.replaceAll("'", "''")}' -DestinationPath '${destination.replaceAll("'", "''")}' -Force`,
      ],
    ],
  ];
  for (const [command, args] of attempts) {
    const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
    if (!result.error && result.status === 0) return;
  }
  throw new Error(`Cannot extract the verified VLC archive ${archive}`);
}

if (process.env.PMTV_PREFLIGHT_DONE !== '1') await preflight({ install: true });
await mkdir(output, { recursive: true });
if (!source && process.platform === 'win32') {
  if (process.arch !== 'x64')
    throw new Error(
      'The bundled Windows runtime currently targets x64. Supply --from with a libVLC 3 runtime matching your Rust target.',
    );
  const version = '3.0.24';
  const filename = `vlc-${version}-win64.zip`;
  const base = `https://download.videolan.org/pub/videolan/vlc/${version}/win64/`;
  // Pinned from the matching official VideoLAN .sha256 file.
  const expected = 'fcf30850371ad10c9373cc4f0f4501e7dee49e3e9ae9f20c72fb2661a1ca6323';
  const record = { version, url: `${base}${filename}`, sha256: expected };
  try {
    const prepared = JSON.parse(await readFile(path.join(output, 'SOURCE.json'), 'utf8'));
    if (
      prepared.sha256 === expected &&
      (await exists(path.join(output, 'libvlc.dll'))) &&
      (await exists(path.join(output, 'plugins'))) &&
      (await exists(path.join(output, 'COPYING.LIB')))
    ) {
      console.log(`VLC ${version} runtime already prepared at ${output}`);
      process.exit(0);
    }
  } catch {
    /* Not prepared yet. */
  }
  const cache = path.join(root, '.cache', 'vlc');
  await mkdir(cache, { recursive: true });
  const archive = path.join(cache, filename);
  let bytes;
  try {
    bytes = await readFile(archive);
  } catch {
    /* Download the official portable runtime. */
  }
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== expected) {
    console.log(`Downloading the official VLC ${version} portable runtime…`);
    const response = await fetch(`${base}${filename}`);
    if (!response.ok) throw new Error(`Cannot fetch VLC runtime: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error('VLC SHA-256 verification failed');
    await writeFile(archive, bytes);
  }
  const extracted = path.join(cache, `vlc-${version}`);
  if (!(await exists(path.join(extracted, 'libvlc.dll')))) {
    // Extract into a scratch directory first so an interrupted run never looks complete.
    const scratch = path.join(cache, `extract-${process.pid}`);
    await rm(scratch, { recursive: true, force: true });
    await mkdir(scratch, { recursive: true });
    extractZip(archive, scratch);
    await rm(extracted, { recursive: true, force: true });
    await rename(path.join(scratch, `vlc-${version}`), extracted);
    await rm(scratch, { recursive: true, force: true });
  }
  source = extracted;
  sourceRecord = record;
}
if (!source && process.platform === 'darwin') {
  source = '/Applications/VLC.app/Contents/MacOS';
  if (!(await exists(source)))
    throw new Error(
      'VLC 3 is not installed in /Applications. Install it (for example `brew install --cask vlc`) or pass --from <runtime directory>.',
    );
}
if (!source && process.platform === 'linux') {
  // Linux packages resolve the system ABI through their declared native dependencies.
  await writeFile(
    path.join(output, 'README.txt'),
    'Linux: install libvlc5, vlc-plugin-base, vlc-plugin-video-output and vlc-plugin-access-extra. See docs/native-playback.md.\n',
  );
  console.log('Linux libVLC will be resolved through system package dependencies.');
  process.exit(0);
}
if (!source) throw new Error('Specify --from <VLC runtime directory>');
const entries = await readdir(source, { withFileTypes: true });
const coreNames =
  process.platform === 'win32'
    ? ['libvlc.dll', 'libvlccore.dll']
    : process.platform === 'darwin'
      ? ['lib', 'plugins']
      : ['libvlc.so.5'];
for (const name of coreNames) await stat(path.join(source, name));
for (const entry of entries) {
  if (
    /\.(dll|dylib|so(?:\.\d+)*|txt)$/i.test(entry.name) ||
    ['plugins', 'lib', 'share'].includes(entry.name) ||
    /^(COPYING|LICENSE|AUTHORS|THANKS)/i.test(entry.name)
  ) {
    await cp(path.join(source, entry.name), path.join(output, entry.name), {
      recursive: true,
      force: true,
    });
  }
}
const notice =
  'libVLC is an LGPL licensed component of VideoLAN VLC.\nThe runtime retains its original licenses and copyright notices.\nOfficial source and corresponding releases: https://download.videolan.org/pub/videolan/vlc/\nSource: https://code.videolan.org/videolan/vlc (3.0.x branch)\nPMTV does not modify these binaries.\n';
await writeFile(path.join(output, 'PMTV-NOTICE.txt'), notice);
try {
  await stat(path.join(output, 'COPYING.LIB'));
} catch {
  const lgpl = await fetch('https://raw.githubusercontent.com/videolan/vlc/3.0.x/COPYING.LIB');
  if (!lgpl.ok) throw new Error('Cannot fetch the libVLC license notice');
  await writeFile(path.join(output, 'COPYING.LIB'), await lgpl.text());
}
if (sourceRecord)
  await writeFile(path.join(output, 'SOURCE.json'), JSON.stringify(sourceRecord, null, 2));
console.log(`Native runtime prepared at ${output}`);
