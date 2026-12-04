import { ProviderError, type StreamChunk } from '@cortexchat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLlamaCppAdapter } from '../llamacpp.js';
import {
  createOllamaAdapter,
  createOllamaRuntime,
  isOllamaCloudModel,
  isValidOllamaModelName,
  parseParameterSize,
} from '../ollama.js';
import { OpenAICompatibleAdapter } from '../openai-compatible.js';
import { createDefaultProviders } from '../registry.js';
import { validateRuntimeUrl } from '../urlPolicy.js';
import { fakeSSEResponse } from './test-utils.js';

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

const line = (o: unknown) => JSON.stringify(o);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function sentBody(mock: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> {
  const init = mock.mock.calls[call]?.[1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe('runtime URL policy', () => {
  it('accepts loopback addresses', () => {
    for (const url of ['http://localhost:11434', 'http://127.0.0.1:11434/', 'http://[::1]:8080']) {
      expect(validateRuntimeUrl(url)).toMatchObject({ ok: true, loopback: true });
    }
    expect(validateRuntimeUrl('http://127.0.0.1:11434/').url).toBe('http://127.0.0.1:11434');
  });

  it('refuses another machine unless it is explicitly trusted', () => {
    expect(validateRuntimeUrl('http://ollama:11434').ok).toBe(false);
    expect(validateRuntimeUrl('https://api.example.com').ok).toBe(false);
    expect(validateRuntimeUrl('http://ollama:11434', ['ollama'])).toMatchObject({ ok: true, loopback: false });
  });

  it('refuses credentials, odd schemes, query strings and garbage', () => {
    expect(validateRuntimeUrl('http://user:secret@localhost:11434').ok).toBe(false);
    expect(validateRuntimeUrl('file:///etc/passwd').ok).toBe(false);
    expect(validateRuntimeUrl('http://localhost:11434/?x=1').ok).toBe(false);
    expect(validateRuntimeUrl('not a url').ok).toBe(false);
    // A look-alike host is not loopback.
    expect(validateRuntimeUrl('http://localhost.evil.example:11434').ok).toBe(false);
    expect(validateRuntimeUrl('http://127.0.0.1.evil.example').ok).toBe(false);
  });

  it('an Ollama adapter pointed at a refused URL is not configured and never calls it', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const adapter = createOllamaAdapter({ OLLAMA_BASE_URL: 'https://someone-elses-server.example' });
    expect(adapter.isConfigured()).toBe(false);
    expect(await adapter.discoverModels()).toEqual([]);
    expect((await adapter.health?.())?.ok).toBe(false);
    await expect(collect(adapter.chat({ model: 'x', messages: [] }))).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a trusted Docker service name is accepted', () => {
    expect(createOllamaAdapter({ OLLAMA_BASE_URL: 'http://ollama:11434', CORTEXCHAT_TRUSTED_RUNTIME_HOSTS: 'ollama' }).isConfigured()).toBe(true);
  });
});

describe('Ollama chat: normalized options', () => {
  it('sends format, tools, think, keep_alive, threads and images', async () => {
    const fetchMock = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: '{}' }, done: true, done_reason: 'stop' })]));
    global.fetch = fetchMock;
    const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
    await collect(
      createOllamaAdapter({}).chat({
        model: 'm',
        messages: [
          { role: 'user', content: 'what is this?', images: ['aGVsbG8='] },
          { role: 'assistant', content: '', toolCalls: [{ name: 'lookup', arguments: { q: 'x' } }] },
          { role: 'tool', content: 'result', name: 'lookup' },
        ],
        options: {
          format: schema,
          tools: [{ name: 'lookup', description: 'Look something up', parameters: { type: 'object', properties: {} } }],
          think: false,
          keepAliveSeconds: 300,
          threads: 4,
          contextWindow: 8192,
        },
      }),
    );
    const body = sentBody(fetchMock);
    expect(body.format).toEqual(schema);
    expect(body.think).toBe(false);
    expect(body.keep_alive).toBe(300);
    expect(body.options).toEqual({ num_ctx: 8192, num_thread: 4 });
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'lookup', description: 'Look something up', parameters: { type: 'object', properties: {} } } }]);
    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[0]?.images).toEqual(['aGVsbG8=']);
    expect(messages[1]?.tool_calls).toEqual([{ function: { name: 'lookup', arguments: { q: 'x' } } }]);
    expect(messages[2]?.tool_name).toBe('lookup');
  });

  it('sends none of the optional fields when they are not asked for', async () => {
    const fetchMock = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: 'hi' }, done: true })]));
    global.fetch = fetchMock;
    await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }));
    expect(Object.keys(sentBody(fetchMock)).sort()).toEqual(['messages', 'model', 'stream']);
  });

  it('reports tool calls, thinking and the runtime timings', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      fakeSSEResponse([
        line({ message: { content: '', thinking: 'Let me check.' }, done: false }),
        line({ message: { content: '', tool_calls: [{ function: { name: 'get_weather', arguments: { city: 'Tartu' } } }] }, done: false }),
        line({
          message: { content: '' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 20,
          eval_count: 50,
          load_duration: 1_500_000_000,
          prompt_eval_duration: 200_000_000,
          eval_duration: 2_000_000_000,
          total_duration: 3_700_000_000,
        }),
      ]),
    );
    const chunks = await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [{ role: 'user', content: 'ilm?' }] }));
    expect(chunks[0]?.thinking).toBe('Let me check.');
    const last = chunks[chunks.length - 1];
    expect(last?.toolCalls).toEqual([{ name: 'get_weather', arguments: { city: 'Tartu' } }]);
    expect(last?.timing).toEqual({ loadMs: 1500, promptEvalMs: 200, evalMs: 2000, totalMs: 3700 });
    expect(last?.usage).toEqual({ promptTokens: 20, completionTokens: 50 });
  });

  it.each<[number, string, string]>([
    [500, 'unable to load full model on GPU', 'out_of_memory'],
    [500, 'model requires more system memory (9.1 GiB) than is available (3.2 GiB)', 'out_of_memory'],
    [500, 'model runner has unexpectedly stopped, this may be due to resource limitations or an internal error', 'server'],
    [404, 'model "nope" not found, try pulling it first', 'model_not_found'],
    [400, 'the prompt is longer than the context length currently available to the model', 'context_overflow'],
    [503, 'server busy, please try again.  maximum pending requests exceeded', 'rate_limited'],
    [403, 'ollama cloud is disabled: remote model is unavailable', 'auth'],
  ])('classifies HTTP %i "%s" as %s', async (status, text, kind) => {
    global.fetch = vi.fn().mockResolvedValue(json({ error: text }, status));
    const error = await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [] })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe(kind);
    expect((error as ProviderError).status).toBe(status);
  });

  it('classifies an error that arrives in the middle of the stream', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      fakeSSEResponse([line({ message: { content: 'par' }, done: false }), line({ error: 'CUDA error: out of memory' })]),
    );
    const error = await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [] })).catch((e: unknown) => e);
    expect((error as ProviderError).kind).toBe('out_of_memory');
  });
});

