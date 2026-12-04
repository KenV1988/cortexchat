import 'server-only';
import type { MemoryItem } from '@cortexchat/core';
import { embeddingModelKey } from '@cortexchat/memory';
import { getDb } from './db';
import { runChatTurn, type ChatStreamEvent, type ChatTurnDeps } from './chatTurn';
import { enqueueSummarization } from './jobs';
import { getEmbeddingProviderIfReady, getMemoryStore, getSummarizer, invalidateEmbeddingResolution } from './memory';
import { getProviderFor, getRouter, isLocalOnly } from './providers';

export type { ChatStreamEvent } from './chatTurn';

const LOCAL_SETUP = 'Install Ollama from https://ollama.com, then run: ollama pull qwen2.5:0.5b';

/** What to do when no model can answer. In local-only mode a cloud key is not offered as a way out. */
export function setupGuidance(localOnly: boolean = isLocalOnly()): string {
  return localOnly
    ? `To get answers: ${LOCAL_SETUP}. (Local-only mode is on, so hosted models are not used.) Open /api/health to see exactly what is and isn't set up.`
    : `To get answers, do one of these (both are free): (1) ${LOCAL_SETUP} — or ` +
        '(2) create a free API key at https://openrouter.ai/keys (no payment method needed) and put it in the .env file as OPENROUTER_API_KEY, then restart cortexchat. ' +
        "Open /api/health to see exactly what is and isn't set up.";
}

const SYSTEM_PROMPT =
  'You are cortexchat, an open-source, local-first AI assistant. Be direct and helpful. ' +
  'Reply in the language the user writes in. If you are unsure of something time-sensitive, say so instead of guessing.';

const MEMORY_RESULTS_LIMIT = 6;
/** A query embedding slower than this is abandoned for the turn; keyword search answers instead. */
const QUERY_EMBED_TIMEOUT_MS = 4000;

function stallTimeoutMs(): number {
  const configured = Number(process.env.CORTEXCHAT_STALL_TIMEOUT_MS);
  // Generous by default: a local model's first token can take a while when
  // the model has to be loaded from disk on a CPU-only machine.
  return Number.isFinite(configured) && configured >= 1000 ? configured : 180_000;
}

async function retrieveMemories(query: string): Promise<MemoryItem[]> {
  const store = getMemoryStore();
  const provider = getEmbeddingProviderIfReady();

  if (provider) {
    try {
      const [embedding] = await Promise.race([
        provider.embed([query.slice(0, 8000)]),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('query embedding timed out')), QUERY_EMBED_TIMEOUT_MS)),
      ]);
      if (embedding?.length) {
        return store.retrieve({ text: query, embedding, embeddingModel: embeddingModelKey(provider), limit: MEMORY_RESULTS_LIMIT });
      }
    } catch {
      // Embedding backend went away mid-session: fall through to keyword
      // search for this turn and re-probe before the next one.
      invalidateEmbeddingResolution();
    }
  }
  return store.retrieve({ text: query, limit: MEMORY_RESULTS_LIMIT });
}

async function buildDeps(): Promise<ChatTurnDeps> {
  const router = await getRouter();
  return {
    db: getDb(),
    route: (messages, options) => router.route(messages, options),
    chat: (model, params) => getProviderFor(model).chat(params),
    retrieveMemories,
    getSummary: (conversationId, ordered) => {
      const summarizer = getSummarizer();
      const active = summarizer.activeSummary(conversationId);
      if (active.text) {
        return { text: active.text, coversThroughIndex: summarizer.coveredThroughIndex(conversationId, ordered) };
      }
      return { text: '', coversThroughIndex: -1 };
    },
    enqueueSummarization,
    systemPrompt: SYSTEM_PROMPT,
    setupGuidance: setupGuidance(),
    stallTimeoutMs: stallTimeoutMs(),
  };
}

/**
 * Wires the chat pipeline (chatTurn.ts) to this process's singletons:
 * database, router, provider adapters, memory and the job queue.
 */
export async function* streamAssistantReply(conversationId: string, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
  const deps = await buildDeps();

  // A summary written by an older version lives only as a memory item, with
  // no record of how far it reaches. Keep using it (as context whose
  // coverage is unknown) until the new summarizer has covered the conversation.
  const legacy = await getMemoryStore().get(`summary:${conversationId}`);
  if (legacy) {
    const inner = deps.getSummary;
    deps.getSummary = (id, ordered) => {
      const current = inner(id, ordered);
      return current.text ? current : { text: legacy.content, coversThroughIndex: -1 };
    };
  }

  yield* runChatTurn(deps, { conversationId, ...(signal ? { signal } : {}) });
}
