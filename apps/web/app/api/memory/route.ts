import { MEMORY_KINDS, MEMORY_LAYERS, MEMORY_PROVENANCES } from '@cortexchat/core';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { enqueueEmbedding } from '../../../lib/server/jobs';
import { getMemoryIngestor, getMemoryStore, getProjectStore } from '../../../lib/server/memory';
import { ingestResponse, listParam, newMemorySchema, presentMemory } from '../../../lib/server/memoryApi';
import { getSettings } from '../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES = ['current', 'superseded', 'archived', 'merged'] as const;
const CONFIRMATIONS = ['confirmed', 'unconfirmed', 'pending'] as const;

/**
 * Memory Center list: search (full-text, both languages) and filters by
 * kind, layer, project, status and trust. Vectors are never returned.
 */
export const GET = route('api/memory', async (req: Request): Promise<Response> => {
  const params = new URL(req.url).searchParams;
  const store = getMemoryStore();
  const project = params.get('project');
  const pinned = params.get('pinned');
  const limit = Math.min(Math.max(Number(params.get('limit')) || 100, 1), 500);
  const offset = Math.max(Number(params.get('offset')) || 0, 0);
  const query = params.get('q')?.trim().slice(0, 500);
  const kinds = listParam(params.get('kind'), MEMORY_KINDS);
  const layers = listParam(params.get('layer'), MEMORY_LAYERS);
  const statuses = listParam(params.get('status'), STATUSES);
  const confirmations = listParam(params.get('confirmation'), CONFIRMATIONS);
  const provenances = listParam(params.get('provenance'), MEMORY_PROVENANCES);
  const { items, total } = store.list({
    ...(query ? { query } : {}),
    ...(kinds ? { kinds } : {}),
    ...(layers ? { layers } : {}),
    ...(project === 'none' ? { projectId: null } : project ? { projectId: project.slice(0, 100) } : {}),
    // Without a status filter the list shows what holds now; history is opt-in.
    statuses: statuses ?? ['current'],
    ...(confirmations ? { confirmations } : {}),
    ...(provenances ? { provenances } : {}),
    ...(pinned === 'true' ? { pinned: true } : {}),
    ...(params.get('conflicts') === 'true' ? { conflictsOnly: true } : {}),
    limit,
    offset,
  });
  const names = new Map(getProjectStore().list({ includeArchived: true }).map((p) => [p.id, p.name]));
  return Response.json({ items: items.map((r) => presentMemory(r, names)), total, counts: store.counts() });
});

const bodySchema = z.union([newMemorySchema, z.object({ items: z.array(newMemorySchema).min(1).max(500) }).strict()]);

/**
 * Add a memory by hand. It goes through the same gate as every other
 * memory (no secrets, no duplicates, replaces or flags what it
 * contradicts), is searchable by keyword at once, and gets its vector later
 * from a background job.
 */
export const POST = route('api/memory', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema);
  if (getSettings().memory.mode !== 'normal') {
    throw new PublicError('Memory is turned off or read-only (Settings → Memory), so nothing can be added.', 409);
  }
  const ingestor = getMemoryIngestor();
  const policy = { sensitive: getSettings().memory.sensitive };
  const projects = getProjectStore();
  const items = 'items' in body ? body.items : [body];
  const results = items.map((item) => {
    if (item.projectId && !projects.get(item.projectId)) throw new PublicError('project not found', 404);
    return ingestResponse(
      ingestor.ingest(
        {
          kind: item.kind,
          content: item.content,
          ...(item.layer ? { layer: item.layer } : {}),
          ...(item.subject ? { subject: item.subject } : {}),
          ...(item.attribute ? { attribute: item.attribute } : {}),
          ...(item.projectId ? { projectId: item.projectId } : {}),
          ...(item.pinned ? { pinned: true } : {}),
          ...(item.allowInIsolated ? { allowInIsolated: true } : {}),
          ...(item.importance !== undefined ? { importance: item.importance } : {}),
          ...(item.longevity ? { longevity: item.longevity } : {}),
          ...(item.taskState ? { taskState: item.taskState } : {}),
          ...(item.update ? { update: true } : {}),
          provenance: 'user_explicit',
          createdBy: 'manual',
        },
        policy,
      ),
    );
  });
  enqueueEmbedding();
  return Response.json({ ids: results.map((r) => r.id), results }, { status: 201 });
});

/** Kept for older clients: `DELETE /api/memory?id=…`. Prefer `DELETE /api/memory/{id}`. */
export const DELETE = route('api/memory', async (req: Request): Promise<Response> => {
  const params = new URL(req.url).searchParams;
  const id = params.get('id');
  if (!id) throw new PublicError('id query param is required', 400);
  getMemoryStore().delete(id.slice(0, 200), { suppress: params.get('suppress') === 'true', by: 'user' });
  return Response.json({ ok: true });
});
