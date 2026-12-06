const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { choosePort, isPortFree } = require('../lib/ports');
const { OwnershipLedger, isAlive } = require('../lib/ownership');
const { waitForReady, assessHealth } = require('../lib/readiness');
const { RestartPolicy } = require('../lib/backoff');
const { clampToDisplays, MIN } = require('../lib/windowState');
const { redact, FileLogger } = require('../lib/logger');
const { findOllamaBinary, planOllama, probeOllama, isLoopbackUrl } = require('../lib/ollama');
const { SecretStore, findEnvSecrets, blankEnvSecrets, migrateEnvFile, SECRET_NAMES } = require('../lib/secrets');
const { checkPrerequisites, checkConfiguration } = require('../lib/prereq');
const { DesktopSettings, sanitize } = require('../lib/settings');
const { STRINGS, resolveLanguage, translator } = require('../lib/i18n');
const { TaskWatcher, summarize } = require('../lib/taskWatcher');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-desktop-'));

// ---- ports ----
test('port: the preferred port when free, the next one when taken', async () => {
  assert.deepEqual(await choosePort(31700, { isFree: async () => true }), { port: 31700, preferredTaken: false });
  assert.deepEqual(await choosePort(31700, { isFree: async (p) => p >= 31702 }), { port: 31702, preferredTaken: true });
});
test('port: never the model runtime port, and a clear error when none is free', async () => {
  assert.equal((await choosePort(11433, { isFree: async (p) => p !== 11433 })).port, 11435);
  await assert.rejects(choosePort(31700, { attempts: 3, isFree: async () => false }), { code: 'PORT_CONFLICT' });
  await assert.rejects(choosePort(80), /invalid port/);
});
test('port: a port really in use is seen as taken', async () => {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  assert.equal(await isPortFree(port), false);
  const chosen = await choosePort(port);
  assert.notEqual(chosen.port, port);
  assert.equal(chosen.preferredTaken, true);
  await new Promise((r) => server.close(r));
  assert.equal(await isPortFree(port), true);
});

// ---- ownership ----
test('ownership: only what this session started may be stopped', () => {
  const file = path.join(tmp(), 'services.json');
  const a = new OwnershipLedger(file);
  assert.equal(a.ownedBy('ollama', 'session-a'), false, 'a runtime that was already running is never recorded');
  a.claim('backend', { pid: 4242, session: 'session-a', port: 31700 });
  assert.equal(a.ownedBy('backend', 'session-a'), true);
  assert.equal(a.ownedBy('backend', 'session-b'), false);
  // A later run sees the record as stale and does not own it.
  const b = new OwnershipLedger(file);
  assert.equal(b.ownedBy('backend', 'session-b'), false);
  assert.deepEqual(b.stale('session-b').map((r) => [r.name, r.pid]), [['backend', 4242]]);
  b.release('backend');
  assert.deepEqual(new OwnershipLedger(file).stale('x'), []);
  assert.throws(() => a.claim('x', { pid: 0, session: 's' }));
});
test('ownership: a corrupt record file is treated as empty', () => {
  const file = path.join(tmp(), 'services.json');
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(new OwnershipLedger(file).stale('s'), []);
  assert.equal(isAlive(process.pid), true);
});

// ---- readiness ----
test('readiness: an answering port is not enough; the database must report ok', async () => {
  assert.deepEqual(assessHealth({ status: 200, body: { database: 'ok' } }), { ready: true });
  assert.equal(assessHealth({ status: 200, body: {} }).ready, false);
  assert.equal(assessHealth({ status: 503, body: { database: 'ok' } }).ready, false);
  assert.equal(assessHealth({ status: 200, body: { database: 'ERROR: migration 3 failed' } }).fatal, 'MIGRATION_FAILED');
  assert.equal(assessHealth({ status: 200, body: { database: 'ERROR: SQLITE_BUSY' } }).fatal, 'DATABASE_FAILED');
});
test('readiness: waits through refusals, then succeeds', async () => {
  let calls = 0;
  await waitForReady(async () => {
    if (++calls < 4) throw new Error('ECONNREFUSED');
    return { status: 200, body: { database: 'ok' } };
  }, { sleep: async () => {} });
  assert.equal(calls, 4);
});
test('readiness: stops on timeout, on process exit and on a permanent failure', async () => {
  let clock = 0;
  await assert.rejects(waitForReady(async () => ({ status: 200, body: {} }), { timeoutMs: 1000, now: () => clock, sleep: async () => { clock += 400; } }), { code: 'BACKEND_TIMEOUT' });
  await assert.rejects(waitForReady(async () => ({ status: 200, body: {} }), { exited: () => true }), { code: 'BACKEND_EXITED' });
  await assert.rejects(waitForReady(async () => ({ status: 200, body: { database: 'ERROR: migration failed' } }), { sleep: async () => {} }), { code: 'MIGRATION_FAILED' });
});

