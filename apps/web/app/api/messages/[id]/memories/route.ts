import { route } from '../../../../../lib/server/http';
import { getMemoryStore } from '../../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * The memories that were in the prompt of one reply, as recorded when the
 * reply was generated. A memory deleted since then is no longer listed.
 */
export const GET = route('api/messages/[id]/memories', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const used = getMemoryStore().usedBy(id);
  return Response.json({
    memories: used.map((u) => ({
      id: u.record.id,
      kind: u.record.kind,
      content: u.record.content,
      reasons: u.reasons,
      standing: u.reasons.includes('standing'),
      historical: u.record.status === 'superseded',
    })),
  });
});