describe('Ollama runtime client', () => {
  it('lists installed models with size, quantization and parameter count', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      json({
        models: [
          { name: 'qwen3.5:4b', size: 3_400_000_000, digest: 'abc', details: { family: 'qwen35', parameter_size: '4.0B', quantization_level: 'Q4_K_M' } },
          { name: 'tiny:latest', size: 400_000_000, details: { parameter_size: '494.03M' } },
        ],
      }),
    );
    const models = await createOllamaRuntime({}).listModels();
    expect(models?.[0]).toMatchObject({ name: 'qwen3.5:4b', sizeBytes: 3_400_000_000, parametersB: 4, quantization: 'Q4_K_M', cloud: false });
    expect(models?.[1]?.parametersB).toBeCloseTo(0.494, 3);
  });

  it('marks cloud-backed entries as cloud, however they are named', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      json({
        models: [
          { name: 'gemma4:cloud', size: 400 },
          { name: 'gpt-oss:120b-cloud', size: 400 },
          { name: 'innocent-looking:latest', size: 400, remote_host: 'https://ollama.com', remote_model: 'big:latest' },
          { name: 'cloudy-day:7b', size: 4_000_000_000 },
        ],
      }),
    );
    const models = await createOllamaRuntime({}).listModels();
    expect(models?.map((m) => m.cloud)).toEqual([true, true, true, false]);
    expect(isOllamaCloudModel({ name: 'x:latest', remote_model: 'y' })).toBe(true);
  });

  it('returns null (not an empty list) when Ollama is not running', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const runtime = createOllamaRuntime({});
    expect(await runtime.listModels()).toBeNull();
    expect(await runtime.version()).toBeNull();
    expect(await runtime.loaded()).toEqual([]);
    expect(await runtime.show('x')).toBeNull();
  });

  it('reads capabilities, context length and architecture from /api/show', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      json({
        capabilities: ['completion', 'tools', 'vision', 'thinking'],
        details: { family: 'gemma4', parameter_size: '8.0B', quantization_level: 'Q4_K_M' },
        model_info: {
          'general.architecture': 'gemma4',
          'general.parameter_count': 8_000_000_000,
          'gemma4.context_length': 131072,
          'gemma4.block_count': 34,
          'gemma4.embedding_length': 2560,
          'gemma4.attention.head_count': 8,
          'gemma4.attention.head_count_kv': 4,
        },
        thinking: { values: [false, true] },
      }),
    );
    const details = await createOllamaRuntime({}).show('gemma4:e4b');
    expect(details).toMatchObject({
      features: ['tools', 'vision', 'thinking', 'structured_output'],
      contextLength: 131072,
      architecture: { blockCount: 34, embeddingLength: 2560, headCount: 8, headCountKv: 4 },
      parametersB: 8,
      cloud: false,
    });
  });

  it('does not claim structured output for a cloud model or an embedding model', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ capabilities: ['completion', 'tools'], remote_host: 'https://ollama.com' }));
    expect((await createOllamaRuntime({}).show('big:cloud'))?.features).toEqual(['tools']);
    global.fetch = vi.fn().mockResolvedValue(json({ capabilities: ['embedding'] }));
    expect((await createOllamaRuntime({}).show('embeddinggemma'))?.features).toEqual(['embedding']);
  });

  it('reports what is loaded and how much of it is in video memory', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ models: [{ name: 'm:8b', size: 6_000_000_000, size_vram: 4_000_000_000, context_length: 8192 }] }));
    expect(await createOllamaRuntime({}).loaded()).toEqual([{ name: 'm:8b', sizeBytes: 6_000_000_000, sizeVramBytes: 4_000_000_000, contextLength: 8192 }]);
  });

  it('loads with the chosen window and unloads with keep_alive 0', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({ done: true, done_reason: 'load', load_duration: 2_500_000_000 }));
    global.fetch = fetchMock;
    const runtime = createOllamaRuntime({});
    expect(await runtime.load('m:8b', { contextWindow: 4096, threads: 4, keepAliveSeconds: 300 })).toEqual({ loadMs: 2500 });
    expect(sentBody(fetchMock, 0)).toEqual({ model: 'm:8b', messages: [], stream: false, options: { num_ctx: 4096, num_thread: 4 }, keep_alive: 300 });
    await runtime.unload('m:8b');
    expect(sentBody(fetchMock, 1)).toMatchObject({ model: 'm:8b', keep_alive: 0 });
  });

  it('a load that runs out of memory is classified, not swallowed', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ error: 'unable to load full model on GPU' }, 500));
    await expect(createOllamaRuntime({}).load('big:70b')).rejects.toMatchObject({ kind: 'out_of_memory' });
  });

  it('streams pull progress and surfaces a pull error', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      fakeSSEResponse([
        line({ status: 'pulling manifest' }),
        line({ status: 'pulling abc', digest: 'sha256:abc', total: 1000, completed: 250 }),
        line({ status: 'success' }),
      ]),
    );
    const events = [];
    for await (const e of createOllamaRuntime({}).pull('qwen3.5:4b')) events.push(e);
    expect(events).toEqual([{ status: 'pulling manifest' }, { status: 'pulling abc', digest: 'sha256:abc', totalBytes: 1000, completedBytes: 250 }, { status: 'success' }]);

    global.fetch = vi.fn().mockResolvedValue(fakeSSEResponse([line({ error: 'pull model manifest: file does not exist' })]));
    const failing = (async () => {
      for await (const _ of createOllamaRuntime({}).pull('nope:1b')) void _;
    })();
    await expect(failing).rejects.toMatchObject({ kind: 'model_not_found' });
  });

  it('refuses names that are not plain library names, before any request is made', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const runtime = createOllamaRuntime({});
    for (const bad of ['http://evil.example/x', 'evil.example/a/b:c', '../etc', 'a b', '', 'x'.repeat(200), 'model;rm -rf', 'UPPER:tag$']) {
      expect(isValidOllamaModelName(bad)).toBe(false);
      await expect(runtime.remove(bad)).rejects.toBeInstanceOf(ProviderError);
      await expect((async () => { for await (const _ of runtime.pull(bad)) void _; })()).rejects.toBeInstanceOf(ProviderError);
    }
    for (const good of ['qwen3.5:4b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma', 'user/model:tag', 'llama3.2:1b']) {
      expect(isValidOllamaModelName(good)).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deletes with a DELETE request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    global.fetch = fetchMock;
    await createOllamaRuntime({}).remove('old:1b');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:11434/api/delete');
    expect((fetchMock.mock.calls[0]?.[1] as { method: string }).method).toBe('DELETE');
  });

  it('parses parameter sizes', () => {
    expect(parseParameterSize('8.0B')).toBe(8);
    expect(parseParameterSize('270M')).toBeCloseTo(0.27);
    expect(parseParameterSize('')).toBeUndefined();
    expect(parseParameterSize(undefined)).toBeUndefined();
  });
});

