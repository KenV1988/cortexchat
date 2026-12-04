import { writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { DetectedType } from './detect.js';
import { DocumentError, type DocumentLimits } from './limits.js';
import { parseBytes } from './parse.js';

/**
 * Entry point of the parsing process. Started by `parseIsolated` with its
 * own heap ceiling on the command line and an almost empty environment.
 * Receives bytes over the IPC channel, returns the normalized document,
 * exits. Opens no file and no connection of its own.
 */
interface Job {
  bytes: Uint8Array;
  type: DetectedType;
  limits: DocumentLimits;
  name?: string;
  renderScanned: boolean;
  /** Whole-process memory ceiling in megabytes (heap, buffers and native memory together). */
  rssLimitMb: number;
}

export const OOM_MARKER = 'CORTEXCHAT_PARSE_OUT_OF_MEMORY';

/**
 * The heap flag does not count buffers or native memory (images, PDF
 * rendering). A small watchdog thread measures the whole process and ends
 * it when it grows past the ceiling — it keeps running while the main
 * thread is busy inside a parser.
 */
function startWatchdog(rssLimitMb: number): void {
  const source = `
    const { workerData } = require('node:worker_threads');
    const { writeSync } = require('node:fs');
    setInterval(() => {
      if (process.memoryUsage.rss() > workerData.limit) {
        try { writeSync(2, workerData.marker + '\\n'); } catch {}
        process.kill(process.pid, 'SIGKILL');
      }
    }, 50);
  `;
  const watchdog = new Worker(source, { eval: true, workerData: { limit: rssLimitMb * 1024 * 1024, marker: OOM_MARKER } });
  // Without the watchdog the total-memory ceiling would silently not apply: stop instead.
  watchdog.once('error', () => {
    try {
      writeSync(2, 'WatchdogError\n');
    } catch {
      /* nothing to report to */
    }
    process.exit(1);
  });
  watchdog.unref();
}

process.once('message', (job: Job) => {
  startWatchdog(job.rssLimitMb);
  parseBytes(job.bytes, job.type, job.limits, { ...(job.name ? { name: job.name } : {}), renderScanned: job.renderScanned })
    .then(
      (output) => ({ ok: true as const, output }),
      (error: unknown) => ({ ok: false as const, code: error instanceof DocumentError ? error.code : 'malformed', message: error instanceof Error ? error.message.slice(0, 400) : 'the file could not be read' }),
    )
    .then((reply) => {
      process.send!(reply, () => process.exit(0));
    })
    .catch(() => {
      try {
        writeSync(2, 'could not return the result\n');
      } catch {
        /* nothing to report to */
      }
      process.exit(1);
    });
});
// The application went away: there is nobody to parse for.
process.once('disconnect', () => process.exit(0));
