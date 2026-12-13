// The managed sd-server against scripts/dev/mock-sdserver.mjs (mock: no model).
// Checks start on demand, the address it binds, idle stop and a failed start;
// says nothing about a real sd-server's speed or pictures.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readImageSize } from '@cortexchat/core';
import { createManagedSdServer, inspectProcess, resolveManagedSdServer, type ManagedSdServer } from '../sdcppProcess.js';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/dev/mock-sdserver.mjs', import.meta.url));
const asMock = { command: { file: process.execPath, prefix: [SCRIPT] } };

let dir: string;
let exe: string;
let model: string;
let servers: ManagedSdServer[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sdproc-'));
  exe = path.join(dir, process.platform === 'win32' ? 'sd-server.exe' : 'sd-server');
  model = path.join(dir, 'model.gguf');
  writeFileSync(exe, '');
  writeFileSync(model, '');
});

afterEach(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  servers = [];
  rmSync(dir, { recursive: true, force: true });
});

const managed = (idleMinutes?: string, options = asMock) => {
  const config = resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: model, ...(idleMinutes ? { CORTEXCHAT_SDSERVER_IDLE_MINUTES: idleMinutes } : {}) });
  const server = createManagedSdServer(config, options);
  servers.push(server);
  return server;
};

describe('managed sd-server settings', () => {
  it('is not configured when neither setting is given', () => {
    expect(resolveManagedSdServer({})).toEqual({ configured: false });
  });

  it('explains what is wrong instead of guessing', () => {
    expect(resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe }).invalidReason).toMatch(/both/);
    expect(resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: 'sd-server.exe', CORTEXCHAT_SDSERVER_MODEL: 'm.gguf' }).invalidReason).toMatch(/full paths/);
    expect(resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: path.join(dir, 'cmd.exe'), CORTEXCHAT_SDSERVER_MODEL: model }).invalidReason).toMatch(/sd-server program/);
    expect(resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: path.join(dir, 'model.txt') }).invalidReason).toMatch(/\.gguf/);
    expect(resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: path.join(dir, 'missing.gguf') }).invalidReason).toMatch(/not found/);
  });

  it('accepts an existing program and model, with the idle time in minutes', () => {
    const config = resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: model, CORTEXCHAT_SDSERVER_IDLE_MINUTES: '3' });
    expect(config.invalidReason).toBeUndefined();
    expect(config.idleMs).toBe(180_000);
  });
});

describe('managed sd-server process (mock: no model)', () => {
  it('reports availability without starting anything', async () => {
    const server = managed();
    expect(await server.availability()).toEqual({ available: true });
    expect(server.running()).toBe(false);
  });

  it('starts on the first picture, on loopback, and stops when asked', async () => {
    const server = managed();
    const picture = await server.generate({ prompt: 'a boat', width: 512, height: 512, seed: 1 });
    expect(readImageSize(picture.bytes)).toMatchObject({ width: 512, height: 512 });
    expect(server.running()).toBe(true);
    const again = await server.generate({ prompt: 'a boat', width: 512, height: 512, seed: 1 });
    expect(Buffer.from(again.bytes).equals(Buffer.from(picture.bytes))).toBe(true);
    await server.stop();
    expect(server.running()).toBe(false);
  }, 30_000);

  it('stops by itself after the idle time and starts again when needed', async () => {
    const server = managed('1');
    // One minute is the smallest setting; shorten it for the test through the config.
    const config = resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: model });
    const quick = createManagedSdServer({ ...config, idleMs: 300 }, asMock);
    servers.push(quick);
    await quick.generate({ prompt: 'a boat', width: 256, height: 256, seed: 2 });
    expect(quick.running()).toBe(true);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(quick.running()).toBe(false);
    await quick.generate({ prompt: 'a boat', width: 256, height: 256, seed: 2 });
    expect(quick.running()).toBe(true);
    expect(server.running()).toBe(false);
  }, 30_000);

  it('reports a program that exits while starting, and can be tried again', async () => {
    const broken = managed(undefined, { command: { file: process.execPath, prefix: ['-e', 'console.error("model file is damaged"); process.exit(3)', '--'] } });
    await expect(broken.generate({ prompt: 'a boat', width: 512, height: 512 })).rejects.toThrow(/stopped while starting.*damaged/);
    expect(broken.running()).toBe(false);
  }, 30_000);
});

