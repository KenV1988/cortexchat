// The service manager against real child processes (a stand-in backend),
// without Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { ServiceManager } = require('../lib/services');
const { OwnershipLedger, isAlive } = require('../lib/ownership');
const { RestartPolicy } = require('../lib/backoff');
const { getJson } = require('../lib/readiness');

const FAKE = path.join(__dirname, 'fake-backend.js');
const quiet = { info() {}, warn() {}, error() {}, attach() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-svc-'));
let nextPort = 42100 + Math.floor(Math.random() * 500);
const env = (mode, extra = {}) => ({ ...process.env, FAKE_MODE: mode, CORTEXCHAT_DESKTOP_PORT: String((nextPort += 7)), ...extra });
const make = (options = {}) => {
  const ledger = new OwnershipLedger(path.join(tmp(), 'services.json'));
  return { ledger, manager: new ServiceManager({ ledger, logger: quiet, probe: async () => ({ running: false }), findBinary: () => undefined, ...options }) };
};
const start = (manager, mode, extra) => manager.startBackend({ command: process.execPath, args: [FAKE], env: env(mode, extra), readyTimeoutMs: 8000 });

test('backend: started hidden, ready only when health reports the database, owned, and stopped cleanly', async () => {
  let spawnOptions;
  const { spawn } = require('node:child_process');
  const { manager, ledger } = make({ spawn: (c, a, o) => { spawnOptions = o; return spawn(c, a, o); } });
  const t0 = Date.now();
  const { port } = await start(manager, 'slow');
  assert.ok(Date.now() - t0 >= 550, 'waited for real readiness, not for the open port');
  assert.equal(spawnOptions.windowsHide, true);
  const pid = manager.backend.pid;
  assert.equal(ledger.ownedBy('backend', manager.session), true);
  assert.equal((await getJson(`http://127.0.0.1:${port}/api/health`)).body.database, 'ok');
  // The ownership check needs the token.
  assert.equal((await getJson(`http://127.0.0.1:${port}/__desktop/whoami`)).status, 404);
  await manager.stopAll();
  assert.equal(isAlive(pid), false);
  assert.equal(ledger.get('backend'), undefined);
});

test('backend: a process that ignores the request to stop is ended after the grace period', async () => {
  const { manager } = make();
  await start(manager, 'ok', { FAKE_IGNORE_SHUTDOWN: '1' });
  const pid = manager.backend.pid;
  await manager.stopAll({ graceMs: 300 });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(isAlive(pid), false);
});

test('backend: a failed migration and an early exit are reported as such, not as a timeout', async () => {
  const a = make();
  await assert.rejects(start(a.manager, 'migration'), { code: 'MIGRATION_FAILED' });
  await a.manager.stopAll({ graceMs: 300 });
  const b = make();
  await assert.rejects(start(b.manager, 'dies'), { code: 'BACKEND_EXITED' });
  await b.manager.stopAll({ graceMs: 300 });
});

test('backend: the port is moved when the preferred one is taken', async () => {
  const taken = require('node:net').createServer().listen(0, '127.0.0.1');
  await new Promise((r) => taken.once('listening', r));
  const { manager } = make();
  const result = await manager.startBackend({ command: process.execPath, args: [FAKE], env: { ...process.env, FAKE_MODE: 'ok', CORTEXCHAT_DESKTOP_PORT: String(taken.address().port) }, readyTimeoutMs: 8000 });
  assert.equal(result.preferredTaken, true);
  assert.notEqual(result.port, taken.address().port);
  await manager.stopAll();
  await new Promise((r) => taken.close(r));
});

test('backend: restarted after an unexpected exit, a bounded number of times, then reported', async () => {
  let fatal;
  let restarted = 0;
  const done = new Promise((resolve) => {
    fatal = resolve;
  });
  const { manager } = make({ policy: new RestartPolicy({ maxRestarts: 2, baseMs: 20, maxMs: 40 }), onFatal: (e) => fatal(e), onRestarted: () => restarted++ });
  await start(manager, 'crash');
  const error = await done;
  assert.equal(error.code, 'BACKEND_CRASHED');
  assert.equal(restarted, 2);
  await manager.stopAll({ graceMs: 200 });
});

test('backend: no restart once the application is stopping', async () => {
  let restarted = 0;
  const { manager } = make({ onRestarted: () => restarted++ });
  await start(manager, 'ok');
  await manager.stopAll();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(restarted, 0);
  assert.equal(manager.backend, undefined);
});

// ---- Ollama ownership ----
function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  return child;
}

test('ollama: one that is already running is used and never stopped', async () => {
  const killed = [];
  const spawned = [];
  const { manager, ledger } = make({ probe: async () => ({ running: true, version: '0.5.0' }), findBinary: () => '/usr/bin/ollama', spawn: (...a) => spawned.push(a), kill: async (pid) => killed.push(pid) });
  const result = await manager.ensureOllama();
  assert.equal(result.action, 'use');
  assert.equal(spawned.length, 0);
  assert.equal(ledger.get('ollama'), undefined);
  await manager.stopAll();
  assert.deepEqual(killed, []);
});

test('ollama: one this application started is recorded and stopped on exit — and only that one', async () => {
  const killed = [];
  let options;
  const { manager, ledger } = make({ findBinary: () => '/usr/bin/ollama', spawn: (_c, args, o) => { options = { args, o }; return fakeChild(777001); }, kill: async (pid) => killed.push(pid) });
  assert.equal((await manager.ensureOllama()).action, 'started');
  assert.deepEqual(options.args, ['serve']);
  assert.equal(options.o.windowsHide, true);
  assert.equal(ledger.ownedBy('ollama', manager.session), true);
  await manager.stopAll();
  assert.deepEqual(killed, [777001]);
  assert.equal(ledger.get('ollama'), undefined);
});

test('ollama: not installed, switched off, or at another address — nothing is started', async () => {
  const spawned = [];
  const spawn = (...a) => spawned.push(a);
  assert.equal((await make({ spawn }).manager.ensureOllama()).action, 'missing');
  assert.equal((await make({ spawn, findBinary: () => '/usr/bin/ollama' }).manager.ensureOllama({ manage: false })).action, 'leave');
  assert.equal((await make({ spawn, findBinary: () => '/usr/bin/ollama' }).manager.ensureOllama({ baseUrl: 'http://10.0.0.2:11434' })).action, 'leave');
  assert.equal(spawned.length, 0);
});

test('ollama: a runtime that ended by itself is no longer owned', async () => {
  const killed = [];
  const child = fakeChild(777002);
  const { manager, ledger } = make({ findBinary: () => '/usr/bin/ollama', spawn: () => child, kill: async (pid) => killed.push(pid) });
  await manager.ensureOllama();
  child.emit('exit', 0);
  assert.equal(ledger.get('ollama'), undefined);
  await manager.stopAll();
  assert.deepEqual(killed, []);
});
