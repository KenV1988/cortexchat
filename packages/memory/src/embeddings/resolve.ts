import type { EmbeddingProvider } from '@cortexchat/core';
import { createOllamaEmbeddingProvider } from './ollama.js';
import { createOpenAIEmbeddingProvider } from './openai.js';

export interface EmbeddingResolution {
  provider: EmbeddingProvider | undefined;
  reason: string;
}

/** Identity of the embedding space a provider writes into: vectors are only comparable within one key. */
export function embeddingModelKey(provider: EmbeddingProvider): string {
  return `${provider.id}:${provider.model}`;
}

/**
 * Resolves which embedding backend semantic memory should use, in the
 * local-first order the project's whole design favors: try Ollama first
 * (free, private, offline), fall back to OpenAI if a key is present,
 * otherwise degrade gracefully — semantic memory simply stays disabled and
 * the memory store transparently falls back to keyword search instead of
 * silently returning wrong/fake results.
 */
export interface ResolveOptions {
  /**
   * Why the local Ollama must not be contacted (for example: its configured
   * address is not this computer and was not trusted). When set, memory
   * text is never sent there.
   */
  ollamaRefused?: string;
}

export async function resolveEmbeddingProvider(env: NodeJS.ProcessEnv = process.env, options: ResolveOptions = {}): Promise<EmbeddingResolution> {
  const forced = env.EMBEDDING_PROVIDER;
  // Local-only mode: memory text must never be sent to a hosted embedding API.
  const localOnly = /^(1|true|yes|on)$/i.test(env.CORTEXCHAT_LOCAL_ONLY ?? '');

  if (forced === 'openai' && localOnly) {
    return { provider: undefined, reason: 'EMBEDDING_PROVIDER=openai is ignored because CORTEXCHAT_LOCAL_ONLY is on — keyword-only memory' };
  }

  if (forced === 'openai') {
    const openai = createOpenAIEmbeddingProvider(env);
    return openai.isConfigured()
      ? { provider: openai, reason: 'EMBEDDING_PROVIDER=openai' }
      : { provider: undefined, reason: 'EMBEDDING_PROVIDER=openai but OPENAI_API_KEY is not set' };
  }

  if (forced === 'ollama' && options.ollamaRefused) {
    return { provider: undefined, reason: `EMBEDDING_PROVIDER=ollama, but ${options.ollamaRefused} — keyword-only memory` };
  }

  if (forced === 'ollama') {
    const ollama = createOllamaEmbeddingProvider(env);
    const reachable = await probeOllama(ollama);
    return reachable
      ? { provider: ollama, reason: 'EMBEDDING_PROVIDER=ollama' }
      : { provider: undefined, reason: 'EMBEDDING_PROVIDER=ollama but Ollama is unreachable' };
  }

  if (forced === 'none') {
    return { provider: undefined, reason: 'EMBEDDING_PROVIDER=none' };
  }

  // auto: prefer local Ollama, then OpenAI, then degrade.
  if (!options.ollamaRefused) {
    const ollama = createOllamaEmbeddingProvider(env);
    if (await probeOllama(ollama)) {
      return { provider: ollama, reason: `auto-selected Ollama (local, free; model ${ollama.model})` };
    }
  }

  const openai = createOpenAIEmbeddingProvider(env);
  if (!localOnly && openai.isConfigured()) {
    return { provider: openai, reason: 'auto-selected OpenAI (Ollama unreachable, OPENAI_API_KEY present)' };
  }

  return {
    provider: undefined,
    reason: options.ollamaRefused
      ? `no embedding backend available (${options.ollamaRefused}) — semantic memory running in keyword-only mode`
      : 'no embedding backend available (no embedding model answered in Ollama, no OPENAI_API_KEY) — semantic memory running in keyword-only mode',
  };
}

async function probeOllama(provider: EmbeddingProvider): Promise<boolean> {
  try {
    await provider.embed(['ping']);
    return true;
  } catch {
    return false;
  }
}
