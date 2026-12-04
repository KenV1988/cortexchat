import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, folders, listConversationMessages } from '@cortexchat/db';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';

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

  return Response.json({ conversation, messages: listConversationMessages(db, id) });
});

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    folderId: z.string().min(1).max(100).nullable().optional(),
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

  await db.update(conversations).set(update).where(eq(conversations.id, id));
  return Response.json({ ok: true });
});

export const DELETE = route('api/conversations/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const db = getDb();
  await db.delete(conversations).where(eq(conversations.id, id));
  return Response.json({ ok: true });
});
