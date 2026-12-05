import { fork } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DetectedType } from './detect.js';
import { DocumentError, type DocumentLimits } from './limits.js';
import { parseBytes, type ParseOutput } from './parse.js';

const OOM_MARKER = 'CORTEXCHAT_PARSE_OUT_OF_MEMORY';
/** Memory a parsing process needs before it has read a byte (the runtime, the PDF and image libraries), plus room for the file and its result outside the heap. */
const NATIVE_HEADROOM_MB = 512;

/**
 * Parses a file in a separate operating-system process that exists for
 * that one file. The process is started with its own heap ceiling
 * (`--max-old-space-size`, with the application's NODE_OPTIONS removed, so
 * a process-wide heap option cannot replace it), watches its own total
 * memory, gets a temporary directory of its own and almost no environment,
 * and is killed at the time limit, on cancel, or when it grows too large.
 * A file that makes a parser loop, crash or allocate without bound takes
 * down that process, not the application.
 *
 * This protects availability. It is not a security sandbox: the process
 * runs under the same account, with the same file and network access as
 * the application. What keeps a parser from reaching anything is that the
 * parsers themselves open no file and no connection — they receive bytes
 * and return data — and that nothing in a document is executed.
 */
export async function parseIsolated(bytes: Uint8Array, type: DetectedType, limits: DocumentLimits, options: { name?: string; renderScanned?: boolean; signal?: AbortSignal } = {}): Promise<ParseOutput> {
  // Checked before anything is started or copied.
  if (bytes.length > limits.maxFileBytes) throw new DocumentError(`the file is larger than the limit of ${Math.round(limits.maxFileBytes / (1024 * 1024))} MB`, 'too_large');
  if (options.signal?.aborted) throw new DocumentError('cancelled', 'cancelled');
  const hostFile = hostPath();
  if (!hostFile) {
    // Running from source (unit tests of this package): no compiled entry file exists. No memory limit applies here.
    return withTimeout(parseBytes(bytes, type, limits, options), limits.parseTimeoutMs);
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-parse-'));
  try {
    return await runHost(hostFile, temp, bytes, type, limits, options);
  } finally {
    // On Windows a process that was just ended still holds its working directory for a moment; without
    // retries the folder of every stopped parse was left behind (found on the owner's Windows PC).
    await rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => undefined);
  }
}

function runHost(hostFile: string, temp: string, bytes: Uint8Array, type: DetectedType, limits: DocumentLimits, options: { name?: string; renderScanned?: boolean; signal?: AbortSignal }): Promise<ParseOutput> {
  return new Promise<ParseOutput>((resolve, reject) => {
    if (options.signal?.aborted) return reject(new DocumentError('cancelled', 'cancelled'));
    const child = fork(hostFile, [], {
      // The ceiling is on this process's own command line. Nothing is inherited from the application's switches.
      execArgv: [`--max-old-space-size=${limits.parseMemoryMb}`],
      env: hostEnvironment(temp),
      cwd: temp,
      serialization: 'advanced', // bytes travel as bytes, not as JSON
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    });
    let stderr = '';
    let settled = false;
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(tempWatch);
      options.signal?.removeEventListener('abort', onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new DocumentError(`reading the file took longer than ${Math.round(limits.parseTimeoutMs / 1000)} s and was stopped`, 'timeout'))), limits.parseTimeoutMs);
    // Temporary files: the parsers write none themselves; a library that does is stopped at the limit.
    const tempWatch = setInterval(() => {
      if (directoryBytes(temp) > limits.maxTempBytes) finish(() => reject(new DocumentError('reading the file needed more temporary disk space than is allowed and was stopped', 'temp_storage')));
    }, 500);
    tempWatch.unref();
    const onAbort = () => finish(() => reject(new DocumentError('cancelled', 'cancelled')));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.once('message', (message) => {
      const reply = message as { ok: true; output: ParseOutput } | { ok: false; code: string; message: string };
      finish(() => (reply.ok ? resolve(reply.output) : reject(new DocumentError(reply.message, reply.code))));
    });
    child.once('error', (error) => finish(() => reject(new DocumentError(`the file could not be read (the parsing process could not be started: ${error.message.slice(0, 200)})`, 'malformed'))));
    child.once('exit', (code, signal) => {
      // V8 ends the process itself when the heap ceiling is reached (an abort); the watchdog ends it when the whole process grows too large.
      const oom = stderr.includes(OOM_MARKER) || /heap out of memory|Allocation failed|out of memory/i.test(stderr) || signal === 'SIGABRT' || code === 134;
      finish(() => reject(new DocumentError(oom ? 'reading the file needed more memory than is allowed and was stopped' : `the file could not be read (the parser stopped with ${signal ?? `code ${code}`}${errorName(stderr)})`, oom ? 'out_of_memory' : 'malformed')));
    });
    child.send({ bytes, type, limits, name: options.name, renderScanned: options.renderScanned === true, rssLimitMb: limits.parseMemoryMb + NATIVE_HEADROOM_MB }, (error) => {
      if (error) finish(() => reject(new DocumentError('the file could not be handed to the parsing process', 'malformed')));
    });
  });
}

/**
 * What the parsing process inherits: where Windows keeps its system
 * libraries, a temporary directory of its own, and — inside the desktop
 * app, where the executable is Electron — the switch that makes it behave
 * as Node. No key, token, proxy setting, NODE_OPTIONS or home directory.
 */
function hostEnvironment(temp: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TMPDIR: temp, TEMP: temp, TMP: temp };
  for (const name of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'PATH', 'Path']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

/** The kind of error the process died with — its name only, never a path or a line of a document. */
function errorName(stderr: string): string {
  const name = /\b([A-Z][A-Za-z]*Error)\b/.exec(stderr)?.[1];
  return name ? `: ${name}` : '';
}

function directoryBytes(dir: string): number {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      try {
        total += statSync(path.join(entry.parentPath, entry.name)).size;
      } catch {
        /* removed meanwhile */
      }
    }
  } catch {
    /* the directory is gone: nothing is stored */
  }
  return total;
}

/**
 * Whether the memory ceiling is actually applied. True when files are
 * parsed in their own process (the compiled package): the ceiling is that
 * process's own and does not depend on how the application was started.
 * False only when parsing runs inside the calling process (from source),
 * where no ceiling exists. Reported in the system report rather than assumed.
 */
export function parseMemoryLimitEnforced(): boolean {
  return hostPath() !== undefined;
}

/** How a file is parsed in this installation: its own process, or — only when run from source — inside the caller. */
export function parseIsolationKind(): 'process' | 'in_process' {
  return hostPath() ? 'process' : 'in_process';
}

function hostPath(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.join(here, 'parseHost.js');
  return existsSync(candidate) ? candidate : undefined;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DocumentError(`reading the file took longer than ${Math.round(ms / 1000)} s and was stopped`, 'timeout')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
