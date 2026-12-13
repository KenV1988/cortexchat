// The provider against scripts/dev/mock-sdserver.mjs over real local HTTP.
// The stand-in runs no model: this checks the wire format and the provider's
// own handling, never picture quality or speed.
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readImageSize } from '@cortexchat/core';
import { createSdCppImageProvider } from '../sdcpp.js';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/dev/mock-sdserver.mjs', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function startMock(extraEnv: Record<string, string> = {}): Promise<{ child: ChildProcess; url: string }> {
  const port = await freePort();
  const child = spawn(process.execPath, [SCRIPT, String(port)], { env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock sd-server did not start')), 10_000);
    child.stdout!.on('data', (data: Buffer) => {
      if (data.toString().includes('mock sd-server')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => reject(new Error(`mock sd-server exited with ${code}`)));
  });
  return { child, url: `http://127.0.0.1:${port}` };
}

describe('sd-server provider against the stand-in server (mock: no model)', () => {
  let child: ChildProcess | undefined;
  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it('reports available and returns a real PNG of the normalised size', async () => {
    const mock = await startMock();
    child = mock.child;
    const provider = createSdCppImageProvider({ CORTEXCHAT_SDSERVER_URL: mock.url });
    expect(await provider.availability()).toEqual({ available: true });
    const image = await provider.generate({ prompt: 'a lighthouse at dusk', width: 300, height: 260, seed: 7 });
    expect(image).toMatchObject({ width: 320, height: 256, model: 'sdcpp:mock-sd-v1-5', local: true, seed: 7 });
    expect(readImageSize(image.bytes)).toEqual({ mime: 'image/png', width: 320, height: 256 });
  }, 20_000);

  it('reports unavailable when the server has no model', async () => {
    const mock = await startMock({ MOCK_SD_NO_MODEL: '1' });
    child = mock.child;
    const state = await createSdCppImageProvider({ CORTEXCHAT_SDSERVER_URL: mock.url }).availability();
    expect(state.available).toBe(false);
  }, 20_000);

  it('surfaces an out-of-memory failure as out_of_memory, with no picture', async () => {
    const mock = await startMock({ MOCK_SD_OOM: '1' });
    child = mock.child;
    await expect(createSdCppImageProvider({ CORTEXCHAT_SDSERVER_URL: mock.url }).generate({ prompt: 'a cat' })).rejects.toMatchObject({
      kind: 'out_of_memory',
    });
  }, 20_000);
});
