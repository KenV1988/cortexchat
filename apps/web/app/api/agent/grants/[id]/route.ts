import { getAgentStore } from '../../../../../lib/server/agents';
import { PublicError, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Revokes a standing permission. The next matching operation asks again. */
export const DELETE = route('api/agent/grants/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  if (!getAgentStore().revokeGrant(id)) throw new PublicError('permission not found', 404);
  return Response.json({ ok: true });
});
