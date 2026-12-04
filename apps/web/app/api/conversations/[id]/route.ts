import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, folders, listConversationMessages, messageSources } from '@cortexchat/db';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { deleteConversationCompletely } from '../../../../lib/server/jobs';
import { getArtifactStore, getDocumentStore } from '../../../../lib/server/knowledge';
import { presentArtifact } from '../../../../lib/server/knowledgeApi';
import { getProjectStore } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const GET = route('api/conversations/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const db = getDb();

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!conversation) throw new PublicError('not found', 404);

  const rows = listConversationMessages(db, id);
  // Files attached to each message, and how many numbered sources each reply was given.
  const attached = getDocumentStore().messageAttachments(rows.filter((m) => m.role === 'user').map((m) => m.id));
  const attachments: Record<string, Array<{ id: string; filename: string; kind: string; status: string; sizeBytes: number }>> = {};
  for (const [messageId, docs] of attached) attachments[messageId] = docs.map((d) => ({ id: d.id, filename: d.filename, kind: d.kind, status: d.status, sizeBytes: d.sizeBytes }));
  const sourceCounts: Record<string, number> = {};
  if (rows.length) {
    const counted = db
      .select({ messageId: messageSources.messageId })
      .from(messageSources)
      .where(inArray(messageSources.messageId, rows.filter((m) => m.role === 'assistant').map((m) => m.id)))
      .all();
    for (const row of counted) sourceCounts[row.messageId] = (sourceCounts[row.messageId] ?? 0) + 1;
  }
  const artifacts = getArtifactStore().list({ conversationId: id, latestOnly: true, limit: 100 }).map(presentArtifact);

  return Response.json({ conversation, messages: rows, attachments, sourceCounts, artifacts });
});

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    folderId: z.string().min(1).max(100).nullable().optional(),
    /** Move the conversation into a project, or out of one (`null`). */
    projectId: z.string().min(1).max(100).nullable().optional(),
    /** Memory behaviour for this conversation; `null` follows the app setting. It can only be stricter than the app. */
    memoryMode: z.enum(['normal', 'read_only', 'disabled']).nullable().optional(),
    /** Use only the conversation's project memory. */
    isolated: z.boolean().optional(),
    /** Nothing from this conversation is remembered or used elsewhere. */
    noMemory: z.boolean().optional(),
  })
  .strict();

export const PATCH = route('api/conversations/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 16 * 1024);
  const db = getDb();

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!conversation) throw new PublicError('not found', 404);

  if (body.folderId) {
    const [folder] = await db.select().from(folders).where(eq(folders.id, body.folderId));
    if (!folder) throw new PublicError('folder not found', 404);
  }

  const update: Partial<typeof conversations.$inferInsert> = { updatedAt: Date.now() };
  if (body.title !== undefined) update.title = body.title;
  if (body.pinned !== undefined) update.pinned = body.pinned;
  if (body.folderId !== undefined) update.folderId = body.folderId;
  if (body.projectId !== undefined) {
    if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
    update.projectId = body.projectId;
    // Isolation only means something inside a project.
    if (body.projectId === null) update.isolated = false;
  }
  if (body.memoryMode !== undefined) update.memoryMode = body.memoryMode;
  if (body.isolated !== undefined) update.isolated = body.isolated && Boolean(body.projectId ?? conversation.projectId);
  if (body.noMemory !== undefined) update.noMemory = body.noMemory;

  await db.update(conversations).set(update).where(eq(conversations.id, id));
  return Response.json({ ok: true });
});

/**
 * Deletes the conversation with its messages, summaries and search index
 * entries. Memories learned from it are separate records: they stay (the
 * Memory Center lists and deletes them), except the conversation's own
 * summary copy, which goes with it.
 */
export const DELETE = route('api/conversations/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  deleteConversationCompletely(id);
  return Response.json({ ok: true });
});
