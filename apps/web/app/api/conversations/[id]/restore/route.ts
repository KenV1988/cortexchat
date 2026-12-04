import { PublicError, route } from '../../../../../lib/server/http';
import { restoreConversation } from '../../../../../lib/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Brings back a conversation that was deleted and is still inside its undo period. Nothing in it has changed. */
export const POST = route('api/conversations/[id]/restore', async (_req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  if (!restoreConversation(id)) throw new PublicError('This conversation can no longer be restored.', 404);
  return Response.json({ ok: true });
});
