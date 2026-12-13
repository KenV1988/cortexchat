#!/usr/bin/env node
/**
 * Builds the CortexChat desktop application from this repository:
 * packages -> production web build -> self-contained web bundle ->
 * desktop shell dependencies -> native-module checks -> installer (Windows:
 * NSIS .exe) -> SHA-256 checksums.
 *
 * Used by the Windows launcher (installers/windows/build-installer.bat) and
 * by CI (.github/workflows/windows-desktop.yml, release-windows.yml), so all
 * run the same steps.
 *
 *   node scripts/build-desktop.mjs                 installer for this OS (Windows: NSIS)
 *   node scripts/build-desktop.mjs --dir           unpacked application only (any OS; used for tests)
 *   node scripts/build-desktop.mjs --win           Windows x64 installer from Linux or macOS (cross-build;
 *                                                  the result has NOT run on Windows until someone runs it there)
 *   node scripts/build-desktop.mjs --also-version 0.5.99   a second installer with another version (CI upgrade test)
 *   node scripts/build-desktop.mjs --skip-install  reuse installed dependencies
 *   node scripts/build-desktop.mjs --fast-compression   personal beta builds: 7-Zip level FAST_LEVEL instead of
 *                                                  electron-builder's level 9; a larger installer, built faster.
 *                                                  The same integrity checks apply (NSIS CRC of the whole file,
 *                                                  7-Zip CRC of every file, SHA256SUMS.txt). Releases use the default.
 *
 * It needs no administrator rights, changes no system setting, and writes
 * only inside this repository (dist-deploy/, apps/desktop/dist*) and
 * electron-builder's own download cache (%LOCALAPPDATA%\electron-builder).
 * It never touches an installed CortexChat or its data in %APPDATA%.
 *
 * Native modules: every native module in the bundle uses Node-API, so one
 * binary loads in Node and in Electron. better-sqlite3 (13+) ships those
 * binaries for every platform inside its npm package; nothing is rebuilt
 * for Electron and no C++ compiler is needed. The bundle is deployed with
 * real file copies in a flat layout, so it shares no file with the
 * workspace. For a cross-build the Windows variants of the platform
 * packages (sharp, canvas) are added at the exact versions the bundle pins.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { choosePnpm } from './lib/pnpm.mjs';
import { WIN_CODE_SIGN, appBuilderExpects, electronBuilderCacheDir, prepareWinCodeSign, sevenZipArgs } from './lib/win-code-sign.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(REPO, 'apps', 'desktop');
const DEPLOY = path.join(REPO, 'dist-deploy', 'web');
const WIN = process.platform === 'win32';
const MIN_FREE_GB = 6;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const DIR_ONLY = flag('--dir');
const CROSS_WIN = flag('--win') && !WIN;
const TARGET = WIN || CROSS_WIN ? 'win32' : process.platform;
const TARGET_ARCH = 'x64';
const SKIP_INSTALL = flag('--skip-install');
const ALSO_VERSION = option('--also-version');
const FAST_COMPRESSION = flag('--fast-compression');
/** 7-Zip level for --fast-compression, chosen from a measurement on the owner's PC (docs/PHASE6-VERIFICATION.md). */
const FAST_LEVEL = 3;
if (ALSO_VERSION !== undefined && !/^\d+\.\d+\.\d+$/.test(ALSO_VERSION)) fail('--also-version needs a version like 0.5.99');

let stepNo = 0;
function step(title) {
  stepNo += 1;
  console.log(`\n[${stepNo}] ${title}`);
}
function fail(message) {
  console.error(`\nBUILD FAILED: ${message}`);
  process.exit(1);
}

/**
 * On Windows, the npm/npx/pnpm/corepack .cmd shims can only be started through
 * the shell. Arguments are fixed by this script (paths of this repository), and
 * each one is quoted so a folder name with spaces stays one argument. A program
 * given by absolute path (node itself) is started directly, without a shell.
 */