// ---- restart backoff ----
test('backoff: delays grow, restarts are bounded, and the budget returns after the window', () => {
  let now = 0;
  const p = new RestartPolicy({ maxRestarts: 3, windowMs: 60000, baseMs: 1000, maxMs: 3000, now: () => now });
  assert.deepEqual([p.next().delayMs, p.next().delayMs, p.next().delayMs], [1000, 2000, 3000]);
  assert.equal(p.next().restart, false);
  now = 61000;
  assert.equal(p.next().restart, true);
  p.reset();
  assert.equal(p.next().delayMs, 1000);
});

// ---- window state ----
const display = { x: 0, y: 0, width: 1920, height: 1040 };
test('window: first start is centred; a saved position on screen is kept', () => {
  const first = clampToDisplays(undefined, [display]);
  assert.equal(first.x, (1920 - first.width) / 2);
  assert.deepEqual(clampToDisplays({ x: 100, y: 80, width: 1000, height: 700, maximized: true }, [display]), { width: 1000, height: 700, maximized: true, fullScreen: false, x: 100, y: 80 });
});
test('window: a position on a monitor that is gone comes back onto a visible display', () => {
  const s = clampToDisplays({ x: 2500, y: 200, width: 1200, height: 800 }, [display]);
  assert.ok(s.x >= 0 && s.x + s.width <= 1920 && s.y >= 0 && s.y + s.height <= 1040);
  const second = { x: 1920, y: 0, width: 1920, height: 1040 };
  assert.equal(clampToDisplays({ x: 2500, y: 200, width: 1200, height: 800 }, [display, second]).x, 2500);
  const above = clampToDisplays({ x: 100, y: -400, width: 1000, height: 700 }, [display]);
  assert.ok(above.y >= 0, 'the title bar must be reachable');
});
test('window: too large shrinks to the display, too small and garbage values are corrected', () => {
  const s = clampToDisplays({ x: 0, y: 0, width: 5000, height: 4000 }, [{ x: 0, y: 0, width: 1366, height: 728 }]);
  assert.deepEqual([s.width, s.height, s.x, s.y], [1366, 728, 0, 0]);
  const tiny = clampToDisplays({ width: 10, height: 10 }, [display]);
  assert.deepEqual([tiny.width, tiny.height], [MIN.width, MIN.height]);
  const bad = clampToDisplays({ x: 'a', y: null, width: NaN, height: Infinity }, [display]);
  assert.ok(Number.isInteger(bad.x) && Number.isInteger(bad.width));
  assert.equal(clampToDisplays({ x: 5, y: 5 }, []).x, undefined);
});

