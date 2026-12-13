/**
 * A stable-diffusion.cpp `sd-server` that cortexchat starts and stops itself.
 *
 * The user names the program and the model they already have
 * (`CORTEXCHAT_SDSERVER_EXE`, `CORTEXCHAT_SDSERVER_MODEL`). Nothing is
 * downloaded or installed here. The server is started only when a picture is
 * asked for, with an argument array (never a shell string), bound to
 * 127.0.0.1 on a port the operating system hands out, and stopped after it
 * has been idle for a while so its video memory goes back to the chat model.
 * It is stopped when cortexchat exits. If cortexchat was killed outright,
 * the sd-server it left is stopped at the next start — but only when the
 * process with the recorded id is still that program, started at that time
 * (a process id alone may belong to something else by then).
 *
 * This is process management, not isolation: sd-server runs with the user's
 * rights like any program they start.
 */
import type { GeneratedImage, ImageGenerationProvider, ImageGenerationRequest } from '@cortexchat/core';
import { ProviderError } from '@cortexchat/core';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { createSdCppImageProvider } from './sdcpp.js';

const PROVIDER = 'sdcpp';
export const SDSERVER_DEFAULT_IDLE_MINUTES = 10;
const START_TIMEOUT_MS = 120_000;
const MODEL_EXTENSIONS = new Set(['.gguf', '.safetensors', '.ckpt']);

