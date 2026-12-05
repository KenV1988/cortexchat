const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// better-sqlite3 13 ships Node-API binaries in prebuilds/ and sets "gypfile": false,
// but pnpm still runs `node-gyp rebuild` for any package with a binding.gyp. On Windows
// that needs a matching C++ toolset (Node 24+ headers ask for ClangCL) and failed the
// installer build; elsewhere it produced a build/Release copy that build-desktop.mjs
// refuses. The workspace must tell pnpm never to compile it.
test('pnpm never compiles better-sqlite3 (the shipped Node-API binary is used)', () => {
  const root = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));
  assert.ok(Array.isArray(root.pnpm?.neverBuiltDependencies), 'package.json pnpm.neverBuiltDependencies is missing');
  assert.ok(root.pnpm.neverBuiltDependencies.includes('better-sqlite3'));
});

// electron-builder's own unpacking of winCodeSign failed on Windows without administrator rights or
// Developer Mode ("A required privilege is not held by the client"): the archive holds two macOS
// symbolic links. scripts/lib/win-code-sign.mjs prepares the cache without them, after the same checksum.
const os = require('node:os');
const crypto = require('node:crypto');
const repo = path.join(__dirname, '..', '..', '..');
const loadWcs = () => import(require('node:url').pathToFileURL(path.join(repo, 'scripts', 'lib', 'win-code-sign.mjs')).href);

function fakeSpec(bytes) {
  return { name: 'winCodeSign-test', url: 'https://example.invalid/w.7z', sha512: crypto.createHash('sha512').update(bytes).digest('base64'), maxBytes: 1024, marker: 'rcedit-x64.exe' };
}
const okFetch = (bytes) => async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes });
const tmpCache = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wcs-'));

test('winCodeSign is unpacked without the darwin folder (the symbolic links)', async () => {
  const { sevenZipArgs } = await loadWcs();
  const args = sevenZipArgs('a.7z', 'out');
  assert.ok(args.includes('-xr!darwin'));
  assert.equal(args[0], 'x');
});