// ---- logging ----
test('log: secrets are removed before a line is written', () => {
  const cases = [
    'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwx',
    'key sk-ant-api03-ABCDEFGHIJKLMNOP in text',
    'Authorization: Bearer abc.def-ghi_jklmnop',
    'CORTEXCHAT_ACCESS_PASSWORD: "correct horse"',
    'fetch http://user:hunter2pass@host.example/path',
    'token ghp_abcdefghijklmnopqrstuvwxyz0123',
    '{"BRAVE_SEARCH_API_KEY":"BSAabcdefghijklmnopqrstu"}',
  ];
  for (const c of cases) {
    const out = redact(c);
    for (const secret of ['sk-abcdefghijklmnopqrstuvwx', 'sk-ant-api03-ABCDEFGHIJKLMNOP', 'abc.def-ghi_jklmnop', 'correct', 'hunter2pass', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'BSAabcdefghijklmnopqrstu']) assert.ok(!out.includes(secret), `${c} -> ${out}`);
    assert.ok(out.includes('[redacted]'));
  }
  assert.equal(redact('listening on http://127.0.0.1:31700'), 'listening on http://127.0.0.1:31700');
  assert.equal(redact('value is my-own-odd-secret', { extra: ['my-own-odd-secret'] }), 'value is [redacted]');
  assert.equal(redact('at C:\\Users\\Mari\\AppData', { home: 'C:\\Users\\Mari' }), 'at ~\\AppData');
});
test('log: the file rotates at its size limit and keeps a bounded number of files', () => {
  const dir = tmp();
  const log = new FileLogger(dir, { maxBytes: 400, keep: 3, secrets: () => ['very-secret-value'] });
  for (let i = 0; i < 40; i++) log.info('test', `line ${i} very-secret-value ${'x'.repeat(40)}`);
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['cortexchat.log', 'cortexchat.log.1', 'cortexchat.log.2']);
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(text.length <= 400 + 120);
    assert.ok(!text.includes('very-secret-value'));
  }
  assert.ok(fs.readFileSync(path.join(dir, 'cortexchat.log'), 'utf8').includes('line 39'));
});