const viaShell = (cmd) => WIN && !path.isAbsolute(cmd);
const quote = (a) => (/[\s&()^|<>"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
function spawnArgs(cmd, args) {
  return viaShell(cmd) ? [quote(cmd), args.map(quote)] : [cmd, args];
}
function run(cmd, args, { cwd = REPO, env = {} } = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const [c, a] = spawnArgs(cmd, args);
  const r = spawnSync(c, a, { cwd, stdio: 'inherit', env: { ...process.env, ...env }, shell: viaShell(cmd) });
  if (r.error) fail(`${cmd} could not be started: ${r.error.message}`);
  if (r.status !== 0) fail(`${cmd} ${args[0] ?? ''} exited with code ${r.status}`);
}
function capture(cmd, args, opts = {}) {
  const [c, a] = spawnArgs(cmd, args);
  const r = spawnSync(c, a, { cwd: REPO, encoding: 'utf8', shell: viaShell(cmd), ...opts });
  return r.status === 0 ? String(r.stdout).trim() : undefined;
}

// ---------- prerequisites ----------
step('Checking prerequisites');
const [major] = process.versions.node.split('.').map(Number);
if (major < 22) fail(`Node.js ${process.versions.node} is too old; install Node.js 22 LTS or newer from https://nodejs.org (22 is the minimum).`);
console.log(`Node.js ${process.versions.node}`);

const wantedPnpm = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).packageManager?.replace(/^pnpm@/, '') ?? '9.12.0';
// pnpm from PATH, corepack or npx: no global install and no administrator rights (scripts/lib/pnpm.mjs).
const found = choosePnpm(capture, wantedPnpm);
if (!found) fail(`pnpm ${wantedPnpm} is not available (not on PATH, and neither corepack nor npx could start it). Run: npm install -g pnpm@${wantedPnpm}`);
const PNPM = found.command;
console.log(`pnpm ${found.version}${found.via === 'PATH' ? '' : ` (through ${found.via})`}`);
const pnpm = (args, opts) => run(PNPM[0], [...PNPM.slice(1), ...args], { ...opts, env: { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', ...(opts?.env ?? {}) } });

if (!capture('npm', ['--version'])) fail('npm was not found (it comes with Node.js).');

// The installer is for 64-bit Windows on Intel/AMD processors; Node on another architecture would bundle the wrong binaries.
if (TARGET === 'win32' && process.arch !== 'x64') fail(`this Node.js is for ${process.arch}; the Windows installer is built for x64. Install the x64 version of Node.js 22 LTS.`);
console.log(`Architecture: ${process.arch}`);

// Git is not needed to build, but says which version of the code this is.
const gitBranch = capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
if (!gitBranch) console.log('Git: not found or not a Git checkout (fine; the version of the code cannot be shown).');
else {
  const commit = capture('git', ['rev-parse', '--short', 'HEAD']);
  const dirty = capture('git', ['status', '--porcelain', '--untracked-files=no']);
  console.log(`Code: branch ${gitBranch}, commit ${commit}${dirty ? ' (with local changes)' : ''}`);
  if (process.env.CORTEXCHAT_EXPECT_BRANCH && process.env.CORTEXCHAT_EXPECT_BRANCH !== gitBranch) {
    fail(`this checkout is on branch ${gitBranch}, not ${process.env.CORTEXCHAT_EXPECT_BRANCH}. Run: git checkout ${process.env.CORTEXCHAT_EXPECT_BRANCH}`);
  }
}

// Native modules ship as prebuilt Node-API binaries; no C++ compiler is needed. Downloads come from these hosts.
if (!SKIP_INSTALL || !fs.existsSync(path.join(DESKTOP, 'node_modules', 'electron', 'dist'))) {
  for (const url of ['https://registry.npmjs.org/', 'https://github.com/']) {
    const host = new URL(url).host;
    try {
      const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
      console.log(`Network: ${host} reachable (HTTP ${res.status})`);
    } catch (error) {
      fail(`${host} cannot be reached (${error.cause?.code ?? error.message}). The first build downloads packages and Electron from it; check the internet connection, proxy or firewall.`);
    }
  }
}

if (typeof fs.statfsSync === 'function') {
  const s = fs.statfsSync(REPO);
  const freeGb = (s.bavail * s.bsize) / 1024 ** 3;
  console.log(`Free disk space: ${freeGb.toFixed(1)} GB`);
  if (freeGb < MIN_FREE_GB) fail(`at least ${MIN_FREE_GB} GB of free disk space is needed (found ${freeGb.toFixed(1)} GB).`);
}

// ---------- workspace ----------
if (!SKIP_INSTALL) {
  step('Installing workspace dependencies');
  pnpm(['install', '--frozen-lockfile']);
}
step('Building packages');
pnpm(['--filter', './packages/*', 'run', 'build']);
step('Building the production web application');
// Always the default build folder; a development server uses its own (CORTEXCHAT_NEXT_DIST_DIR).
pnpm(['--filter', '@cortexchat/web', 'exec', 'next', 'build'], { env: { CORTEXCHAT_NEXT_DIST_DIR: '' } });

step('Creating the self-contained web bundle (real copies, no links into the package store)');
if (!DEPLOY.startsWith(path.join(REPO, 'dist-deploy'))) fail('unexpected bundle path');
fs.rmSync(path.join(REPO, 'dist-deploy'), { recursive: true, force: true });
pnpm(['--config.package-import-method=copy', '--config.node-linker=hoisted', '--filter', '@cortexchat/web', 'deploy', '--prod', DEPLOY]);
fs.copyFileSync(path.join(REPO, 'config', 'models.yaml'), path.join(DEPLOY, 'models.yaml'));
fs.cpSync(path.join(REPO, 'packages', 'db', 'drizzle'), path.join(DEPLOY, 'drizzle'), { recursive: true });
if (!fs.existsSync(path.join(DEPLOY, '.next', 'BUILD_ID'))) fail('the bundle has no production build (.next/BUILD_ID)');
// The compiler's cache is only for the next build — `next start` never reads it — and a development
// server run in this folder leaves its own copy there too (170 MB in the 0.6.6 build before this line).
fs.rmSync(path.join(DEPLOY, '.next', 'cache', 'webpack'), { recursive: true, force: true });
for (const pkg of ['@cortexchat/documents', '@cortexchat/research', '@cortexchat/artifacts', '@cortexchat/db', 'better-sqlite3', 'sharp', 'next']) {
  // Packages with an "exports" map do not export package.json, so look for the installed folder itself.
  if (!fs.existsSync(path.join(DEPLOY, 'node_modules', ...pkg.split('/'), 'package.json'))) fail(`the bundle is missing ${pkg}`);
}
// Text recognition language data is bundled, never downloaded at run time.
for (const lang of ['eng', 'est']) {
  const dir = path.join(DEPLOY, 'node_modules', '@tesseract.js-data', lang, '4.0.0_best_int');
  if (!fs.existsSync(path.join(dir, `${lang}.traineddata.gz`))) fail(`the bundle is missing the text recognition data for ${lang}`);
}
console.log('Bundle complete.');

// ---------- desktop shell ----------
step('Installing desktop shell dependencies (Electron, electron-builder)');
run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: DESKTOP });
// Newer Electron packages fetch their binary on first use instead of at install; fetch it now (from GitHub releases).
if (!fs.existsSync(path.join(DESKTOP, 'node_modules', 'electron', 'path.txt'))) run(process.execPath, [path.join('node_modules', 'electron', 'install.js')], { cwd: DESKTOP });

if (CROSS_WIN) {
  step('Adding the Windows x64 variants of platform-specific native packages (cross-build)');
  addTargetVariants('win32-x64');
}

step('Checking native modules');
const electronVersion = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const sqlitePrebuild = path.join(DEPLOY, 'node_modules', 'better-sqlite3', 'prebuilds', `${TARGET}-${TARGET_ARCH}.node`);
if (!fs.existsSync(sqlitePrebuild)) fail(`the bundle has no better-sqlite3 binary for ${TARGET}-${TARGET_ARCH} (better-sqlite3 13 or newer ships one)`);
if (fs.existsSync(path.join(DEPLOY, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'))) {
  fail('the bundle has a compiled better-sqlite3 that would be loaded instead of the shipped Node-API binary; delete dist-deploy and build again');
}
for (const pkg of TARGET === 'win32' ? ['@img/sharp-win32-x64', '@napi-rs/canvas-win32-x64-msvc'] : []) {
  if (!fs.existsSync(path.join(DEPLOY, 'node_modules', ...pkg.split('/'), 'package.json'))) fail(`the bundle is missing ${pkg}`);
}
const probe = "const D=require(require.resolve('better-sqlite3',{paths:[process.cwd()]}));new D(':memory:').prepare('select 1').get();console.log('ok')";
if (TARGET === process.platform) {
  const electronBin = path.join(DESKTOP, 'node_modules', 'electron', 'dist', WIN ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron');
  const electronOk = spawnSync(electronBin, ['-e', probe], { cwd: DEPLOY, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  if (electronOk.status !== 0 || !/ok/.test(electronOk.stdout)) fail(`the bundle's better-sqlite3 does not load in Electron ${electronVersion}:\n${electronOk.stderr}`);
  console.log(`Bundle: better-sqlite3 loads in Electron ${electronVersion}.`);
} else console.log(`Bundle: Windows binaries present; they cannot be loaded on ${process.platform}, so loading them is left to Windows.`);
const nodeOk = spawnSync(process.execPath, ['-e', probe], { cwd: path.join(REPO, 'apps', 'web'), encoding: 'utf8' });
if (nodeOk.status !== 0) fail(`the workspace copy of better-sqlite3 does not load in Node:\n${nodeOk.stderr}`);
console.log('Workspace: loads in Node.');

// ---------- package ----------
if (CROSS_WIN) {
  // electron-builder writes the program's icon and version with a Windows tool and creates the uninstaller by running
  // the installer, both through Wine; without a working Wine no Windows package can be finished here.
  const wine = spawnSync('wine', ['cmd', '/c', 'exit', '0'], { encoding: 'utf8', env: { ...process.env, WINEDEBUG: '-all' }, timeout: 120000 });
  if (wine.status !== 0) {
    fail('a Windows package can be built on ' + process.platform + ' only with a working Wine (https://electron.build/multi-platform-build), and Wine ' + (wine.error ? 'is not installed' : 'did not run (exit ' + (wine.status ?? wine.signal) + ')') + ' here. Build on Windows instead: installers\\windows\\build-installer.bat');
  }
}
if (!DIR_ONLY && TARGET !== 'win32') fail('an installer is built for Windows only: run this on Windows, add --win for a cross-build, or use --dir');
const builderTarget = DIR_ONLY ? ['--dir', ...(CROSS_WIN ? ['--win', '--x64'] : [])] : ['--win', 'nsis', '--x64'];
step(DIR_ONLY ? 'Packaging the unpacked application' : `Building the Windows installer (unsigned${CROSS_WIN ? ', cross-built on ' + process.platform : ''})`);
for (const d of ['dist', 'dist-old']) fs.rmSync(path.join(DESKTOP, d), { recursive: true, force: true });
if (WIN) await prepareWindowsTools();
const builderEnv = { CSC_IDENTITY_AUTO_DISCOVERY: 'false', ...(FAST_COMPRESSION ? { ELECTRON_BUILDER_COMPRESSION_LEVEL: String(FAST_LEVEL) } : {}) };
if (FAST_COMPRESSION) console.log(`Beta build: 7-Zip compression level ${FAST_LEVEL} (release builds use 9).`);
run('npx', ['--no-install', 'electron-builder', ...builderTarget, '--publish', 'never'], { cwd: DESKTOP, env: builderEnv });
if (ALSO_VERSION && !DIR_ONLY) {
  step(`Building a second installer with version ${ALSO_VERSION} (upgrade test)`);
  run('npx', ['--no-install', 'electron-builder', ...builderTarget, '--publish', 'never', `-c.extraMetadata.version=${ALSO_VERSION}`, '-c.directories.output=dist-old'], { cwd: DESKTOP, env: builderEnv });
}

// ---------- result ----------
step('Result');
const version = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version;
if (DIR_ONLY) {
  const unpacked = fs.readdirSync(path.join(DESKTOP, 'dist')).find((d) => d.endsWith('-unpacked'));
  if (!unpacked) fail('no unpacked application was produced');
  console.log(`Unpacked application: ${path.join(DESKTOP, 'dist', unpacked)}`);
  process.exit(0);
}
const exe = path.join(DESKTOP, 'dist', `CortexChat-Setup-${version}.exe`);
if (!fs.existsSync(exe)) fail(`the installer was not produced (${exe})`);
const hash = createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
fs.writeFileSync(path.join(DESKTOP, 'dist', 'SHA256SUMS.txt'), `${hash}  ${path.basename(exe)}\n`);
const mb = (fs.statSync(exe).size / 1024 ** 2).toFixed(1);
console.log(`\nInstaller: ${exe}`);
console.log(`Size:      ${mb} MB`);
console.log(`SHA-256:   ${hash}`);
console.log(`Checksum file: ${path.join(DESKTOP, 'dist', 'SHA256SUMS.txt')}`);
console.log('\nThis is an UNSIGNED development build. Windows SmartScreen will warn before it runs.');
if (CROSS_WIN) console.log(`It was built on ${process.platform}. It has not run on Windows until someone installs and checks it there.`);

/**
 * Unpacks electron-builder's winCodeSign tools without their macOS symbolic links,
 * which Windows cannot create without administrator rights or Developer Mode
 * (scripts/lib/win-code-sign.mjs). Same archive, same SHA-512 check as electron-builder.
 */
async function prepareWindowsTools() {
  const appBuilder = path.join(DESKTOP, 'node_modules', 'app-builder-bin', 'win', 'x64', 'app-builder.exe');
  if (!appBuilderExpects(appBuilder)) {
    console.log(`electron-builder no longer expects ${WIN_CODE_SIGN.name} with the pinned checksum; leaving its download to electron-builder.`);
    return;
  }
  const sevenZip = path.join(DESKTOP, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
  if (!fs.existsSync(sevenZip)) fail(`7-Zip from electron-builder was not found (${sevenZip})`);
  try {
    const r = await prepareWinCodeSign({
      cacheDir: electronBuilderCacheDir(),
      extract: (archive, out) => spawnSync(sevenZip, sevenZipArgs(archive, out), { stdio: ['ignore', 'ignore', 'inherit'] }).status === 0,
      log: (m) => console.log(m),
    });
    if (r.status === 'present') console.log(`${WIN_CODE_SIGN.name}: already in electron-builder's cache`);
  } catch (error) {
    fail(`${error.message}. Check the internet connection to github.com and run this file again.`);
  }
}

/**
 * For a cross-build: puts the target's variant of each platform-specific
 * package into the bundle, at the exact version the parent package pins.
 * Fetched with `npm pack` from the npm registry and unpacked in place.
 */
function addTargetVariants(suffix) {
  const nm = path.join(DEPLOY, 'node_modules');
  const parents = [];
  for (const entry of fs.readdirSync(nm)) {
    const dirs = entry.startsWith('@') ? fs.readdirSync(path.join(nm, entry)).map((d) => path.join(entry, d)) : [entry];
    for (const d of dirs) {
      const file = path.join(nm, d, 'package.json');
      if (fs.existsSync(file)) parents.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  }
  const tmp = fs.mkdtempSync(path.join(REPO, 'dist-deploy', 'variants-'));
  for (const parent of parents) {
    for (const [name, version] of Object.entries(parent.optionalDependencies ?? {})) {
      // @next/swc compiles source; it is needed to build, not to run the bundle.
      if (!name.endsWith(suffix) && !name.endsWith(`${suffix}-msvc`)) continue;
      if (name.startsWith('@next/swc')) continue;
      const dest = path.join(nm, ...name.split('/'));
      if (fs.existsSync(path.join(dest, 'package.json'))) continue;
      const out = spawnSync('npm', ['pack', `${name}@${version}`, '--pack-destination', tmp, '--silent'], { encoding: 'utf8' });
      const tgz = out.status === 0 ? path.join(tmp, out.stdout.trim().split('\n').pop()) : '';
      if (!tgz || !fs.existsSync(tgz)) fail(`could not fetch ${name}@${version} for the Windows bundle`);
      fs.mkdirSync(dest, { recursive: true });
      const untar = spawnSync('tar', ['-xzf', tgz, '-C', dest, '--strip-components=1'], { stdio: 'inherit' });
      if (untar.status !== 0) fail(`could not unpack ${name}`);
      console.log(`added ${name}@${version} (for ${parent.name})`);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
