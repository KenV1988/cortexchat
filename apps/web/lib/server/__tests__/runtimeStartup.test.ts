import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetProcessState } from '../processState';

/*
 * Start-up: a first probe of Ollama that fails (the computer is busy, Ollama
 * is still starting) must not be remembered as "unreachable" for long. The
 * stand-in below refuses connections until it is switched on; no real Ollama
 * and no network.
 */
describe('Ollama readiness after start-up', () => {
  let server: Server;
  let port: number;
  const saved = { ...process.env };

  beforeAll(async () => {
    // Reserve a free port, then close it: the first probe finds nothing listening.
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'tiny:1b', model: 'tiny:1b', size: 1_000_000, digest: 'd1', details: { family: 'tiny', parameter_size: '1B' } }] }));
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
      if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.0.1-test' }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion'], model_info: {} }));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${port}`;
    resetProcessState();
  });
  afterAll(async () => {
    vi.useRealTimers();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    resetProcessState();
    process.env = saved;
  });

  it('a failed first probe is retried after 2 s, not kept for the full 15 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const { getRuntimeSnapshot } = await import('../runtime');
    expect((await getRuntimeSnapshot()).ollama.reachable).toBe(false);

    // Ollama answers from now on.
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    vi.setSystemTime(start + 1_000);
    expect((await getRuntimeSnapshot()).ollama.reachable).toBe(false); // still within the short window: cached
    vi.setSystemTime(start + 2_500);
    const later = await getRuntimeSnapshot();
    expect(later.ollama.reachable).toBe(true);
    expect(later.ollama.installed.map((m) => m.name)).toEqual(['tiny:1b']);

    // A good answer is kept for the normal time.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.setSystemTime(start + 10_000);
    expect((await getRuntimeSnapshot()).ollama.reachable).toBe(true);
  });
});
