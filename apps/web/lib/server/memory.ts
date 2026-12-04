import 'server-only';
import {
  ConversationSummarizer,
  SqliteMemoryStore,
  embeddingModelKey,
  resolveEmbeddingProvider,
  type EmbeddingResolution,
} from '@cortexchat/memory';
import { getDb } from './db';

let store: SqliteMemoryStore | undefined;
let summarizer: ConversationSummarizer | undefined;

export function getMemoryStore(): SqliteMemoryStore {
  if (!store) store = new SqliteMemoryStore(getDb());
  return store;
}

export function getSummarizer(): ConversationSummarizer {
  if (!summarizer) summarizer = new ConversationSummarizer(getDb());
  return summarizer;
}

// ---------------------------------------------------------------------------
// Embedding backend resolution
//
// Resolved lazily and re-checked periodically rather than once per process:
// Ollama may be started (or stopped) after cortexchat. A shorter interval
// applies while nothing is available so that starting Ollama is noticed
// quickly.
// ---------------------------------------------------------------------------

const RECHECK_AVAILABLE_MS = 5 * 60_000;
const RECHECK_UNAVAILABLE_MS = 30_000;

let resolution: { value: EmbeddingResolution; checkedAt: number } | undefined;
let resolving: Promise<EmbeddingResolution> | undefined;
let onProviderAvailable: (() => void) | undefined;

/** Registers a callback fired whenever an embedding backend becomes available or changes (used to start indexing). */
export function onEmbeddingProviderAvailable(callback: () => void): void {
  onProviderAvailable = callback;
}

export function getEmbeddingResolution(): Promise<EmbeddingResolution> {
  const now = Date.now();
  if (resolution) {
    const ttl = resolution.value.provider ? RECHECK_AVAILABLE_MS : RECHECK_UNAVAILABLE_MS;
    if (now - resolution.checkedAt < ttl) return Promise.resolve(resolution.value);
  }
  if (!resolving) {
    const previousKey = resolution?.value.provider ? embeddingModelKey(resolution.value.provider) : undefined;
    resolving = resolveEmbeddingProvider(process.env)
      .then((value) => {
        resolution = { value, checkedAt: Date.now() };
        const key = value.provider ? embeddingModelKey(value.provider) : undefined;
        if (key && key !== previousKey) onProviderAvailable?.();
        return value;
      })
      .finally(() => {
        resolving = undefined;
      });
  }
  return resolving;
}

/**
 * The embedding backend if one is already known to be available, without
 * waiting on a probe. Chat turns use this so a slow or absent embedding
 * backend can never delay a reply; retrieval falls back to keyword search.
 */
export function getEmbeddingProviderIfReady(): EmbeddingResolution['provider'] {
  // Kick a (re)check in the background; its result is used by later turns.
  void getEmbeddingResolution().catch(() => {});
  return resolution?.value.provider;
}

/** Forgets the cached resolution (after an embedding failure, so the next call re-probes). */
export function invalidateEmbeddingResolution(): void {
  resolution = undefined;
}
