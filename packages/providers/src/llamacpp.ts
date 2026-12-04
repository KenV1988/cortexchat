import type { ProviderAdapter } from '@cortexchat/core';
import { OpenAICompatibleAdapter } from './openai-compatible.js';
import { trustedRuntimeHosts, validateRuntimeUrl } from './urlPolicy.js';

/**
 * llama.cpp's `llama-server` (and other local servers that speak the same
 * OpenAI-compatible API, such as LM Studio or Jan). Off unless
 * `LLAMACPP_BASE_URL` is set, e.g. `http://127.0.0.1:8080`.
 *
 * The server owns its context size (`-c` at start-up); it cannot be changed
 * per request, so `contextControl` is false and the context window comes
 * from the model's registry entry or the user's override.
 */
export function createLlamaCppAdapter(env: NodeJS.ProcessEnv = process.env): ProviderAdapter | null {
  const raw = env.LLAMACPP_BASE_URL?.trim();
  if (!raw) return null;
  const verdict = validateRuntimeUrl(raw, trustedRuntimeHosts(env));
  const root = verdict.ok && verdict.url ? verdict.url.replace(/\/v1$/, '') : 'http://127.0.0.1:8080';
  return new OpenAICompatibleAdapter({
    id: 'llamacpp',
    baseUrl: `${root}/v1`,
    requiresApiKey: false,
    healthUrl: `${root}/health`,
    supports: { structuredOutput: true, tools: true, images: false, contextControl: false, modelManagement: false, embeddings: false },
    ...(verdict.ok ? {} : { invalidReason: `LLAMACPP_BASE_URL refused: ${verdict.reason}` }),
  });
}