// ---- ollama ----
test('ollama: found in the standard Windows folder or PATH; nothing is run', () => {
  const exists = (p) => p === 'C:\\Users\\u\\AppData\\Local\\Programs\\Ollama\\ollama.exe';
  assert.equal(findOllamaBinary({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', PATH: '' }, exists }), 'C:\\Users\\u\\AppData\\Local\\Programs\\Ollama\\ollama.exe');
  assert.equal(findOllamaBinary({ platform: 'linux', env: { PATH: '/opt/x:/home/u/bin' }, exists: (p) => p === '/home/u/bin/ollama' }), '/home/u/bin/ollama');
  assert.equal(findOllamaBinary({ platform: 'win32', env: { PATH: 'C:\\a' }, exists: () => false }), undefined);
});
test('ollama: a running runtime is used and never claimed; a missing one does not block the app', async () => {
  assert.deepEqual(planOllama({ running: true, binary: '/usr/bin/ollama' }), { action: 'use', reason: 'already-running' });
  assert.equal(planOllama({ running: false, binary: undefined }).action, 'missing');
  assert.equal(planOllama({ running: false, binary: '/usr/bin/ollama' }).action, 'start');
  assert.equal(planOllama({ running: false, binary: '/usr/bin/ollama', manage: false }).action, 'leave');
  assert.equal(planOllama({ running: false, binary: '/usr/bin/ollama', baseUrl: 'http://192.168.1.5:11434' }).action, 'leave');
  assert.equal(isLoopbackUrl('http://localhost:11434'), true);
  assert.equal(isLoopbackUrl('https://ollama.example'), false);
  assert.deepEqual(await probeOllama('http://127.0.0.1:11434', { get: async () => ({ status: 200, body: { version: '0.5.1' } }) }), { running: true, version: '0.5.1' });
  assert.deepEqual(await probeOllama('http://127.0.0.1:11434', { get: async () => { throw new Error('refused'); } }), { running: false });
});

// ---- secrets ----
const fakeCipher = (available = true, backend = 'os') => ({
  available: () => available,
  backend: () => backend,
  encrypt: (text) => Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a)),
  decrypt: (buf) => Buffer.from(buf.map((b) => b ^ 0x5a)).toString('utf8'),
});
test('secrets: stored as ciphertext, reported only as set or not', () => {
  const file = path.join(tmp(), 'secrets.json');
  const store = new SecretStore(file, fakeCipher());
  store.set('OPENAI_API_KEY', 'sk-plain-value-000111');
  const onDisk = fs.readFileSync(file, 'utf8');
  assert.ok(!onDisk.includes('sk-plain-value-000111'));
  assert.equal(store.status().OPENAI_API_KEY, true);
  assert.equal(store.status().ANTHROPIC_API_KEY, false);
  assert.ok(!JSON.stringify(store.status()).includes('sk-plain'));
  const again = new SecretStore(file, fakeCipher());
  assert.deepEqual(again.environment(), { env: { OPENAI_API_KEY: 'sk-plain-value-000111' }, unreadable: [] });
  assert.equal(again.remove('OPENAI_API_KEY'), true);
  assert.deepEqual(new SecretStore(file, fakeCipher()).environment().env, {});
});
test('secrets: the remote-access key is created once, encrypted, kept, and not reachable through the bridge', () => {
  const file = path.join(tmp(), 's.json');
  const store = new SecretStore(file, fakeCipher());
  assert.equal(store.ensureGenerated('CORTEXCHAT_REMOTE_STATIC_KEY'), 'created');
  const key = store.environment().env.CORTEXCHAT_REMOTE_STATIC_KEY;
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(key, 'base64url').length, 32);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
  // Kept across restarts: a new key would unpair every device.
  const again = new SecretStore(file, fakeCipher());
  assert.equal(again.ensureGenerated('CORTEXCHAT_REMOTE_STATIC_KEY'), 'kept');
  assert.equal(again.environment().env.CORTEXCHAT_REMOTE_STATIC_KEY, key);
  // Never listed, set or removed by the window; redacted from logs like any secret.
  assert.ok(!('CORTEXCHAT_REMOTE_STATIC_KEY' in again.status()));
  assert.throws(() => again.set('CORTEXCHAT_REMOTE_STATIC_KEY', 'x'.repeat(43)), { code: 'UNKNOWN_NAME' });
  assert.throws(() => again.remove('CORTEXCHAT_REMOTE_STATIC_KEY'), { code: 'UNKNOWN_NAME' });
  assert.ok(again.values().includes(key));
  // No secure storage: nothing is written, the key is not left in plain text.
  const plainFile = path.join(tmp(), 'p.json');
  assert.equal(new SecretStore(plainFile, fakeCipher(true, 'basic_text')).ensureGenerated('CORTEXCHAT_REMOTE_STATIC_KEY'), 'unavailable');
  assert.equal(fs.existsSync(plainFile), false);
  assert.throws(() => store.ensureGenerated('OPENAI_API_KEY'), { code: 'UNKNOWN_NAME' });
});
test('secrets: unknown names, multi-line values and missing encryption are refused', () => {
  const store = new SecretStore(path.join(tmp(), 's.json'), fakeCipher());
  assert.throws(() => store.set('PATH', 'x'), { code: 'UNKNOWN_NAME' });
  assert.throws(() => store.set('OPENAI_API_KEY', 'a\nb'), { code: 'INVALID_VALUE' });
  assert.throws(() => store.set('OPENAI_API_KEY', ''), { code: 'INVALID_VALUE' });
  const none = new SecretStore(path.join(tmp(), 's.json'), fakeCipher(false));
  assert.throws(() => none.set('OPENAI_API_KEY', 'sk-x'), { code: 'UNAVAILABLE' });
  // Linux without a keyring: Electron would only obfuscate. Treated as unavailable.
  assert.equal(new SecretStore(path.join(tmp(), 's.json'), fakeCipher(true, 'basic_text')).available(), false);
});
test('secrets: an entry that cannot be decrypted is reported by name and does not stop the others', () => {
  const file = path.join(tmp(), 's.json');
  const store = new SecretStore(file, fakeCipher());
  store.set('OPENAI_API_KEY', 'sk-good');
  store.set('BRAVE_SEARCH_API_KEY', 'BSA-bad');
  const cipher = fakeCipher();
  const decrypt = cipher.decrypt;
  cipher.decrypt = (buf) => { const v = decrypt(buf); if (v === 'BSA-bad') throw new Error('bad key'); return v; };
  assert.deepEqual(new SecretStore(file, cipher).environment(), { env: { OPENAI_API_KEY: 'sk-good' }, unreadable: ['BRAVE_SEARCH_API_KEY'] });
});
test('secrets: moving keys out of .env keeps comments and other settings, and changes nothing on failure', () => {
  const dir = tmp();
  const envFile = path.join(dir, '.env');
  const text = '# keys\r\nOPENAI_API_KEY="sk-quoted-value"\r\nOLLAMA_BASE_URL=http://127.0.0.1:11434\r\n# BRAVE_SEARCH_API_KEY=commented\r\nCORTEXCHAT_ACCESS_PASSWORD=a-long-password-1 # note\r\nANTHROPIC_API_KEY=\r\n';
  fs.writeFileSync(envFile, text);
  assert.deepEqual(findEnvSecrets(text), { OPENAI_API_KEY: 'sk-quoted-value', CORTEXCHAT_ACCESS_PASSWORD: 'a-long-password-1' });

  // Storage unavailable: untouched.
  assert.deepEqual(migrateEnvFile(envFile, new SecretStore(path.join(dir, 'a.json'), fakeCipher(false))), { moved: [], reason: 'unavailable' });
  assert.equal(fs.readFileSync(envFile, 'utf8'), text);
  // Read-back differs: untouched.
  const broken = fakeCipher();
  broken.decrypt = () => 'something else';
  assert.equal(migrateEnvFile(envFile, new SecretStore(path.join(dir, 'b.json'), broken)).reason, 'verification-failed');
  assert.equal(fs.readFileSync(envFile, 'utf8'), text);

  const store = new SecretStore(path.join(dir, 'c.json'), fakeCipher());
  assert.deepEqual(migrateEnvFile(envFile, store).moved.sort(), ['CORTEXCHAT_ACCESS_PASSWORD', 'OPENAI_API_KEY']);
  const after = fs.readFileSync(envFile, 'utf8');
  assert.equal(after, '# keys\r\nOPENAI_API_KEY=\r\nOLLAMA_BASE_URL=http://127.0.0.1:11434\r\n# BRAVE_SEARCH_API_KEY=commented\r\nCORTEXCHAT_ACCESS_PASSWORD=\r\nANTHROPIC_API_KEY=\r\n');
  assert.equal(store.environment().env.CORTEXCHAT_ACCESS_PASSWORD, 'a-long-password-1');
  assert.equal(migrateEnvFile(envFile, store).reason, 'nothing-to-move');
  assert.equal(blankEnvSecrets('X=1\nOPENAI_API_KEY=a', ['OPENAI_API_KEY']), 'X=1\nOPENAI_API_KEY=');
  assert.equal(SECRET_NAMES.length, 6);
});

