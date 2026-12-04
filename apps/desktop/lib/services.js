// Starts, watches and stops the services this application owns: the
// CortexChat backend, and Ollama when it is installed but not running.
// Electron is not required here; `spawn` and the probes are injected.
const { spawn: nodeSpawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const { choosePort } = require('./ports');
const { getJson, waitForReady } = require('./readiness');
const { RestartPolicy } = require('./backoff');
const { findOllamaBinary, probeOllama, planOllama, DEFAULT_URL } = require('./ollama');

const PREFERRED_PORT = 31700;

/** Ends a process and everything it started. On Windows a plain kill leaves children running. */
function killTree(pid, { platform = process.platform, run = execFile } = {}) {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) return resolve(false);
    if (platform === 'win32') {
      run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (error) => resolve(!error));
    } else {
      try {
        process.kill(-pid, 'SIGKILL'); // the process group, when it leads one
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          return resolve(false);
        }
      }
      resolve(true);
    }
  });
}

class ServiceManager {
  constructor({ ledger, logger, session = crypto.randomUUID(), spawn = nodeSpawn, policy = new RestartPolicy(), onFatal = () => {}, onRestarted = () => {}, probe = probeOllama, findBinary = findOllamaBinary, kill = killTree, portOptions = {} }) {
    Object.assign(this, { ledger, logger, session, spawn, policy, onFatal, onRestarted, probe, findBinary, kill, portOptions });
    this.token = crypto.randomBytes(24).toString('hex');
    this.backend = undefined;
    this.ollama = undefined;
    this.stopping = false;
    this.port = undefined;
  }

  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Decides about Ollama and starts it only when installed, stopped and local. */
  async ensureOllama({ baseUrl = DEFAULT_URL, manage = true } = {}) {
    const state = await this.probe(baseUrl);
    const binary = this.findBinary();
    const plan = planOllama({ running: state.running, binary, baseUrl, manage });
    this.logger.info('ollama', `plan: ${plan.action} (${plan.reason ?? 'installed, not running'})`);
    if (plan.action !== 'start') return { ...plan, installed: Boolean(binary), version: state.version };
    try {
      const child = this.spawn(plan.binary, ['serve'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      this.ollama = child;
      if (child.stdout) this.logger.attach(child.stdout, 'ollama');
      if (child.stderr) this.logger.attach(child.stderr, 'ollama');
      child.on('error', (e) => this.logger.warn('ollama', `could not start: ${e.message}`));
      child.on('exit', () => {
        if (this.ollama === child) this.ollama = undefined;
        this.ledger.release('ollama');
      });
      if (child.pid) this.ledger.claim('ollama', { pid: child.pid, session: this.session });
      return { action: 'started', installed: true };
    } catch (error) {
      this.logger.warn('ollama', `could not start: ${error.message}`);
      return { action: 'start-failed', installed: true };
    }
  }

  /** Starts the backend on a free port and waits until its health endpoint reports a working database. */
  async startBackend({ command, args, env, cwd, readyTimeoutMs = 120000 }) {
    this.launch = { command, args, env, cwd, readyTimeoutMs };
    const { port, preferredTaken } = await choosePort(Number(env.CORTEXCHAT_DESKTOP_PORT) || PREFERRED_PORT, this.portOptions);
    this.port = port;
    await this.spawnBackend();
    return { port, preferredTaken };
  }

  async spawnBackend() {
    const { command, args, env, cwd, readyTimeoutMs } = this.launch;
    let exited = false;
    const child = this.spawn(command, args, {
      cwd,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...env, PORT: String(this.port), CORTEXCHAT_DESKTOP_TOKEN: this.token },
    });
    this.backend = child;
    if (child.stdout) this.logger.attach(child.stdout, 'backend');
    if (child.stderr) this.logger.attach(child.stderr, 'backend', 'warn');
    child.on('error', (e) => this.logger.error('backend', `spawn error: ${e.message}`));
    child.on('exit', (code, signal) => {
      exited = true;
      this.ledger.release('backend');
      this.logger.info('backend', `exited (code ${code ?? '-'}, signal ${signal ?? '-'})`);
      if (this.backend === child) this.backend = undefined;
      if (!this.stopping && child.wasReady) void this.recover();
    });
    if (child.pid) this.ledger.claim('backend', { pid: child.pid, session: this.session, port: this.port });
    await waitForReady(() => getJson(`${this.origin}/api/health`), { timeoutMs: readyTimeoutMs, exited: () => exited });
    // The answer must come from the process just started, not from something else on that port.
    const who = await getJson(`${this.origin}/__desktop/whoami`, { headers: { 'x-cortexchat-desktop': this.token } }).catch(() => undefined);
    if (!who || who.status !== 200 || who.body?.pid !== child.pid) {
      await this.kill(child.pid);
      throw Object.assign(new Error('another program answered on the chosen port'), { code: 'PORT_CONFLICT' });
    }
    child.wasReady = true;
  }

  async recover() {
    const next = this.policy.next();
    if (!next.restart) {
      this.logger.error('backend', 'stopped unexpectedly too many times; not restarting');
      this.onFatal(Object.assign(new Error('backend crashed repeatedly'), { code: 'BACKEND_CRASHED' }));
      return;
    }
    this.logger.warn('backend', `stopped unexpectedly; restart ${next.attempt} in ${next.delayMs} ms`);
    await new Promise((r) => setTimeout(r, next.delayMs));
    if (this.stopping) return;
    try {
      await this.spawnBackend();
      this.onRestarted();
    } catch (error) {
      this.logger.error('backend', `restart failed: ${error.message}`);
      if (!this.stopping) void this.recover();
    }
  }

  /** Asks the backend to finish and close, then ends whatever is left. Stops Ollama only if this session started it. */
  async stopAll({ graceMs = 5000 } = {}) {
    this.stopping = true;
    const backend = this.backend;
    if (backend && backend.pid) {
      const gone = new Promise((resolve) => backend.once('exit', () => resolve(true)));
      try {
        if (backend.connected) backend.send({ type: 'shutdown' });
        else backend.kill('SIGTERM');
      } catch {
        // Already gone.
      }
      const ended = await Promise.race([gone, new Promise((r) => setTimeout(() => r(false), graceMs))]);
      if (!ended) await this.kill(backend.pid);
    }
    this.ledger.release('backend');
    const ollama = this.ollama;
    if (ollama && ollama.pid && this.ledger.ownedBy('ollama', this.session)) {
      this.logger.info('ollama', 'stopping the runtime this application started');
      await this.kill(ollama.pid);
    }
    this.ledger.release('ollama');
  }
}

module.exports = { ServiceManager, killTree, PREFERRED_PORT };