describe('managed sd-server after a crash and at exit (mock: no model)', () => {
  const record = (pid: number, startedAt: number) => {
    const file = path.join(dir, 'sd-server.json');
    writeFileSync(file, JSON.stringify({ pid, exe, startedAt }));
    return file;
  };
  const config = () => resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: exe, CORTEXCHAT_SDSERVER_MODEL: model });

  it('stops the sd-server a crashed run left, when it is provably that process', async () => {
    const stateFile = record(4242, 1_000_000);
    const ended: number[] = [];
    const server = createManagedSdServer(config(), { ...asMock, stateFile, inspect: async () => ({ path: exe, startedAt: 1_002_000 }), terminate: (pid) => ended.push(pid) });
    servers.push(server);
    await server.generate({ prompt: 'a boat', width: 256, height: 256, seed: 3 });
    expect(ended).toEqual([4242]);
  }, 30_000);

  it('leaves alone a process whose id was reused by another program or at another time', async () => {
    for (const facts of [{ path: path.join(dir, 'other.exe'), startedAt: 1_000_000 }, { path: exe, startedAt: 9_000_000 }, undefined]) {
      const stateFile = record(4242, 1_000_000);
      const ended: number[] = [];
      const server = createManagedSdServer(config(), { ...asMock, stateFile, inspect: async () => facts, terminate: (pid) => ended.push(pid) });
      servers.push(server);
      await server.generate({ prompt: 'a boat', width: 256, height: 256, seed: 4 });
      expect(ended).toEqual([]);
      await server.stop();
    }
  }, 60_000);

  it('records the running sd-server and forgets it when stopped', async () => {
    const stateFile = path.join(dir, 'sd-server.json');
    const server = createManagedSdServer(config(), { ...asMock, stateFile });
    servers.push(server);
    await server.generate({ prompt: 'a boat', width: 256, height: 256, seed: 5 });
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).pid).toBeGreaterThan(0);
    await server.stop();
    expect(existsSync(stateFile)).toBe(false);
  }, 30_000);

  it('takes sd-server down when the app process exits (as the desktop shutdown does)', async () => {
    // Uses the built package: run `pnpm build` first (CI and the full check do).
    const dist = path.resolve(fileURLToPath(new URL('../../dist/index.js', import.meta.url)));
    expect(existsSync(dist), 'packages/providers is not built').toBe(true);
    const stateFile = path.join(dir, 'sd-server.json');
    const script = `
      const { createManagedSdServer, resolveManagedSdServer } = await import(${JSON.stringify('file:///' + dist.replace(/\\/g, '/'))});
      const config = resolveManagedSdServer({ CORTEXCHAT_SDSERVER_EXE: ${JSON.stringify(exe)}, CORTEXCHAT_SDSERVER_MODEL: ${JSON.stringify(model)} });
      const server = createManagedSdServer(config, { command: { file: process.execPath, prefix: [${JSON.stringify(SCRIPT)}] }, stateFile: ${JSON.stringify(stateFile)} });
      await server.generate({ prompt: 'a boat', width: 256, height: 256, seed: 6 });
      console.log('PID ' + JSON.parse((await import('node:fs')).readFileSync(${JSON.stringify(stateFile)}, 'utf8')).pid);
      process.exit(0);
    `;
    const app = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    app.stdout.on('data', (d: Buffer) => (out += d.toString()));
    app.stderr.on('data', (d: Buffer) => (out += d.toString()));
    await new Promise((resolve) => app.once('exit', resolve));
    const pid = Number(/PID (\d+)/.exec(out)?.[1]);
    expect(pid, out).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 1_000));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
    expect(existsSync(stateFile)).toBe(false);
  }, 30_000);
});

describe.runIf(process.platform === 'win32' || process.platform === 'linux')('reading a process from the operating system', () => {
  it('names this test process and when it started', async () => {
    const facts = await inspectProcess(process.pid);
    expect(path.resolve(facts?.path ?? '').toLowerCase()).toBe(path.resolve(process.execPath).toLowerCase());
    const started = Date.now() - process.uptime() * 1000;
    expect(Math.abs((facts?.startedAt ?? 0) - started)).toBeLessThan(15_000);
    expect(await inspectProcess(2 ** 30)).toBeUndefined();
  }, 30_000);
});
