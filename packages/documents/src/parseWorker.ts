import { parentPort, workerData } from 'node:worker_threads';
import type { DetectedType } from './detect.js';
import { DocumentError, type DocumentLimits } from './limits.js';
import { parseBytes } from './parse.js';

/** Entry point of the parsing worker thread. Receives bytes, returns the normalized document. Opens nothing. */
const data = workerData as { bytes: Uint8Array; type: DetectedType; limits: DocumentLimits; name?: string; renderScanned: boolean };

parseBytes(data.bytes, data.type, data.limits, { ...(data.name ? { name: data.name } : {}), renderScanned: data.renderScanned })
  .then((output) => {
    const transfer = output.pageImages.map((p) => p.png.buffer as ArrayBuffer);
    parentPort?.postMessage({ ok: true, output }, transfer);
  })
  .catch((error: unknown) => {
    parentPort?.postMessage({ ok: false, code: error instanceof DocumentError ? error.code : 'malformed', message: error instanceof Error ? error.message.slice(0, 400) : 'the file could not be read' });
  });
