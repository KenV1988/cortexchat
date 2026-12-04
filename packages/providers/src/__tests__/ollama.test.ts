import type { StreamChunk } from '@cortexchat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOllamaAdapter } from '../ollama.js';
import { readLines } from '../sse.js';
import { fakeSSEResponse } from './test-utils.js';

/** A response whose body arrives in the given raw pieces (to exercise chunk boundaries). */
function chunkedResponse(pieces: string[], onCancel?: () => void): Response {
  const encoder = new TextEncoder();
  let i = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < pieces.length) controller.enqueue(encoder.encode(pieces[i++]!));
        else controller.close();
      },
      cancel() {
        onCancel?.();
      },
    }),
  );
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

describe('OllamaAdapter (native /api/chat)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const line = (o: unknown) => JSON.stringify(o);

  it('streams NDJSON deltas and reports usage and finish reason from the final line', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      fakeSSEResponse([
        line({ message: { role: 'assistant', content: 'Te' }, done: false }),
        line({ message: { role: 'assistant', content: 're!' }, done: false }),
        line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 3 }),
      ]),
    );
    const chunks = await collect(createOllamaAdapter({}).chat({ model: 'llama3.2:3b', messages: [{ role: 'user', content: 'tere' }] }));
    expect(chunks.map((c) => c.delta).join('')).toBe('Tere!');
    expect(chunks[chunks.length - 1]).toMatchObject({ done: true, finishReason: 'stop', usage: { promptTokens: 12, completionTokens: 3 } });
  });

  // Regression: without num_ctx Ollama loads its small default window and
  // silently truncates the prompt, whatever the registry says the model supports.
  it('sends the budgeted context window as options.num_ctx, to the native endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: 'ok' }, done: true })]));
    global.fetch = fetchMock;
    await collect(
      createOllamaAdapter({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434/' }).chat({
        model: 'qwen2.5:7b',
        messages: [
          { role: 'system', content: 's' },
          { role: 'user', content: 'u' },
        ],
        options: { contextWindow: 8192, maxTokens: 1000, temperature: 0.2 },
      }),
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(init.body as string);
    expect(body.options).toEqual({ num_ctx: 8192, num_predict: 1000, temperature: 0.2 });
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ]);
  });

  it('passes the abort signal through so Stop cancels the generation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: 'ok' }, done: true })]));
    global.fetch = fetchMock;
    const controller = new AbortController();
    await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [{ role: 'user', content: 'u' }], options: { signal: controller.signal } }));
    expect(fetchMock.mock.calls[0]![1].signal).toBe(controller.signal);
  });

  it('throws on an error line inside a 200 stream, after yielding what came before it', async () => {
    global.fetch = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: 'partial' }, done: false }), line({ error: 'model runner has unexpectedly stopped' })]));
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of createOllamaAdapter({}).chat({ model: 'm', messages: [{ role: 'user', content: 'u' }] })) seen.push(chunk.delta);
      })(),
    ).rejects.toThrow(/model runner has unexpectedly stopped/);
    expect(seen).toEqual(['partial']);
  });

  it('throws on a malformed line and on a non-2xx response', async () => {
    global.fetch = vi.fn().mockResolvedValue(fakeSSEResponse(['{not json']));
    await expect(collect(createOllamaAdapter({}).chat({ model: 'm', messages: [] }))).rejects.toThrow(/malformed/);

    global.fetch = vi.fn().mockResolvedValue(new Response('{"error":"model \\"nope\\" not found"}', { status: 404, statusText: 'Not Found' }));
    await expect(collect(createOllamaAdapter({}).chat({ model: 'nope', messages: [] }))).rejects.toThrow(/404/);
  });

  it('ends without a terminal chunk when the connection drops mid-stream (callers treat that as interrupted)', async () => {
    global.fetch = vi.fn().mockResolvedValue(fakeSSEResponse([line({ message: { content: 'half an ans' }, done: false })]));
    const chunks = await collect(createOllamaAdapter({}).chat({ model: 'm', messages: [] }));
    expect(chunks.some((c) => c.done)).toBe(false);
  });

  it('treats an unreachable Ollama as "no models", not an error (normal offline state)', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    expect(await createOllamaAdapter({}).discoverModels!()).toEqual([]);
  });
});

describe('readLines', () => {
  it('reassembles lines split across network chunks, including multi-byte characters, and flushes a final unterminated line', async () => {
    const bytes = new TextEncoder().encode('{"a":"õäöü"}\n{"b":2}\nlast');
    const pieces = [bytes.slice(0, 8), bytes.slice(8, 9), bytes.slice(9, 20), bytes.slice(20)];
    let i = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (i < pieces.length) controller.enqueue(pieces[i++]!);
          else controller.close();
        },
      }),
    );
    const lines: string[] = [];
    for await (const l of readLines(response)) lines.push(l);
    expect(lines).toEqual(['{"a":"õäöü"}', '{"b":2}', 'last']);
  });

  it('cancels the underlying connection when the consumer stops early', async () => {
    let cancelled = false;
    const response = chunkedResponse(['one\n', 'two\n', 'three\n'], () => {
      cancelled = true;
    });
    for await (const l of readLines(response)) {
      if (l === 'one') break;
    }
    expect(cancelled).toBe(true);
  });
});
