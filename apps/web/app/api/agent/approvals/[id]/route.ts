import { z } from 'zod';
import { decideApproval, getAgentStore } from '../../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({ decision: z.enum(['approved', 'denied']), scope: z.enum(['once', 'task', 'workspace']).optional() }).strict();

/**
 * The user's answer to one permission request. The approval is bound to the
 * exact operation that was shown; a wider scope than the operation's category
 * allows is narrowed by the permission engine, never widened.
 */
export const POST = route('api/agent/approvals/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, schema, 1024);
  const approval = getAgentStore().getApproval(id);
  if (!approval) throw new PublicError('approval request not found', 404);
  if (approval.status !== 'pending') throw new PublicError(`this request was already ${approval.status}`, 409);
  const answered = decideApproval(id, body.decision, body.scope ?? 'once');
  if (!answered) throw new PublicError('this request can no longer be answered', 409);
  return Response.json({ approval: getAgentStore().getApproval(id), scope: answered.scope });
});
