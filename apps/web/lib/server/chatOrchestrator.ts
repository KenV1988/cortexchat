import 'server-only';
import { interpretMemoryCommand, type IntelligenceMode } from '@cortexchat/core';
import { embeddingModelKey } from '@cortexchat/memory';
import { getArtifactTurnHandler } from './artifactRevisionRuntime';
import { getDb } from './db';
import { runChatTurn, type ChatStreamEvent, type ChatTurnDeps } from './chatTurn';
import { TurnDocumentSource } from './documentTurn';
import { enqueueEmbedding, enqueueExtraction, enqueueSummarization } from './jobs';
import {
  getEmbeddingProviderIfReady,
  getMemoryIngestor,
  getMemoryRetriever,
  getMemoryStore,
  getProjectStore,
  getSummarizer,
  invalidateEmbeddingResolution,
} from './memory';
import { documentQueryEmbedding, getDocumentRetriever, getDocumentStore, waitForDocument } from './knowledge';
import { TurnMemory, type TurnMemoryAccess } from './memoryTurn';
import { getProviderFor, isLocalOnly } from './providers';
import { acquireSlot, getModelStats, getRouter, getSettings, invalidateRuntime, prepareCall, recordModelFailure, recordModelSuccess } from './runtime';

export type { ChatStreamEvent } from './chatTurn';

const LOCAL_SETUP = 'Install Ollama from https://ollama.com, then open Settings → Models (or /setup) to choose a model that fits this computer';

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

/** A query embedding slower than this is abandoned for the turn; keyword search answers instead. */
const QUERY_EMBED_TIMEOUT_MS = 4000;

function stallTimeoutMs(): number {
  const configured = Number(process.env.CORTEXCHAT_STALL_TIMEOUT_MS);
  // Generous by default: a local model's first token can take a while when
  // the model has to be loaded from disk on a CPU-only machine.
  return Number.isFinite(configured) && configured >= 1000 ? configured : 180_000;
}

/**
 * The query's vector for meaning search, or undefined: no backend, a
 * hosted backend while local-only is on, a slow or failed call. Retrieval
 * then works from keywords, identifiers and the knowledge graph alone.
 */
