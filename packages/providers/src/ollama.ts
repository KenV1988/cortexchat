import type { ChatParams, ProviderAdapter, StreamChunk } from '@cortexchat/core';
import { readLines } from './sse.js';

interface OllamaChatLine {
  message?: { role?: string; content?: string };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/**
 * Ollama adapter using the native `/api/chat` endpoint.
 *
 * The native endpoint (rather than Ollama's OpenAI-compatible `/v1` one) is
 * used for one reason that matters for correctness: it accepts
 * `options.num_ctx`. Ollama loads a model with a small default context
 * window and silently truncates any prompt that exceeds it; the `/v1`
 * endpoint offers no way to change that. Passing the window the context
 * assembler actually budgeted for makes "fits the model's context" true at
 * the runtime, not just in our arithmetic.
 */
export function createOllamaAdapter(env: NodeJS.ProcessEnv = process.env): ProviderAdapter {
  const baseUrl = (env.OLLAMA_BASE_URL ?? 'http://localhost:11434').replace(/\/$/, '');

  return {
    id: 'ollama',
    isConfigured: () => true,

    async discoverModels(): Promise<string[]> {
      try {
        const res = await fetch(`${baseUrl}/api/tags`);
        if (!res.ok) return [];
        const body = (await res.json()) as { models?: Array<{ name: string }> };
        return body.models?.map((m) => m.name) ?? [];
      } catch {
        // Ollama not running / unreachable — a completely normal offline state,
        // not an error worth surfacing as one.
        return [];
      }
    },

    async *chat(params: ChatParams): AsyncIterable<StreamChunk> {
      const options: Record<string, number> = {};
      if (params.options?.contextWindow !== undefined) options.num_ctx = Math.floor(params.options.contextWindow);
      if (params.options?.temperature !== undefined) options.temperature = params.options.temperature;
      if (params.options?.maxTokens !== undefined) options.num_predict = Math.floor(params.options.maxTokens);

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(params.options?.signal ? { signal: params.options.signal } : {}),
        body: JSON.stringify({
          model: params.model,
          messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          ...(Object.keys(options).length ? { options } : {}),
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`ollama chat request failed: ${res.status} ${res.statusText} ${body}`.trim());
      }

      // Native streaming is newline-delimited JSON, one object per line.
      for await (const line of readLines(res)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed: OllamaChatLine;
        try {
          parsed = JSON.parse(trimmed) as OllamaChatLine;
        } catch {
          throw new Error('ollama sent a malformed stream chunk');
        }
        if (parsed.error) throw new Error(`ollama stream error: ${parsed.error}`);

        if (parsed.done) {
          yield {
            delta: parsed.message?.content ?? '',
            done: true,
            finishReason: parsed.done_reason === 'length' ? 'length' : 'stop',
            ...(parsed.prompt_eval_count !== undefined || parsed.eval_count !== undefined
              ? { usage: { promptTokens: parsed.prompt_eval_count ?? 0, completionTokens: parsed.eval_count ?? 0 } }
              : {}),
          };
          return;
        }
        yield { delta: parsed.message?.content ?? '', done: false };
      }
    },
  };
}
