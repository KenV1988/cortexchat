#!/usr/bin/env node
// Real-runtime check for picture generation (docs/adr/0004-image-generation.md).
//
// Talks to the stable-diffusion.cpp sd-server the user started on THIS
// computer, through cortexchat's own provider code (packages/providers,
// built with `pnpm build`), and checks with real generations:
//   - the server answers and names its model;
//   - a 512×512 picture comes back as a PNG of that size, and how long it took;
//   - the same description, size and seed give the same picture again;
//   - with --app URL: a picture through a running cortexchat (POST /api/images,
//     the job queue, the store, download), deleted afterwards.
//
//   node scripts/verify-image.mjs                     uses CORTEXCHAT_SDSERVER_URL
//   node scripts/verify-image.mjs --url http://127.0.0.1:7860
//   node scripts/verify-image.mjs --app http://localhost:3000
//   node scripts/verify-image.mjs --out FILE          report path (default cortexchat-image-report.json)
//
// It never downloads or installs anything and never changes a setting. The
// report contains no user name, host name, path, key or picture description
// beyond the fixed test sentence below. A result against
// scripts/dev/mock-sdserver.mjs is marked "mock": true and is not evidence
// about a model.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const url = option('--url') ?? process.env.CORTEXCHAT_SDSERVER_URL;
const app = option('--app');
const out = option('--out') ?? 'cortexchat-image-report.json';
const PROMPT = 'a red wooden boat on a calm lake, morning light';

const { createSdCppImageProvider } = await import('../packages/providers/dist/index.js');
const { readImageSize } = await import('../packages/core/dist/index.js');

const report = { tool: 'verify-image', version: 1, startedAt: new Date().toISOString(), mock: false, hardware: hardware(), checks: [] };
const check = (name, status, detail = {}) => {
  report.checks.push({ name, status, ...detail });
  console.log(`${status.padEnd(11)} ${name}${detail.note ? ` — ${detail.note}` : ''}`);
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function hardware() {
  const info = { os: `${os.platform()} ${os.release()}`, cpuThreads: os.cpus().length, ramGb: Math.round(os.totalmem() / 1e9) };
  try {
    const line = execFileSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000 }).trim().split('\n')[0];
    const [name, total] = line.split(',').map((s) => s.trim());
    info.gpu = { name, vramMb: Number(total) };
  } catch {
    info.gpu = null;
  }
  return info;
}

function freeVramMb() {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000 }).trim().split('\n')[0]);
  } catch {
    return undefined;
  }
}

async function main() {
  if (!url) {
    check('server configured', 'FAIL', { note: 'give --url or set CORTEXCHAT_SDSERVER_URL' });
    return;
  }
  const provider = createSdCppImageProvider({ ...process.env, CORTEXCHAT_SDSERVER_URL: url });
  const state = await provider.availability();
  if (!state.available) {
    check('server answers with a model', 'FAIL', { note: state.reason });
    return;
  }
  check('server answers with a model', 'PASS');

  const before = freeVramMb();
  let first;
  try {
    const t0 = Date.now();
    first = await provider.generate({ prompt: PROMPT, width: 512, height: 512, seed: 42 });
    const ms = Date.now() - t0;
    report.model = first.model;
    report.mock = /(^|:)mock-/.test(first.model);
    const size = readImageSize(first.bytes);
    const ok = size && size.width === 512 && size.height === 512;
    check('512×512 picture', ok ? 'PASS' : 'FAIL', { seconds: Math.round(ms / 100) / 10, bytes: first.bytes.length, freeVramBeforeMb: before, note: `${(ms / 1000).toFixed(1)} s` });
  } catch (error) {
    check('512×512 picture', 'FAIL', { kind: error?.kind, note: String(error?.message ?? error).slice(0, 300) });
    return;
  }
  writeFileSync('cortexchat-image-sample.png', first.bytes);

  try {
    const t0 = Date.now();
    const again = await provider.generate({ prompt: PROMPT, width: 512, height: 512, seed: 42 });
    const same = sha(again.bytes) === sha(first.bytes);
    check('same seed, same picture', same ? 'PASS' : 'FAIL', { seconds: Math.round((Date.now() - t0) / 100) / 10, note: same ? 'identical bytes' : 'the pictures differ' });
  } catch (error) {
    check('same seed, same picture', 'FAIL', { note: String(error?.message ?? error).slice(0, 300) });
  }

  if (app) await throughApp(app);
}

async function throughApp(base) {
  const t0 = Date.now();
  const res = await fetch(`${base}/api/images`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: PROMPT, width: 512, height: 512, seed: 7 }) });
  if (res.status !== 202) {
    check('picture through the app', 'FAIL', { note: `POST /api/images answered ${res.status}: ${(await res.text()).slice(0, 300)}` });
    return;
  }
  const { id } = await res.json();
  let body;
  for (;;) {
    body = await (await fetch(`${base}/api/images/${id}`)).json();
    if (!['queued', 'generating'].includes(body.status) || Date.now() - t0 > 30 * 60_000) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  if (body.status !== 'ready') {
    check('picture through the app', 'FAIL', { seconds, note: `${body.status}: ${body.artifact?.error ?? body.lastError ?? ''}`.slice(0, 300) });
    return;
  }
  const file = await fetch(`${base}/api/artifacts/${id}/file`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = readImageSize(bytes);
  check('picture through the app', file.ok && size?.width === 512 ? 'PASS' : 'FAIL', { seconds, note: `${seconds} s from request to stored picture` });
  await fetch(`${base}/api/artifacts/${id}`, { method: 'DELETE' });
}

try {
  await main();
} catch (error) {
  check('run', 'FAIL', { note: String(error?.message ?? error).slice(0, 300) });
}
report.finishedAt = new Date().toISOString();
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`\nReport: ${out}${report.mock ? '  (MOCK — not evidence about a model)' : ''}`);
process.exitCode = report.checks.some((c) => c.status === 'FAIL') ? 1 : 0;
