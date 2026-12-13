import { ProviderError } from '@cortexchat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSdCppImageProvider, resolveSdCppEndpoint } from '../sdcpp.js';

const ENV = { CORTEXCHAT_SDSERVER_URL: 'http://127.0.0.1:1234/' };

function pngBase64(width: number, height: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return Buffer.from(bytes).toString('base64');
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const MODELS = [{ title: 'sd-v1-5-q8_0.gguf', model_name: 'sd-v1-5-q8_0', filename: '/models/sd-v1-5-q8_0.gguf' }];

describe('resolveSdCppEndpoint', () => {
  it('is not configured without CORTEXCHAT_SDSERVER_URL (no guessed port: 1234 is also LM Studio)', () => {
    expect(resolveSdCppEndpoint({})).toMatchObject({ configured: false });
  });

  it('accepts a loopback address and normalises it', () => {
    expect(resolveSdCppEndpoint(ENV)).toEqual({ configured: true, baseUrl: 'http://127.0.0.1:1234', loopback: true });
  });

  it('refuses an address that is not this computer unless it is trusted', () => {
    const refused = resolveSdCppEndpoint({ CORTEXCHAT_SDSERVER_URL: 'http://192.168.1.20:1234' });
    expect(refused.configured).toBe(false);
    expect(refused.invalidReason).toMatch(/not this computer/);
    const trusted = resolveSdCppEndpoint({ CORTEXCHAT_SDSERVER_URL: 'http://gpu-box:1234', CORTEXCHAT_TRUSTED_RUNTIME_HOSTS: 'gpu-box' });
    expect(trusted).toMatchObject({ configured: true, loopback: false });
  });
});

describe('sd-server image provider', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('is local and reports why it is unavailable when not configured, without any request', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const provider = createSdCppImageProvider({});
    expect(provider.local).toBe(true);
    const state = await provider.availability();
    expect(state.available).toBe(false);
    if (!state.available) expect(state.reason).toMatch(/CORTEXCHAT_SDSERVER_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is available when the server lists a model', async () => {
    global.fetch = vi.fn().mockResolvedValue(json(MODELS));
    expect(await createSdCppImageProvider(ENV).availability()).toEqual({ available: true });
    expect(vi.mocked(global.fetch).mock.calls[0]![0]).toBe('http://127.0.0.1:1234/sdapi/v1/sd-models');
  });

  it('is unavailable when the server runs without a model', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ error: 'No current model is configured', code: 'model_not_loaded' }, 503));
    const state = await createSdCppImageProvider(ENV).availability();
    expect(state).toMatchObject({ available: false });
    if (!state.available) expect(state.reason).toMatch(/no model/i);
  });

  it('is unavailable when nothing answers', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const state = await createSdCppImageProvider(ENV).availability();
    expect(state).toMatchObject({ available: false });
    if (!state.available) expect(state.reason).toMatch(/not answering/i);
  });

  it('is unavailable when the answer is not the sd-server shape (another program on that port)', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ data: [{ id: 'some-llm' }] }));
    const state = await createSdCppImageProvider(ENV).availability();
    expect(state).toMatchObject({ available: false });
  });

  it('generates through /sdapi/v1/txt2img and reports the size read from the bytes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(MODELS))
      .mockResolvedValueOnce(json({ images: [pngBase64(512, 704)], parameters: {}, info: '' }));
    global.fetch = fetchMock;
    const image = await createSdCppImageProvider(ENV).generate({ prompt: 'a red boat on a lake', width: 500, height: 700, seed: 42 });
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('http://127.0.0.1:1234/sdapi/v1/txt2img');
    expect(JSON.parse(String(init.body))).toEqual({ prompt: 'a red boat on a lake', width: 512, height: 704, seed: 42, batch_size: 1 });
    expect(image).toMatchObject({ mime: 'image/png', width: 512, height: 704, model: 'sdcpp:sd-v1-5-q8_0', local: true, seed: 42 });
    expect(image.bytes[0]).toBe(0x89);
  });

  it('chooses a seed when none is given, so the run can be repeated', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(MODELS))
      .mockResolvedValueOnce(json({ images: [pngBase64(512, 512)] }));
    global.fetch = fetchMock;
    const image = await createSdCppImageProvider(ENV).generate({ prompt: 'a cat' });
    const sent = JSON.parse(String(fetchMock.mock.calls[1]![1].body));
    expect(Number.isInteger(sent.seed)).toBe(true);
    expect(sent.seed).toBeGreaterThanOrEqual(0);
    expect(image.seed).toBe(sent.seed);
  });

  it('refuses an empty or over-long prompt without calling the server', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const provider = createSdCppImageProvider(ENV);
    await expect(provider.generate({ prompt: '   ' })).rejects.toMatchObject({ kind: 'bad_request' });
    await expect(provider.generate({ prompt: 'x'.repeat(5000) })).rejects.toMatchObject({ kind: 'bad_request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // A stand-in picture must never take the place of a failed generation.
  it('fails when the server returns something that is not a PNG', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(json(MODELS))
      .mockResolvedValueOnce(json({ images: [Buffer.from('not a picture').toString('base64')] }));
    await expect(createSdCppImageProvider(ENV).generate({ prompt: 'a cat' })).rejects.toBeInstanceOf(ProviderError);
  });

  it('fails when the server returns no picture', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(json(MODELS)).mockResolvedValueOnce(json({ images: [] }));
    await expect(createSdCppImageProvider(ENV).generate({ prompt: 'a cat' })).rejects.toMatchObject({ kind: 'server' });
  });

  it('classifies an out-of-memory failure from the server text', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(json(MODELS))
      .mockResolvedValueOnce(new Response('ggml_cuda: cudaMalloc failed: out of memory', { status: 500 }));
    await expect(createSdCppImageProvider(ENV).generate({ prompt: 'a cat' })).rejects.toMatchObject({ kind: 'out_of_memory' });
  });

  it('passes the caller signal so a generation can be cancelled', async () => {
    const controller = new AbortController();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(MODELS))
      .mockImplementationOnce((_url: string, init: RequestInit) => {
        controller.abort();
        expect(init.signal?.aborted).toBe(true);
        return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    global.fetch = fetchMock;
    await expect(createSdCppImageProvider(ENV).generate({ prompt: 'a cat', signal: controller.signal })).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('refuses to generate when not configured', async () => {
    await expect(createSdCppImageProvider({}).generate({ prompt: 'a cat' })).rejects.toMatchObject({ kind: 'unreachable' });
  });
});
