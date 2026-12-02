// Prepares a new machine for building PMTV. It checks the native toolchain before Cargo
// runs and, unless disabled, installs whatever is missing:
//   Windows: Microsoft C++ Build Tools, the WebView2 runtime and Rust (rustup).
//   Linux:   C toolchain, pkg-config, WebKitGTK/GTK/libsoup/D-Bus headers, libVLC 3 and Rust.
//   macOS:   VLC 3 through Homebrew when available, and Rust.
// `node scripts/preflight.mjs` only reports; `--install` installs. PMTV_NO_AUTO_INSTALL=1
// turns installation off and PMTV_SKIP_PREFLIGHT=1 skips everything.
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const downloads = path.join(os.tmpdir(), 'pmtv-setup');

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
  return result.error ? null : result;
}

function succeeds(command, args) {
  return run(command, args)?.status === 0;
}

/** Makes a rustup installation usable without opening a new terminal. */
export function addCargoToPath() {
  const bin = path.join(process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo'), 'bin');
  const entries = (process.env.PATH ?? '').split(path.delimiter);
  if (existsSync(bin) && !entries.includes(bin)) {
    const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
    process.env[key] = [bin, ...entries].join(path.delimiter);
  }
}

export async function download(url, filename) {
  await mkdir(downloads, { recursive: true });
  const file = path.join(downloads, filename);
  console.log(`Downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot download ${url}: HTTP ${response.status}`);
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

function powershellQuote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Runs an installer that may need administrator rights; Windows shows its UAC prompt. */
export function runElevated(file, args) {
  const script = `$p = Start-Process -FilePath ${powershellQuote(file)} -ArgumentList ${powershellQuote(args)} -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
  const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'inherit',
  });
  return result?.status ?? 1;
}

// ---------------------------------------------------------------------------------------
// Rust

function minimumRust() {
  const manifest = readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  return manifest.match(/^rust-version\s*=\s*"([\d.]+)"/m)?.[1] ?? '1.0';
}

function older(version, minimum) {
  const a = version.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) < (b[index] ?? 0);
  }
  return false;
}

function rustupTarget() {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  if (windows) return `${arch}-pc-windows-msvc`;
  if (process.platform === 'darwin') return `${arch}-apple-darwin`;
  return `${arch}-unknown-linux-gnu`;
}

async function installRust() {
  const target = rustupTarget();
  const name = windows ? 'rustup-init.exe' : 'rustup-init';
  const file = await download(`https://static.rust-lang.org/rustup/dist/${target}/${name}`, name);
  if (!windows) chmodSync(file, 0o755);
  const args = ['-y', '--profile', 'minimal', '--default-toolchain', 'stable'];
  if (windows) args.push('--default-host', target);
  const result = run(file, args, { stdio: 'inherit' });
  addCargoToPath();
  return result?.status === 0;
}

function checkRust(issues) {
  const rustc = run('rustc', ['-vV']);
  if (!rustc || rustc.status !== 0 || !succeeds('cargo', ['-V'])) {
    issues.push({
      level: 'error',
      message: 'Rust is not installed (or not on PATH).',
      manual: 'Install it from https://rustup.rs',
      fix: installRust,
    });
    return;
  }
  const version = rustc.stdout.match(/^release:\s*([\d.]+)/m)?.[1];
  const host = rustc.stdout.match(/^host:\s*(\S+)/m)?.[1] ?? '';
  const minimum = minimumRust();
  if (version && older(version, minimum))
    issues.push({
      level: 'error',
      message: `Rust ${version} is too old; PMTV needs ${minimum} or newer.`,
      manual: 'rustup update stable',
      fix: () =>
        run('rustup', ['update', 'stable', '--no-self-update'], { stdio: 'inherit' })?.status === 0,
    });
  if (windows && host && !host.endsWith('windows-msvc'))
    issues.push({
      level: 'warning',
      message: `The default Rust toolchain is ${host}; PMTV is built with MSVC.`,
      manual: 'rustup default stable-x86_64-pc-windows-msvc',
    });
}

// ---------------------------------------------------------------------------------------
// Windows

function hasMsvc() {
  const programFiles = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) return false;
  const tools = run(vswhere, [
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath',
  ]);
  return Boolean(tools?.stdout?.trim());
}

function hasWindowsSdk() {
  const programFiles = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  return existsSync(path.join(programFiles, 'Windows Kits', '10', 'Lib'));
}

async function installMsvc() {
  const file = await download(
    'https://aka.ms/vs/17/release/vs_BuildTools.exe',
    'vs_BuildTools.exe',
  );
  console.log(
    'Installing the Microsoft C++ Build Tools. Accept the administrator prompt; this can take several minutes…',
  );
  const code = runElevated(
    file,
    '--passive --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended',
  );
  // 3010: installed, a restart is recommended.
  return (code === 0 || code === 3010) && hasMsvc();
}

function hasWebView2() {
  const client = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  return [
    `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${client}`,
    `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${client}`,
    `HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${client}`,
  ].some((key) => {
    const result = run('reg.exe', ['query', key, '/v', 'pv']);
    return result?.status === 0 && !/\b0\.0\.0\.0\b/.test(result.stdout);
  });
}

async function installWebView2() {
  const file = await download(
    'https://go.microsoft.com/fwlink/p/?LinkId=2124703',
    'MicrosoftEdgeWebview2Setup.exe',
  );
  run(file, ['/silent', '/install'], { stdio: 'inherit' });
  return hasWebView2();
}

function checkWindows(issues) {
  if (!hasMsvc())
    issues.push({
      level: 'error',
      message: 'The Microsoft C++ Build Tools (MSVC) are missing; Rust needs them to link.',
      manual:
        'winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"',
      fix: installMsvc,
    });
  else if (!hasWindowsSdk())
    issues.push({
      level: 'error',
      message: 'No Windows 10/11 SDK was found.',
      manual: 'Add a Windows SDK in the Visual Studio Installer (Build Tools > Modify).',
      fix: installMsvc,
    });
  if (!hasWebView2())
    issues.push({
      level: 'error',
      message: 'The Microsoft Edge WebView2 runtime is missing.',
      manual: 'https://developer.microsoft.com/microsoft-edge/webview2/',
      fix: installWebView2,
    });
}

// ---------------------------------------------------------------------------------------
// Linux

const linuxPackages = {
  apt: {
    build: [
      'build-essential',
      'pkg-config',
      'libwebkit2gtk-4.1-dev',
      'libgtk-3-dev',
      'libsoup-3.0-dev',
      'libjavascriptcoregtk-4.1-dev',
      'libdbus-1-dev',
    ],
    vlc: ['libvlc5', 'vlc-plugin-base', 'vlc-plugin-video-output', 'vlc-plugin-access-extra'],
    refresh: ['apt-get', 'update'],
    install: ['apt-get', 'install', '-y', '--no-install-recommends'],
    env: { DEBIAN_FRONTEND: 'noninteractive' },
  },
  dnf: {
    build: [
      'gcc',
      'gcc-c++',
      'make',
      'pkgconf-pkg-config',
      'webkit2gtk4.1-devel',
      'gtk3-devel',
      'libsoup3-devel',
      'dbus-devel',
    ],
    vlc: ['vlc'],
    install: ['dnf', 'install', '-y'],
  },
  pacman: {
    build: ['base-devel', 'pkgconf', 'webkit2gtk-4.1', 'gtk3', 'libsoup3', 'dbus'],
    vlc: ['vlc'],
    install: ['pacman', '-S', '--needed', '--noconfirm'],
  },
  zypper: {
    build: ['gcc', 'gcc-c++', 'make', 'pkgconf', 'webkit2gtk3-devel', 'gtk3-devel', 'dbus-1-devel'],
    vlc: ['vlc'],
    install: ['zypper', '--non-interactive', 'install'],
  },
};

export function linuxManager() {
  let distribution = '';
  try {
    const release = readFileSync('/etc/os-release', 'utf8');
    const value = (key) => release.match(new RegExp(`^${key}="?([^"\\n]*)`, 'm'))?.[1] ?? '';
    distribution = `${value('ID')} ${value('ID_LIKE')}`;
  } catch {
    /* Unknown distribution. */
  }
  if (/\b(debian|ubuntu)\b/.test(distribution)) return linuxPackages.apt;
  if (/\b(fedora|rhel|centos)\b/.test(distribution)) return linuxPackages.dnf;
  if (/\barch\b/.test(distribution)) return linuxPackages.pacman;
  if (/\b(suse|opensuse)\b/.test(distribution)) return linuxPackages.zypper;
  return null;
}

export function installLinuxPackages(manager, packages) {
  const root = process.getuid?.() === 0;
  if (!root && !succeeds('sudo', ['--version'])) return false;
  const elevate = (command) => (root ? command : ['sudo', ...command]);
  const options = { stdio: 'inherit', env: { ...process.env, ...manager.env } };
  console.log(`Installing ${packages.join(' ')} (your password may be requested)…`);
  if (manager.refresh) {
    const [command, ...args] = elevate(manager.refresh);
    run(command, args, options);
  }
  const [command, ...args] = elevate([...manager.install, ...packages]);
  return run(command, args, options)?.status === 0;
}

function checkLinux(issues) {
  const manager = linuxManager();
  const manual = (kind) =>
    manager
      ? `sudo ${manager.install.join(' ')} ${manager[kind].join(' ')}`
      : 'See https://v2.tauri.app/start/prerequisites/#linux and docs/native-playback.md';
  const fix = (kind) => (manager ? () => installLinuxPackages(manager, manager[kind]) : undefined);
  const compiler = ['cc', 'gcc', 'clang'].some((name) => succeeds(name, ['--version']));
  const pkgConfig = succeeds('pkg-config', ['--version']);
  const modules = ['webkit2gtk-4.1', 'javascriptcoregtk-4.1', 'libsoup-3.0', 'gtk+-3.0', 'dbus-1'];
  const missing = pkgConfig
    ? modules.filter((name) => !succeeds('pkg-config', ['--exists', name]))
    : modules;
  if (!compiler || !pkgConfig || missing.length) {
    const parts = [
      !compiler && 'a C compiler',
      !pkgConfig && 'pkg-config',
      missing.length && `development libraries (${missing.join(', ')})`,
    ].filter(Boolean);
    issues.push({
      level: 'error',
      message: `Missing ${parts.join(', ')}.`,
      manual: manual('build'),
      fix: fix('build'),
    });
  }
  const loader = run('/sbin/ldconfig', ['-p']) ?? run('ldconfig', ['-p']);
  if (loader?.status === 0 && !/libvlc\.so\.5\b/.test(loader.stdout))
    issues.push({
      level: 'warning',
      message: 'libVLC 3 (libvlc.so.5) is not installed; PMTV builds without it but cannot play.',
      manual: manual('vlc'),
      fix: fix('vlc'),
    });
}

// ---------------------------------------------------------------------------------------
// macOS

function checkMac(issues) {
  if (!succeeds('xcode-select', ['-p']))
    issues.push({
      level: 'error',
      message: 'The Xcode Command Line Tools are missing.',
      manual: 'xcode-select --install',
    });
  if (!existsSync('/Applications/VLC.app/Contents/MacOS') && !process.env.PMTV_LIBVLC_DIR)
    issues.push({
      level: 'error',
      message: 'VLC 3 is not installed in /Applications.',
      manual: 'brew install --cask vlc',
      fix: succeeds('brew', ['--version'])
        ? () => run('brew', ['install', '--cask', 'vlc'], { stdio: 'inherit' })?.status === 0
        : undefined,
    });
}

// ---------------------------------------------------------------------------------------

function inspect() {
  const issues = [];
  // Order matters: on Windows, rustup expects MSVC to be present already.
  if (windows) checkWindows(issues);
  if (process.platform === 'linux') checkLinux(issues);
  if (process.platform === 'darwin') checkMac(issues);
  checkRust(issues);
  return issues;
}

function report(issues) {
  for (const issue of issues.filter((item) => item.level === 'warning'))
    console.warn(`PMTV setup warning: ${issue.message}\n  ${issue.manual}\n`);
  const errors = issues.filter((item) => item.level === 'error');
  if (!errors.length) return true;
  console.error(
    `PMTV cannot build on this machine yet:\n\n${errors
      .map((issue) => `- ${issue.message}\n  ${issue.manual}`)
      .join(
        '\n\n',
      )}\n\nRun \`npm run setup\` to install the missing pieces, or set PMTV_SKIP_PREFLIGHT=1 to skip these checks.`,
  );
  return false;
}

/**
 * Checks the toolchain and, when `install` is true, installs what is missing.
 * Exits the process when an error remains.
 */
export async function preflight({ install = false } = {}) {
  if (process.env.PMTV_SKIP_PREFLIGHT === '1') return;
  addCargoToPath();
  let issues = inspect();
  const allowed = install && process.env.PMTV_NO_AUTO_INSTALL !== '1' && !process.env.CI;
  const fixable = issues.filter((issue) => issue.fix);
  if (allowed && fixable.length) {
    console.log('PMTV is installing missing build prerequisites…\n');
    const seen = new Set();
    for (const issue of fixable) {
      if (seen.has(issue.fix)) continue;
      seen.add(issue.fix);
      try {
        if (!(await issue.fix())) console.warn(`Automatic installation failed: ${issue.message}`);
      } catch (error) {
        console.warn(`Automatic installation failed: ${error.message}`);
      }
    }
    issues = inspect();
  }
  if (!report(issues)) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await preflight({ install: process.argv.includes('--install') });
  console.log('PMTV native toolchain looks ready.');
}
