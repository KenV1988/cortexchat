import 'server-only';
import os from 'node:os';
import path from 'node:path';
import { ArtifactStore } from '@cortexchat/artifacts';
import {
  DocumentPipeline,
  DocumentRetriever,
  DocumentStore,
  TesseractOcrEngine,
  limitsForMemory,
  parseMemoryLimitEnforced,
  type DocumentLimits,
  type OcrEngine,
  type StoredDocument,
} from '@cortexchat/documents';
import { getDb } from './db';
import { getEmbeddingResolution, invalidateEmbeddingResolution } from './memory';
import { processState } from './processState';
import { getScheduler } from './runtime';

/**
 * Wires the document engine and the artifact store into this process:
 * where files live, the limits for this computer, local text recognition,
 * and the queue that processes uploaded files one at a time.
 *
 * Documents are processed in the background of this process, never on the
 * reply path. The queue's durable state is the document's own `status`
 * column: whatever was queued or half-processed when the application
 * stopped is found again at start and processed from the beginning.
 */

interface KnowledgeState {
  store?: DocumentStore;
  retriever?: DocumentRetriever;
  pipeline?: DocumentPipeline;
  ocr?: OcrEngine;
  artifacts?: ArtifactStore;
  queue: string[];
  /** The document being processed now and the handle that cancels it. */
  active: { id: string; controller: AbortController } | undefined;
  started: boolean;
  embedding: boolean;
}

const state = processState<KnowledgeState>('knowledge', () => ({ queue: [], active: undefined, started: false, embedding: false }));

/** The application's data directory: the folder that holds the database. Uploaded and generated files live beside it. */
export function dataDir(): string {
  return path.dirname(path.resolve(process.env.DATABASE_PATH ?? './data/cortexchat.sqlite'));
}

export function documentLimits(): DocumentLimits {
  return limitsForMemory(os.totalmem() / 1024 ** 3);
}

export function getDocumentStore(): DocumentStore {
  return (state.store ??= new DocumentStore(getDb(), { dataDir: dataDir() }));
}

export function getDocumentRetriever(): DocumentRetriever {
  return (state.retriever ??= new DocumentRetriever(getDocumentStore()));
}

export function getOcr(): OcrEngine {
  return (state.ocr ??= new TesseractOcrEngine({ cacheDir: path.join(dataDir(), 'cache', 'ocr') }));
}

export function getDocumentPipeline(): DocumentPipeline {
  return (state.pipeline ??= new DocumentPipeline({ store: getDocumentStore(), limits: documentLimits(), ocr: getOcr() }));
}

export function getArtifactStore(): ArtifactStore {
  return (state.artifacts ??= new ArtifactStore(getDb(), { dataDir: dataDir() }));
}

// ---------------------------------------------------------------------------
// Processing queue
// ---------------------------------------------------------------------------

async function pump(): Promise<void> {
  if (state.active) return;
  const id = state.queue.shift();
  if (!id) return;
  const controller = new AbortController();
  state.active = { id, controller };
  try {
    const result = await getDocumentPipeline().process(id, controller.signal);
    if (result.status === 'ready' && result.chunks > 0) void embedDocumentChunks();
  } catch (error) {
    console.error('[documents] processing failed outside the pipeline:', error instanceof Error ? error.message : error);
    try {
      getDocumentStore().setStatus(id, 'failed', { error: 'the file could not be processed', extractionStatus: 'failed' });
    } catch {
      /* the document was deleted meanwhile */
    }
  } finally {
    state.active = undefined;
    void pump();
  }
}

/** Queues a stored document for processing. Returns immediately. */
export function enqueueDocument(id: string): void {
  if (state.active?.id !== id && !state.queue.includes(id)) state.queue.push(id);
  void pump();
}

/** Stops processing a document (queued or running). Nothing half-extracted is kept. */
export function cancelDocument(id: string): boolean {
  state.queue = state.queue.filter((q) => q !== id);
  const cancelled = getDocumentStore().cancel(id);
  if (state.active?.id === id) state.active.controller.abort();
  return cancelled;
}

/** Deletes a document and everything derived from it, stopping its processing first. */
export function deleteDocument(id: string): boolean {
  const store = getDocumentStore();
  for (const version of store.versions(id)) {
    state.queue = state.queue.filter((q) => q !== version.id);
    if (state.active?.id === version.id) state.active.controller.abort();
  }
  return store.deleteDocument(id);
}

/** Removes the attachments and generated files of a conversation that is being deleted. */
export function removeFilesOfConversation(conversationId: string): void {
  const store = getDocumentStore();
  for (const doc of store.listDocuments({ conversationId, includeSuperseded: true })) {
    state.queue = state.queue.filter((q) => q !== doc.id);
    if (state.active?.id === doc.id) state.active.controller.abort();
  }
  store.deleteConversationDocuments(conversationId);
  getArtifactStore().removeOfConversation(conversationId);
}

