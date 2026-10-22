import { cp, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.argv.includes('--debug') ? 'debug' : 'release';
const destination = path.join(root, 'src-tauri', 'target', profile);
await stat(path.join(root, 'src-tauri', 'vlc-runtime'));
await mkdir(destination, { recursive: true });
await cp(path.join(root, 'src-tauri', 'vlc-runtime'), path.join(destination, 'vlc-runtime'), {
  recursive: true,
  force: true,
});
for (const filename of ['LICENSE', 'THIRD_PARTY_NOTICES.md'])
  await cp(path.join(root, filename), path.join(destination, filename));
console.log(`Native dependencies staged beside the ${profile} executable.`);
