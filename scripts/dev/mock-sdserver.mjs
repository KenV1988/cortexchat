#!/usr/bin/env node
// A stand-in for stable-diffusion.cpp's sd-server, for development and tests
// on a machine with no picture generator installed.
//
// It speaks the A1111-compatible routes cortexchat uses (GET /sdapi/v1/sd-models,
// POST /sdapi/v1/txt2img) and returns a FLAT-COLOURED PNG of the requested size,
// its colour taken from the seed. It runs no model and draws nothing from the
// description. Nothing measured against it says anything about a real model or
// real hardware: reports produced against it are marked "mock": true, and its
// picture must never be shown to a user as a generated picture.
//
//   node scripts/dev/mock-sdserver.mjs [port]     default port 12345
//   MOCK_SD_NO_MODEL=1      answers 503 model_not_loaded, as sd-server does without a model
//   MOCK_SD_OOM=1           txt2img fails with a CUDA out-of-memory message
//   MOCK_SD_DELAY_MS=n      waits n ms before answering txt2img
import http from 'node:http';
import { deflateSync } from 'node:zlib';

// Also accepts sd-server's own `--listen-port N` (and ignores its other
// arguments), so the app's managed start-up can be tested against it.
const listenAt = process.argv.indexOf('--listen-port');
const port = Number(listenAt >= 0 ? process.argv[listenAt + 1] : (process.argv[2] ?? process.env.MOCK_SDSERVER_PORT ?? 12345));
const MODEL = 'mock-sd-v1-5';
const MAX_BODY = 64 * 1024;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
/** A valid RGB PNG filled with one colour. */
export function flatPng(width, height, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const noModel = (res) => send(res, 503, { error: 'No current model is configured', code: 'model_not_loaded' });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (part) => {
      size += part.length;
      if (size > MAX_BODY) reject(new Error('body too large'));
      else parts.push(part);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/sdapi/v1/sd-models') {
      if (process.env.MOCK_SD_NO_MODEL === '1') return noModel(res);
      return send(res, 200, [{ title: `${MODEL}.gguf`, model_name: MODEL, filename: `/models/${MODEL}.gguf`, hash: null, sha256: null, config: null }]);
    }
    if (req.method === 'POST' && path === '/sdapi/v1/txt2img') {
      if (process.env.MOCK_SD_NO_MODEL === '1') return noModel(res);
      const params = JSON.parse((await readBody(req)) || '{}');
      if (typeof params.prompt !== 'string') return send(res, 400, { error: 'prompt required' });
      const width = Number.isInteger(params.width) ? params.width : 512;
      const height = Number.isInteger(params.height) ? params.height : 512;
      if (width < 64 || height < 64 || width > 2048 || height > 2048) return send(res, 400, { error: 'invalid size' });
      const delay = Number(process.env.MOCK_SD_DELAY_MS ?? 0);
      if (delay > 0) await sleep(delay);
      if (process.env.MOCK_SD_OOM === '1') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        return res.end('ggml_cuda: cudaMalloc failed: out of memory (mock)');
      }
      const seed = Number.isInteger(params.seed) && params.seed >= 0 ? params.seed : 0;
      const colour = [seed & 0xff, (seed >>> 8) & 0xff, (seed >>> 16) & 0xff];
      const png = flatPng(width, height, colour);
      // sd-server leaves "info" empty; the mock does the same.
      return send(res, 200, { images: [png.toString('base64')], parameters: params, info: '' });
    }
    send(res, 404, { error: 'not found (mock sd-server)' });
  } catch (error) {
    send(res, 500, { error: String(error?.message ?? error) });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock sd-server (no model, flat-coloured PNGs) on http://127.0.0.1:${port}`);
});
