// Runs PMTV on a bare Ubuntu 24.04 container (Node.js, Git and sudo only), so Linux changes can
// be tested from any machine with Docker. The container gets a fresh clone and has to install
// every native prerequisite itself, exactly like `npm install` + `npm run tauri dev` on a new PC.
//
//   npm run linux:docker              Snapshot the working tree and run the app under Wayland
//   npm run linux:docker -- check     Snapshot, install everything and run the validation suite
//   npm run linux:docker -- shell     Snapshot, install everything and open a shell
//   npm run linux:docker -- stop      Stop the running container
//   npm run linux:docker -- clean     Remove the container, image and crate cache
//
// Options: --repo <url> tests a remote clone (for example what is pushed to GitHub) instead of
// the local working tree; --fresh skips the shared crate download cache.
//
// Display: Docker Desktop on Windows uses the WSLg Wayland compositor and PulseAudio server.
// On Linux hosts the session's Wayland socket (and PulseAudio, when present) is shared. Video
// inside a container has no GPU acceleration and only proves the stack works, not performance.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const image = 'pmtv-linux';
const container = 'pmtv-linux';
const cacheVolume = 'pmtv-linux-cargo';
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args.splice(index, 2)[1] : undefined;
};
const flag = (name) => {
  const index = args.indexOf(name);
  return index >= 0 && args.splice(index, 1).length > 0;
};
const repo = option('--repo');
const fresh = flag('--fresh');
const mode = args[0] ?? 'dev';

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  if (result.error) throw new Error(`Cannot run ${command}: ${result.error.message}`);
  return result;
}

function docker(dockerArgs, options = {}) {
  return run('docker', dockerArgs, { stdio: 'inherit', ...options });
}

function git(gitArgs, env = process.env) {
  const result = run('git', gitArgs, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(' ')} failed`);
  return result.stdout.trim();
}

/**
 * Commits the whole working tree (including uncommitted and untracked, non-ignored files) to a
 * dangling commit without touching the index, the branch or the files. A local clone inside the
 * container copies every object, so it can check this commit out with Linux line endings.
 */
function snapshot() {
  const gitDir = git(['rev-parse', '--absolute-git-dir']);
  const index = path.join(gitDir, 'pmtv-linux-docker.index');
  copyFileSync(path.join(gitDir, 'index'), index);
  try {
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(['add', '--all'], env);
    const tree = git(['write-tree'], env);
    const head = git(['rev-parse', 'HEAD']);
    if (tree === git(['rev-parse', 'HEAD^{tree}'])) return head;
    return git(['commit-tree', tree, '-p', head, '-m', 'Linux Docker snapshot'], {
      ...process.env,
      GIT_AUTHOR_NAME: 'PMTV',
      GIT_AUTHOR_EMAIL: 'pmtv@localhost',
      GIT_COMMITTER_NAME: 'PMTV',
      GIT_COMMITTER_EMAIL: 'pmtv@localhost',
    });
  } finally {
    rmSync(index, { force: true });
  }
}

function displayArgs() {
  if (process.platform === 'win32') {
    // Docker Desktop exposes the WSLg compositor of the host to every container.
    return [
      '--mount',
      'type=bind,source=/run/desktop/mnt/host/wslg,target=/mnt/wslg',
      '-e',
      'WAYLAND_DISPLAY=/mnt/wslg/runtime-dir/wayland-0',
      '-e',
      'PULSE_SERVER=unix:/mnt/wslg/PulseServer',
    ];
  }
  const runtime = process.env.XDG_RUNTIME_DIR;
  const display = process.env.WAYLAND_DISPLAY;
  if (process.platform !== 'linux' || !runtime || !display) return undefined;
  const socket = path.isAbsolute(display) ? display : path.join(runtime, display);
  const result = [
    '--mount',
    `type=bind,source=${socket},target=/mnt/wayland/wayland-0`,
    '-e',
    'WAYLAND_DISPLAY=/mnt/wayland/wayland-0',
  ];
  const pulse = path.join(runtime, 'pulse', 'native');
  if (existsSync(pulse))
    result.push(
      '--mount',
      `type=bind,source=${pulse},target=/mnt/pulse-native`,
      '-e',
      'PULSE_SERVER=unix:/mnt/pulse-native',
    );
  return result;
}

function containerScript(commit) {
  const checkout = repo
    ? `git clone -q --depth 1 ${JSON.stringify(repo)} pmtv`
    : `git clone -q /src pmtv && git -C pmtv checkout -q ${commit}`;
  const setup = 'npm install --no-audit --no-fund && npm run setup && . "$HOME/.cargo/env"';
  const steps = {
    dev: 'npm install --no-audit --no-fund && npm run tauri dev',
    shell: `${setup} && exec bash`,
    check: [
      setup,
      'npm run build',
      'npm test',
      'rustup component add rustfmt clippy',
      'cargo fmt --manifest-path src-tauri/Cargo.toml -- --check',
      'cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings',
      'cargo test --manifest-path src-tauri/Cargo.toml',
      'echo "Linux validation passed."',
    ].join(' && '),
  };
  return [
    'set -e',
    // Pure Wayland: no X11 fallback can hide a Wayland regression.
    'unset DISPLAY',
    'mkdir -m 700 -p "$XDG_RUNTIME_DIR"',
    checkout,
    'cd pmtv',
    'echo "Testing $(git log -1 --format="%h %s")"',
    steps[mode],
  ].join('\n');
}

if (mode === 'stop' || mode === 'clean') {
  docker(['rm', '--force', container], { stdio: 'ignore' });
  if (mode === 'clean') {
    docker(['image', 'rm', '--force', image], { stdio: 'ignore' });
    docker(['volume', 'rm', '--force', cacheVolume], { stdio: 'ignore' });
  }
  console.log(mode === 'stop' ? 'Linux test container stopped.' : 'Linux test resources removed.');
  process.exit(0);
}
if (!['dev', 'check', 'shell'].includes(mode)) {
  console.error(`Unknown mode "${mode}". Use dev, check, shell, stop or clean.`);
  process.exit(1);
}
if (run('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error('Docker is not running. Start Docker Desktop (or the Docker service) first.');
  process.exit(1);
}

const display = mode === 'dev' ? displayArgs() : [];
if (!display) {
  console.error('No Wayland session to share. Run `npm run linux:docker -- check` instead.');
  process.exit(1);
}

const build = ['build', '--tag', image, path.join(root, 'scripts', 'linux-docker')];
if (process.platform === 'linux') build.splice(1, 0, '--build-arg', `UID=${process.getuid()}`);
if (docker(build).status !== 0) process.exit(1);

const commit = repo ? undefined : snapshot();
docker(['rm', '--force', container], { stdio: 'ignore' });
const runArgs = [
  'run',
  '--rm',
  '--init',
  '--name',
  container,
  process.stdin.isTTY ? '-it' : '-i',
  '-e',
  'XDG_RUNTIME_DIR=/tmp/xdg',
  ...display,
];
if (!repo) runArgs.push('--mount', `type=bind,source=${root},target=/src,readonly`);
if (!fresh)
  runArgs.push('--mount', `type=volume,source=${cacheVolume},target=/home/dev/.cargo/registry`);
runArgs.push(image, 'bash', '-c', containerScript(commit));
process.exit(docker(runArgs).status ?? 1);
