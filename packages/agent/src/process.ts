import { spawn } from 'node:child_process';
import { ToolError } from './types.js';

/**
 * Runs one program with an argument array — never through a shell — with a
 * filtered environment, bounded output, a timeout and whole-process-tree
 * termination.
 *
 * This is ordinary process execution under the user's account. It is NOT a
 * sandbox: the program can do whatever the user can do. What keeps it in
 * bounds is the permission engine deciding which programs may start at all.
 */

export interface RunOptions {
  cwd: string;
  signal?: AbortSignal;
  timeoutMs: number;
  /** Bytes kept per stream; the rest is dropped and reported. */
  maxOutputBytes?: number;
  env?: Record<string, string>;
  stdin?: string;
}

export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

/** Variables a child process may inherit. Everything else — every key, token and password — is dropped. */
const ENV_ALLOW = new Set(
  [
    'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM',
    'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
    'COMMONPROGRAMFILES', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'USER', 'LOGNAME', 'SHELL',
    'NODE_ENV', 'CI', 'FORCE_COLOR', 'NO_COLOR', 'PNPM_HOME', 'NVM_DIR', 'NVM_BIN', 'VOLTA_HOME', 'JAVA_HOME', 'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME', 'VIRTUAL_ENV', 'PYTHONPATH',
  ].map((n) => n.toUpperCase()),
);
const ENV_SECRET = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE)/i;

export function filterEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!ENV_ALLOW.has(name.toUpperCase()) || ENV_SECRET.test(name)) continue;
    out[name] = value;
  }
  return out;
}

/** Stops a process and everything it started. */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    // taskkill /T ends the whole tree; child.kill() would leave grandchildren running.
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
    } catch {
      /* the process is already gone */
    }
    return;
  }
  // The child leads its own process group (detached), so the negative pid addresses the group.
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
      return;
    } catch {
      /* try the next form */
    }
  }
}

class Collector {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private readonly limit: number) {}
  push(chunk: Buffer): void {
    if (this.size >= this.limit) {
      this.truncated = true;
      return;
    }
    const room = this.limit - this.size;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.size = this.limit;
      this.truncated = true;
    } else {
      this.chunks.push(chunk);
      this.size += chunk.length;
    }
  }
  text(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

export function runProcess(program: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new ToolError('cancelled', 'cancelled'));
    const started = Date.now();
    const limit = options.maxOutputBytes ?? 200_000;
    const out = new Collector(limit);
    const err = new Collector(limit);
    let timedOut = false;
    let settled = false;

    let child;
    try {
      child = spawn(program, [...args], {
        cwd: options.cwd,
        env: { ...filterEnvironment(), ...(options.env ?? {}) },
        shell: false, // arguments are passed as an array; nothing is interpreted by a shell
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      return reject(new ToolError(`could not start "${program}": ${error instanceof Error ? error.message : String(error)}`, 'spawn_failed'));
    }

    const stop = () => {
      if (child.pid !== undefined) killTree(child.pid);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    const onAbort = () => stop();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout?.on('data', (c: Buffer) => out.push(c));
    child.stderr?.on('data', (c: Buffer) => err.push(c));
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.stdin);
    }
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ToolError(error.code === 'ENOENT' ? `the program "${program}" was not found` : `could not run "${program}": ${error.message}`, error.code === 'ENOENT' ? 'program_not_found' : 'spawn_failed'));
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (options.signal?.aborted && !timedOut) return reject(new ToolError('cancelled', 'cancelled'));
      resolve({
        exitCode: code,
        signal: signal ?? null,
        stdout: out.text(),
        stderr: err.text(),
        stdoutTruncated: out.truncated,
        stderrTruncated: err.truncated,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
  });
}
