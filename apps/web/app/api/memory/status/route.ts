import { embeddingModelKey } from '@cortexchat/memory';
import { z } from 'zod';
import { readJson, route } from '../../../../lib/server/http';
import { enqueueConsolidation, maintenanceStatus, retryFailedMemoryJobs } from '../../../../lib/server/jobs';
import { getEmbeddingResolution, getMemoryStore } from '../../../../lib/server/memory';
import { getSettings } from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What the memory system holds and how it is configured. Counts only: no memory text. */
export const GET = route('api/memory/status', async (): Promise<Response> => {
  const store = getMemoryStore();
  const { provider, reason } = await getEmbeddingResolution();
  const modelKey = provider ? embeddingModelKey(provider) : undefined;
  return Response.json({
    settings: getSettings().memory,
    counts: store.counts(),
    forgotten: store.suppressionCount(),
    index: { embeddingModel: modelKey ?? null, backend: reason, ...store.embeddingStatus(modelKey) },
    maintenance: maintenanceStatus(),
    recentActivity: store.events({ limit: 30 }).map((e) => ({ type: e.type, memoryId: e.memoryId ?? null, relatedId: e.relatedId ?? null, at: e.createdAt })),
  });
});

const bodySchema = z.object({ action: z.enum(['consolidate', 'retry_failed']) }).strict();

/** Run the tidy-up pass (merge duplicates, settle or flag contradictions, refresh project summaries) now. */
export const POST = route('api/memory/status', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema, 1024);
  if (body.action === 'retry_failed') return Response.json({ ok: true, retried: retryFailedMemoryJobs() }, { status: 202 });
  enqueueConsolidation(0);
  return Response.json({ ok: true }, { status: 202 });
});
