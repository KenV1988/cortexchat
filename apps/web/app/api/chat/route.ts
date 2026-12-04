import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { INTELLIGENCE_MODES, type IntelligenceMode } from '@cortexchat/core';
import { z } from 'zod';
import { conversations, listConversationMessages, messages } from '@cortexchat/db';
import { getDb } from '../../../lib/server/db';
import { streamAssistantReply, type ChatStreamEvent } from '../../../lib/server/chatOrchestrator';
import { PublicError, publicErrorMessage, readJson, route } from '../../../lib/server/http';
import { getDocumentStore } from '../../../lib/server/knowledge';
import { getProjectStore } from '../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_MESSAGE_CHARS = 400_000;

const bodySchema = z
  .object({
    conversationId: z.string().min(1).max(100).optional(),
    message: z.string().max(MAX_MESSAGE_CHARS).optional(),
    /** Generate a new reply to the last user message (replacing an interrupted or unwanted reply). */
    regenerate: z.boolean().optional(),
    /** How to answer this turn. Absent: the mode saved in settings. */
    mode: z.enum(INTELLIGENCE_MODES as unknown as [IntelligenceMode, ...IntelligenceMode[]]).optional(),
    /** A specific model (`provider:id`) for this turn. Privacy and memory limits still apply. */
    model: z.string().min(1).max(200).optional(),
    /** For a new conversation: the project it belongs to. */
    projectId: z.string().min(1).max(100).optional(),
    /** For a new conversation: only that project's memory is used. */
    isolated: z.boolean().optional(),
    /** For a new conversation: it neither reads nor creates long-term memory and is deleted when it ends. */
    temporary: z.boolean().optional(),
    /** Files uploaded for this message (document ids). They become part of the conversation. */
    attachments: z.array(z.string().min(1).max(100)).max(10).optional(),
    /** Knowledge collections to search for this turn, beside the conversation's own files and its project's collections. */
    collectionIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  })
  .strict()
  .refine((b) => (b.regenerate ? Boolean(b.conversationId) && b.message === undefined : Boolean(b.message?.trim())), {
    message: 'send either a non-empty "message", or "regenerate": true with a "conversationId"',
  });

function encodeEvent(event: ChatStreamEvent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(event) + '\n');
}

export const POST = route('api/chat', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema);
  const db = getDb();
  const now = Date.now();
  let conversationId = body.conversationId;

  // Check everything the message refers to before anything is written.
  const documentStore = getDocumentStore();
  if (body.regenerate && body.attachments?.length) throw new PublicError('A retry cannot add files.', 400);
  for (const id of body.collectionIds ?? []) if (!documentStore.getCollection(id)) throw new PublicError('collection not found', 404);
  const attachments = [...new Set(body.attachments ?? [])].map((id) => {
    const doc = documentStore.getDocument(id);
    // A file may be attached once: it is either still unbound, or already part of this conversation.
    const free = doc && !doc.superseded && !doc.collectionId && (!doc.conversationId || doc.conversationId === conversationId);
    if (!doc || !free) throw new PublicError('An attached file was not found. Attach it again.', 404);
    return doc;
  });

  if (!conversationId) {
    if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
    conversationId = randomUUID();
    await db.insert(conversations).values({
      id: conversationId,
      title: body.temporary ? 'Temporary chat' : (body.message ?? '').trim().slice(0, 60) || 'New chat',
      createdAt: now,
      updatedAt: now,
      projectId: body.projectId ?? null,
      isolated: Boolean(body.isolated && body.projectId),
      temporary: body.temporary === true,
    });
  } else {
    const existing = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    if (existing.length === 0) throw new PublicError('conversation not found', 404);
  }

  if (body.regenerate) {
    // Retry: drop the reply being replaced (the person asked for a new one)
    // and answer the same user message again.
    const rows = listConversationMessages(db, conversationId);
    const last = rows[rows.length - 1];
    if (last?.role === 'assistant') {
      await db.delete(messages).where(eq(messages.id, last.id));
    } else if (last?.role !== 'user') {
      throw new PublicError('There is no message to retry.', 409);
    }
  } else {
    const messageId = randomUUID();
    await db.insert(messages).values({
      id: messageId,
      conversationId,
      role: 'user',
      content: body.message!,
      createdAt: now,
    });
    if (attachments.length) {
      const [conversation] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
      for (const doc of attachments) {
        // The file now belongs to this conversation: it shares its project, and its fate when the conversation is temporary or deleted.
        documentStore.updateDocument(doc.id, { conversationId, projectId: conversation?.projectId ?? null, temporary: conversation?.temporary === true });
      }
      documentStore.attachToMessage(messageId, attachments.map((d) => d.id));
    }
  }

  // Cancellation: the browser aborting the request (Stop button, closed
  // tab) and the response stream being cancelled both stop the model call.
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (req.signal.aborted) stop();
  req.signal.addEventListener('abort', stop, { once: true });

  const finalConversationId = conversationId;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: ChatStreamEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encodeEvent(event));
        } catch {
          open = false; // client went away; keep draining so the partial reply is still saved
        }
      };
      try {
        for await (const event of streamAssistantReply(finalConversationId, abort.signal, {
          ...(body.mode ? { mode: body.mode } : {}),
          ...(body.model ? { model: body.model } : {}),
          ...(body.collectionIds?.length ? { collectionIds: body.collectionIds } : {}),
        })) {
          send(event);
        }
      } catch (err) {
        send({ type: 'error', message: publicErrorMessage(err, 'api/chat stream') });
      } finally {
        req.signal.removeEventListener('abort', stop);
        if (open) {
          try {
            controller.close();
          } catch {
            // already closed by cancellation
          }
        }
      }
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Conversation-Id': conversationId,
    },
  });
});
