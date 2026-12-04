import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../../lib/server/http';
import { enqueueEmbedding } from '../../../../../lib/server/jobs';
import { getMemoryGraph, getMemoryStore } from '../../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const bodySchema = z.object({ version: z.number().int().min(1).max(1_000_000).optional() }).strict();

/**
 * Undo: put an earlier version of a memory back (`version`), or make an
 * archived, merged or superseded memory current again (no `version`).
 */
export const POST = route('api/memory/[id]/restore', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, bodySchema, 4 * 1024);
  const store = getMemoryStore();
  const record = body.version !== undefined ? store.restoreVersion(id, body.version, 'user') : store.restore(id, 'user');
  if (!record) throw new PublicError(body.version !== undefined ? 'that version does not exist' : 'memory not found', 404);
  if (record.status === 'current') getMemoryGraph().setRelationsOfMemory(id, 'current');
  enqueueEmbedding();
  return Response.json({ memory: record });
});
