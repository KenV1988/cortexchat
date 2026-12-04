import { embeddingModelKey } from '@cortexchat/memory';
import { route } from '../../../../lib/server/http';
import { enqueueEmbedding, getJobQueue, JOB_EMBED } from '../../../../lib/server/jobs';
import { getEmbeddingResolution, getMemoryStore, invalidateEmbeddingResolution } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** State of the semantic index: how many memories have a vector for the current embedding model. */
export const GET = route('api/memory/index', async (): Promise<Response> => {
  const { provider, reason } = await getEmbeddingResolution();
  const modelKey = provider ? embeddingModelKey(provider) : undefined;
  return Response.json({
    embeddingModel: modelKey ?? null,
    backend: reason,
    ...getMemoryStore().embeddingStatus(modelKey),
  });
});

/**
 * Rebuild request: re-checks the embedding backend, gives items that had
 * given up a fresh set of attempts, and queues indexing. Existing vectors
 * for the current model are kept; nothing is deleted.
 */
export const POST = route('api/memory/index', async (): Promise<Response> => {
  invalidateEmbeddingResolution();
  getMemoryStore().resetEmbeddingAttempts();
  getJobQueue().retryFailed([JOB_EMBED]);
  enqueueEmbedding();
  return Response.json({ ok: true }, { status: 202 });
});
