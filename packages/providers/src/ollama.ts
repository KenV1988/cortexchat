import {
  ProviderError,
  classifyProviderError,
  type ChatParams,
  type Message,
  type ModelFeature,
  type ProviderAdapter,
  type ProviderHealth,
  type StreamChunk,
  type ToolCall,
} from '@cortexchat/core';
import { readLines } from './sse.js';
import { trustedRuntimeHosts, validateRuntimeUrl } from './urlPolicy.js';

interface OllamaToolCall {
  function?: { name?: string; arguments?: unknown };
}

interface OllamaChatLine {
  message?: { role?: string; content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_duration?: number;
  eval_duration?: number;
  error?: string;
}

const NS_PER_MS = 1e6;

export interface OllamaEndpoint {
  baseUrl: string;
  /** Why the configured URL was refused; the adapter then reports itself as not configured. */
  invalidReason?: string;
  /** True when the endpoint is a loopback address. */
  loopback: boolean;
}

export function resolveOllamaEndpoint(env: NodeJS.ProcessEnv = process.env): OllamaEndpoint {
  const raw = env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
  const verdict = validateRuntimeUrl(raw, trustedRuntimeHosts(env));
  if (!verdict.ok || !verdict.url) {
    return { baseUrl: 'http://localhost:11434', invalidReason: `OLLAMA_BASE_URL refused: ${verdict.reason}`, loopback: true };
  }
  return { baseUrl: verdict.url, loopback: verdict.loopback === true };
}

function toOllamaMessage(m: Message): Record<string, unknown> {
  return {
    role: m.role,
    content: m.content,
    ...(m.images?.length ? { images: m.images } : {}),
    ...(m.toolCalls?.length
      ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) }
      : {}),
    ...(m.role === 'tool' && m.name ? { tool_name: m.name } : {}),
  };
}

function parseToolCalls(calls: OllamaToolCall[] | undefined): ToolCall[] {
  const out: ToolCall[] = [];
  for (const call of calls ?? []) {
    const name = call.function?.name;
    if (!name) continue;
    let args = call.function?.arguments;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args) as unknown;
      } catch {
        args = {};
      }
    }
    out.push({ name, arguments: args && typeof args === 'object' ? (args as Record<string, unknown>) : {} });
  }
  return out;
}