export interface ManagedSdServerConfig {
  configured: boolean;
  exe?: string;
  model?: string;
  idleMs?: number;
  /** Why it cannot be used, in words a user can act on. */
  invalidReason?: string;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Reads and checks the settings for a managed sd-server. Pure apart from checking that the two files exist. */
export function resolveManagedSdServer(env: NodeJS.ProcessEnv = process.env): ManagedSdServerConfig {
  const exe = env.CORTEXCHAT_SDSERVER_EXE?.trim();
  const model = env.CORTEXCHAT_SDSERVER_MODEL?.trim();
  if (!exe && !model) return { configured: false };
  if (!exe || !model) {
    return { configured: true, invalidReason: 'Set both CORTEXCHAT_SDSERVER_EXE (the sd-server program) and CORTEXCHAT_SDSERVER_MODEL (the model file).' };
  }
  if (!path.isAbsolute(exe) || !path.isAbsolute(model)) {
    return { configured: true, invalidReason: 'CORTEXCHAT_SDSERVER_EXE and CORTEXCHAT_SDSERVER_MODEL must be full paths.' };
  }
  if (!/^sd-server(\.exe)?$/i.test(path.basename(exe))) {
    return { configured: true, invalidReason: 'CORTEXCHAT_SDSERVER_EXE must point at the sd-server program from stable-diffusion.cpp.' };
  }
  if (!MODEL_EXTENSIONS.has(path.extname(model).toLowerCase())) {
    return { configured: true, invalidReason: 'CORTEXCHAT_SDSERVER_MODEL must be a .gguf, .safetensors or .ckpt model file.' };
  }
  if (!isFile(exe)) return { configured: true, invalidReason: 'The sd-server program named in CORTEXCHAT_SDSERVER_EXE was not found.' };
  if (!isFile(model)) return { configured: true, invalidReason: 'The model file named in CORTEXCHAT_SDSERVER_MODEL was not found.' };
  const minutes = Number(env.CORTEXCHAT_SDSERVER_IDLE_MINUTES ?? SDSERVER_DEFAULT_IDLE_MINUTES);
  const idleMs = Number.isFinite(minutes) && minutes >= 1 ? Math.min(minutes, 24 * 60) * 60_000 : SDSERVER_DEFAULT_IDLE_MINUTES * 60_000;
  return { configured: true, exe, model, idleMs };
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

/** What the operating system says about a running process, or undefined when it is not running or cannot be read. */
export interface ProcessFacts {
  path?: string;
  startedAt?: number;
}

export interface ManagedSdServerOptions {
  /** For tests: run this program instead of `exe`, with these arguments first. */
  command?: { file: string; prefix: string[] };
  /** A file in the app's data folder that records the running sd-server, for clean-up after a crash. */
  stateFile?: string;
  /** For tests: how a process is looked up. */
  inspect?: (pid: number) => Promise<ProcessFacts | undefined>;
  /** For tests: how a left-over process is ended. */
  terminate?: (pid: number) => void;
}

interface StateRecord {
  pid: number;
  exe: string;
  startedAt: number;
}

/** Path and start time of a process, from the operating system. Windows and Linux; elsewhere undefined (nothing is stopped). */
export function inspectProcess(pid: number): Promise<ProcessFacts | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(undefined);
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.Path; $p.StartTime.ToUniversalTime().ToString('o') }`],
        { windowsHide: true, timeout: 10_000 },
        (error, stdout) => {
          if (error) return resolve(undefined);
          const [file, started] = stdout.trim().split(/\r?\n/);
          if (!file) return resolve(undefined);
          const startedAt = started ? Date.parse(started) : NaN;
          resolve({ path: file.trim(), ...(Number.isFinite(startedAt) ? { startedAt } : {}) });
        },
      );
    });
  }
  if (process.platform === 'linux') {
    try {
      const file = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0] ?? '';
      const startedAt = statSync(`/proc/${pid}`).mtimeMs;
      return Promise.resolve({ path: file, startedAt });
    } catch {
      return Promise.resolve(undefined);
    }
  }
  return Promise.resolve(undefined);
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
/** Start times recorded by this app and reported by the OS may differ by the time spawn took. */
const START_TOLERANCE_MS = 15_000;

export interface ManagedSdServer extends ImageGenerationProvider {
  /** Whether the sd-server process is running now. */
  running(): boolean;
  /** Stops the process if it runs. */
  stop(): Promise<void>;
}

export function createManagedSdServer(config: ManagedSdServerConfig, options: ManagedSdServerOptions = {}): ManagedSdServer {
  let child: ChildProcess | undefined;
  let provider: ImageGenerationProvider | undefined;
  let starting: Promise<ImageGenerationProvider> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let busy = 0;
  const output: string[] = [];
  const inspect = options.inspect ?? inspectProcess;
  const terminate = options.terminate ?? ((pid: number) => process.kill(pid));

  function writeState(record: StateRecord | undefined) {
    if (!options.stateFile) return;
    try {
      if (!record) {
        rmSync(options.stateFile, { force: true });
        return;
      }
      const tmp = `${options.stateFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(record));
      renameSync(tmp, options.stateFile);
    } catch {
      // Best effort: the record only helps clean up after a crash.
    }
  }

  /** Stops an sd-server a crashed earlier run left, if it is provably that one. */
  async function cleanUpLeftover(): Promise<void> {
    if (!options.stateFile) return;
    let record: StateRecord;
    try {
      record = JSON.parse(readFileSync(options.stateFile, 'utf8')) as StateRecord;
    } catch {
      return;
    }
    writeState(undefined);
    if (!Number.isInteger(record.pid) || typeof record.exe !== 'string' || typeof record.startedAt !== 'number') return;
    const facts = await inspect(record.pid).catch(() => undefined);
    if (!facts?.path || facts.startedAt === undefined) return;
    if (!samePath(facts.path, record.exe) || Math.abs(facts.startedAt - record.startedAt) > START_TOLERANCE_MS) return;
    try {
      terminate(record.pid);
    } catch {
      // Already gone.
    }
  }
  const leftover = cleanUpLeftover();

  const killOnExit = () => {
    child?.kill();
    writeState(undefined);
  };

  function clearIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
  }

  function armIdle() {
    clearIdle();
    if (busy > 0 || !child) return;
    idleTimer = setTimeout(() => void stop(), config.idleMs ?? SDSERVER_DEFAULT_IDLE_MINUTES * 60_000);
    idleTimer.unref();
  }

  async function stop(): Promise<void> {
    clearIdle();
    const running = child;
    child = undefined;
    provider = undefined;
    starting = undefined;
    process.off('exit', killOnExit);
    writeState(undefined);
    if (!running || running.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      running.once('exit', () => resolve());
      running.kill();
      setTimeout(resolve, 5_000).unref();
    });
  }

  async function start(): Promise<ImageGenerationProvider> {
    if (!config.exe || !config.model) throw new ProviderError(PROVIDER, 'unreachable', config.invalidReason ?? 'not configured');
    await leftover;
    const port = await freeLoopbackPort();
    const args = ['-m', config.model, '--listen-ip', '127.0.0.1', '--listen-port', String(port)];
    const file = options.command?.file ?? config.exe;
    output.length = 0;
    const proc = spawn(file, [...(options.command?.prefix ?? []), ...args], {
      cwd: path.dirname(config.exe),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const keep = (chunk: Buffer) => {
      output.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean));
      if (output.length > 20) output.splice(0, output.length - 20);
    };
    proc.stdout?.on('data', keep);
    proc.stderr?.on('data', keep);
    // 'close' comes after the program's last output, so its error text is complete.
    const closed = new Promise<void>((resolve) => proc.once('close', () => resolve()));
    child = proc;
    process.on('exit', killOnExit);
    if (proc.pid) writeState({ pid: proc.pid, exe: file, startedAt: Date.now() });
    proc.once('exit', () => {
      if (child === proc) {
        child = undefined;
        provider = undefined;
        starting = undefined;
        clearIdle();
        process.off('exit', killOnExit);
        writeState(undefined);
      }
    });

    const inner = createSdCppImageProvider({ CORTEXCHAT_SDSERVER_URL: `http://127.0.0.1:${port}` });
    const deadline = Date.now() + START_TIMEOUT_MS;
    let lastReason = 'it did not answer';
    while (Date.now() < deadline) {
      if (proc.exitCode !== null || child !== proc) {
        await Promise.race([closed, new Promise((r) => setTimeout(r, 1_000))]);
        const tail = output.slice(-3).join(' | ').slice(0, 300);
        throw new ProviderError(PROVIDER, 'unreachable', `The picture generator stopped while starting${tail ? `: ${tail}` : '.'}`);
      }
      const state = await inner.availability();
      if (state.available) return inner;
      lastReason = state.reason ?? lastReason;
      await new Promise((r) => setTimeout(r, 500));
    }
    await stop();
    throw new ProviderError(PROVIDER, 'timeout', `The picture generator did not start within ${START_TIMEOUT_MS / 1000} s (${lastReason}).`);
  }

  async function ready(): Promise<ImageGenerationProvider> {
    if (provider && child) return provider;
    if (!starting) {
      starting = start().then(
        (p) => {
          provider = p;
          return p;
        },
        (error: unknown) => {
          starting = undefined;
          throw error;
        },
      );
    }
    return starting;
  }

  return {
    id: PROVIDER,
    local: true,

    /** Answers without starting anything: the program and model are there, so a picture can be asked for. */
    async availability() {
      if (config.invalidReason || !config.exe || !config.model) return { available: false, reason: config.invalidReason ?? 'not configured' };
      if (!isFile(config.exe)) return { available: false, reason: 'The sd-server program was not found any more.' };
      if (!isFile(config.model)) return { available: false, reason: 'The model file was not found any more.' };
      return { available: true };
    },

    async generate(request: ImageGenerationRequest): Promise<GeneratedImage> {
      busy += 1;
      clearIdle();
      try {
        const inner = await ready();
        return await inner.generate(request);
      } finally {
        busy -= 1;
        armIdle();
      }
    },

    running: () => child !== undefined && child.exitCode === null,
    stop,
  };
}