// ---- prerequisites ----
test('prerequisites: a nearly full disk blocks the start; low disk and low memory only warn', () => {
  const base = { dataDir: '/d', webDir: '/w', canWrite: () => true, exists: () => true };
  assert.deepEqual(checkPrerequisites({ ...base, freeDisk: 100 * 1048576, freeRam: 8e9 }).blocking, [{ code: 'DISK_FULL', freeMb: 100 }]);
  const low = checkPrerequisites({ ...base, freeDisk: 1024 * 1048576, freeRam: 500 * 1048576 });
  assert.deepEqual(low.blocking, []);
  assert.deepEqual(low.warnings.map((w) => w.code), ['DISK_LOW', 'RAM_LOW']);
  assert.deepEqual(checkPrerequisites({ ...base, freeDisk: 1e11, freeRam: 8e9, canWrite: () => false, exists: () => false }).blocking.map((b) => b.code), ['APP_FILES_MISSING', 'DATA_DIR_NOT_WRITABLE']);
  assert.deepEqual(checkPrerequisites({ ...base, freeDisk: undefined, freeRam: 8e9 }), { blocking: [], warnings: [] });
});
test('configuration: network access without a long password and a bad runtime address are reported before start', () => {
  assert.deepEqual(checkConfiguration({}), []);
  assert.deepEqual(checkConfiguration({ CORTEXCHAT_NETWORK_ACCESS: 'true', CORTEXCHAT_ACCESS_PASSWORD: 'short' }), [{ code: 'NETWORK_WITHOUT_PASSWORD' }]);
  assert.deepEqual(checkConfiguration({ CORTEXCHAT_NETWORK_ACCESS: 'true', CORTEXCHAT_ACCESS_PASSWORD: 'long-enough-password' }), []);
  assert.deepEqual(checkConfiguration({ OLLAMA_BASE_URL: 'not a url' }), [{ code: 'BAD_OLLAMA_URL' }]);
  assert.deepEqual(checkConfiguration({ OLLAMA_BASE_URL: 'ftp://x' }), [{ code: 'BAD_OLLAMA_URL' }]);
});

