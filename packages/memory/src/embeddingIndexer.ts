import type { EmbeddingProvider } from '@cortexchat/core';
import { embeddingModelKey } from './embeddings/resolve.js';
import type { SqliteMemoryStore } from './sqliteMemoryStore.js';

export interface EmbeddingIndexRun {
  embedded: number;
  failed: number;
  /** Memories removed because their vector matched something the user asked to forget. */
  suppressed: number;
  /** True when items still need a vector and another run should be scheduled. */
  more: boolean;
}

/** Embedding models have their own input limits; memories are short, so this only guards pathological items. */
const MAX_EMBED_CHARS = 8000;

/**
 * Builds missing and stale vectors for stored memories, one bounded batch
 * per call. The "queue" is the table itself (rows with no vector, or a
 * vector from a different model), so the work is recoverable by
 * construction: a crash or a failed request leaves those rows exactly as
 * they were, still keyword-searchable, to be picked up by the next run.
 *
 * Changing the embedding model makes every existing vector stale; they are
 * then rebuilt batch by batch through the same path — a controlled reindex
 * rather than a blocking one.
 *
 * Throws only when the provider fails for every item in the batch (it is
 * down or misconfigured): the caller's job queue then retries with backoff,
 * and no per-item attempt is charged for an outage.
 */
export async function indexPendingEmbeddings(
  store: SqliteMemoryStore,
  provider: EmbeddingProvider,
  batchSize = 16,
): Promise<EmbeddingIndexRun> {
  const modelKey = embeddingModelKey(provider);
  const batch = store.listNeedingEmbedding(modelKey, batchSize);
  if (batch.length === 0) return { embedded: 0, failed: 0, suppressed: 0, more: false };

  const inputs = batch.map((item) => item.content.slice(0, MAX_EMBED_CHARS));

  let vectors: Array<number[] | undefined>;
  let lastError: unknown;
  try {
    const result = await provider.embed(inputs);
    if (result.length !== batch.length) throw new Error(`embedding provider returned ${result.length} vectors for ${batch.length} inputs`);
    vectors = result;
  } catch (batchError) {
    lastError = batchError;
    // One bad item must not block the rest: retry individually to isolate it.
    vectors = [];
    for (const input of inputs) {
      try {
        const [vector] = await provider.embed([input]);
        vectors.push(vector);
      } catch (itemError) {
        lastError = itemError;
        vectors.push(undefined);
      }
    }
  }

  let embedded = 0;
  let suppressed = 0;
  const failedIds: string[] = [];
  batch.forEach((item, i) => {
    const vector = vectors[i];
    if (vector && vector.length > 0) {
      // A false return means the content changed meanwhile; the row keeps
      // needing an embedding and is picked up again with its new text.
      if (store.setEmbedding(item.id, item.content, vector, modelKey)) {
        embedded++;
        // A reworded copy of something the user asked to forget can pass the word check at ingestion.
        // With a vector it can be compared by meaning. Never applied to what the user saved themselves.
        const record = store.getRecord(item.id);
        if (record && record.createdBy !== 'manual' && record.createdBy !== 'command' && store.suppressedBySimilarity(vector, modelKey)) {
          store.delete(item.id, { by: 'consolidation' });
          store.logEvent('suppressed_semantic', item.id, undefined, { by: 'embedding', createdBy: record.createdBy });
          suppressed++;
        }
      }
    } else {
      failedIds.push(item.id);
    }
  });

  if (embedded === 0 && failedIds.length === batch.length) {
    throw new Error(
      `embedding provider "${modelKey}" failed for every item: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  store.recordEmbeddingFailure(failedIds);
  return { embedded, failed: failedIds.length, suppressed, more: store.listNeedingEmbedding(modelKey, 1).length > 0 };
}