export function processingState(): { active?: string; queued: number } {
  return { ...(state.active ? { active: state.active.id } : {}), queued: state.queue.length };
}

/** Waits until a document has left the queue (ready, failed or cancelled), up to `timeoutMs`. Used for chat attachments. */
export async function waitForDocument(id: string, timeoutMs: number, signal?: AbortSignal): Promise<StoredDocument | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const doc = getDocumentStore().getDocument(id);
    if (!doc || (doc.status !== 'queued' && doc.status !== 'processing')) return doc;
    if (Date.now() >= deadline || signal?.aborted) return doc;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

const EMBED_BATCH = 16;

/**
 * Adds vectors to document chunks that have none, with the local embedding
 * model only. Document text is never sent to a hosted embedding service,
 * whatever keys are configured: without a local embedding model documents
 * are found by keyword search alone.
 */
export async function embedDocumentChunks(): Promise<void> {
  if (state.embedding) return;
  state.embedding = true;
  try {
    for (let pass = 0; pass < 500; pass += 1) {
      const { provider } = await getEmbeddingResolution();
      if (!provider || provider.id !== 'ollama') return;
      const model = `${provider.id}:${provider.model}`;
      const batch = getDocumentStore().chunksToEmbed(model, EMBED_BATCH);
      if (!batch.length) return;
      const vectors = await getScheduler().run('embedding', () => provider.embed(batch.map((c) => c.text.slice(0, 6000))), { modelKey: model, label: 'document embedding' });
      if (vectors.length !== batch.length) return;
      getDocumentStore().setEmbeddings(model, batch.map((c, i) => ({ id: c.id, vector: vectors[i]! })));
    }
  } catch (error) {
    invalidateEmbeddingResolution();
    console.warn('[documents] embedding stopped; documents stay searchable by keyword:', error instanceof Error ? error.message : error);
  } finally {
    state.embedding = false;
  }
}

/** The query vector for document search, when a local embedding model is ready. Never blocks a reply for long. */
export async function documentQueryEmbedding(text: string, signal?: AbortSignal): Promise<{ queryEmbedding: number[]; embeddingModel: string } | undefined> {
  try {
    const { provider } = await getEmbeddingResolution();
    if (!provider || provider.id !== 'ollama') return undefined;
    const model = `${provider.id}:${provider.model}`;
    const stats = getDocumentStore().stats();
    if (!stats.embedded) return undefined;
    const run = getScheduler().run('embedding', () => provider.embed([text.slice(0, 2000)]), { modelKey: model, label: 'document query', ...(signal ? { signal } : {}) });
    const vectors = await Promise.race([run, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 4000))]);
    const vector = vectors?.[0];
    return vector ? { queryEmbedding: vector, embeddingModel: model } : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Start and report
// ---------------------------------------------------------------------------

/** A file uploaded for a message that was never sent belongs to nothing; after a day it is removed. */
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

export function purgeAbandonedAttachments(now: number = Date.now()): number {
  let removed = 0;
  for (const doc of getDocumentStore().listDocuments({ unfiled: true, includeSuperseded: true, limit: 10_000 })) {
    if (doc.source === 'attachment' && now - doc.createdAt > ABANDONED_AFTER_MS) removed += deleteDocument(doc.id) ? 1 : 0;
  }
  return removed;
}

/** Called once at server start: resumes documents the last shutdown interrupted and cleans up half-generated files. */
export function startKnowledge(): void {
  if (state.started) return;
  state.started = true;
  try {
    for (const id of getDocumentStore().recoverInterrupted()) enqueueDocument(id);
    purgeAbandonedAttachments();
    getArtifactStore().recover();
    void embedDocumentChunks();
  } catch (error) {
    console.error('[documents] could not resume document processing:', error instanceof Error ? error.message : error);
  }
}

/** Facts for the system report and diagnostics. Counts and capabilities only — no names, paths or text. */
export async function knowledgeReport(): Promise<{
  counts: ReturnType<DocumentStore['stats']>;
  processing: { active: boolean; queued: number };
  limits: DocumentLimits;
  ocr: { engine: string; available: boolean; languages: string[]; reason?: string };
  parseIsolation: { mechanism: 'child_process'; timeLimitMs: number; memoryLimitMb: number; memoryLimitEnforced: boolean };
}> {
  const availability = await getOcr().availability();
  const limits = documentLimits();
  return {
    counts: getDocumentStore().stats(),
    processing: { active: state.active !== undefined, queued: state.queue.length },
    limits,
    ocr: availability.available ? { engine: getOcr().id, available: true, languages: availability.languages } : { engine: getOcr().id, available: false, languages: [], reason: availability.reason },
    parseIsolation: { mechanism: 'child_process', timeLimitMs: limits.parseTimeoutMs, memoryLimitMb: limits.parseMemoryMb, memoryLimitEnforced: parseMemoryLimitEnforced() },
  };
}