test('winCodeSign: checksum mismatch is refused and leaves nothing behind', async () => {
  const { prepareWinCodeSign } = await loadWcs();
  const cacheDir = tmpCache();
  const spec = { ...fakeSpec(Buffer.from('good')), sha512: 'not-the-hash' };
  let extracted = false;
  await assert.rejects(
    prepareWinCodeSign({ cacheDir, spec, fetchImpl: okFetch(Buffer.from('tampered')), extract: () => (extracted = true) }),
    /SHA-512/,
  );
  assert.equal(extracted, false);
  assert.ok(!fs.existsSync(path.join(cacheDir, 'winCodeSign', spec.name)));
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

test('winCodeSign: verified archive is unpacked into the folder electron-builder uses', async () => {
  const { prepareWinCodeSign } = await loadWcs();
  const cacheDir = tmpCache();
  const bytes = Buffer.from('archive');
  const spec = fakeSpec(bytes);
  const r = await prepareWinCodeSign({
    cacheDir, spec, fetchImpl: okFetch(bytes),
    extract: (archive, out) => { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'rcedit-x64.exe'), 'x'); return true; },
  });
  assert.equal(r.status, 'prepared');
  assert.ok(fs.existsSync(path.join(cacheDir, 'winCodeSign', spec.name, 'rcedit-x64.exe')));
  assert.deepEqual(fs.readdirSync(path.join(cacheDir, 'winCodeSign')), [spec.name]);
  // A second run downloads nothing.
  const again = await prepareWinCodeSign({ cacheDir, spec, fetchImpl: () => assert.fail('downloaded again'), extract: () => assert.fail('unpacked again') });
  assert.equal(again.status, 'present');
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

test('winCodeSign: a failed extraction leaves no partial folder', async () => {
  const { prepareWinCodeSign } = await loadWcs();
  const cacheDir = tmpCache();
  const bytes = Buffer.from('archive');
  const spec = fakeSpec(bytes);
  await assert.rejects(prepareWinCodeSign({ cacheDir, spec, fetchImpl: okFetch(bytes), extract: () => false }), /unpacked/);
  assert.deepEqual(fs.readdirSync(path.join(cacheDir, 'winCodeSign')), []);
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

test('winCodeSign: cache folder follows ELECTRON_BUILDER_CACHE, else LOCALAPPDATA', async () => {
  const { electronBuilderCacheDir } = await loadWcs();
  assert.equal(electronBuilderCacheDir({ ELECTRON_BUILDER_CACHE: path.join(os.tmpdir(), 'ebc') }), path.join(os.tmpdir(), 'ebc'));
  assert.equal(electronBuilderCacheDir({ LOCALAPPDATA: path.join(os.tmpdir(), 'lad') }), path.join(os.tmpdir(), 'lad', 'electron-builder', 'Cache'));
});

test('winCodeSign: the pinned checksum is the one the installed app-builder verifies', async (t) => {
  const { WIN_CODE_SIGN, appBuilderExpects } = await loadWcs();
  const exe = path.join(__dirname, '..', 'node_modules', 'app-builder-bin', 'win', 'x64', 'app-builder.exe');
  if (!fs.existsSync(exe)) return t.skip('electron-builder is not installed in apps/desktop');
  assert.ok(appBuilderExpects(exe, WIN_CODE_SIGN.sha512));
  assert.equal(appBuilderExpects(exe, 'A'.repeat(86) + '=='), false);
});

// Node.js 25+ no longer ships corepack, so on Node 26 the launcher found no pnpm at all and stopped.
const loadPnpm = () => import(require('node:url').pathToFileURL(path.join(repo, 'scripts', 'lib', 'pnpm.mjs')).href);
const fakeCapture = (answers) => (cmd, args) => answers[`${cmd} ${args[0]}`];

test('pnpm: without pnpm on PATH and without corepack (Node 25+), npx starts the pinned pnpm', async () => {
  const { choosePnpm } = await loadPnpm();
  const r = choosePnpm(fakeCapture({ 'npx --yes': '9.12.0' }), '9.12.0');
  assert.deepEqual(r, { command: ['npx', '--yes', 'pnpm@9.12.0'], version: '9.12.0', via: 'npx' });
});

test('pnpm: PATH first, corepack next, nothing found is reported', async () => {
  const { choosePnpm } = await loadPnpm();
  assert.equal(choosePnpm(fakeCapture({ 'pnpm --version': '9.15.0' }), '9.12.0').via, 'PATH');
  // A different major version on PATH is not used.
  assert.equal(choosePnpm(fakeCapture({ 'pnpm --version': '10.1.0', 'corepack pnpm@9.12.0': '9.12.0' }), '9.12.0').via, 'corepack');
  assert.equal(choosePnpm(fakeCapture({}), '9.12.0'), undefined);
});

// NSIS's Estonian language file lacks the MultiUser strings; with electron-builder's default -WX the
// Windows installer could not be built at all while Estonian is an installer language.
test('NSIS: Estonian stays an installer language and its missing MultiUser strings do not stop the build', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  assert.match(yml, /installerLanguages:\s*\[[^\]]*et_EE[^\]]*\]/);
  assert.match(yml, /^\s*warningsAsErrors:\s*false\s*$/m);
});

// Installer size: of the 31,017 files in the 0.6.1 bundle, 7,120 were source maps and 5,820 TypeScript
// declarations, none of which Node or Next loads at run time. Copying the bundle on Windows took 38.6 s with
// them and 26.2 s without (measured). The web bundle leaves them out; everything else is kept.
test('the web bundle leaves out source maps and type declarations, and nothing else', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8').replace(/\r\n/g, '\n');
  const entry = yml.match(/- from: \.\.\/\.\.\/dist-deploy\/web\s+to: web\s*\n(?:\s+#.*\n)*\s+filter:\s*\n((?:\s+- .+\n)+)/);
  assert.ok(entry, 'the dist-deploy/web resource has no filter');
  const patterns = entry[1].trim().split('\n').map((l) => l.trim().replace(/^- /, '').replace(/^"|"$/g, ''));
  assert.deepEqual(patterns, ['**/*', '!**/*.map', '!**/*.d.ts', '!**/*.d.mts', '!**/*.d.cts']);
});
