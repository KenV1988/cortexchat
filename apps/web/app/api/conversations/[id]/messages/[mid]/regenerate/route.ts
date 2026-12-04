import { deactivateFromMessage } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../../../../../lib/server/db';
import { PublicError, readOptionalJson, route } from '../../../../../../../lib/server/http';
import { loadMessage, replyOptions, replyOptionsShape } from '../../../../../../../lib/server/messageVersions';
import { replyStreamResponse } from '../../../../../../../lib/server/replyStream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object(replyOptionsShape).strict();

/**
 * Asks for another reply. `mid` is the reply to replace, or the user
 * message to answer again. The reply being replaced — and anything that
 * followed it — stays stored as an earlier version. The new reply goes
 * through the same pipeline as any other and is saved even if cut short.
 */
export const POST = route('api/conversations/[id]/messages/[mid]/regenerate', async (req: Request, context: { params: Promise<{ id: string; mid: string }> }): Promise<Response> => {
  const { id, mid } = await context.params;
  const body = await readOptionalJson(req, schema, 16 * 1024);
  const options = replyOptions(body);
  const { message, path } = loadMessage(id, mid);
  if (!message.active) throw new PublicError('This version is not the one shown. Show it first.', 409);
  const index = path.findIndex((m) => m.id === mid);
  if (message.role === 'assistant') {
    if (path[index - 1]?.role !== 'user') throw new PublicError('There is no message to answer again.', 409);
    deactivateFromMessage(getDb(), id, mid);
  } else if (message.role === 'user') {
    const next = path[index + 1];
    if (next) deactivateFromMessage(getDb(), id, next.id);
  } else {
    throw new PublicError('There is no message to answer again.', 409);
  }
  return replyStreamResponse(req, id, options);
});