async function embedQuery(query: string): Promise<{ vector: number[]; modelKey: string } | undefined> {
  const ready = getEmbeddingProviderIfReady();
  // In local-only mode the query is never sent to a hosted embedding API,
  // even if one was resolved before the mode was switched on.
  const provider = ready && isLocalOnly() && ready.id !== 'ollama' ? undefined : ready;
  if (!provider) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [vector] = await Promise.race([
      provider.embed([query.slice(0, 8000)]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('query embedding timed out')), QUERY_EMBED_TIMEOUT_MS);
      }),
    ]);
    return vector?.length ? { vector, modelKey: embeddingModelKey(provider) } : undefined;
  } catch {
    // Embedding backend went away mid-session: keyword search answers this
    // turn, and the backend is probed again before the next one.
    invalidateEmbeddingResolution();
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getTurnMemory(): TurnMemory {
  return new TurnMemory({
    db: getDb(),
    store: getMemoryStore(),
    retriever: getMemoryRetriever(),
    ingestor: getMemoryIngestor(),
    projects: getProjectStore(),
    settings: () => getSettings().memory,
    embedQuery,
    enqueueExtraction,
    enqueueEmbedding,
  });
}

export function getTurnDocuments(): TurnDocumentSource {
  return new TurnDocumentSource({
    db: getDb(),
    store: getDocumentStore(),
    retriever: getDocumentRetriever(),
    waitFor: waitForDocument,
    // Document text is embedded by the local model only, so the query is too.
    embedQuery: documentQueryEmbedding,
  });
}

async function buildDeps(): Promise<ChatTurnDeps> {
  const router = await getRouter();
  return {
    db: getDb(),
    route: (messages, options) => router.route(messages, options),
    chat: (model, params) => getProviderFor(model).chat(params),
    memory: getTurnMemory(),
    documents: getTurnDocuments(),
    // A message that asks to change a file generated in this conversation gets a new version of it.
    artifactRevision: getArtifactTurnHandler(),
    // A picture is sent only where it can really arrive: the model accepts images and its adapter transmits them.
    acceptsImages: (model) => model.features?.includes('vision') === true && getProviderFor(model).supports?.images === true,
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
    acquireSlot: (signal) => acquireSlot('user', { ...(signal ? { signal } : {}), label: 'chat reply' }),
    prepare: (model, neededTokens, contextOverride) => prepareCall(model, neededTokens, contextOverride),
    tokenScale: (model) => {
      try {
        const ratio = getModelStats().get(`${model.provider}:${model.id}`)?.tokenRatio;
        // A small margin on top of what was observed; never below 1.
        return ratio ? ratio * 1.05 : 1;
      } catch {
        return 1;
      }
    },
    recordSuccess: (model, measurement) => recordModelSuccess(model, measurement),
    recordFailure: (model, error) => {
      invalidateRuntime();
      return recordModelFailure(model, error);
    },
  };
}

export interface ReplyOptions {
  /** Mode for this turn; the stored setting is used when absent. */
  mode?: IntelligenceMode;
  /** Model picked for this turn (`provider:id`); the stored default model is used when absent. */
  model?: string;
  /** Knowledge collections switched on for this turn. */
  collectionIds?: string[];
  /** The interface language; the reply's language only when nothing else decides it. */
  fallbackLanguage?: 'et' | 'en';
}

/**
 * Wires the chat pipeline (chatTurn.ts) to this process's singletons:
 * database, router, provider adapters, memory and the job queue.
 */
export async function* streamAssistantReply(
  conversationId: string,
  signal?: AbortSignal,
  options: ReplyOptions = {},
): AsyncGenerator<ChatStreamEvent> {
  // Settings first: they decide whether hosted models may be considered at all.
  const settings = getSettings();
  const mode = options.mode ?? settings.mode;
  const explicitModel = options.model ?? settings.defaultModel ?? undefined;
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

  yield* runChatTurn(deps, {
    conversationId,
    ...(signal ? { signal } : {}),
    mode,
    ...(explicitModel ? { explicitModel } : {}),
    ...(options.collectionIds?.length ? { collectionIds: options.collectionIds } : {}),
    replyLanguage: settings.replyLanguage,
    ...(options.fallbackLanguage ? { fallbackLanguage: options.fallbackLanguage } : {}),
    // The environment switch and Private Offline mode both forbid hosted models; no mode can lift that.
    ...(isLocalOnly() || mode === 'private' ? { localOnly: true } : {}),
  });
}

/** A turn asked for by a paired device (Phase 8A), already authorized for this conversation by the remote dispatcher. */
export interface DeviceTurn {
  /** The device principal, as the PC's records describe it now; it narrows what memory is supplied. */
  access: TurnMemoryAccess;
  /** The device's grant for this conversation's project allows changing memory (memory and write). */
  mayChangeMemory: boolean;
  /** The device's grant for this conversation's project allows reading its documents. */
  mayReadDocuments: boolean;
}

/** Note given to the model when a device without memory rights types a memory command: nothing happened, and it must say so. */
export const DEVICE_MEMORY_COMMAND_REFUSED = 'The user asked for a memory operation from a paired device that is not allowed to change memory. NOTHING was changed. Say so plainly.';

/**
 * The same chat pipeline for a paired device. Differences, all narrowing:
 * memory is recalled under the device's grants (and no other conversation
 * is quoted); memory commands run only with a memory-write grant; documents
 * only with a documents grant; collections cannot be picked per message; a
 * generated file is not revised from a device. Settings, privacy mode and
 * model rules are the PC's, unchanged.
 */
export async function* streamDeviceReply(conversationId: string, signal: AbortSignal | undefined, device: DeviceTurn): AsyncGenerator<ChatStreamEvent> {
  const settings = getSettings();
  const deps = await buildDeps();
  const memory = getTurnMemory();
  deps.memory = {
    handleCommand: (input) => {
      if (device.mayChangeMemory) return memory.handleCommand(input);
      return interpretMemoryCommand(input.text) ? { action: 'refused', memoryIds: [], count: 0, note: DEVICE_MEMORY_COMMAND_REFUSED } : undefined;
    },
    recall: (input) => memory.recall(input),
    recordUse: (...args: Parameters<TurnMemory['recordUse']>) => memory.recordUse(...args),
    afterTurn: (input) => memory.afterTurn(input),
  };
  if (!device.mayReadDocuments) delete deps.documents;
  delete deps.artifactRevision;
  yield* runChatTurn(deps, {
    conversationId,
    ...(signal ? { signal } : {}),
    mode: settings.mode,
    ...(settings.defaultModel ? { explicitModel: settings.defaultModel } : {}),
    replyLanguage: settings.replyLanguage,
    ...(isLocalOnly() || settings.mode === 'private' ? { localOnly: true } : {}),
    access: device.access,
  });
}
