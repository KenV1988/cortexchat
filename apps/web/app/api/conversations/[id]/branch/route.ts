import { z } from 'zod';
import { branchConversation } from '../../../../../lib/server/conversations';
import { getDb } from '../../../../../lib/server/db';
import { PublicError, readOptionalJson, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    /** The last message to take along. Absent: the whole conversation as shown. */
    messageId: z.string().min(1).max(100).optional(),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

/**
 * Starts a new conversation that continues from a point in this one. The
 * messages up to that point are copied; this conversation is not changed.
 * Attached files stay with this conversation.
 */
export const POST = route('api/conversations/[id]/branch', async (req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  const body = await readOptionalJson(req, schema, 4 * 1024);
  const branch = branchConversation(getDb(), id, body.messageId, { ...(body.title ? { title: body.title } : {}) });
  if (!branch) throw new PublicError('The conversation or message was not found, or it is a temporary chat.', 404);
  return Response.json({ id: branch.id, title: branch.title, messages: branch.messages, attachmentsCarried: false }, { status: 201 });
});
