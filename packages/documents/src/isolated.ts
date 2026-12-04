import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { DetectedType } from './detect.js';
import { DocumentError, type DocumentLimits } from './limits.js';
import { parseBytes, type ParseOutput } from './parse.js';

/**
 * Parses a file in a separate worker thread with its own memory ceiling and
 * a time limit. A file that makes the parser loop, crash or allocate without
 * bound takes down the worker, not the application.
 *
 * This protects availability. It is not a security sandbox: the worker has
 * the same file and network access as the application. What keeps a parser
 * from reaching anything is that the parsers themselves open no file and no
 * connection — they receive bytes and return data.
 */
export async function parseIsolated(bytes: Uint8Array, type: DetectedType, limits: DocumentLimits, options: { name?: string; renderScanned?: boolean; signal?: AbortSignal } = {}): Promise<ParseOutput> {
  const workerFile = workerPath();
  if (!workerFile) {
    // Running from source (unit tests of this package): no compiled worker exists.
    return withTimeout(parseBytes(bytes, type, limits, options), limits.parseTimeoutMs);
  }
  if (options.signal?.aborted) throw new DocumentError('cancelled', 'cancelled');
  return new Promise<ParseOutput>((resolve, reject) => {
    // A copy is transferred, so the caller's buffer stays usable.
    const copy = new Uint8Array(bytes);
    const worker = new Worker(workerFile, {
      workerData: { bytes: copy, type, limits, name: options.name, renderScanned: options.renderScanned === true },
      transferList: [copy.buffer as ArrayBuffer],
      resourceLimits: { maxOldGenerationSizeMb: limits.parseMemoryMb, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 },
      // The worker gets no environment variables: it has no use for keys or tokens.
      env: {},
      // Nor the parent's command-line switches (a debugger port, a module-type flag).
      execArgv: [],
      stdout: false,
      stderr: false,
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new DocumentError(`reading the file took longer than ${Math.round(limits.parseTimeoutMs / 1000)} s and was stopped`, 'timeout'))), limits.parseTimeoutMs);
    const onAbort = () => finish(() => reject(new DocumentError('cancelled', 'cancelled')));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (message: { ok: true; output: ParseOutput } | { ok: false; code: string; message: string }) => {
      finish(() => (message.ok ? resolve(message.output) : reject(new DocumentError(message.message, message.code))));
    });
    worker.once('error', (error: Error & { code?: string }) => {
      const oom = error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      finish(() => reject(new DocumentError(oom ? 'reading the file needed more memory than is allowed and was stopped' : `the file could not be read (${error.message.slice(0, 200)})`, oom ? 'out_of_memory' : 'malformed')));
    });
    worker.once('exit', (code) => {
      finish(() => reject(new DocumentError(`the file could not be read (the parser stopped with code ${code})`, 'malformed')));
    });
  });
}

/**
 * Whether the worker's memory ceiling is actually applied. A process-wide
 * `--max-old-space-size` (on the command line or in NODE_OPTIONS) replaces
 * the per-worker limit, so with it set only the time limit and the size
 * limits of the parsers bound a parse. Reported in the system report rather
 * than assumed.
 */
export function parseMemoryLimitEnforced(): boolean {
  const flags = `${process.execArgv.join(' ')} ${process.env.NODE_OPTIONS ?? ''}`;
  return !/--max[-_]old[-_]space[-_]size/.test(flags);
}

function workerPath(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.join(here, 'parseWorker.js');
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
