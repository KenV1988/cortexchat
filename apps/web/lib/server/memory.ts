import 'server-only';
import {
  ConversationSummarizer,
  MemoryGraph,
  MemoryIngestor,
  MemoryRetriever,
  ProjectStore,
  SqliteMemoryStore,
  embeddingModelKey,
  resolveEmbeddingProvider,
  type EmbeddingResolution,
} from '@cortexchat/memory';
import { resolveOllamaEndpoint } from '@cortexchat/providers';
import { getDb } from './db';
import { processState } from './processState';
import { pickEmbeddingModel } from './modelRegistry';
import { isLocalOnly } from './providers';
import { getRegistry } from './runtime';


// One copy per process: the callback registered at startup must be the one the routes fire.
const mem = processState<{
  store: SqliteMemoryStore | undefined;
  graph: MemoryGraph | undefined;
  projects: ProjectStore | undefined;
  ingestor: MemoryIngestor | undefined;
  retriever: MemoryRetriever | undefined;
  summarizer: ConversationSummarizer | undefined;
  resolution: { value: EmbeddingResolution; checkedAt: number } | undefined;
  resolving: Promise<EmbeddingResolution> | undefined;
  onProviderAvailable: (() => void) | undefined;
}>('memory', () => ({ store: undefined, graph: undefined, projects: undefined, ingestor: undefined, retriever: undefined, summarizer: undefined, resolution: undefined, resolving: undefined, onProviderAvailable: undefined }));

export function getMemoryStore(): SqliteMemoryStore {
  if (!mem.store) mem.store = new SqliteMemoryStore(getDb());
  return mem.store;
}

export function getMemoryGraph(): MemoryGraph {
  if (!mem.graph) mem.graph = new MemoryGraph(getDb());
  return mem.graph;
}

export function getProjectStore(): ProjectStore {
  if (!mem.projects) mem.projects = new ProjectStore(getDb());
  return mem.projects;
}

/** The single gate through which anything becomes a stored memory. */
export function getMemoryIngestor(): MemoryIngestor {
  if (!mem.ingestor) mem.ingestor = new MemoryIngestor(getMemoryStore(), getMemoryGraph());
  return mem.ingestor;
}

export function getMemoryRetriever(): MemoryRetriever {
  if (!mem.retriever) mem.retriever = new MemoryRetriever(getMemoryStore(), getMemoryGraph(), getProjectStore());
  return mem.retriever;
}

export function getSummarizer(): ConversationSummarizer {
  if (!mem.summarizer) mem.summarizer = new ConversationSummarizer(getDb());
  return mem.summarizer;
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
// Short, because right after start-up Ollama may not have answered the first probe yet.
const RECHECK_UNAVAILABLE_MS = 10_000;


/** Registers a callback fired whenever an embedding backend becomes available or changes (used to start indexing). */
export function onEmbeddingProviderAvailable(callback: () => void): void {
  mem.onProviderAvailable = callback;
}

/**
 * Environment for the resolver: local-only when Private mode is on, and the
 * embedding model that is actually installed in Ollama when the user did
 * not name one (otherwise an installed embedding model would go unused
 * just because it is not the built-in default name).
 */
async function embeddingEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = isLocalOnly() ? { ...process.env, CORTEXCHAT_LOCAL_ONLY: 'true' } : { ...process.env };
  if (!env.OLLAMA_EMBEDDING_MODEL?.trim()) {
    try {
      const picked = pickEmbeddingModel((await getRegistry()).embeddingModels);
      if (picked) env.OLLAMA_EMBEDDING_MODEL = picked;
    } catch {
      // discovery failed: the resolver probes the default name
    }
  }
  return env;
}

export function getEmbeddingResolution(): Promise<EmbeddingResolution> {
  const now = Date.now();
  if (mem.resolution) {
    const ttl = mem.resolution.value.provider ? RECHECK_AVAILABLE_MS : RECHECK_UNAVAILABLE_MS;
    if (now - mem.resolution.checkedAt < ttl) return Promise.resolve(mem.resolution.value);
  }
  if (!mem.resolving) {
    const previousKey = mem.resolution?.value.provider ? embeddingModelKey(mem.resolution.value.provider) : undefined;
    // Private Offline mode chosen in the app counts exactly like the environment switch:
    // memory text is never sent to a hosted embedding API.
    // The same address check as chat: memory text is never sent to an Ollama address that was refused.
    const refused = resolveOllamaEndpoint(process.env).invalidReason;
    mem.resolving = embeddingEnv()
      .then((env) => resolveEmbeddingProvider(env, refused ? { ollamaRefused: refused } : {}))
      .then((value) => {
        mem.resolution = { value, checkedAt: Date.now() };
        const key = value.provider ? embeddingModelKey(value.provider) : undefined;
        if (key && key !== previousKey) mem.onProviderAvailable?.();
        return value;
      })
      .finally(() => {
        mem.resolving = undefined;
      });
  }
  return mem.resolving;
}

/**
 * The embedding backend if one is already known to be available, without
 * waiting on a probe. Chat turns use this so a slow or absent embedding
 * backend can never delay a reply; retrieval falls back to keyword search.
 */
export function getEmbeddingProviderIfReady(): EmbeddingResolution['provider'] {
  // Kick a (re)check in the background; its result is used by later turns.
  void getEmbeddingResolution().catch(() => {});
  return mem.resolution?.value.provider;
}

/** Forgets the cached resolution (after an embedding failure, so the next call re-probes). */
export function invalidateEmbeddingResolution(): void {
  mem.resolution = undefined;
}
