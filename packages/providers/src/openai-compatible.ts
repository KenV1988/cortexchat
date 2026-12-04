import {
  ProviderError,
  classifyProviderError,
  type ChatParams,
  type Message,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderSupport,
  type StreamChunk,
  type ToolCall,
} from '@cortexchat/core';
import { readSSE } from './sse.js';

interface OpenAICompatibleConfig {
  id: string;
  baseUrl: string;
  /** Returns the API key, or undefined if not configured. Local endpoints (Ollama) can ignore this. */
  getApiKey?: () => string | undefined;
  /** Extra headers merged into every request (e.g. OpenRouter's attribution headers). */
  extraHeaders?: Record<string, string>;
  /** Whether an API key is required for this adapter to be considered configured. */
  requiresApiKey: boolean;
  /** Set when the endpoint address was refused; the adapter then reports itself as not configured. */
  invalidReason?: string;
  /** Path (relative to the server root, not `baseUrl`) that answers a cheap GET when the server is up. */
  healthUrl?: string;
  /** What this backend genuinely supports through this adapter. */
  supports?: Partial<ProviderSupport>;
}

/**
 * Base adapter for any backend that speaks the OpenAI chat-completions
 * wire format: OpenAI itself, Ollama (`/v1/chat/completions`), OpenRouter,
 * and — by construction — any future "OpenAI-compatible endpoint" a user
 * points this at. New compatible providers need zero new code, just a new
 * `OpenAICompatibleAdapter` instance with a different base URL.
 */
export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly id: string;
  readonly supports: ProviderSupport;

  constructor(private readonly config: OpenAICompatibleConfig) {
    this.id = config.id;
    this.supports = {
      structuredOutput: true,
      tools: true,
      images: false,
      contextControl: false,
      modelManagement: false,
      embeddings: false,
      ...config.supports,
    };
  }

  isConfigured(): boolean {
    if (this.config.invalidReason) return false;
    if (!this.config.requiresApiKey) return true;
    return Boolean(this.config.getApiKey?.());
  }

  async health(): Promise<ProviderHealth> {
    if (this.config.invalidReason) return { ok: false, detail: this.config.invalidReason };
    if (!this.isConfigured()) return { ok: false, detail: 'no API key configured' };
    const started = Date.now();
    try {
      const res = await fetch(this.config.healthUrl ?? `${this.config.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(4000),
      });
      return res.ok ? { ok: true, latencyMs: Date.now() - started } : { ok: false, detail: `HTTP ${res.status}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'unreachable' };
    }
  }

  async discoverModels(): Promise<string[]> {
    if (this.config.invalidReason) return [];
    try {
      const res = await fetch(`${this.config.baseUrl}/models`, { headers: this.headers() });
      if (!res.ok) return [];
      const body = (await res.json()) as { data?: Array<{ id: string }> };
      return body.data?.map((m) => m.id) ?? [];
    } catch {
      return [];
    }
  }

  async *chat(params: ChatParams): AsyncIterable<StreamChunk> {
    if (this.config.invalidReason) throw new ProviderError(this.id, 'bad_request', this.config.invalidReason);
    const format = params.options?.format;
    const tools = params.options?.tools;
    const res = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      ...(params.options?.signal ? { signal: params.options.signal } : {}),
      body: JSON.stringify({
        model: params.model,
        messages: toOpenAIMessages(params.messages),
        stream: true,
        ...(params.options?.temperature !== undefined ? { temperature: params.options.temperature } : {}),
        ...(params.options?.maxTokens !== undefined ? { max_tokens: params.options.maxTokens } : {}),
        ...(format === 'json'
          ? { response_format: { type: 'json_object' } }
          : format
            ? { response_format: { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: format } } }
            : {}),
        ...(tools?.length
          ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
          : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ProviderError(
        this.id,
        classifyProviderError(body, res.status),
        `${this.id} chat request failed: ${res.status} ${res.statusText} ${body}`,
        res.status,
      );
    }

    // Tool calls arrive in fragments: the name first, the JSON arguments in pieces.
    const pending = new Map<number, { id?: string; name: string; args: string }>();
    const finishedCalls = (): ToolCall[] =>
      [...pending.values()]
        .filter((c) => c.name)
        .map((c) => {
          let args: unknown = {};
          try {
            args = c.args ? JSON.parse(c.args) : {};
          } catch {
            args = {};
          }
          return { ...(c.id ? { id: c.id } : {}), name: c.name, arguments: args && typeof args === 'object' ? (args as Record<string, unknown>) : {} };
        });

    for await (const payload of readSSE(res)) {
      if (payload === '[DONE]') {
        yield { delta: '', done: true };
        return;
      }
      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string;
            reasoning_content?: string;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          finish_reason?: string | null;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string; code?: string | number } | string;
      };
      try {
        parsed = JSON.parse(payload) as typeof parsed;
      } catch {
        throw new ProviderError(this.id, 'server', `${this.id} sent a malformed stream chunk`);
      }
      // Some OpenAI-compatible backends (OpenRouter in particular) report
      // failures that happen after the HTTP 200 as an error object inside the
      // stream. Surface it instead of ending with what looks like an empty or
      // truncated success.
      if (parsed.error) {
        const detail = typeof parsed.error === 'string' ? parsed.error : (parsed.error.message ?? String(parsed.error.code ?? 'unknown error'));
        throw new ProviderError(this.id, classifyProviderError(detail), `${this.id} stream error: ${detail}`);
      }
      const choice = parsed.choices?.[0];
      for (const call of choice?.delta?.tool_calls ?? []) {
        const index = call.index ?? 0;
        const entry = pending.get(index) ?? { name: '', args: '' };
        if (call.id) entry.id = call.id;
        if (call.function?.name) entry.name = call.function.name;
        if (call.function?.arguments) entry.args += call.function.arguments;
        pending.set(index, entry);
      }
      const thinking = choice?.delta?.reasoning_content;
      const delta = choice?.delta?.content ?? '';
      const finishReason = choice?.finish_reason;
      const mappedFinishReason: 'length' | 'stop' | undefined = finishReason
        ? finishReason === 'length'
          ? 'length'
          : 'stop'
        : undefined;
      yield {
        delta,
        done: Boolean(finishReason),
        ...(mappedFinishReason ? { finishReason: mappedFinishReason } : {}),
        ...(thinking ? { thinking } : {}),
        ...(finishReason && pending.size > 0 ? { toolCalls: finishedCalls() } : {}),
        ...(parsed.usage
          ? { usage: { promptTokens: parsed.usage.prompt_tokens ?? 0, completionTokens: parsed.usage.completion_tokens ?? 0 } }
          : {}),
      };
    }
  }

  private headers(): Record<string, string> {
    const key = this.config.getApiKey?.();
    return {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...this.config.extraHeaders,
    };
  }
}

function toOpenAIMessages(messages: Message[]): Array<Record<string, unknown>> {
  return messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.role === 'tool' && m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
    ...(m.toolCalls?.length
      ? {
          tool_calls: m.toolCalls.map((c, i) => ({
            id: c.id ?? `call_${i}`,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        }
      : {}),
  }));
}
