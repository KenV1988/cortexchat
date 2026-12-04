import 'server-only';
import { eq } from 'drizzle-orm';
import { INTELLIGENCE_MODES, type IntelligenceMode } from '@cortexchat/core';
import { conversations, listConversationMessages, messages, type MessageRow } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from './db';
import { PublicError } from './http';
import { getDocumentStore } from './knowledge';

/** Options every request that produces a reply accepts. */
export const replyOptionsShape = {
  /** How to answer this turn. Absent: the mode saved in settings. */
  mode: z.enum(INTELLIGENCE_MODES as unknown as [IntelligenceMode, ...IntelligenceMode[]]).optional(),
  /** A specific model (`provider:id`) for this turn. Privacy and memory limits still apply. */
  model: z.string().min(1).max(200).optional(),
  collectionIds: z.array(z.string().min(1).max(100)).max(20).optional(),
};

export function replyOptions(body: { mode?: IntelligenceMode | undefined; model?: string | undefined; collectionIds?: string[] | undefined }) {
  for (const id of body.collectionIds ?? []) if (!getDocumentStore().getCollection(id)) throw new PublicError('collection not found', 404);
  return {
    ...(body.mode ? { mode: body.mode } : {}),
    ...(body.model ? { model: body.model } : {}),
    ...(body.collectionIds?.length ? { collectionIds: body.collectionIds } : {}),
  };
}

/** The conversation and one of its messages, or a 404. A deleted conversation is not found. */
export function loadMessage(conversationId: string, messageId: string): { conversation: typeof conversations.$inferSelect; message: MessageRow; path: MessageRow[] } {
  const db = getDb();
  const conversation = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!conversation || conversation.deletedAt != null) throw new PublicError('conversation not found', 404);
  const message = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!message || message.conversationId !== conversationId) throw new PublicError('message not found', 404);
  return { conversation, message, path: listConversationMessages(db, conversationId) };
}

/** A version as the client lists it. */
export function presentVersion(m: MessageRow, index: number) {
  return {
    id: m.id,
    index: index + 1,
    role: m.role,
    active: m.active,
    createdAt: m.createdAt,
    status: m.status ?? null,
    model: m.model ?? null,
    preview: m.content.slice(0, 280),
    length: m.content.length,
  };
}