// ---- shell settings ----
test('settings: everything that keeps the app in the background is off by default', () => {
  const s = new DesktopSettings(path.join(tmp(), 'd.json'));
  assert.deepEqual([s.get().tray, s.get().closeToTray, s.get().launchAtStartup, s.get().notifications, s.get().dictation], [false, false, false, false, false]);
  assert.equal(s.update({ closeToTray: true }).closeToTray, false, 'closing to the tray needs the tray');
  assert.equal(s.update({ tray: true, closeToTray: true }).closeToTray, true);
  assert.equal(new DesktopSettings(s.file).get().tray, true);
  assert.deepEqual(sanitize({ language: 'fr', tray: 'yes', unknown: 1 }).language, 'system');
  assert.equal('unknown' in sanitize({ unknown: 1 }), false);
});

// ---- translations ----
test('i18n: Estonian and English have exactly the same keys and no empty text', () => {
  assert.deepEqual(Object.keys(STRINGS.et).sort(), Object.keys(STRINGS.en).sort());
  for (const lang of ['en', 'et']) for (const [k, v] of Object.entries(STRINGS[lang])) assert.ok(v.trim().length > 0, `${lang}:${k}`);
  for (const k of Object.keys(STRINGS.en)) {
    const vars = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    assert.equal(vars(STRINGS.et[k]), vars(STRINGS.en[k]), k);
  }
  const same = Object.keys(STRINGS.en).filter((k) => STRINGS.en[k] === STRINGS.et[k] && !['app.name', 'ok'].includes(k));
  assert.deepEqual(same, [], 'untranslated Estonian strings');
});
test('i18n: system language decides unless the user chose', () => {
  assert.equal(resolveLanguage('system', 'et-EE'), 'et');
  assert.equal(resolveLanguage('system', 'et'), 'et');
  assert.equal(resolveLanguage('system', 'en-GB'), 'en');
  assert.equal(resolveLanguage('system', 'eth'), 'en');
  assert.equal(resolveLanguage('en', 'et-EE'), 'en');
  assert.equal(translator('et')('tray.tasks.many', { n: 3 }), '3 aktiivset ülesannet');
  assert.equal(translator('xx')('menu.file'), 'File');
});

// ---- task notifications ----
test('tasks: nothing old is announced; changes are announced once', () => {
  const w = new TaskWatcher();
  assert.deepEqual(w.update([{ id: 'a', state: 'COMPLETED' }, { id: 'b', state: 'RUNNING' }]), []);
  assert.deepEqual(w.update([{ id: 'a', state: 'COMPLETED' }, { id: 'b', state: 'WAITING_FOR_PERMISSION', pendingApprovals: 1 }]), [{ kind: 'permission', id: 'b' }]);
  assert.deepEqual(w.update([{ id: 'a', state: 'COMPLETED' }, { id: 'b', state: 'WAITING_FOR_PERMISSION', pendingApprovals: 1 }]), []);
  assert.deepEqual(w.update([{ id: 'b', state: 'FAILED' }, { id: 'c', state: 'RUNNING' }]), [{ kind: 'failed', id: 'b' }]);
  assert.deepEqual(w.update([{ id: 'b', state: 'FAILED' }, { id: 'c', state: 'COMPLETED' }]), [{ kind: 'finished', id: 'c' }]);
  assert.deepEqual(summarize([{ state: 'RUNNING' }, { state: 'WAITING_FOR_PERMISSION' }, { state: 'COMPLETED' }]), { active: 2, waiting: 1 });
});