async function failure(res: Response, what: string): Promise<ProviderError> {
  const body = await res.text().catch(() => '');
  let detail = body;
  try {
    const parsed = JSON.parse(body) as { error?: string };
    if (typeof parsed.error === 'string') detail = parsed.error;
  } catch {
    // Not JSON: keep the raw body.
  }
  const message = `ollama ${what} failed: ${res.status} ${res.statusText} ${detail}`.trim();
  return new ProviderError('ollama', classifyProviderError(detail, res.status), message, res.status);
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
  const endpoint = resolveOllamaEndpoint(env);
  const baseUrl = endpoint.baseUrl;

  return {
    id: 'ollama',
    isConfigured: () => !endpoint.invalidReason,
    supports: {
      structuredOutput: true,
      tools: true,
      images: true,
      contextControl: true,
      modelManagement: true,
      embeddings: true,
    },

    async health(): Promise<ProviderHealth> {
      if (endpoint.invalidReason) return { ok: false, detail: endpoint.invalidReason };
      const started = Date.now();
      try {
        const res = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
        const body = (await res.json()) as { version?: string };
        return { ok: true, latencyMs: Date.now() - started, ...(body.version ? { version: body.version } : {}) };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : 'unreachable' };
      }
    },

    async discoverModels(): Promise<string[]> {
      if (endpoint.invalidReason) return [];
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
      if (endpoint.invalidReason) throw new ProviderError('ollama', 'bad_request', endpoint.invalidReason);
      const o = params.options ?? {};
      const options: Record<string, number> = {};
      if (o.contextWindow !== undefined) options.num_ctx = Math.floor(o.contextWindow);
      if (o.temperature !== undefined) options.temperature = o.temperature;
      if (o.maxTokens !== undefined) options.num_predict = Math.floor(o.maxTokens);
      if (o.threads !== undefined && o.threads >= 1) options.num_thread = Math.floor(o.threads);

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(o.signal ? { signal: o.signal } : {}),
        body: JSON.stringify({
          model: params.model,
          messages: params.messages.map(toOllamaMessage),
          stream: true,
          ...(Object.keys(options).length ? { options } : {}),
          ...(o.format !== undefined ? { format: o.format } : {}),
          ...(o.tools?.length
            ? { tools: o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
            : {}),
          ...(o.think !== undefined ? { think: o.think } : {}),
          ...(o.keepAliveSeconds !== undefined ? { keep_alive: Math.floor(o.keepAliveSeconds) } : {}),
        }),
      });

      if (!res.ok) throw await failure(res, 'chat request');

      const toolCalls: ToolCall[] = [];
      // Native streaming is newline-delimited JSON, one object per line.
      for await (const line of readLines(res)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed: OllamaChatLine;
        try {
          parsed = JSON.parse(trimmed) as OllamaChatLine;
        } catch {
          throw new ProviderError('ollama', 'server', 'ollama sent a malformed stream chunk');
        }
        if (parsed.error) {
          throw new ProviderError('ollama', classifyProviderError(parsed.error, 500), `ollama stream error: ${parsed.error}`);
        }
        toolCalls.push(...parseToolCalls(parsed.message?.tool_calls));
        const thinking = parsed.message?.thinking;

        if (parsed.done) {
          const timing = {
            ...(parsed.load_duration !== undefined ? { loadMs: Math.round(parsed.load_duration / NS_PER_MS) } : {}),
            ...(parsed.prompt_eval_duration !== undefined ? { promptEvalMs: Math.round(parsed.prompt_eval_duration / NS_PER_MS) } : {}),
            ...(parsed.eval_duration !== undefined ? { evalMs: Math.round(parsed.eval_duration / NS_PER_MS) } : {}),
            ...(parsed.total_duration !== undefined ? { totalMs: Math.round(parsed.total_duration / NS_PER_MS) } : {}),
          };
          yield {
            delta: parsed.message?.content ?? '',
            done: true,
            finishReason: parsed.done_reason === 'length' ? 'length' : 'stop',
            ...(thinking ? { thinking } : {}),
            ...(toolCalls.length ? { toolCalls } : {}),
            ...(parsed.prompt_eval_count !== undefined || parsed.eval_count !== undefined
              ? { usage: { promptTokens: parsed.prompt_eval_count ?? 0, completionTokens: parsed.eval_count ?? 0 } }
              : {}),
            ...(Object.keys(timing).length ? { timing } : {}),
          };
          return;
        }
        yield { delta: parsed.message?.content ?? '', done: false, ...(thinking ? { thinking } : {}) };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Runtime management: what is installed, what is loaded, pull, delete, load, unload.
// ---------------------------------------------------------------------------

export interface OllamaInstalledModel {
  name: string;
  sizeBytes: number;
  digest?: string;
  family?: string;
  parameterSize?: string;
  /** Parameter count in billions parsed from `parameter_size` ("8.0B", "494.03M"). */
  parametersB?: number;
  quantization?: string;
  modifiedAt?: string;
  /**
   * True when the entry is a pointer to a model that runs on someone else's
   * servers (Ollama cloud). Such a model is NOT local even though it is
   * reached through the local Ollama endpoint.
   */
  cloud: boolean;
  remoteHost?: string;
}

export interface OllamaModelDetails {
  capabilities: string[];
  features: ModelFeature[];
  /** Largest context window the model supports. */
  contextLength?: number;
  architecture?: { blockCount: number; embeddingLength: number; headCount: number; headCountKv?: number };
  parametersB?: number;
  quantization?: string;
  family?: string;
  license?: string;
  cloud: boolean;
  /** Thinking levels the model accepts, when it reports them. */
  thinkingValues?: unknown[];
}

export interface OllamaLoadedModel {
  name: string;
  sizeBytes: number;
  /** Bytes held in video memory. Less than `sizeBytes` means part of the model runs on the CPU. */
  sizeVramBytes: number;
  contextLength?: number;
  expiresAt?: string;
}

export interface OllamaPullProgress {
  status: string;
  digest?: string;
  totalBytes?: number;
  completedBytes?: number;
}

/** `"8.0B"` → 8, `"494.03M"` → 0.494. */
export function parseParameterSize(value: string | undefined): number | undefined {
  const match = /^([\d.]+)\s*([KMBT])?$/i.exec(value?.trim() ?? '');
  if (!match?.[1]) return undefined;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (match[2] ?? 'B').toUpperCase();
  return unit === 'K' ? n / 1e6 : unit === 'M' ? n / 1e3 : unit === 'T' ? n * 1e3 : n;
}

/** Ollama's own rule (`:cloud` / `-cloud` names) plus the `remote_*` fields it sets on remote models. */
export function isOllamaCloudModel(entry: { name?: string; model?: string; remote_host?: string; remote_model?: string }): boolean {
  if (entry.remote_host || entry.remote_model) return true;
  const name = (entry.name ?? entry.model ?? '').toLowerCase();
  return name.endsWith(':cloud') || name.endsWith('-cloud');
}

/**
 * Names accepted for pull/delete: what the official library and its
 * namespaces use (`qwen3.5:4b`, `user/model:tag`). No registry host, no
 * scheme, no path tricks: models are only ever pulled from the registry the
 * local Ollama is configured for.
 */
export function isValidOllamaModelName(name: string): boolean {
  return (
    name.length <= 120 &&
    /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?(:[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(name) &&
    !name.includes('..')
  );
}

const FEATURE_BY_CAPABILITY: Record<string, ModelFeature> = {
  tools: 'tools',
  vision: 'vision',
  thinking: 'thinking',
  embedding: 'embedding',
};

export interface OllamaRuntime {
  readonly endpoint: OllamaEndpoint;
  version(): Promise<string | null>;
  listModels(): Promise<OllamaInstalledModel[] | null>;
  show(model: string): Promise<OllamaModelDetails | null>;
  loaded(): Promise<OllamaLoadedModel[]>;
  pull(model: string, signal?: AbortSignal): AsyncIterable<OllamaPullProgress>;
  remove(model: string): Promise<void>;
  /** Loads the model without generating anything. */
  load(model: string, options?: { contextWindow?: number; keepAliveSeconds?: number; threads?: number; signal?: AbortSignal }): Promise<{ loadMs?: number }>;
  unload(model: string): Promise<void>;
}

export function createOllamaRuntime(env: NodeJS.ProcessEnv = process.env): OllamaRuntime {
  const endpoint = resolveOllamaEndpoint(env);
  const baseUrl = endpoint.baseUrl;
  const refuse = () => {
    if (endpoint.invalidReason) throw new ProviderError('ollama', 'bad_request', endpoint.invalidReason);
  };
  const post = (path: string, body: unknown, signal?: AbortSignal, method = 'POST') =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });

  return {
    endpoint,

    async version() {
      if (endpoint.invalidReason) return null;
      try {
        const res = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) return null;
        return ((await res.json()) as { version?: string }).version ?? null;
      } catch {
        return null;
      }
    },

    async listModels() {
      if (endpoint.invalidReason) return null;
      try {
        const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const body = (await res.json()) as {
          models?: Array<{
            name?: string;
            model?: string;
            size?: number;
            digest?: string;
            modified_at?: string;
            remote_host?: string;
            remote_model?: string;
            details?: { family?: string; parameter_size?: string; quantization_level?: string };
          }>;
        };
        return (body.models ?? [])
          .filter((m) => typeof (m.name ?? m.model) === 'string')
          .map((m) => {
            const parametersB = parseParameterSize(m.details?.parameter_size);
            return {
              name: (m.name ?? m.model) as string,
              sizeBytes: typeof m.size === 'number' ? m.size : 0,
              ...(m.digest ? { digest: m.digest } : {}),
              ...(m.details?.family ? { family: m.details.family } : {}),
              ...(m.details?.parameter_size ? { parameterSize: m.details.parameter_size } : {}),
              ...(parametersB !== undefined ? { parametersB } : {}),
              ...(m.details?.quantization_level ? { quantization: m.details.quantization_level } : {}),
              ...(m.modified_at ? { modifiedAt: m.modified_at } : {}),
              cloud: isOllamaCloudModel(m),
              ...(m.remote_host ? { remoteHost: m.remote_host } : {}),
            };
          });
      } catch {
        return null;
      }
    },

    async show(model) {
      if (endpoint.invalidReason) return null;
      try {
        const res = await post('/api/show', { model }, AbortSignal.timeout(8000));
        if (!res.ok) return null;
        const body = (await res.json()) as {
          capabilities?: string[];
          model_info?: Record<string, unknown>;
          details?: { family?: string; parameter_size?: string; quantization_level?: string };
          license?: string;
          remote_host?: string;
          remote_model?: string;
          thinking?: { values?: unknown[] };
        };
        const info = body.model_info ?? {};
        const arch = typeof info['general.architecture'] === 'string' ? (info['general.architecture'] as string) : undefined;
        const n = (key: string): number | undefined => {
          const value = arch ? info[`${arch}.${key}`] : undefined;
          return typeof value === 'number' && value > 0 ? value : undefined;
        };
        const blockCount = n('block_count');
        const embeddingLength = n('embedding_length');
        const headCount = n('attention.head_count');
        const headCountKv = n('attention.head_count_kv');
        const contextLength = n('context_length');
        const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((c) => typeof c === 'string') : [];
        const features = capabilities.map((c) => FEATURE_BY_CAPABILITY[c]).filter((f): f is ModelFeature => Boolean(f));
        // Schema-constrained output is a runtime feature of every local chat model; Ollama's cloud does not offer it.
        const cloud = isOllamaCloudModel({ name: model, ...body });
        if (capabilities.includes('completion') && !cloud) features.push('structured_output');
        const paramCount = typeof info['general.parameter_count'] === 'number' ? (info['general.parameter_count'] as number) / 1e9 : undefined;
        const parametersB = paramCount ?? parseParameterSize(body.details?.parameter_size);
        const license = typeof body.license === 'string' ? body.license.split('\n').find((l) => l.trim())?.trim().slice(0, 80) : undefined;
        return {
          capabilities,
          features,
          ...(contextLength ? { contextLength } : {}),
          ...(blockCount && embeddingLength && headCount
            ? { architecture: { blockCount, embeddingLength, headCount, ...(headCountKv ? { headCountKv } : {}) } }
            : {}),
          ...(parametersB !== undefined ? { parametersB } : {}),
          ...(body.details?.quantization_level ? { quantization: body.details.quantization_level } : {}),
          ...(body.details?.family ? { family: body.details.family } : {}),
          ...(license ? { license } : {}),
          cloud,
          ...(Array.isArray(body.thinking?.values) ? { thinkingValues: body.thinking.values } : {}),
        };
      } catch {
        return null;
      }
    },

    async loaded() {
      if (endpoint.invalidReason) return [];
      try {
        const res = await fetch(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return [];
        const body = (await res.json()) as {
          models?: Array<{ name?: string; model?: string; size?: number; size_vram?: number; context_length?: number; expires_at?: string }>;
        };
        return (body.models ?? [])
          .filter((m) => typeof (m.name ?? m.model) === 'string')
          .map((m) => ({
            name: (m.name ?? m.model) as string,
            sizeBytes: m.size ?? 0,
            sizeVramBytes: m.size_vram ?? 0,
            ...(m.context_length ? { contextLength: m.context_length } : {}),
            ...(m.expires_at ? { expiresAt: m.expires_at } : {}),
          }));
      } catch {
        return [];
      }
    },

    async *pull(model, signal) {
      refuse();
      if (!isValidOllamaModelName(model)) throw new ProviderError('ollama', 'bad_request', `"${model}" is not a valid model name`);
      const res = await post('/api/pull', { model, stream: true }, signal);
      if (!res.ok) throw await failure(res, 'pull');
      for await (const line of readLines(res)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
        try {
          parsed = JSON.parse(trimmed) as typeof parsed;
        } catch {
          continue;
        }
        if (parsed.error) throw new ProviderError('ollama', classifyProviderError(parsed.error, 500), `ollama pull error: ${parsed.error}`);
        yield {
          status: parsed.status ?? '',
          ...(parsed.digest ? { digest: parsed.digest } : {}),
          ...(typeof parsed.total === 'number' ? { totalBytes: parsed.total } : {}),
          ...(typeof parsed.completed === 'number' ? { completedBytes: parsed.completed } : {}),
        };
      }
    },

    async remove(model) {
      refuse();
      if (!isValidOllamaModelName(model)) throw new ProviderError('ollama', 'bad_request', `"${model}" is not a valid model name`);
      const res = await post('/api/delete', { model }, AbortSignal.timeout(30000), 'DELETE');
      if (!res.ok) throw await failure(res, 'delete');
    },

    async load(model, options = {}) {
      refuse();
      const runtimeOptions: Record<string, number> = {};
      if (options.contextWindow !== undefined) runtimeOptions.num_ctx = Math.floor(options.contextWindow);
      if (options.threads !== undefined && options.threads >= 1) runtimeOptions.num_thread = Math.floor(options.threads);
      // An empty message list loads the model into memory without generating.
      const res = await post(
        '/api/chat',
        {
          model,
          messages: [],
          stream: false,
          ...(Object.keys(runtimeOptions).length ? { options: runtimeOptions } : {}),
          ...(options.keepAliveSeconds !== undefined ? { keep_alive: Math.floor(options.keepAliveSeconds) } : {}),
        },
        options.signal,
      );
      if (!res.ok) throw await failure(res, 'model load');
      const body = (await res.json().catch(() => ({}))) as { load_duration?: number; error?: string };
      if (body.error) throw new ProviderError('ollama', classifyProviderError(body.error, 500), `ollama model load failed: ${body.error}`);
      return body.load_duration !== undefined ? { loadMs: Math.round(body.load_duration / NS_PER_MS) } : {};
    },

    async unload(model) {
      refuse();
      const res = await post('/api/chat', { model, messages: [], stream: false, keep_alive: 0 }, AbortSignal.timeout(15000));
      // Unloading a model that is not installed is not worth failing a turn for.
      if (!res.ok && res.status !== 404) throw await failure(res, 'model unload');
    },
  };
}
