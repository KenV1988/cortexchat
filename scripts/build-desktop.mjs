#!/usr/bin/env node
/**
 * Builds the CortexChat desktop application from this repository:
 * packages -> production web build -> self-contained web bundle ->
 * desktop shell dependencies -> better-sqlite3 rebuilt for Electron ->
 * installer (Windows: NSIS .exe) -> SHA-256 checksums.
 *
 * Used by the Windows launcher (installers/windows/build-installer.bat) and
 * by CI (.github/workflows/windows-desktop.yml), so both run the same steps.
 *
 *   node scripts/build-desktop.mjs                 installer for this OS (Windows: NSIS)
 *   node scripts/build-desktop.mjs --dir           unpacked application only (any OS; used for tests)
 *   node scripts/build-desktop.mjs --also-version 0.5.99   a second installer with another version (CI upgrade test)
 *   node scripts/build-desktop.mjs --skip-install  reuse installed dependencies
 *
 * It needs no administrator rights, changes no system setting, and writes
 * only inside this repository (dist-deploy/, apps/desktop/dist*). It never
 * touches an installed CortexChat or its data in %APPDATA%.
 *
 * Native modules: the web bundle is deployed with real file copies
 * (package-import-method=copy, flat node_modules without links). The Electron
 * build of better-sqlite3 then replaces only the bundle's copy; the workspace copy that tests and
 * `pnpm start` use stays built for Node. Both are checked at the end.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const SKIP_INSTALL = flag('--skip-install');
const ALSO_VERSION = option('--also-version');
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
if (major < 20) fail(`Node.js ${process.versions.node} is too old; install Node.js 22 LTS (20 is the minimum).`);
console.log(`Node.js ${process.versions.node}`);

const wantedPnpm = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).packageManager?.replace(/^pnpm@/, '') ?? '9.12.0';
// pnpm through corepack (bundled with Node) needs no global install and no administrator rights.
let PNPM = ['pnpm'];
const direct = capture('pnpm', ['--version']);
if (!direct || !direct.startsWith(wantedPnpm.split('.')[0] + '.')) {
  const viaCorepack = capture('corepack', [`pnpm@${wantedPnpm}`, '--version'], { env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } });
  if (!viaCorepack) fail(`pnpm ${wantedPnpm} is not available. Run: corepack enable  (or: npm install -g pnpm@${wantedPnpm})`);
  PNPM = ['corepack', `pnpm@${wantedPnpm}`];
  console.log(`pnpm ${viaCorepack} (through corepack)`);
} else console.log(`pnpm ${direct}`);
const pnpm = (args, opts) => run(PNPM[0], [...PNPM.slice(1), ...args], { ...opts, env: { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', ...(opts?.env ?? {}) } });

if (!capture('npm', ['--version'])) fail('npm was not found (it comes with Node.js).');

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

step('Fetching the Electron build of better-sqlite3 for the bundle');
// Only the bundle's own copy is replaced. (@electron/rebuild was not used: it also
// walks up into the repository's node_modules and rebuilt the workspace copy that
// the tests and `pnpm start` load in Node.)
const electronVersion = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const sqliteDir = path.join(DEPLOY, 'node_modules', 'better-sqlite3');
const prebuildInstall = path.join(DEPLOY, 'node_modules', 'prebuild-install', 'bin.js');
const target = ['--runtime', 'electron', '--target', electronVersion, '--arch', process.arch, '--platform', process.platform];
const fetched = fs.existsSync(prebuildInstall) && spawnSync(process.execPath, [prebuildInstall, ...target, '--verbose'], { cwd: sqliteDir, stdio: 'inherit' }).status === 0;
if (fetched) console.log(`Ready-made better-sqlite3 for Electron ${electronVersion} installed in the bundle.`);
else {
  console.log('No ready-made build could be downloaded; compiling (needs Visual Studio Build Tools with the C++ workload on Windows).');
  run(process.execPath, [path.join(DESKTOP, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'), 'rebuild', '--release', `--target=${electronVersion}`, `--arch=${process.arch}`, '--dist-url=https://electronjs.org/headers'], { cwd: sqliteDir });
}

step('Checking native modules for both runtimes');
const electronBin = path.join(DESKTOP, 'node_modules', 'electron', 'dist', WIN ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron');
const probe = "const D=require(require.resolve('better-sqlite3',{paths:[process.cwd()]}));new D(':memory:').prepare('select 1').get();console.log('ok')";
const electronOk = spawnSync(electronBin, ['-e', probe], { cwd: DEPLOY, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
if (electronOk.status !== 0 || !/ok/.test(electronOk.stdout)) fail(`the bundle's better-sqlite3 does not load in Electron:\n${electronOk.stderr}`);
console.log('Bundle: loads in Electron.');
const nodeOk = spawnSync(process.execPath, ['-e', probe], { cwd: path.join(REPO, 'apps', 'web'), encoding: 'utf8' });
if (nodeOk.status !== 0) fail(`the workspace copy of better-sqlite3 no longer loads in Node (it must not be changed by the Electron rebuild):\n${nodeOk.stderr}`);
console.log('Workspace: still loads in Node.');

// ---------- package ----------
if (!DIR_ONLY && !WIN) fail('an installer can only be built on Windows; use --dir elsewhere');
const builderTarget = DIR_ONLY ? ['--dir'] : ['--win', 'nsis'];
step(DIR_ONLY ? 'Packaging the unpacked application' : 'Building the Windows installer (unsigned)');
for (const d of ['dist', 'dist-old']) fs.rmSync(path.join(DESKTOP, d), { recursive: true, force: true });
run('npx', ['--no-install', 'electron-builder', ...builderTarget, '--publish', 'never'], { cwd: DESKTOP, env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
if (ALSO_VERSION && !DIR_ONLY) {
  step(`Building a second installer with version ${ALSO_VERSION} (upgrade test)`);
  run('npx', ['--no-install', 'electron-builder', ...builderTarget, '--publish', 'never', `-c.extraMetadata.version=${ALSO_VERSION}`, '-c.directories.output=dist-old'], { cwd: DESKTOP, env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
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