describe('llama.cpp and OpenAI-compatible servers', () => {
  it('is off unless LLAMACPP_BASE_URL is set', () => {
    expect(createLlamaCppAdapter({})).toBeNull();
    expect(createDefaultProviders({}).has('llamacpp')).toBe(false);
    expect(createDefaultProviders({ LLAMACPP_BASE_URL: 'http://127.0.0.1:8080' }).has('llamacpp')).toBe(true);
  });

  it('talks to /v1 and checks /health; refuses a non-local address', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ status: 'ok' }));
    global.fetch = fetchMock;
    const adapter = createLlamaCppAdapter({ LLAMACPP_BASE_URL: 'http://127.0.0.1:8080/v1/' });
    expect(adapter?.isConfigured()).toBe(true);
    expect(adapter?.supports?.contextControl).toBe(false);
    expect((await adapter?.health?.())?.ok).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8080/health');

    const remote = createLlamaCppAdapter({ LLAMACPP_BASE_URL: 'https://gpu.example.com' });
    expect(remote?.isConfigured()).toBe(false);
    expect((await remote?.health?.())?.detail).toContain('refused');
  });

  it('sends a JSON schema as response_format and assembles streamed tool calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      fakeSSEResponse([
        `data: ${line({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'get_weather', arguments: '{"ci' } }] } }] })}`,
        '',
        `data: ${line({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Tartu"}' } }] } }] })}`,
        '',
        `data: ${line({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}`,
        '',
        'data: [DONE]',
        '',
      ]),
    );
    global.fetch = fetchMock;
    const adapter = new OpenAICompatibleAdapter({ id: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', requiresApiKey: false });
    const schema = { type: 'object', properties: { a: { type: 'number' } } };
    const chunks = await collect(
      adapter.chat({
        model: 'm',
        messages: [{ role: 'user', content: 'ilm?' }],
        options: { format: schema, tools: [{ name: 'get_weather', description: 'd', parameters: { type: 'object' } }] },
      }),
    );
    const body = sentBody(fetchMock);
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'response', strict: true, schema } });
    expect((body.tools as unknown[]).length).toBe(1);
    const withCalls = chunks.find((c) => c.toolCalls);
    expect(withCalls?.toolCalls).toEqual([{ id: 'call_1', name: 'get_weather', arguments: { city: 'Tartu' } }]);
  });

  it('classifies HTTP failures of compatible servers', async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response('{"error":{"message":"request (9000 tokens) exceeds the available context size (4096 tokens), try increasing it"}}', { status: 400 }));
    const adapter = new OpenAICompatibleAdapter({ id: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', requiresApiKey: false });
    await expect(collect(adapter.chat({ model: 'm', messages: [] }))).rejects.toMatchObject({ kind: 'context_overflow', status: 400 });
  });
});
