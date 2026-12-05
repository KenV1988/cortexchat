import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { conversations, deactivateFromMessage, messages } from '@cortexchat/db';
import { z } from 'zod';
import { retitleAfterFirstEdit } from '../../../../../../../lib/server/conversations';
import { getDb } from '../../../../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../../../../lib/server/http';
import { getDocumentStore } from '../../../../../../../lib/server/knowledge';
import { loadMessage, replyOptions, replyOptionsShape } from '../../../../../../../lib/server/messageVersions';
import { replyStreamResponse } from '../../../../../../../lib/server/replyStream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    content: z.string().trim().min(1).max(400_000),
    /** False stores the new version without asking for a reply (the response is JSON instead of a stream). */
    reply: z.boolean().optional(),
    ...replyOptionsShape,
  })
  .strict();

/**
 * Edits a message the user wrote. Nothing stored is changed: the new text
 * is saved as another version of that message, and the original — with
 * everything that followed it — stays stored as an earlier version that
 * can be shown again. The conversation continues from the new version.
 */
export const POST = route('api/conversations/[id]/messages/[mid]/edit', async (req: Request, context: { params: Promise<{ id: string; mid: string }> }): Promise<Response> => {
  const { id, mid } = await context.params;
  const body = await readJson(req, schema);
  const options = replyOptions(body);
  const { message } = loadMessage(id, mid);
  if (message.role !== 'user') throw new PublicError('Only your own messages can be edited.', 400);
  if (!message.active) throw new PublicError('This version is not the one shown. Show it first, then edit it.', 409);

  const db = getDb();
  const newId = randomUUID();
  const now = Date.now();
  deactivateFromMessage(db, id, mid);
  db.transaction((tx) => {
    tx.insert(messages).values({ id: newId, conversationId: id, role: 'user', content: body.content, createdAt: now, parentId: message.parentId ?? null, active: true }).run();
    tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, id)).run();
  });
  // Editing the first message moves an automatic title along with it; a typed title stays.
  if (!message.parentId) retitleAfterFirstEdit(db, id, message.content, body.content);
  // Files sent with the original message belong to the new version too.
  const attached = getDocumentStore().messageAttachments([mid]).get(mid) ?? [];
  if (attached.length) getDocumentStore().attachToMessage(newId, attached.map((d) => d.id));

  if (body.reply === false) return Response.json({ ok: true, messageId: newId, replaces: mid });
  return replyStreamResponse(req, id, options, { 'X-Message-Id': newId });
});
